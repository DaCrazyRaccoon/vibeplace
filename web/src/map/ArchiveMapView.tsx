/**
 * ArchiveMapView: the read-only map of one archived snapshot.
 *
 * Same base map and pixel protocol as MapView, without any of the game
 * layers: one raster source that shows the tiles of `snapshotId`
 * (archive.ts), from the whole world (z0, overview level 11) down to single
 * pixels. Changing `snapshotId` swaps the tiles in place; the camera stays.
 * The position is kept in the URL (?lat&lng&zoom) so a view can be shared.
 */
import { useEffect, useRef } from "react";
import * as maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
// Points MapLibre 6 at the worker asset Vite emits; must run before the first Map is constructed.
import "./maplibre-worker";
import { useSearchParams } from "react-router";
import { useTheme } from "@/lib/theme";
import { translate } from "@/i18n";
import { registerPixelProtocol } from "./pixel-protocol";
import { applyPixelResampling, trackMapRemoval } from "./map-utils";
import { DEFAULT_VIEW, MAP_STYLE_DARK, MAP_STYLE_LIGHT, PIXEL_TILES, pixelResampling } from "./constants";
import { ARCHIVE_TILES, archiveSourceTiles } from "./archive";

/** A finite number from a URL parameter, or null (Number(null) is 0: audit B-59). */
function numberParam(search: URLSearchParams, name: string): number | null {
  const raw = search.get(name);
  if (raw == null || raw.trim() === "") return null;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

// eslint-disable-next-line react-refresh/only-export-components -- exported for unit tests
export function parseArchiveView(search: URLSearchParams): { lng: number; lat: number; zoom: number } {
  const lat = numberParam(search, "lat");
  const lng = numberParam(search, "lng");
  if (lat == null || lng == null) return { lng: DEFAULT_VIEW.lng, lat: DEFAULT_VIEW.lat, zoom: DEFAULT_VIEW.zoom };
  const zoom = numberParam(search, "zoom");
  return {
    lat: Math.min(85, Math.max(-85, lat)),
    lng,
    zoom: zoom != null ? Math.min(22, Math.max(0, zoom)) : DEFAULT_VIEW.zoom,
  };
}

/** Add the snapshot's source and layer. Idempotent: runs again after every setStyle. */
function ensureArchiveLayer(map: maplibregl.Map, snapshotId: string) {
  if (!map.getSource(ARCHIVE_TILES.sourceId)) {
    map.addSource(ARCHIVE_TILES.sourceId, {
      type: "raster",
      tiles: [archiveSourceTiles(snapshotId)],
      tileSize: PIXEL_TILES.tileSize,
      minzoom: ARCHIVE_TILES.minzoom,
      maxzoom: PIXEL_TILES.maxzoom,
    });
  }
  if (!map.getLayer(ARCHIVE_TILES.layerId)) {
    map.addLayer({
      id: ARCHIVE_TILES.layerId,
      type: "raster",
      source: ARCHIVE_TILES.sourceId,
      paint: { "raster-resampling": pixelResampling(map.getZoom()), "raster-fade-duration": 0 },
    });
  }
}

export default function ArchiveMapView({ snapshotId }: { snapshotId: string }) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const snapshotRef = useRef(snapshotId);
  const appliedThemeRef = useRef<"light" | "dark" | null>(null);
  const { resolvedTheme } = useTheme();
  const [, setSearchParams] = useSearchParams();
  // The map's handlers are made once, but react-router makes a new
  // setSearchParams for every URL, and its "previous" is the URL of the
  // render that made it. The handler below used the one from the first
  // render: every write-back of the position started from the first URL and
  // so dropped a ?date the slider had set since. The page then showed the
  // newest snapshot again, after any move, zoom or resize of the map.
  const setSearchParamsRef = useRef(setSearchParams);
  useEffect(() => {
    setSearchParamsRef.current = setSearchParams;
  }, [setSearchParams]);

  // Create the map exactly once.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    registerPixelProtocol();

    const initial = parseArchiveView(new URLSearchParams(window.location.search));
    const dark = document.documentElement.dataset.theme === "dark";
    appliedThemeRef.current = dark ? "dark" : "light";

    const map = new maplibregl.Map({
      container,
      style: dark ? MAP_STYLE_DARK : MAP_STYLE_LIGHT,
      center: [initial.lng, initial.lat],
      zoom: initial.zoom,
      bearing: 0,
      minZoom: 0,
      maxZoom: 22,
      attributionControl: false,
      // Pan + zoom only, like the live map.
      dragRotate: false,
      pitchWithRotate: false,
      touchPitch: false,
    });
    map.touchZoomRotate.disableRotation();
    map.keyboard.disableRotation();
    trackMapRemoval(map);
    // A tile request cancelled by a pan or a snapshot change is not an error.
    map.on("error", (event) => {
      const error: unknown = event.error;
      if (error instanceof Error && (error.name === "AbortError" || /abort|failed to fetch|networkerror/i.test(error.message))) return;
      console.error(error);
    });
    map.setMissingStyleImageResolver((id) => {
      if (!map.hasImage(id)) map.addImage(id, { width: 1, height: 1, data: new Uint8Array(4) });
    });
    mapRef.current = map;

    const ensure = () => {
      try {
        ensureArchiveLayer(map, snapshotRef.current);
      } catch {
        // Style mid-load: the next "styledata" runs this again.
      }
    };
    map.on("load", ensure);
    map.on("styledata", ensure);
    // Same filter rule as the live map (applyPixelResampling).
    map.on("zoom", () => applyPixelResampling(map, ARCHIVE_TILES.layerId));

    // Position write-back (debounced), next to the page's own ?date.
    let writeTimer: number | null = null;
    map.on("moveend", () => {
      if (writeTimer != null) window.clearTimeout(writeTimer);
      writeTimer = window.setTimeout(() => {
        const center = map.getCenter();
        const zoom = map.getZoom();
        setSearchParamsRef.current(
          (previous) => {
            const params = new URLSearchParams(previous);
            params.set("lat", center.lat.toFixed(5));
            params.set("lng", center.lng.toFixed(5));
            params.set("zoom", zoom.toFixed(2));
            return params;
          },
          { replace: true },
        );
      }, 350);
    });

    return () => {
      if (writeTimer != null) window.clearTimeout(writeTimer);
      map.remove();
      mapRef.current = null;
    };
  }, []);

  // Another snapshot: same source, other tiles.
  useEffect(() => {
    snapshotRef.current = snapshotId;
    const map = mapRef.current;
    if (!map) return;
    const source = map.getSource(ARCHIVE_TILES.sourceId) as maplibregl.RasterTileSource | undefined;
    source?.setTiles([archiveSourceTiles(snapshotId)]);
  }, [snapshotId]);

  // Theme: base style switch.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || appliedThemeRef.current === resolvedTheme) return;
    appliedThemeRef.current = resolvedTheme;
    map.setStyle(resolvedTheme === "dark" ? MAP_STYLE_DARK : MAP_STYLE_LIGHT);
  }, [resolvedTheme]);

  return (
    <div
      ref={containerRef}
      style={{ position: "absolute", inset: 0, width: "100%", height: "100%" }}
      aria-label={translate("archive.mapLabel")}
    />
  );
}
