/**
 * TemplateRenderer: a template is drawn even while the map is busy, and a
 * style that refuses a layer is tried again.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/templates/analysis", () => ({
  templateGrid: vi.fn(async (t: { image: string; w: number; h: number }) => ({ image: t.image, w: t.w, h: t.h, indices: new Int16Array(t.w * t.h) })),
  targetOf: vi.fn((_t: unknown, grid: { indices: Int16Array }) => grid.indices),
  drawnOf: vi.fn((_t: unknown, target: Int16Array) => target),
  correctMaskFor: vi.fn(() => null),
  indexIn: vi.fn((t: Template, gx: number, gy: number) => (gy - t.gy) * t.w + (gx - t.gx)),
  dropRuntime: vi.fn(),
  measureTemplate: vi.fn(async () => {}),
  resetAnalysisForTests: vi.fn(),
}));
vi.mock("@/templates/raster", () => ({
  gridCanvas: vi.fn((_indices: Int16Array, w: number, h: number) => Object.assign(document.createElement("canvas"), { width: w, height: h })),
}));

import { globalPixelToLngLat } from "@/game/coords";
import { normalizeTemplate, type Template } from "@/templates/model";
import { TemplateRenderer } from "@/templates/TemplateLayer";

const PNG = "data:image/png;base64,iVBORw0KGgo=";
const template = (id: string, gx: number, gy: number): Template =>
  normalizeTemplate({ id, name: id, image: PNG, naturalW: 20, naturalH: 10, w: 20, h: 10, gx, gy })!;

function fakeMap() {
  const sources = new Map<string, unknown>();
  let layers: string[] = [];
  const handlers = new Map<string, Set<() => void>>();
  const center = globalPixelToLngLat(500_010, 500_005);
  const map = {
    styleLoaded: false,
    refuse: 0,
    sources,
    layers: () => layers,
    getZoom: () => 12,
    getCenter: () => center,
    getCanvas: () => ({ clientWidth: 800, clientHeight: 600 }),
    isStyleLoaded: () => map.styleLoaded,
    getLayer: (id: string) => (layers.includes(id) ? { id } : undefined),
    getLayersOrder: () => layers,
    getSource: (id: string) => sources.get(id),
    addSource: (id: string) => {
      if (map.refuse > 0) {
        map.refuse--;
        throw new Error("Style is not done loading");
      }
      sources.set(id, { setCoordinates: vi.fn(), play: vi.fn(), pause: vi.fn() });
    },
    removeSource: (id: string) => void sources.delete(id),
    addLayer: (layer: { id: string }) => void layers.push(layer.id),
    removeLayer: (id: string) => void (layers = layers.filter((entry) => entry !== id)),
    moveLayer: vi.fn(),
    setPaintProperty: vi.fn(),
    triggerRepaint: vi.fn(),
    on: (event: string, handler: () => void) => {
      if (!handlers.has(event)) handlers.set(event, new Set());
      handlers.get(event)!.add(handler);
    },
    off: (event: string, handler: () => void) => void handlers.get(event)?.delete(handler),
    fire: (event: string) => [...(handlers.get(event) ?? [])].forEach((handler) => handler()),
  };
  return map;
}

const settle = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

describe("TemplateRenderer", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    // jsdom has no 2D canvas: the pieces only need one that takes the calls.
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage: vi.fn(), imageSmoothingEnabled: false } as never);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("draws a template while the map is still busy loading", async () => {
    const map = fakeMap();
    const renderer = new TemplateRenderer(map as never);
    // A second template far away, first in the list.
    renderer.sync([template("far", 100_000, 100_000), template("near", 500_000, 500_000)], null, true, null);
    await settle();
    expect(map.styleLoaded).toBe(false);
    expect(map.layers()).toEqual(["op-template-lyr-near-500-500"]);
  });

  it("tries again when the style refuses the layer, without waiting for the map to settle", async () => {
    const map = fakeMap();
    map.refuse = 1;
    const list = [template("near", 500_000, 500_000)];
    const renderer = new TemplateRenderer(map as never, () => renderer.sync(list, null, true, null));
    renderer.sync(list, null, true, null);
    await settle();
    expect(map.layers()).toEqual([]);
    await vi.advanceTimersByTimeAsync(400);
    await settle();
    expect(map.layers()).toEqual(["op-template-lyr-near-500-500"]);
  });

  it("draws with the chosen outline mode and redraws when it changes", async () => {
    const { gridCanvas } = await import("@/templates/raster");
    const map = fakeMap();
    const renderer = new TemplateRenderer(map as never);
    const list = [template("near", 500_000, 500_000)];
    renderer.sync(list, null, true, null, "outer");
    await settle();
    expect(vi.mocked(gridCanvas).mock.lastCall?.[4]).toBe("outer");
    const calls = vi.mocked(gridCanvas).mock.calls.length;
    renderer.sync(list, null, true, null, "all");
    await settle();
    expect(vi.mocked(gridCanvas).mock.calls.length).toBe(calls + 1);
    expect(vi.mocked(gridCanvas).mock.lastCall?.[4]).toBe("all");
  });

  it("highlights further out than a template is drawn, and redraws when a pixel is placed", async () => {
    const map = fakeMap();
    map.getZoom = () => 6;
    const renderer = new TemplateRenderer(map as never);
    const list = [template("near", 500_000, 500_000)];
    renderer.sync(list, null, true, null);
    await settle();
    expect(map.layers()).toEqual([]);
    // The real grid is kept per template: the same one every time.
    const { templateGrid } = await import("@/templates/analysis");
    const grid = await templateGrid(list[0]!);
    vi.mocked(templateGrid).mockResolvedValueOnce(grid).mockResolvedValueOnce(grid).mockResolvedValueOnce(grid);
    const put = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      putImageData: put,
      createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
    } as never);
    const highlight = (queue: { globalX: number; globalY: number; colorIndex: number }[]) => renderer.sync(list, null, true, null, "off", false, { color: 0, queue });
    highlight([]);
    await settle();
    expect(map.layers()).toEqual(["op-template-lyr-near-500-500"]);
    highlight([]);
    await settle();
    expect(put).toHaveBeenCalledTimes(1);
    highlight([{ globalX: 500_003, globalY: 500_002, colorIndex: 0 }]);
    await settle();
    expect(put).toHaveBeenCalledTimes(2);
  });

  it("removes a template that left the list", async () => {
    const map = fakeMap();
    const renderer = new TemplateRenderer(map as never);
    renderer.sync([template("near", 500_000, 500_000)], null, true, null);
    await settle();
    renderer.sync([], null, true, null);
    expect(map.layers()).toEqual([]);
    expect(map.sources.size).toBe(0);
  });
});
