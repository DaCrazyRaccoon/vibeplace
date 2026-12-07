/**
 * src/map/HeatmapLayer.tsx: the layers exist only while the heatmap is on,
 * sit right above the canvas tiles, come back after a style swap, and the
 * data is fetched at switch-on, at a window change and on a timer that
 * rests while the tab is hidden.
 */
import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/api", async () => {
  const types = await vi.importActual<typeof import("@/api/types")>("@/api/types");
  return { ...types, API_MODE: "real", api: { getActivityHeatmap: vi.fn() } };
});
vi.mock("@/map/MapProvider", async () => (await import("../components/helpers/map-mock")).mapModule());

import { api } from "@/api";
import type { ActivityHeatmap, HeatmapWindow } from "@/api/types";
import {
  HEATMAP_GLOW_LAYER,
  HEATMAP_POINT_SOURCE,
  HEATMAP_SQUARE_LAYER,
  HEATMAP_SQUARE_SOURCE,
  HeatmapLayer,
} from "@/map/HeatmapLayer";
import { HEATMAP_REFRESH_MS, useHeatmap } from "@/map/heatmap";
import { PIXEL_TILES } from "@/map/constants";
import { installLocalStorage } from "../components/helpers/dom";
import { createFakeMap, resetMapContext, type FakeMap } from "../components/helpers/map-mock";

const getHeatmap = vi.mocked(api.getActivityHeatmap);

const answer = (window: HeatmapWindow, cells: [number, number, number][]): ActivityHeatmap => ({
  window,
  generatedAt: "2026-03-10T12:30:00.000Z",
  cellSize: 100,
  max: cells[0]?.[2] ?? 0,
  total: cells.reduce((sum, cell) => sum + cell[2], 0),
  cells,
});

/** The fake map plus the layer order MapLibre keeps (addLayer with `before`). */
type OrderedMap = FakeMap & { order: string[]; getLayersOrder: () => string[] };

function createOrderedMap(): OrderedMap {
  const fake = createFakeMap({ zoom: 8 }) as OrderedMap;
  fake.order = [];
  fake.getLayersOrder = () => fake.order.filter((id) => fake.layers.has(id));
  const add = fake.addLayer.getMockImplementation()!;
  fake.addLayer.mockImplementation(((spec: { id: string }, before?: string) => {
    add(spec);
    const at = before ? fake.order.indexOf(before) : -1;
    if (at === -1) fake.order.push(spec.id);
    else fake.order.splice(at, 0, spec.id);
  }) as never);
  const remove = fake.removeLayer.getMockImplementation()!;
  fake.removeLayer.mockImplementation((id) => {
    remove(id);
    fake.order = fake.order.filter((other) => other !== id);
  });
  return fake;
}

/** What the page has before the heatmap: basemap, canvas tiles, a template, the paint preview. */
function addPageLayers(map: OrderedMap) {
  for (const id of ["water", PIXEL_TILES.layerId, "op-template-lyr-1", "openplace-paint-queue-fill"]) map.addLayer({ id });
}

let map: OrderedMap;
let visibility: DocumentVisibilityState;

