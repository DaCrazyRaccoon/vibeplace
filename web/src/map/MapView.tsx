/**
 * MapView — full-viewport MapLibre map.
 *
 * - Vector base styles: the player's map style choice (map-style.ts); "auto"
 *   switches by theme, liberty (light) / fiord (dark).
 * - Satellite raster mode behind SATELLITE_SOURCE (provider constant).
 * - Pixel tile overlay via the custom "opx" protocol (see pixel-protocol.ts):
 *   raster source tileSize 1000, zooms 4–11 (overview pyramid below the
 *   native zoom 11), nearest-neighbour while native tiles show, linear
 *   while overview tiles show (applyPixelResampling), refreshed every
 *   ~15s (tile-refresh.ts).
 * - Deep links: reads ?lat&lng&zoom on load, writes them back on move
 *   (replace), persists last location to localStorage.
 * - Interaction: pan + zoom only — rotation/pitch disabled (product choice).
 *   No on-map zoom buttons or attribution watermark; data credits live in the
 *   About dialog instead.
 */
import { useEffect, useRef } from "react";
import * as maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
// Points MapLibre 6 at the worker asset Vite emits; must run before the first
// Map is constructed.
import "./maplibre-worker";
import { toast } from "sonner";
import { useSearchParams } from "react-router";
import { useTheme } from "@/lib/theme";
import { useMap, type BasemapMode, type MapController } from "./MapProvider";
import { registerPixelProtocol } from "./pixel-protocol";
import { createPixelTileRefresher } from "./tile-refresh";
import { applyPixelResampling, prefersReducedMotion, trackMapRemoval } from "./map-utils";
import {
  DEFAULT_VIEW,
  LOCATION_STORAGE_KEY,
  PIXEL_TILES,
  SATELLITE_SOURCE,
  pixelResampling,
} from "./constants";
import { resolveMapStyle, useMapStyle } from "./map-style";
import { CITY_ZOOM, randomMajorCity } from "@/game/major-cities";
import type { LngLat } from "@/game/coords";
import { useMapUi } from "@/components/map/map-ui-store";
import { translate } from "@/i18n";

const SATELLITE_LAYER_ID = "openplace-satellite";

/** Art-opacity toggle: dim value matches the legacy frontend (0.2). */
const DIMMED_PIXEL_OPACITY = 0.2;

export interface InitialView {
  lng: number;
  lat: number;
  zoom: number;
}

/**
 * A finite number from a URL parameter, or null when it is missing, empty or
 * not a number — Number(null) and Number("") are 0, which used to open
 * `?lat=…&lng=…` at zoom 0 and `?lat=&lng=` on Null Island (audit B-59).
 */
