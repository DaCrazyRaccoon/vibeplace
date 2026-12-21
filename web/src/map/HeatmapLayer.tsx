/**
 * HeatmapLayer: where painting happened lately, drawn between the canvas
 * tiles and everything the player works with (templates, paint preview).
 *
 * Far away the cells are a glow (MapLibre heatmap of the cell centres); from
 * zoom 8 the exact 100 px cells take over as squares. Display only: nothing
 * here listens to the pointer, so painting and inspecting work through it.
 *
 * The data is fetched while the layer is on: at switch-on, at a window
 * change and then at the server's cache time, not while the tab is hidden.
 */
import { useEffect, useMemo, useRef } from "react";
import type * as maplibregl from "maplibre-gl";
import { api } from "@/api";
import { useMap } from "./MapProvider";
import { PIXEL_TILES } from "./constants";
import { HEATMAP_COLORS, HEATMAP_REFRESH_MS, heatmapFeatures, useHeatmap } from "./heatmap";
import { removeStyleLayers, watchStyleLayers } from "./style-layers";

export const HEATMAP_POINT_SOURCE = "openplace-heatmap-points";
export const HEATMAP_SQUARE_SOURCE = "openplace-heatmap-squares";
export const HEATMAP_GLOW_LAYER = "openplace-heatmap-glow";
export const HEATMAP_SQUARE_LAYER = "openplace-heatmap-squares-fill";
const LAYER_IDS = [HEATMAP_GLOW_LAYER, HEATMAP_SQUARE_LAYER];
const SOURCE_IDS = [HEATMAP_POINT_SOURCE, HEATMAP_SQUARE_SOURCE];

/** The squares fade in over this zoom range while the glow fades out (a cell is 6 px wide at zoom 8). */
const HANDOVER: [number, number] = [7.5, 9];
const [LOW, MID, HIGH] = HEATMAP_COLORS;

const GLOW_PAINT = {
  "heatmap-weight": ["get", "weight"],
  "heatmap-radius": ["interpolate", ["linear"], ["zoom"], 0, 5, 5, 10, 9, 18],
  "heatmap-intensity": ["interpolate", ["linear"], ["zoom"], 0, 0.7, 9, 1.6],
  "heatmap-color": [
    "interpolate", ["linear"], ["heatmap-density"],
    0, "rgba(253,224,71,0)",
    0.15, "rgba(253,224,71,0.55)",
    0.5, "rgba(249,115,22,0.75)",
    1, "rgba(185,28,28,0.9)",
  ],
  "heatmap-opacity": ["interpolate", ["linear"], ["zoom"], HANDOVER[0], 1, HANDOVER[1], 0],
};

const SQUARE_PAINT = {
  "fill-color": ["interpolate", ["linear"], ["get", "weight"], 0, LOW, 0.5, MID, 1, HIGH],
  // Stronger cells are also more solid. Past zoom 12 the art underneath matters more.
  "fill-opacity": [
    "interpolate", ["linear"], ["zoom"],
    HANDOVER[0], 0,
    HANDOVER[1], ["+", 0.3, ["*", 0.35, ["get", "weight"]]],
    12, ["+", 0.3, ["*", 0.35, ["get", "weight"]]],
    14, ["+", 0.18, ["*", 0.2, ["get", "weight"]]],
  ],
  "fill-outline-color": "rgba(127,29,29,0.55)",
};

/**
 * The layer the heatmap goes under: the one right above the canvas tiles.
 * `null` while the canvas layer is missing (a style swap in progress).
 */
function layerAbovePixels(map: maplibregl.Map): string | undefined | null {
  if (!map.getLayer(PIXEL_TILES.layerId)) return null;
  const order = map.getLayersOrder().filter((id) => !LAYER_IDS.includes(id));
  return order[order.indexOf(PIXEL_TILES.layerId) + 1];
}

export function HeatmapLayer() {
  const { map } = useMap();
  const on = useHeatmap((s) => s.on);
  const range = useHeatmap((s) => s.range);
  const attempt = useHeatmap((s) => s.attempt);
  const data = useHeatmap((s) => s.data);
  const features = useMemo(() => heatmapFeatures(data), [data]);
  // Read by the style handler: a re-added source starts with the current cells.
  const featuresRef = useRef(features);
  useEffect(() => {
    featuresRef.current = features;
  }, [features]);

  useEffect(() => {
    if (!on) return;
    let stale = false;
    let busy = false;
    let loadedAt = 0;
    const load = () => {
      if (busy) return;
      busy = true;
      (range === "grief" ? api.getGriefHeatmap() : api.getActivityHeatmap(range))
        .then((answer) => {
          if (stale) return;
          loadedAt = Date.now();
          useHeatmap.setState({ data: answer, status: "ready" });
        })
        .catch(() => {
          // The cells already on screen stay.
          if (!stale) useHeatmap.setState({ status: "error" });
        })
        .finally(() => {
          busy = false;
        });
    };
    load();
    const every = HEATMAP_REFRESH_MS[range];
    const timer = window.setInterval(() => {
      if (document.visibilityState !== "hidden") load();
    }, every);
    // Back on the tab after a missed refresh: catch up at once.
    const onVisibility = () => {
      if (document.visibilityState !== "hidden" && Date.now() - loadedAt >= every) load();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      stale = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [on, range, attempt]);

  // Sources and layers exist only while the layer is on; a theme switch
  // drops them with the style and the watcher adds them again (audit S-20).
  useEffect(() => {
    if (!map || !on) return;
    const ensure = () => {
      const before = layerAbovePixels(map);
      // No canvas layer yet: MapView adds it and the next "styledata" comes here again.
      if (before === null) return;
      if (!map.getSource(HEATMAP_POINT_SOURCE)) {
        map.addSource(HEATMAP_POINT_SOURCE, { type: "geojson", data: featuresRef.current.points });
      }
      if (!map.getSource(HEATMAP_SQUARE_SOURCE)) {
        map.addSource(HEATMAP_SQUARE_SOURCE, { type: "geojson", data: featuresRef.current.squares });
      }
      if (!map.getLayer(HEATMAP_GLOW_LAYER)) {
        map.addLayer(
          { id: HEATMAP_GLOW_LAYER, type: "heatmap", source: HEATMAP_POINT_SOURCE, maxzoom: HANDOVER[1], paint: GLOW_PAINT } as maplibregl.LayerSpecification,
          before,
        );
      }
      if (!map.getLayer(HEATMAP_SQUARE_LAYER)) {
        map.addLayer(
          { id: HEATMAP_SQUARE_LAYER, type: "fill", source: HEATMAP_SQUARE_SOURCE, minzoom: HANDOVER[0], paint: SQUARE_PAINT } as maplibregl.LayerSpecification,
          before,
        );
      }
    };
    const unwatch = watchStyleLayers(map, ensure);
    return () => {
      unwatch();
      removeStyleLayers(map, LAYER_IDS, SOURCE_IDS);
    };
  }, [map, on]);

  // New cells go into the sources that exist; a source added later starts with them.
  useEffect(() => {
    if (!map || !on) return;
    try {
      (map.getSource(HEATMAP_POINT_SOURCE) as maplibregl.GeoJSONSource | undefined)?.setData(features.points);
      (map.getSource(HEATMAP_SQUARE_SOURCE) as maplibregl.GeoJSONSource | undefined)?.setData(features.squares);
    } catch {
      // Style mid-(re)load: the sources come back with the current cells.
    }
  }, [map, on, features]);

  return null;
}