const settle = () => act(async () => {});
const sourceData = (id: string) => map.sources.get(id)!.data as GeoJSON.FeatureCollection;
const lastUpload = (id: string) => map.sources.get(id)!.setData.mock.calls.at(-1)![0] as GeoJSON.FeatureCollection;
const switchOn = () => act(() => useHeatmap.getState().setOn(true));
function setVisibility(state: DocumentVisibilityState) {
  visibility = state;
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
  installLocalStorage();
  window.localStorage.clear();
  useHeatmap.setState({ ...useHeatmap.getInitialState(), range: "24h" }, true);
  map = createOrderedMap();
  addPageLayers(map);
  resetMapContext(map);
  getHeatmap.mockReset();
  getHeatmap.mockImplementation(async (window) => answer(window, [[10, 10, 50], [11, 10, 5]]));
  visibility = "visible";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("HeatmapLayer layers", () => {
  it("adds nothing and asks for nothing while off", async () => {
    render(<HeatmapLayer />);
    await settle();
    expect(getHeatmap).not.toHaveBeenCalled();
    expect(map.layers.has(HEATMAP_GLOW_LAYER)).toBe(false);
    expect(map.sources.size).toBe(0);
  });

  it("switched on: a glow and a square layer right above the canvas tiles, below templates and the paint preview", async () => {
    render(<HeatmapLayer />);
    switchOn();
    await settle();
    expect(map.getLayersOrder()).toEqual([
      "water",
      PIXEL_TILES.layerId,
      HEATMAP_GLOW_LAYER,
      HEATMAP_SQUARE_LAYER,
      "op-template-lyr-1",
      "openplace-paint-queue-fill",
    ]);
    const specs = map.addLayer.mock.calls.map(([spec]) => spec as { id: string; type?: string; source?: string });
    expect(specs.find((spec) => spec.id === HEATMAP_GLOW_LAYER)).toMatchObject({ type: "heatmap", source: HEATMAP_POINT_SOURCE });
    expect(specs.find((spec) => spec.id === HEATMAP_SQUARE_LAYER)).toMatchObject({ type: "fill", source: HEATMAP_SQUARE_SOURCE });
    expect(lastUpload(HEATMAP_POINT_SOURCE).features).toHaveLength(2);
    expect(lastUpload(HEATMAP_SQUARE_SOURCE).features).toHaveLength(2);
  });

  it("listens to no pointer event of the map", async () => {
    render(<HeatmapLayer />);
    switchOn();
    await settle();
    expect(map.on.mock.calls.map(([event]) => event).filter((event) => event !== "styledata")).toEqual([]);
  });

  it("switched off: layers, sources and the style listener are gone", async () => {
    render(<HeatmapLayer />);
    switchOn();
    await settle();
    const calls = getHeatmap.mock.calls.length;
    act(() => useHeatmap.getState().setOn(false));
    expect(map.getLayersOrder()).toEqual(["water", PIXEL_TILES.layerId, "op-template-lyr-1", "openplace-paint-queue-fill"]);
    expect(map.sources.size).toBe(0);
    expect(map.listeners("styledata")).toEqual([]);
    // A style event after that adds nothing back, and the timer is stopped.
    act(() => map.emit("styledata"));
    act(() => vi.advanceTimersByTime(HEATMAP_REFRESH_MS["24h"] * 2));
    await settle();
    expect(map.layers.has(HEATMAP_GLOW_LAYER)).toBe(false);
    expect(getHeatmap).toHaveBeenCalledTimes(calls);
  });

  it("comes back after a style swap with the current cells, once the canvas layer is there", async () => {
    render(<HeatmapLayer />);
    switchOn();
    await settle();
    act(() => {
      map.order = [];
      map.resetStyle();
    });
    // The style has no canvas layer yet: wait for it.
    expect(map.layers.has(HEATMAP_GLOW_LAYER)).toBe(false);
    act(() => {
      map.addLayer({ id: PIXEL_TILES.layerId });
      map.emit("styledata");
    });
    expect(map.getLayersOrder()).toEqual([PIXEL_TILES.layerId, HEATMAP_GLOW_LAYER, HEATMAP_SQUARE_LAYER]);
    expect(sourceData(HEATMAP_SQUARE_SOURCE).features).toHaveLength(2);
    expect(sourceData(HEATMAP_POINT_SOURCE).features).toHaveLength(2);
    // Layers added later (templates, paint preview) land above it.
    act(() => map.addLayer({ id: "openplace-paint-queue-fill" }));
    expect(map.getLayersOrder().at(-1)).toBe("openplace-paint-queue-fill");
  });

  it("does nothing after the map is removed", async () => {
    const view = render(<HeatmapLayer />);
    switchOn();
    await settle();
    map.remove();
    map.removeLayer.mockClear();
    view.unmount();
    expect(map.removeLayer).not.toHaveBeenCalled();
  });
});

describe("HeatmapLayer data", () => {
  it("asks at switch-on and again when the window changes, keeping the old cells meanwhile", async () => {
    render(<HeatmapLayer />);
    switchOn();
    await settle();
    expect(getHeatmap.mock.calls).toEqual([["24h"]]);
    expect(useHeatmap.getState()).toMatchObject({ status: "ready", data: { window: "24h" } });

    let finish!: (value: ActivityHeatmap) => void;
    getHeatmap.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
    act(() => useHeatmap.getState().setRange("7d"));
    expect(getHeatmap.mock.calls.at(-1)).toEqual(["7d"]);
    expect(useHeatmap.getState()).toMatchObject({ status: "loading", data: { window: "24h" } });
    expect(lastUpload(HEATMAP_SQUARE_SOURCE).features).toHaveLength(2);

    await act(async () => finish(answer("7d", [[1, 1, 9], [2, 2, 8], [3, 3, 7]])));
    expect(useHeatmap.getState()).toMatchObject({ status: "ready", data: { window: "7d" } });
    expect(lastUpload(HEATMAP_SQUARE_SOURCE).features).toHaveLength(3);
  });

  it("an answer that arrives after the window changed is dropped", async () => {
    let finishOld!: (value: ActivityHeatmap) => void;
    getHeatmap.mockImplementationOnce(() => new Promise((resolve) => (finishOld = resolve)));
    render(<HeatmapLayer />);
    switchOn();
    act(() => useHeatmap.getState().setRange("1h"));
    await settle();
    expect(useHeatmap.getState().data?.window).toBe("1h");
    await act(async () => finishOld(answer("24h", [[9, 9, 9]])));
    expect(useHeatmap.getState().data?.window).toBe("1h");
  });

  it("refreshes at the cache time of the window", async () => {
    render(<HeatmapLayer />);
    act(() => useHeatmap.getState().setRange("1h"));
    switchOn();
    await settle();
    expect(getHeatmap).toHaveBeenCalledTimes(1);
    act(() => vi.advanceTimersByTime(HEATMAP_REFRESH_MS["1h"] - 1));
    expect(getHeatmap).toHaveBeenCalledTimes(1);
    act(() => vi.advanceTimersByTime(1));
    await settle();
    expect(getHeatmap).toHaveBeenCalledTimes(2);
    // The status never left "ready": the panel does not flicker on a refresh.
    expect(useHeatmap.getState().status).toBe("ready");
  });

  it("rests while the tab is hidden and catches up when it shows again", async () => {
    render(<HeatmapLayer />);
    switchOn();
    await settle();
    setVisibility("hidden");
    act(() => vi.advanceTimersByTime(HEATMAP_REFRESH_MS["24h"] * 3));
    await settle();
    expect(getHeatmap).toHaveBeenCalledTimes(1);
    setVisibility("visible");
    await settle();
    expect(getHeatmap).toHaveBeenCalledTimes(2);
    // Shown again right after a fresh answer: nothing to catch up.
    setVisibility("hidden");
    setVisibility("visible");
    await settle();
    expect(getHeatmap).toHaveBeenCalledTimes(2);
  });

  it("a failed refresh keeps the cells and reports the error; Retry asks again", async () => {
    render(<HeatmapLayer />);
    switchOn();
    await settle();
    getHeatmap.mockRejectedValueOnce(new Error("down"));
    act(() => vi.advanceTimersByTime(HEATMAP_REFRESH_MS["24h"]));
    await settle();
    expect(useHeatmap.getState()).toMatchObject({ status: "error", data: { window: "24h" } });
    expect(map.layers.has(HEATMAP_SQUARE_LAYER)).toBe(true);
    act(() => useHeatmap.getState().retry());
    await settle();
    expect(getHeatmap).toHaveBeenCalledTimes(3);
    expect(useHeatmap.getState().status).toBe("ready");
  });
});
