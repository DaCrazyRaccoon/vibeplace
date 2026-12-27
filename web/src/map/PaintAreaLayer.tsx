/**
 * PaintAreaLayer: on a server whose owner opened only some tiles for painting
 * (lib/site-config.ts), the rest of the world is dimmed and the open area has
 * a border. A press outside says so, with the way there. Nothing on a server
 * without a limit.
 */
import { useEffect } from "react";
import type * as maplibregl from "maplibre-gl";
import { toast } from "sonner";
import type { PaintArea } from "@/api/types";
import { edgeLat, edgeLng, TILE_COUNT, TILE_SIZE } from "@/game/coords";
import { useSiteConfig } from "@/lib/site-config";
import { useTheme } from "@/lib/theme";
import { useT } from "@/i18n";
import { useMap } from "./MapProvider";
import { isMapUsable } from "./map-utils";
import { useMapLook } from "./map-style";
import { watchStyleLayers } from "./style-layers";

const SOURCE_ID = "openplace-paint-area";
const FILL_ID = "openplace-paint-area-closed";
const LINE_ID = "openplace-paint-area-border";

const lng = (tile: number) => edgeLng(tile * TILE_SIZE);
const lat = (tile: number) => edgeLat(tile * TILE_SIZE);

/** The closed part of the world as rectangles, and the border of the open part. */
export function paintAreaShapes(area: PaintArea): GeoJSON.FeatureCollection {
  const features: GeoJSON.Feature[] = [];
  const closed = (x0: number, y0: number, x1: number, y1: number) => {
    if (x0 >= x1 || y0 >= y1) return;
    const [w, e, n, s] = [lng(x0), lng(x1), lat(y0), lat(y1)];
    features.push({ type: "Feature", properties: { kind: "closed" }, geometry: { type: "Polygon", coordinates: [[[w, n], [e, n], [e, s], [w, s], [w, n]]] } });
  };
  const border = (coordinates: [number, number][]) =>
    features.push({ type: "Feature", properties: { kind: "border" }, geometry: { type: "LineString", coordinates } });
  const [top, bottom] = [area.y0, area.y1 + 1];
  const [left, right] = [area.x0, area.x1 + 1];
  const [n, s] = [lat(top), lat(bottom)];
  closed(0, 0, TILE_COUNT, top);
  closed(0, bottom, TILE_COUNT, TILE_COUNT);
  if (left < right) {
    closed(0, top, left, bottom);
    closed(right, top, TILE_COUNT, bottom);
    border([[lng(left), n], [lng(right), n], [lng(right), s], [lng(left), s], [lng(left), n]]);
  } else {
    // Round the edge of the world: two open-ended halves that meet there.
    closed(right, top, left, bottom);
    border([[lng(TILE_COUNT), n], [lng(left), n], [lng(left), s], [lng(TILE_COUNT), s]]);
    border([[lng(0), n], [lng(right), n], [lng(right), s], [lng(0), s]]);
  }
  return { type: "FeatureCollection", features };
}

export function PaintAreaLayer() {
  const { map, mode } = useMap();
  const area = useSiteConfig((s) => s.config.paintArea);
  const resolvedTheme = useMapLook(useTheme().resolvedTheme);
  const t = useT();

  useEffect(() => {
    if (!map || !area) return;
    let alive = true;
    let drawn = false;
    const light = mode !== "satellite" && resolvedTheme !== "dark";
    const apply = () => {
      if (!alive || !isMapUsable(map)) return;
      try {
        const source = map.getSource(SOURCE_ID) as maplibregl.GeoJSONSource | undefined;
        if (!source) map.addSource(SOURCE_ID, { type: "geojson", data: paintAreaShapes(area) });
        else if (!drawn) source.setData(paintAreaShapes(area));
        drawn = true;
        if (!map.getLayer(FILL_ID)) {
          map.addLayer({
            id: FILL_ID,
            type: "fill",
            source: SOURCE_ID,
            filter: ["==", ["get", "kind"], "closed"],
            paint: { "fill-color": "#0b1120", "fill-opacity": light ? 0.3 : 0.55, "fill-antialias": false },
          } as maplibregl.LayerSpecification);
          map.addLayer({
            id: LINE_ID,
            type: "line",
            source: SOURCE_ID,
            filter: ["==", ["get", "kind"], "border"],
            paint: { "line-color": light ? "#0f172a" : "#ffffff", "line-width": 2 },
          } as maplibregl.LayerSpecification);
        } else {
          map.setPaintProperty(FILL_ID, "fill-opacity", light ? 0.3 : 0.55);
          map.setPaintProperty(LINE_ID, "line-color", light ? "#0f172a" : "#ffffff");
        }
      } catch {
        // Style mid-(re)load: the styledata listener applies it again.
      }
    };
    const unwatch = watchStyleLayers(map, apply);
    const unsubscribe = useSiteConfig.subscribe((state, before) => {
      if (state.outside === before.outside) return;
      toast.info(t("paintArea.outside"), {
        id: "paint-area",
        action: {
          label: t("paintArea.go"),
          onClick: () =>
            map.fitBounds(
              [
                [lng(area.x0), lat(area.y1 + 1)],
                // Round the edge: the right side is one world further.
                [lng(area.x1 + 1) + (area.x0 > area.x1 ? 360 : 0), lat(area.y0)],
              ],
              { padding: 48 },
            ),
        },
      });
    });
    return () => {
      alive = false;
      unwatch();
      unsubscribe();
    };
  }, [map, area, resolvedTheme, mode, t]);

  return null;
}
