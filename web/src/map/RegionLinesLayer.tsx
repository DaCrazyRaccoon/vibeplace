/**
 * RegionLinesLayer — the "region borders" overlay next to the satellite mode.
 *
 * Regions are nearest-city cells: the server assigns a pixel's region to the
 * closest Region site by PLAIN lat/lng Euclidean distance, so region borders
 * are exactly the Voronoi diagram of the sites in flat lat/lng space.
 *
 * The sites (more than 200,000 on a full install) are fetched once and put in
 * a one-degree grid. Borders are then built for the part of the world on
 * screen only (d3-delaunay over the sites in and around the view), and built
 * again when the view leaves that part. The whole world at once took several
 * seconds on the main thread before the first line showed.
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
import { useMapLook } from "./map-style";
import { toast } from "sonner";
import { EMPTY, bordersFor, boxHolds, growBox, indexSites, type Box, type DelaunayModule, type SiteIndex } from "./region-borders";
import { useT } from "@/i18n";

const SOURCE_ID = "openplace-region-borders";
const CASING_LAYER_ID = "openplace-region-borders-casing";
const LAYER_ID = "openplace-region-borders-line";
/** Borders appear from this zoom; fully opaque one zoom level later. */
const MIN_ZOOM = 5.5;

/**
 * One violet identity, tuned per basemap: dark violet reads clearly on the
 * pale liberty style, light violet on the navy fiord style (amber clashed
 * with both). Satellite imagery has every colour: white on a dark casing.
 */
const LINE_COLOR: Record<"light" | "dark" | "satellite", string> = {
  light: "#6d28d9",
  dark: "#b7a5f7",
  satellite: "#ffffff",
};

// The sites never change: fetched and indexed once per session, with the
// library that draws them.
let loaded: { index: SiteIndex; d3: DelaunayModule } | null = null;
let loading: Promise<{ index: SiteIndex; d3: DelaunayModule }> | null = null;

function loadSites() {
  // d3-delaunay loads with the first enable, in parallel with the points
  // (audit P-52g): players who never turn the borders on never download it.
  loading ??= Promise.all([api.getRegionPoints(), import("d3-delaunay")])
    .then(([{ points }, d3]) => {
      loaded = { index: indexSites(points), d3 };
      return loaded;
    })
    .catch((error: unknown) => {
      loading = null; // allow a retry on the next toggle
      throw error;
    });
  return loading;
}


/** Idempotent source + line-layer setup (re-run after theme style swaps). */
function ensureLayer(map: maplibregl.Map, data: GeoJSON.FeatureCollection, look: keyof typeof LINE_COLOR): void {
  if (!map.getSource(SOURCE_ID)) {
    map.addSource(SOURCE_ID, { type: "geojson", data });
  }
  if (!map.getLayer(CASING_LAYER_ID)) {
    map.addLayer({
      id: CASING_LAYER_ID,
      type: "line",
      source: SOURCE_ID,
      minzoom: MIN_ZOOM,
      layout: { visibility: "none" },
      paint: {
        "line-color": "#000000",
        "line-opacity": ["interpolate", ["linear"], ["zoom"], MIN_ZOOM, 0, MIN_ZOOM + 1, 0.55],
        "line-width": ["interpolate", ["linear"], ["zoom"], MIN_ZOOM, 2, 9, 3.2, 13, 4.6],
      },
    } as maplibregl.LayerSpecification);
  }
  if (!map.getLayer(LAYER_ID)) {
    map.addLayer({
      id: LAYER_ID,
      type: "line",
      source: SOURCE_ID,
      minzoom: MIN_ZOOM,
      layout: { visibility: "none" },
      paint: {
        "line-color": LINE_COLOR[look],
        "line-opacity": ["interpolate", ["linear"], ["zoom"], MIN_ZOOM, 0, MIN_ZOOM + 1, 0.75],
        "line-width": ["interpolate", ["linear"], ["zoom"], MIN_ZOOM, 0.6, 9, 1.2, 13, 2.2],
      },
    } as maplibregl.LayerSpecification);
  } else {
    map.setPaintProperty(LAYER_ID, "line-color", LINE_COLOR[look]);
  }
}

function viewBox(map: maplibregl.Map): Box {
  const bounds = map.getBounds();
  return [Math.max(-180, bounds.getWest()), Math.max(-90, bounds.getSouth()), Math.min(180, bounds.getEast()), Math.min(90, bounds.getNorth())];
}

export function RegionLinesLayer() {
  const { map, mode } = useMap();
  const enabled = useMapUi((s) => s.regionLines);
  // Whether the base style is light or dark: the map style choice may differ from the UI theme.
  const resolvedTheme = useMapLook(useTheme().resolvedTheme);
  const t = useT();

  useEffect(() => {
    if (!map) return;
    let alive = true;
    /** The borders on the map and the box they are exact in. */
    let drawn: { box: Box; data: GeoJSON.FeatureCollection } | null = null;
    const look = mode === "satellite" ? "satellite" : resolvedTheme === "dark" ? "dark" : "light";

    const apply = () => {
      if (!alive || !isMapUsable(map)) return;
      try {
        // Off and never switched on: nothing to add.
        if (!enabled && !map.getSource(SOURCE_ID)) return;
        ensureLayer(map, drawn?.data ?? EMPTY, look);
        map.setLayoutProperty(LAYER_ID, "visibility", enabled ? "visible" : "none");
        map.setLayoutProperty(CASING_LAYER_ID, "visibility", enabled && look === "satellite" ? "visible" : "none");
      } catch {
        // Style mid-(re)load — the styledata listener re-applies when ready.
      }
    };

    /** Build the borders around the view when it left the part already built. */
    const build = () => {
      if (!alive || !enabled || !loaded || !isMapUsable(map) || map.getZoom() < MIN_ZOOM) return;
      const view = viewBox(map);
      if (drawn && boxHolds(drawn.box, view)) return;
      const box = growBox(view, 0.35, 0.25);
      drawn = { box, data: bordersFor(loaded.index, box, loaded.d3) };
      try {
        const source = map.getSource(SOURCE_ID) as maplibregl.GeoJSONSource | undefined;
        if (source) source.setData(drawn.data);
        else apply();
      } catch {
        // The next "styledata" adds the source with these borders.
      }
    };

    // Applies now and after every theme swap, which replaces the style and
    // drops custom layers (audit S-20).
    const unwatchStyle = watchStyleLayers(map, apply);
    if (enabled) {
      useMapUi.getState().setRegionLinesBusy(!loaded);
      // Nothing is drawn this far out: say so once instead of looking broken.
      if (map.getZoom() < MIN_ZOOM) toast.info(t("map.regions.zoomIn"), { id: "region-lines" });
      void loadSites()
        .then(() => {
          if (!alive) return;
          useMapUi.getState().setRegionLinesBusy(false);
          build();
        })
        .catch(() => {
          if (!alive) return;
          useMapUi.getState().setRegionLinesBusy(false);
          useMapUi.getState().setRegionLines(false);
          toast.error(t("map.regions.failed"), { id: "region-lines" });
        });
      map.on("moveend", build);
    }
    return () => {
      alive = false;
      unwatchStyle();
      map.off("moveend", build);
    };
  }, [map, enabled, resolvedTheme, mode, t]);

  return null;
}
