/**
 * src/map/PaintLayer.tsx preview on a fake map: one custom layer
 * (paint-preview-layer.ts) that survives a style swap, stays on top (order
 * read with getLayersOrder(), audit R-70) and is asked for a frame when the
 * queue changes. The layer reads the queue itself when it draws, so there is
 * no source to upload to and nothing that can lag behind the pixels.
 */
import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/api", async () => {
  const types = await vi.importActual<typeof import("@/api/types")>("@/api/types");
  return { ...types, API_MODE: "real", api: { paint: vi.fn(), getMe: vi.fn() } };
});
vi.mock("@/map/MapProvider", async () => (await import("../components/helpers/map-mock")).mapModule());

import { PaintLayer } from "@/map/PaintLayer";
import { PaintPreviewLayer } from "@/map/paint-preview-layer";
import { usePaintQueue } from "@/map/paint-queue";
import { createFakeMap, resetMapContext, type FakeMap } from "../components/helpers/map-mock";
import { resetPaintStores } from "./helpers";

/** TemplateLayer keeps templates under this id. */
const LAYER_ID = "openplace-paint-queue-canvas-fill";

type PreviewMap = FakeMap & {
  getLayersOrder: ReturnType<typeof vi.fn>;
  moveLayer: ReturnType<typeof vi.fn>;
  triggerRepaint: ReturnType<typeof vi.fn>;
};

function createPreviewMap(above: string[] = []): PreviewMap {
  const fake = createFakeMap({ zoom: 14 });
  const order: string[] = ["basemap", "openplace-pixel-tiles"];
  const addLayer = fake.addLayer.getMockImplementation()!;
  fake.addLayer.mockImplementation((spec) => {
    addLayer(spec);
    order.push(spec.id, ...above);
  });
  return Object.assign(fake, {
    getLayersOrder: vi.fn(() => order.filter((id) => fake.layers.has(id) || id !== LAYER_ID)),
    moveLayer: vi.fn(),
    triggerRepaint: vi.fn(),
  });
}

let map: PreviewMap;
const added = () => map.addLayer.mock.calls.map(([spec]) => spec as unknown);

beforeEach(() => {
  resetPaintStores();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("PaintLayer preview on the map", () => {
  it("adds one custom layer and no source, and adds the same layer again after a style swap", () => {
    map = createPreviewMap();
    resetMapContext(map);
    render(<PaintLayer />);
    expect([...map.layers.keys()]).toEqual([LAYER_ID]);
    expect(map.sources.size).toBe(0);
    const layer = added()[0];
    expect(layer).toBeInstanceOf(PaintPreviewLayer);
    // Already on top: no moveLayer (audit P1), read via getLayersOrder (R-70).
    expect(map.getLayersOrder).toHaveBeenCalled();
    expect(map.moveLayer).not.toHaveBeenCalled();
    act(() => map.resetStyle());
    expect([...map.layers.keys()]).toEqual([LAYER_ID]);
    // The same object: it still holds the queue's chunks.
    expect(added()).toEqual([layer, layer]);
  });

  it("moves itself back on top when another layer is above it", () => {
    map = createPreviewMap(["someone-else"]);
    resetMapContext(map);
    render(<PaintLayer />);
    expect(map.moveLayer).toHaveBeenCalledWith(LAYER_ID);
  });

  it("the layer draws the store's queue as it is at draw time", () => {
    map = createPreviewMap();
    resetMapContext(map);
    render(<PaintLayer />);
    const layer = added()[0] as PaintPreviewLayer;
    act(() => {
      usePaintQueue.getState().enqueueMany([{ globalX: 1000, globalY: 2000, colorIndex: 7 }]);
    });
    // No frame has run and nothing was copied: the layer reads the queue itself.
    layer.chunks.sync((layer as unknown as { queue: () => never[] }).queue());
    expect(layer.chunks.chunks.size).toBe(1);
  });

  it("asks for a frame when the queue changes, and for nothing else", () => {
    map = createPreviewMap();
    resetMapContext(map);
    render(<PaintLayer />);
    const before = map.triggerRepaint.mock.calls.length;
    act(() => {
      usePaintQueue.getState().enqueueMany([{ globalX: 1000, globalY: 2000, colorIndex: 7 }]);
    });
    expect(map.triggerRepaint).toHaveBeenCalledTimes(before + 1);
    // A line or shape drag flag is not a queue change.
    act(() => usePaintQueue.getState().setLineDragging(true));
    act(() => usePaintQueue.getState().setLineDragging(false));
    expect(map.triggerRepaint).toHaveBeenCalledTimes(before + 1);
    // Camera moves repaint on their own: the layer listens to none.
    expect(map.listeners("moveend")).toHaveLength(0);
    expect(map.listeners("zoom")).toHaveLength(0);
  });

  it("removes its layer on unmount, unless the map is gone", () => {
    map = createPreviewMap();
    resetMapContext(map);
    const view = render(<PaintLayer />);
    view.unmount();
    expect(map.layers.size).toBe(0);
    act(() => {
      usePaintQueue.getState().enqueueMany([{ globalX: 1000, globalY: 2000, colorIndex: 7 }]);
    });
    expect(map.triggerRepaint).toHaveBeenCalledTimes(1);

    const second = createPreviewMap();
    map = second;
    resetMapContext(second);
    const again = render(<PaintLayer />);
    second.remove();
    again.unmount();
    expect(second.removeLayer).not.toHaveBeenCalled();
  });
});
