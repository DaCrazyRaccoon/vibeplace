/**
 * `/embed?lat&lng&zoom`: a live, read-only view of one place on the canvas
 * for other sites to put in an iframe. No sign-in, no game tools: the base
 * map and the pixels, refreshed every minute, and a link to the full map.
 * The server lets other sites frame this path only (app.ts).
 */
import { useEffect, useRef, useState } from "react";
import * as maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import "@/map/maplibre-worker";
import { registerPixelProtocol } from "@/map/pixel-protocol";
import { applyPixelResampling, trackMapRemoval } from "@/map/map-utils";
import { DEFAULT_VIEW, MAP_STYLE_DARK, MAP_STYLE_LIGHT, PIXEL_TILES, pixelResampling } from "@/map/constants";
import { mapPath } from "@/lib/social-links";
import { useT } from "@/i18n";

/** How often the pixels are read again. */
const REFRESH_MS = 60_000;

/** lat, lng and zoom from the address; the default view when they are missing. */
function viewOf(search: URLSearchParams): { lat: number; lng: number; zoom: number } {
  const read = (name: string) => {
    const raw = search.get(name);
    const value = raw == null || raw.trim() === "" ? NaN : Number(raw);
    return Number.isFinite(value) ? value : null;
  };
  const lat = read("lat");
  const lng = read("lng");
  if (lat == null || lng == null) return { lat: DEFAULT_VIEW.lat, lng: DEFAULT_VIEW.lng, zoom: DEFAULT_VIEW.zoom };
  return { lat: Math.min(85, Math.max(-85, lat)), lng, zoom: Math.min(22, Math.max(0, read("zoom") ?? 12)) };
}

function pixelTiles(round: number): string[] {
  return [`${PIXEL_TILES.protocolUrl}/{z}/{x}/{y}.png?r=${round}`];
}

function ensurePixels(map: maplibregl.Map, round: number) {
  if (!map.getSource(PIXEL_TILES.sourceId)) {
    map.addSource(PIXEL_TILES.sourceId, {
      type: "raster",
      tiles: pixelTiles(round),
      tileSize: PIXEL_TILES.tileSize,
      minzoom: PIXEL_TILES.minzoom,
      maxzoom: PIXEL_TILES.maxzoom,
    });
  }
  if (!map.getLayer(PIXEL_TILES.layerId)) {
    map.addLayer({
      id: PIXEL_TILES.layerId,
      type: "raster",
      source: PIXEL_TILES.sourceId,
      paint: { "raster-resampling": pixelResampling(map.getZoom()), "raster-fade-duration": 0 },
    });
  }
}

export default function EmbedPage() {
  const t = useT();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [view] = useState(() => viewOf(new URLSearchParams(window.location.search)));
  const dark = new URLSearchParams(window.location.search).get("theme") === "dark";

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    registerPixelProtocol();
    const map = new maplibregl.Map({
      container,
      style: dark ? MAP_STYLE_DARK : MAP_STYLE_LIGHT,
      center: [view.lng, view.lat],
      zoom: view.zoom,
      minZoom: 0,
      maxZoom: 22,
      attributionControl: { compact: true },
      dragRotate: false,
      pitchWithRotate: false,
      touchPitch: false,
      // Scrolling the host page must not zoom the map; ctrl or a pinch does.
      cooperativeGestures: true,
    });
    map.touchZoomRotate.disableRotation();
    map.keyboard.disableRotation();
    trackMapRemoval(map);
    map.on("error", (event) => {
      const error: unknown = event.error;
      if (error instanceof Error && /abort|failed to fetch|networkerror/i.test(`${error.name} ${error.message}`)) return;
      console.error(error);
    });
    map.setMissingStyleImageResolver((id) => {
      if (!map.hasImage(id)) map.addImage(id, { width: 1, height: 1, data: new Uint8Array(4) });
    });
    let round = 0;
    const ensure = () => {
      try {
        ensurePixels(map, round);
      } catch {
        // Style mid-load: the next "styledata" runs this again.
      }
    };
    map.on("load", ensure);
    map.on("styledata", ensure);
    map.on("zoom", () => applyPixelResampling(map, PIXEL_TILES.layerId));
    const timer = window.setInterval(() => {
      if (document.visibilityState !== "visible") return;
      round += 1;
      (map.getSource(PIXEL_TILES.sourceId) as maplibregl.RasterTileSource | undefined)?.setTiles(pixelTiles(round));
    }, REFRESH_MS);
    return () => {
      window.clearInterval(timer);
      map.remove();
    };
  }, [dark, view]);

  return (
    <div style={{ position: "fixed", inset: 0 }}>
      <div ref={containerRef} style={{ position: "absolute", inset: 0 }} aria-label={t("embed.label")} />
      <a
        href={mapPath(view.lat, view.lng, view.zoom)}
        target="_blank"
        rel="noreferrer"
        className="absolute bottom-2 left-2 z-10 rounded-md border border-border bg-surface px-2.5 py-1.5 text-xs font-medium text-text shadow-sm hover:bg-surface-sunken"
      >
        {t("embed.open", { brand: t("shell.brand") })}
      </a>
    </div>
  );
}
