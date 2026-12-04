/**
 * RegionLinesLayer — the "region borders" overlay next to the satellite mode.
 *
 * Regions are nearest-city cells: the server assigns a pixel's region to the
 * closest Region site by PLAIN lat/lng Euclidean distance, so region borders
 * are exactly the Voronoi diagram of the sites in flat lat/lng space. The
 * ~70k sites are fetched once, triangulated once (d3-delaunay), and the
 * whole world's borders are emitted ONCE as a single MultiLineString via the
 * Voronoi edge walk (each shared edge once). MapLibre's geojson worker tiles
 * it; after that the map serves viewport tiles natively — no per-move
 * recompute, and no repeated setData (which this MapLibre build applies
 * unreliably while the style churns).
 *
 * Zoom threshold: the layer has minzoom MIN_ZOOM and fades in over one zoom
 * level, so the world view never turns into spaghetti. The toggle is a
 * layout-visibility flip — instant and always honoured.
 */
import { useEffect } from "react";
import type * as maplibregl from "maplibre-gl";
import { api } from "@/api";
import { useMap } from "./MapProvider";
import { isMapUsable } from "./map-utils";
import { watchStyleLayers } from "./style-layers";
import { useMapUi } from "@/components/map/map-ui-store";
import { useTheme } from "@/lib/theme";

const SOURCE_ID = "openplace-region-borders";
const LAYER_ID = "openplace-region-borders-line";
/** Borders appear from this zoom; fully opaque one zoom level later. */
const MIN_ZOOM = 5.5;

/**
 * One violet identity, tuned per basemap: dark violet reads clearly on the
 * pale liberty style, light violet on the navy fiord style (amber clashed
 * with both).
 */
const LINE_COLOR: Record<"light" | "dark", string> = {
  light: "#6d28d9",
  dark: "#b7a5f7",
};

// The world's border geometry is immutable — built once per session.
let borders: GeoJSON.FeatureCollection | null = null;
let bordersPromise: Promise<GeoJSON.FeatureCollection> | null = null;

/** Collect the Voronoi edge walk into one MultiLineString (each edge once). */
function collectEdges(voronoi: { render(context: unknown): void }): GeoJSON.FeatureCollection {
  const segments: [number, number][][] = [];
  let current: [number, number][] | null = null;
  voronoi.render({
    moveTo(x: number, y: number) {
      current = [[x, y]];
      segments.push(current);
    },
    lineTo(x: number, y: number) {
      current?.push([x, y]);
    },
    closePath() {
      /* not used for edges */
    },
  });
  return {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        properties: {},
        geometry: { type: "MultiLineString", coordinates: segments },
      },
    ],
  };
}

function loadBorders(): Promise<GeoJSON.FeatureCollection> {
  // d3-delaunay loads with the first enable, in parallel with the points
  // (audit P-52g): players who never turn the borders on never download it.
  bordersPromise ??= Promise.all([api.getRegionPoints(), import("d3-delaunay")])
    .then(([{ points }, { Delaunay }]) => {
      // x = lng, y = lat; the metric is symmetric so the partition matches
      // the server's sq(dLat) + sq(dLng) exactly.
      const delaunay = Delaunay.from(
        points,
        (p) => p[1],
        (p) => p[0],
      );
      borders = collectEdges(delaunay.voronoi([-180, -90, 180, 90]));
      return borders;
    })
    .catch((error: unknown) => {
      bordersPromise = null; // allow a retry on the next toggle
      throw error;
    });
  return bordersPromise;
}

/** Idempotent source + line-layer setup (re-run after theme style swaps). */
function ensureLayer(map: maplibregl.Map, data: GeoJSON.FeatureCollection, color: string): void {
  if (!map.getSource(SOURCE_ID)) {
    map.addSource(SOURCE_ID, { type: "geojson", data });
  }
  if (!map.getLayer(LAYER_ID)) {
    map.addLayer({
      id: LAYER_ID,
      type: "line",
      source: SOURCE_ID,
      minzoom: MIN_ZOOM,
      layout: { visibility: "none" },
      paint: {
        "line-color": color,
        "line-opacity": [
          "interpolate",
          ["linear"],
          ["zoom"],
          MIN_ZOOM,
          0,
          MIN_ZOOM + 1,
          0.75,
        ],
        "line-width": ["interpolate", ["linear"], ["zoom"], MIN_ZOOM, 0.6, 9, 1.2, 13, 2.2],
      },
    });
  } else {
    map.setPaintProperty(LAYER_ID, "line-color", color);
  }
}

export function RegionLinesLayer() {
  const { map } = useMap();
  const enabled = useMapUi((s) => s.regionLines);
  const { resolvedTheme } = useTheme();

  useEffect(() => {
    if (!map) return;
    let alive = true;

    const apply = () => {
      if (!alive || !isMapUsable(map) || !borders) return;
      try {
        ensureLayer(map, borders, LINE_COLOR[resolvedTheme === "dark" ? "dark" : "light"]);
        map.setLayoutProperty(LAYER_ID, "visibility", enabled ? "visible" : "none");
      } catch {
        // Style mid-(re)load — the styledata listener re-applies when ready.
      }
    };

    // Applies now and after every theme swap, which replaces the style and
    // drops custom layers (audit S-20). apply() waits for the borders.
    const unwatchStyle = watchStyleLayers(map, apply);
    // Don't fetch 1.4 MB until the first enable.
    if (!borders && enabled) {
      void loadBorders()
        .then(() => apply())
        .catch(() => {});
    }
    return () => {
      alive = false;
      unwatchStyle();
    };
  }, [map, enabled, resolvedTheme]);

  return null;
}
