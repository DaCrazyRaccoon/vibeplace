/**
 * src/map/heatmap.ts: the cells of GET /heatmap as map features, the log
 * weight, and the store (off on every visit, the window is remembered).
 */
import { beforeEach, describe, expect, it } from "vitest";
import type { ActivityHeatmap } from "@/api/types";
import { edgeLat, edgeLng, WORLD_PIXELS } from "@/game/coords";
import {
  HEATMAP_RANGE_STORAGE_KEY,
  heatmapFeatures,
  heatmapWeight,
  readStoredHeatmapRange,
  useHeatmap,
} from "@/map/heatmap";
import { installLocalStorage } from "../components/helpers/dom";

const answer = (cells: [number, number, number][], patch: Partial<ActivityHeatmap> = {}): ActivityHeatmap => ({
  window: "24h",
  generatedAt: "2026-03-10T12:30:00.000Z",
  cellSize: 100,
  max: cells[0]?.[2] ?? 0,
  total: cells.reduce((sum, cell) => sum + cell[2], 0),
  cells,
  ...patch,
});

describe("heatmapWeight", () => {
  it("is 1 for the strongest cell and 0 for nothing", () => {
    expect(heatmapWeight(500, 500)).toBe(1);
    expect(heatmapWeight(0, 500)).toBe(0);
    expect(heatmapWeight(5, 0)).toBe(0);
    expect(heatmapWeight(900, 500)).toBe(1);
  });

  it("is a log scale: a tenth of the pixels is far more than a tenth of the weight", () => {
    expect(heatmapWeight(100, 1000)).toBeCloseTo(Math.log(101) / Math.log(1001), 10);
    expect(heatmapWeight(100, 1000)).toBeGreaterThan(0.6);
    expect(heatmapWeight(1, 1000)).toBeGreaterThan(0.05);
    expect(heatmapWeight(10, 1000)).toBeLessThan(heatmapWeight(100, 1000));
  });
});

describe("heatmapFeatures", () => {
  it("gives nothing for no answer and for no cells", () => {
    expect(heatmapFeatures(null).points.features).toEqual([]);
    expect(heatmapFeatures(answer([])).squares.features).toEqual([]);
  });

  it("draws each cell as its exact square and its centre point", () => {
    // Cell (10240, 10240) starts at the centre of the world: lng 0, lat 0.
    const { points, squares } = heatmapFeatures(answer([[10240, 10240, 80], [0, 0, 8]]));
    expect(points.features).toHaveLength(2);
    expect(squares.features).toHaveLength(2);

    const ring = squares.features[0]!.geometry.coordinates[0]!;
    const east = edgeLng(1_024_100);
    const south = edgeLat(1_024_100);
    expect(ring).toHaveLength(5);
    expect(ring[0]![0]).toBeCloseTo(0, 10);
    expect(ring[0]![1]).toBeCloseTo(0, 10);
    expect(ring[1]).toEqual([east, ring[0]![1]]);
    expect(ring[2]).toEqual([east, south]);
    expect(ring[3]).toEqual([ring[0]![0], south]);
    expect(ring[4]).toEqual(ring[0]);
    expect(east).toBeCloseTo((100 / WORLD_PIXELS) * 360, 10);
    expect(south).toBeLessThan(0);

    const centre = points.features[0]!.geometry.coordinates;
    expect(centre[0]).toBeCloseTo(east / 2, 10);
    expect(centre[1]).toBeCloseTo(edgeLat(1_024_050), 10);

    // The first cell of the world: its corner is the north-west corner of the map.
    const first = squares.features[1]!.geometry.coordinates[0]!;
    expect(first[0]![0]).toBe(-180);
    expect(first[0]![1]).toBeCloseTo(85.05112878, 6);
  });

  it("keeps the last cell of the world on the east edge, not wrapped", () => {
    const { squares } = heatmapFeatures(answer([[20479, 20479, 1]]));
    const ring = squares.features[0]!.geometry.coordinates[0]!;
    expect(ring[1]![0]).toBe(180);
    expect(ring[2]![1]).toBeCloseTo(-85.05112878, 6);
  });

  it("gives point and square the same weight and pixels", () => {
    const { points, squares } = heatmapFeatures(answer([[5, 5, 1000], [6, 5, 100], [7, 5, 1]]));
    expect(points.features.map((f) => f.properties)).toEqual(squares.features.map((f) => f.properties));
    expect(points.features.map((f) => f.properties!.pixels)).toEqual([1000, 100, 1]);
    const weights = points.features.map((f) => f.properties!.weight as number);
    expect(weights[0]).toBe(1);
    expect(weights[1]).toBeCloseTo(heatmapWeight(100, 1000), 10);
    expect(weights[2]).toBeGreaterThan(0);
  });

  it("uses the cell size of the answer", () => {
    const { squares } = heatmapFeatures(answer([[1, 0, 3]], { cellSize: 1000 }));
    expect(squares.features[0]!.geometry.coordinates[0]![0]![0]).toBe(edgeLng(1000));
  });
});

describe("heatmap store", () => {
  beforeEach(() => {
    installLocalStorage();
    window.localStorage.clear();
    useHeatmap.setState(useHeatmap.getInitialState(), true);
  });

  it("starts off, on the 24 hour window", () => {
    expect(useHeatmap.getInitialState().on).toBe(false);
    expect(readStoredHeatmapRange()).toBe("24h");
  });

  it("remembers the window and not the switch", () => {
    useHeatmap.getState().setOn(true);
    useHeatmap.getState().setRange("7d");
    expect(window.localStorage.getItem(HEATMAP_RANGE_STORAGE_KEY)).toBe("7d");
    expect(readStoredHeatmapRange()).toBe("7d");
    expect(JSON.stringify({ ...window.localStorage })).not.toContain("true");
  });

  it("ignores a stored value that is not a window", () => {
    window.localStorage.setItem(HEATMAP_RANGE_STORAGE_KEY, "30d");
    expect(readStoredHeatmapRange()).toBe("24h");
  });

  it("drops the cells when switched off and keeps them over a window change", () => {
    const s = useHeatmap.getState();
    s.setOn(true);
    useHeatmap.setState({ data: answer([[1, 1, 1]]), status: "ready" });
    s.setRange("1h");
    expect(useHeatmap.getState()).toMatchObject({ range: "1h", status: "loading" });
    expect(useHeatmap.getState().data).not.toBeNull();
    s.setOn(false);
    expect(useHeatmap.getState()).toMatchObject({ on: false, data: null });
  });

  it("Retry asks again", () => {
    useHeatmap.setState({ on: true, status: "error" });
    useHeatmap.getState().retry();
    expect(useHeatmap.getState()).toMatchObject({ attempt: 1, status: "loading" });
  });
});
