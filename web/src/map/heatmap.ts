/**
 * Activity heatmap: the window choice, the on/off state and the conversion
 * of the server's cells to map features. The layer is HeatmapLayer, the
 * panel components/map/HeatmapPanel.
 */
import { create } from "zustand";
import type { ActivityHeatmap, HeatmapRange } from "@/api/types";
import { edgeLat, edgeLng } from "@/game/coords";

export const HEATMAP_RANGES: readonly HeatmapRange[] = ["1h", "24h", "7d"];
/** Staff also get the grief heat: reports, restore requests and rollbacks of the week. */
export const STAFF_HEATMAP_RANGES: readonly HeatmapRange[] = [...HEATMAP_RANGES, "grief"];

/** How often the layer asks again while it is on: the server keeps an answer this long. */
export const HEATMAP_REFRESH_MS: Record<HeatmapRange, number> = {
  "1h": 60_000,
  "24h": 5 * 60_000,
  "7d": 15 * 60_000,
  grief: 5 * 60_000,
};

export const HEATMAP_RANGE_STORAGE_KEY = "openplace:map:heatmap-range";
const DEFAULT_RANGE: HeatmapRange = "24h";

/** The window picked on an earlier visit (24 hours when none is usable). */
export function readStoredHeatmapRange(): HeatmapRange {
  try {
    const value = window.localStorage.getItem(HEATMAP_RANGE_STORAGE_KEY);
    return STAFF_HEATMAP_RANGES.find((range) => range === value) ?? DEFAULT_RANGE;
  } catch {
    return DEFAULT_RANGE;
  }
}

interface HeatmapState {
  /** The layer is shown. Off on every visit. */
  on: boolean;
  range: HeatmapRange;
  /** The last answer; it stays on screen while the next one loads. */
  data: ActivityHeatmap | null;
  status: "loading" | "ready" | "error";
  /** Raised by Retry: the layer asks again. */
  attempt: number;
  setOn: (on: boolean) => void;
  setRange: (range: HeatmapRange) => void;
  retry: () => void;
}

export const useHeatmap = create<HeatmapState>((set) => ({
  on: false,
  range: readStoredHeatmapRange(),
  data: null,
  status: "loading",
  attempt: 0,
  // Switching on starts from nothing: an answer from earlier may be hours old.
  setOn: (on) => set((s) => (s.on === on ? s : { on, data: null, status: "loading" })),
  setRange: (range) => {
    try {
      window.localStorage.setItem(HEATMAP_RANGE_STORAGE_KEY, range);
    } catch {
      // Private mode: the choice lasts until the page closes.
    }
    set((s) => (s.range === range ? s : { range, status: "loading" }));
  },
  retry: () => set((s) => ({ attempt: s.attempt + 1, status: "loading" })),
}));

/**
 * 0..1 on a log scale: a cell with a tenth of the strongest cell's pixels
 * still shows, which a linear scale would hide next to one busy spot.
 */
export function heatmapWeight(pixels: number, max: number): number {
  if (!(pixels > 0) || !(max > 0)) return 0;
  return Math.min(1, Math.log1p(pixels) / Math.log1p(max));
}

export interface HeatmapFeatures {
  /** Cell centres, for the glow from far away. */
  points: GeoJSON.FeatureCollection<GeoJSON.Point>;
  /** The exact footprint of each cell, for close up. */
  squares: GeoJSON.FeatureCollection<GeoJSON.Polygon>;
}

const NO_FEATURES: HeatmapFeatures = {
  points: { type: "FeatureCollection", features: [] },
  squares: { type: "FeatureCollection", features: [] },
};

/** The cells as map features, each with `weight` (0..1) and `pixels`. */
export function heatmapFeatures(data: ActivityHeatmap | null): HeatmapFeatures {
  if (!data || data.cells.length === 0) return NO_FEATURES;
  const size = data.cellSize;
  const points: GeoJSON.Feature<GeoJSON.Point>[] = [];
  const squares: GeoJSON.Feature<GeoJSON.Polygon>[] = [];
  for (const [cellX, cellY, pixels] of data.cells) {
    const properties = { weight: heatmapWeight(pixels, data.max), pixels };
    const west = edgeLng(cellX * size);
    const east = edgeLng((cellX + 1) * size);
    const north = edgeLat(cellY * size);
    const south = edgeLat((cellY + 1) * size);
    points.push({
      type: "Feature",
      properties,
      geometry: { type: "Point", coordinates: [edgeLng((cellX + 0.5) * size), edgeLat((cellY + 0.5) * size)] },
    });
    squares.push({
      type: "Feature",
      properties,
      geometry: {
        type: "Polygon",
        coordinates: [[[west, north], [east, north], [east, south], [west, south], [west, north]]],
      },
    });
  }
  return { points: { type: "FeatureCollection", features: points }, squares: { type: "FeatureCollection", features: squares } };
}

/** Low to high. One ramp from light yellow to dark red, so "more" is also darker: readable without telling red from green. */
export const HEATMAP_COLORS = ["#fde047", "#f97316", "#b91c1c"] as const;
