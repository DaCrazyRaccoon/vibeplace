/**
 * PixelSelectionLayer — pixel inspection on the map.
 *
 * A map click (at/above minZoom, default native z11) → PixelSelection with
 * tile + in-tile pixel + integer global pixel + pixel-center lngLat, passed
 * to `onSelect`. The inspected pixel (ui store `selection` while the pixel
 * panel is open, outside paint mode) is drawn as a highlighted pixel square
 * (GeoJSON). Painting input lives in PaintInputLayer.
 */
import { useEffect, useRef } from "react";
import type * as maplibregl from "maplibre-gl";
import { useMap } from "./MapProvider";
import { removeStyleLayers, useStyleLayers } from "./style-layers";
import {
  NATIVE_ZOOM,
  TILE_SIZE,
  lngLatToTilePixel,
  pixelRectPolygon,
  tilePixelToLngLat,
} from "@/game/coords";
import { useMapUi } from "@/components/map/map-ui-store";

export interface PixelSelection {
  tileX: number;
  tileY: number;
  /** pixel within tile, 0..999 */
  x: number;
  y: number;
  /** integer global pixel indices */
  globalX: number;
  globalY: number;
  /** geographic CENTER of the selected pixel */
  lngLat: { lng: number; lat: number };
}

const SOURCE_ID = "openplace-pixel-selection";
const FILL_LAYER_ID = "openplace-pixel-selection-fill";
const LINE_LAYER_ID = "openplace-pixel-selection-line";

const EMPTY: GeoJSON.FeatureCollection = { type: "FeatureCollection", features: [] };

/** The highlight for a pixel (edges unwrapped: the last column's east edge is +180°, not -180°). */
function highlightData(globalX: number | null, globalY: number | null): GeoJSON.Feature | GeoJSON.FeatureCollection {
  if (globalX === null || globalY === null) return EMPTY;
  return {
    type: "Feature",
    properties: {},
    geometry: pixelRectPolygon(globalX, globalY, globalX + 1, globalY + 1),
  };
}

export interface PixelSelectionLayerProps {
  enabled?: boolean;
  /** clicks below this zoom are ignored (default: native z11) */
  minZoom?: number;
  onSelect?: (selection: PixelSelection | null) => void;
}

export function PixelSelectionLayer({ enabled = true, minZoom = NATIVE_ZOOM, onSelect }: PixelSelectionLayerProps) {
  const { map } = useMap();
  const onSelectRef = useRef(onSelect);
  useEffect(() => {
    onSelectRef.current = onSelect;
  }, [onSelect]);

  // The highlight follows the inspected pixel in the ui store, so it clears
  // when the panel closes, on selectPixel(null) and in paint mode (audit B-44).
  const highlight = useMapUi((s) => (s.pixelInfoOpen && !s.paintMode ? s.selection : null));
  const highlightX = highlight?.globalX ?? null;
  const highlightY = highlight?.globalY ?? null;
  const highlightKey = `${highlightX},${highlightY}`;
  /** Key of what the source holds; null until the source exists. */
  const shownKeyRef = useRef<string | null>(null);

  // Highlight source/layers, re-added after a style swap (audit B-44, S-20).
  useStyleLayers(map, (m) => {
    if (!m.getSource(SOURCE_ID)) {
      m.addSource(SOURCE_ID, { type: "geojson", data: highlightData(highlightX, highlightY) });
      shownKeyRef.current = highlightKey;
    }
    if (!m.getLayer(FILL_LAYER_ID)) {
      m.addLayer({
        id: FILL_LAYER_ID,
        type: "fill",
        source: SOURCE_ID,
        paint: { "fill-color": "#4169E1", "fill-opacity": 0.25 },
      });
    }
    if (!m.getLayer(LINE_LAYER_ID)) {
      m.addLayer({
        id: LINE_LAYER_ID,
        type: "line",
        source: SOURCE_ID,
        // line-offset draws the ring INSIDE the pixel footprint (positive =
        // inward for our clockwise rings). Centered lines half-overlap the
        // neighbouring pixels, and MapLibre's line rasterization carries a
        // sub-pixel up-left bias — together they read as the outline sitting
        // bottom-right of the pixel. Inset, both artifacts stay on the pixel.
        paint: { "line-color": "#4169E1", "line-width": 2, "line-offset": 1 },
      });
    }
  });

  useEffect(() => {
    if (!map) return;
    return () => {
      shownKeyRef.current = null;
      removeStyleLayers(map, [FILL_LAYER_ID, LINE_LAYER_ID], [SOURCE_ID]);
    };
  }, [map]);

  // Push a changed highlight into the source.
  useEffect(() => {
    if (!map || shownKeyRef.current === null || shownKeyRef.current === highlightKey) return;
    const source = map.getSource(SOURCE_ID) as maplibregl.GeoJSONSource | undefined;
    if (!source) return;
    source.setData(highlightData(highlightX, highlightY));
    shownKeyRef.current = highlightKey;
  }, [map, highlightKey, highlightX, highlightY]);

  // Click → global pixel coordinate (the core contract).
  useEffect(() => {
    if (!map || !enabled) return;

    const onClick = (event: maplibregl.MapMouseEvent) => {
      if (map.getZoom() < minZoom) {
        onSelectRef.current?.(null);
        return;
      }
      const { tileX, tileY, x, y } = lngLatToTilePixel(event.lngLat.lng, event.lngLat.lat);
      const globalX = tileX * TILE_SIZE + x;
      const globalY = tileY * TILE_SIZE + y;
      const selection: PixelSelection = {
        tileX,
        tileY,
        x,
        y,
        globalX,
        globalY,
        lngLat: tilePixelToLngLat(tileX, tileY, x, y),
      };
      // The highlight follows once the selection lands in the ui store.
      onSelectRef.current?.(selection);
    };

    map.on("click", onClick);
    return () => {
      map.off("click", onClick);
    };
  }, [map, enabled, minZoom]);

  return null;
}