function numberParam(search: URLSearchParams, name: string): number | null {
  const raw = search.get(name);
  if (raw == null || raw.trim() === "") return null;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

const clampViewLat = (lat: number) => Math.min(85, Math.max(-85, lat));
const clampViewZoom = (zoom: number) => Math.min(22, Math.max(0, zoom));

// eslint-disable-next-line react-refresh/only-export-components -- exported for unit tests (audit T-5)
export function parseInitialView(search: URLSearchParams): InitialView {
  const lat = numberParam(search, "lat");
  const lng = numberParam(search, "lng");
  if (lat != null && lng != null) {
    const zoom = numberParam(search, "zoom");
    return {
      lat: clampViewLat(lat),
      lng,
      zoom: zoom != null ? clampViewZoom(zoom) : DEFAULT_VIEW.zoom,
    };
  }
  try {
    const stored = window.localStorage.getItem(LOCATION_STORAGE_KEY);
    if (stored) {
      const parsed = JSON.parse(stored) as Partial<InitialView>;
      if (typeof parsed.lat === "number" && typeof parsed.lng === "number") {
        // Stored values are clamped like deep links (audit B-59).
        return {
          lat: clampViewLat(parsed.lat),
          lng: parsed.lng,
          zoom: typeof parsed.zoom === "number" ? clampViewZoom(parsed.zoom) : DEFAULT_VIEW.zoom,
        };
      }
    }
  } catch {
    /* ignore */
  }
  // First visit (no deep link, no stored location): drop the player on a
  // random major city instead of a world view.
  const city = randomMajorCity();
  return { lng: city.lng, lat: city.lat, zoom: CITY_ZOOM };
}

/** Add satellite + pixel sources/layers — idempotent, re-run after setStyle. */
function ensureCustomLayers(map: maplibregl.Map) {
  if (!map.getSource(SATELLITE_SOURCE.id)) {
    map.addSource(SATELLITE_SOURCE.id, {
      type: "raster",
      tiles: [...SATELLITE_SOURCE.tiles],
      tileSize: SATELLITE_SOURCE.tileSize,
      attribution: SATELLITE_SOURCE.attribution,
    });
  }
  if (!map.getSource(PIXEL_TILES.sourceId)) {
    map.addSource(PIXEL_TILES.sourceId, {
      type: "raster",
      // {z} picks native (11) vs overview pyramid tiles (see pixel-protocol).
      tiles: [`${PIXEL_TILES.protocolUrl}/{z}/{x}/{y}.png`],
      tileSize: PIXEL_TILES.tileSize,
      minzoom: PIXEL_TILES.minzoom,
      maxzoom: PIXEL_TILES.maxzoom,
    });
  }
  // Insert satellite BELOW the first symbol layer so labels stay readable.
  if (!map.getLayer(SATELLITE_LAYER_ID)) {
    // getLayersOrder() reads ids only — getStyle() serialized the whole style (audit R-70).
    const firstSymbol = map.getLayersOrder().find((id) => map.getLayer(id)?.type === "symbol");
    map.addLayer(
      {
        id: SATELLITE_LAYER_ID,
        type: "raster",
        source: SATELLITE_SOURCE.id,
        layout: { visibility: "none" },
        // Tiles show as they arrive instead of after a 300 ms fade each.
        paint: { "raster-fade-duration": 100 },
      },
      firstSymbol,
    );
  }
  // Pixel tiles always on top of the basemap.
  if (!map.getLayer(PIXEL_TILES.layerId)) {
    map.addLayer({
      id: PIXEL_TILES.layerId,
      type: "raster",
      source: PIXEL_TILES.sourceId,
      paint: { "raster-resampling": pixelResampling(map.getZoom()) },
    });
  }
}

function applyPixelDim(map: maplibregl.Map) {
  if (!map.getLayer(PIXEL_TILES.layerId)) return;
  const dimmed = useMapUi.getState().pixelsDimmed;
  map.setPaintProperty(
    PIXEL_TILES.layerId,
    "raster-opacity",
    dimmed ? DIMMED_PIXEL_OPACITY : 1,
  );
}

function applyMode(map: maplibregl.Map, mode: BasemapMode) {
  if (!map.getLayer(SATELLITE_LAYER_ID)) return;
  map.setLayoutProperty(
    SATELLITE_LAYER_ID,
    "visibility",
    mode === "satellite" ? "visible" : "none",
  );
}

export default function MapView() {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  /** URL of the base style the map was last given. */
  const appliedStyleRef = useRef<string | null>(null);
  const modeRef = useRef<BasemapMode>("vector");
  const writeTimerRef = useRef<number | null>(null);
  /** Params the map itself just wrote — the deep-link effect must ignore
   *  them, or the write-back echoes into a jumpTo that kills a held drag. */
  const selfWriteRef = useRef<string | null>(null);
  const { resolvedTheme } = useTheme();
  const styleChoice = useMapStyle((s) => s.choice);
  const [searchParams, setSearchParams] = useSearchParams();
  const { _register, _unregister } = useMap();

  // Create the map exactly once.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    registerPixelProtocol();

    const initial = parseInitialView(new URLSearchParams(window.location.search));
    const styleUrl = resolveMapStyle(
      useMapStyle.getState().choice,
      document.documentElement.dataset.theme === "dark" ? "dark" : "light",
    ).url;
    appliedStyleRef.current = styleUrl;

    const map = new maplibregl.Map({
      container,
      style: styleUrl,
      center: [initial.lng, initial.lat],
      zoom: initial.zoom,
      bearing: 0,
      minZoom: 0,
      maxZoom: 22,
      // No on-map watermark — data credits live in the About dialog.
      attributionControl: false,
      // Pan + zoom only: no rotate, no pitch.
      dragRotate: false,
      pitchWithRotate: false,
      touchPitch: false,
    });
    map.touchZoomRotate.disableRotation();
    map.keyboard.disableRotation();
    // Overlay clean-ups ask isMapUsable() once this map is gone.
    trackMapRemoval(map);
    // Public integration point for community userscripts (e.g. the template
    // overlay tool): expose the MapLibre instance like the legacy frontend.
    (window as unknown as { map?: maplibregl.Map }).map = map;
    // The embedded template overlay follows the current instance across
    // navigation (audit BUG-55).
    window.dispatchEvent(new CustomEvent("openplace:map", { detail: map }));
    // The 15s pixel-tile refresh aborts in-flight tile requests by design,
    // and page navigations cancel them as "Failed to fetch" TypeErrors.
    // Swallow ONLY that transient network noise on each of MapLibre's three
    // error channels — real errors still reach the console, and genuine
    // outages surface through API toasts and the offline page.
    const isAbort = (error: unknown): boolean =>
      error instanceof Error &&
      (error.name === "AbortError" ||
        error.message === "AbortError" ||
        /failed to fetch|networkerror/i.test(error.message));
    map.on("error", (event) => {
      if (isAbort(event.error)) return;
      console.error(event.error);
    });
    const onUnhandledRejection = (event: PromiseRejectionEvent) => {
      if (isAbort(event.reason)) event.preventDefault();
    };
    const onWindowError = (event: ErrorEvent) => {
      if (isAbort(event.error)) event.preventDefault();
    };
    window.addEventListener("unhandledrejection", onUnhandledRejection);
    window.addEventListener("error", onWindowError);
    // Basemap styles occasionally reference sprite icons that aren't in the
    // sprite sheet (e.g. "circle-11") — supply a transparent pixel so
    // MapLibre stops warning; nothing visible is lost.
    map.setMissingStyleImageResolver((id) => {
      if (!map.hasImage(id)) {
        map.addImage(id, { width: 1, height: 1, data: new Uint8Array(4) });
      }
    });
    // GPU memory pressure (e.g. importing a huge template image) can lose the
    // WebGL context; the map cannot recover without a reload. The URL keeps
    // the position, so a reload is safe — but stays the user's call.
    map.on("webglcontextlost", () => {
      toast.error(translate("mapx.glLost"), {
        id: "webgl-context-lost",
        duration: Infinity,
        action: { label: translate("common.reload"), onClick: () => window.location.reload() },
      });
    });
    mapRef.current = map;
    // refreshTiles() is the MapLibre 6 API for the old "?v=<time>"
    // setTiles() bump (audit R-70); the refresher picks the tiles (P-6).
    const refresher = createPixelTileRefresher(map, PIXEL_TILES.sourceId);

    const controller: MapController = {
      setMode: (mode) => {
        modeRef.current = mode;
        applyMode(map, mode);
      },
      flyTo: (center: LngLat, zoom?: number) => {
        map.flyTo({
          center: [center.lng, center.lat],
          zoom: zoom ?? map.getZoom(),
          duration: prefersReducedMotion() ? 0 : 800,
          essential: true,
        });
      },
      // With tiles: only what a paint commit changed; without: everything,
      // at once (staff area clear). See tile-refresh.ts (audit P-6).
      refreshPixelTiles: (tiles) => (tiles ? refresher.refreshTouched(tiles) : refresher.refreshNow()),
    };

    map.on("load", () => {
      ensureCustomLayers(map);
      applyMode(map, modeRef.current);
      applyPixelDim(map);
      applyPixelResampling(map, PIXEL_TILES.layerId);
      _register(map, controller);
    });
    // After setStyle (theme switch) custom layers vanish — re-add.
    map.on("styledata", () => {
      ensureCustomLayers(map);
      applyMode(map, modeRef.current);
      applyPixelDim(map);
      applyPixelResampling(map, PIXEL_TILES.layerId);
    });
    // Crisp pixels on native tiles, blended overview tiles further out.
    map.on("zoom", () => applyPixelResampling(map, PIXEL_TILES.layerId));
    // Live art-opacity toggle (map chrome button).
    const unsubscribeDim = useMapUi.subscribe((state, prev) => {
      if (state.pixelsDimmed !== prev.pixelsDimmed) applyPixelDim(map);
    });

    // Deep-link write-back + location persistence (debounced).
    map.on("moveend", () => {
      if (writeTimerRef.current != null) window.clearTimeout(writeTimerRef.current);
      writeTimerRef.current = window.setTimeout(() => {
        const center = map.getCenter();
        const zoom = map.getZoom();
        const params = new URLSearchParams(window.location.search);
        params.set("lat", center.lat.toFixed(5));
        params.set("lng", center.lng.toFixed(5));
        params.set("zoom", zoom.toFixed(2));
        params.delete("bearing");
        selfWriteRef.current = params.toString();
        setSearchParams(params, { replace: true });
        try {
          window.localStorage.setItem(
            LOCATION_STORAGE_KEY,
            JSON.stringify({ lat: center.lat, lng: center.lng, zoom }),
          );
        } catch {
          /* ignore */
        }
      }, 350);
    });

    // Periodic pixel tile refresh (~15s like the legacy client). A hidden
    // tab does not refresh; it catches up once when it becomes visible
    // (audit P22). While the camera moves, the refresh waits for "idle"
    // (audit P-6, tile-refresh.ts).
    const refreshTimer = window.setInterval(() => {
      if (document.visibilityState === "hidden") return;
      refresher.refreshAll();
    }, PIXEL_TILES.refreshIntervalMs);
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") refresher.refreshAll();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      unsubscribeDim();
      window.clearInterval(refreshTimer);
      refresher.dispose();
      document.removeEventListener("visibilitychange", onVisibilityChange);
      if (writeTimerRef.current != null) window.clearTimeout(writeTimerRef.current);
      window.removeEventListener("unhandledrejection", onUnhandledRejection);
      window.removeEventListener("error", onWindowError);
      const shared = window as unknown as { map?: maplibregl.Map };
      if (shared.map === map) {
        delete shared.map;
        window.dispatchEvent(new CustomEvent("openplace:map", { detail: null }));
      }
      _unregister(map);
      map.remove();
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Theme or map style choice → base style switch. The custom layers come
  // back through the "styledata" handler above.
  useEffect(() => {
    const map = mapRef.current;
    const styleUrl = resolveMapStyle(styleChoice, resolvedTheme).url;
    if (!map || appliedStyleRef.current === styleUrl) return;
    appliedStyleRef.current = styleUrl;
    map.setStyle(styleUrl);
  }, [resolvedTheme, styleChoice]);

  // React to deep links pasted while the map is already open (rare but cheap).
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    // The map's own debounced write-back lands here too. Jumping on it
    // used to yank the camera mid-pan (the held drag died "as if
    // released", most visibly right after load) — only OUTSIDE
    // navigations may move the camera.
    if (searchParams.toString() === selfWriteRef.current) return;
    // Missing or empty params must NOT count as 0/0 — Number(null) === 0 is
    // finite, which used to teleport paramless loads to Null Island.
    const lat = numberParam(searchParams, "lat");
    const lng = numberParam(searchParams, "lng");
    if (lat == null || lng == null) return;
    const center = map.getCenter();
    const drift = Math.abs(center.lat - lat) + Math.abs(center.lng - lng);
    if (drift > 0.02) {
      const zoom = numberParam(searchParams, "zoom");
      map.jumpTo({ center: [lng, clampViewLat(lat)], zoom: zoom != null ? clampViewZoom(zoom) : map.getZoom() });
    }
  }, [searchParams]);

  return (
    <div
      ref={containerRef}
      style={{ position: "absolute", inset: 0, width: "100%", height: "100%" }}
      aria-label={translate("map.label")}
    />
  );
}
