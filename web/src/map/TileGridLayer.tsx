/**
 * TileGridLayer: the edges of the 1000 x 1000 pixel tiles (2048 x 2048 of
 * them) as thin lines. Only the tiles on screen are drawn, again after each
 * move, and nothing below MIN_ZOOM, where the lines would be a few pixels
 * apart.
 */
import { useEffect } from "react";
import type * as maplibregl from "maplibre-gl";
import { toast } from "sonner";
import { edgeLat, edgeLng, lngLatToGlobalPixel, TILE_COUNT, TILE_SIZE } from "@/game/coords";
import { useMapUi } from "@/components/map/map-ui-store";
import { useTheme } from "@/lib/theme";
import { useT } from "@/i18n";
import { useMap } from "./MapProvider";
import { isMapUsable } from "./map-utils";
import { useMapLook } from "./map-style";
import { watchStyleLayers } from "./style-layers";

const SOURCE_ID = "openplace-tile-grid";
const LAYER_ID = "openplace-tile-grid-line";
/** Lines from this zoom; at 6 a tile is 16 screen pixels wide. */
export const TILE_GRID_MIN_ZOOM = 6;
/** At most this many lines per direction, whatever the screen. */
const MAX_LINES = 400;

const LINE_COLOR: Record<"light" | "dark" | "satellite", string> = {
  light: "#0f172a",
  dark: "#e2e8f0",
  satellite: "#ffffff",
};

/** The tile edges inside the view, as one line per edge. */
export function tileGridLines(west: number, south: number, east: number, north: number): GeoJSON.FeatureCollection {
  const topLeft = lngLatToGlobalPixel(Math.max(-180, west), Math.min(85.05, north));
  const bottomRight = lngLatToGlobalPixel(Math.min(179.99999, east), Math.max(-85.05, south));
  const firstX = Math.max(0, Math.floor(topLeft.globalX / TILE_SIZE));
  const lastX = Math.min(TILE_COUNT, Math.ceil(bottomRight.globalX / TILE_SIZE));
  const firstY = Math.max(0, Math.floor(topLeft.globalY / TILE_SIZE));
  const lastY = Math.min(TILE_COUNT, Math.ceil(bottomRight.globalY / TILE_SIZE));
  if (lastX - firstX > MAX_LINES || lastY - firstY > MAX_LINES) return { type: "FeatureCollection", features: [] };
  const top = edgeLat(firstY * TILE_SIZE);
  const bottom = edgeLat(lastY * TILE_SIZE);
  const left = edgeLng(firstX * TILE_SIZE);
  const right = edgeLng(lastX * TILE_SIZE);
  const features: GeoJSON.Feature[] = [];
  for (let x = firstX; x <= lastX; x++) {
    const lng = edgeLng(x * TILE_SIZE);
    features.push({ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: [[lng, top], [lng, bottom]] } });
  }
  for (let y = firstY; y <= lastY; y++) {
    const lat = edgeLat(y * TILE_SIZE);
    features.push({ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: [[left, lat], [right, lat]] } });
  }
  return { type: "FeatureCollection", features };
}

export function TileGridLayer() {
  const { map, mode } = useMap();
  const enabled = useMapUi((s) => s.tileGrid);
  const resolvedTheme = useMapLook(useTheme().resolvedTheme);
  const t = useT();

  useEffect(() => {
    if (!map) return;
    let alive = true;
    const look = mode === "satellite" ? "satellite" : resolvedTheme === "dark" ? "dark" : "light";
    const data = (): GeoJSON.FeatureCollection => {
      const bounds = map.getBounds();
      return tileGridLines(bounds.getWest(), bounds.getSouth(), bounds.getEast(), bounds.getNorth());
    };
    const apply = () => {
      if (!alive || !isMapUsable(map)) return;
      try {
        if (!enabled && !map.getSource(SOURCE_ID)) return;
        if (!map.getSource(SOURCE_ID)) map.addSource(SOURCE_ID, { type: "geojson", data: data() });
        if (!map.getLayer(LAYER_ID)) {
          map.addLayer({
            id: LAYER_ID,
            type: "line",
            source: SOURCE_ID,
            minzoom: TILE_GRID_MIN_ZOOM,
            layout: { visibility: "none" },
            paint: {
              "line-color": LINE_COLOR[look],
              "line-opacity": ["interpolate", ["linear"], ["zoom"], TILE_GRID_MIN_ZOOM, 0, TILE_GRID_MIN_ZOOM + 1, 0.45],
              "line-width": ["interpolate", ["linear"], ["zoom"], TILE_GRID_MIN_ZOOM, 0.5, 11, 1, 15, 1.5],
            },
          } as maplibregl.LayerSpecification);
        } else {
          map.setPaintProperty(LAYER_ID, "line-color", LINE_COLOR[look]);
        }
        map.setLayoutProperty(LAYER_ID, "visibility", enabled ? "visible" : "none");
      } catch {
        // Style mid-(re)load: the styledata listener applies it again.
      }
    };
    const redraw = () => {
      if (!alive || !enabled || !isMapUsable(map) || map.getZoom() < TILE_GRID_MIN_ZOOM) return;
      try {
        (map.getSource(SOURCE_ID) as maplibregl.GeoJSONSource | undefined)?.setData(data());
      } catch {
        // The next styledata adds the source with fresh lines.
      }
    };
    const unwatch = watchStyleLayers(map, apply);
    if (enabled) {
      if (map.getZoom() < TILE_GRID_MIN_ZOOM) toast.info(t("map.tiles.zoomIn"), { id: "tile-grid" });
      redraw();
      map.on("moveend", redraw);
    }
    return () => {
      alive = false;
      unwatch();
      map.off("moveend", redraw);
    };
  }, [map, enabled, resolvedTheme, mode, t]);

  return null;
}
