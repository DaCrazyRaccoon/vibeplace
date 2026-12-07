/**
 * src/map/PaintLayer.tsx preview rendering on a fake map: the sources and
 * layers survive a style swap, the layer order is read with getLayersOrder()
 * (audit R-70), and at vector-fill zoom a screen full of queued pixels still
 * shows every pixel (the old 16,000 cap blanked it, audit B-63). Audit P-28:
 * no GeoJSON re-upload per pan or style event unless the features depend on
 * the viewport; P-29: above the (lower) canvas cap the fill layer draws
 * eraser marks like the canvas.
 */
import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/api", async () => {
  const types = await vi.importActual<typeof import("@/api/types")>("@/api/types");
  return { ...types, API_MODE: "real", api: { paint: vi.fn(), getMe: vi.fn() } };
});
vi.mock("@/map/MapProvider", async () => (await import("../components/helpers/map-mock")).mapModule());

import { PaintLayer } from "@/map/PaintLayer";
import { usePaintQueue, type QueuedPixelInput } from "@/map/paint-queue";
import { globalPixelToLngLat } from "@/game/coords";
import { createFakeMap, resetMapContext, type FakeMap } from "../components/helpers/map-mock";
import { resetPaintStores } from "./helpers";

const CANVAS_SOURCE_ID = "openplace-paint-queue-canvas";
const SOURCE_ID = "openplace-paint-queue";
const FILL_LAYER_ID = "openplace-paint-queue-fill";
const LAYER_IDS = [
  "openplace-paint-queue-canvas-fill",
  FILL_LAYER_ID,
  "openplace-paint-queue-outline",
  "openplace-paint-queue-eraser",
];

/** The queue block used below: 200 × 81 pixels = 16,200 (> the old 16,000 cap). */
const X0 = 1_024_000;
const Y0 = 1_000_000;
const block = (): QueuedPixelInput[] => {
  const pixels: QueuedPixelInput[] = [];
  for (let dy = 0; dy < 81; dy++) {
    for (let dx = 0; dx < 200; dx++) pixels.push({ globalX: X0 + dx, globalY: Y0 + dy, colorIndex: 7 });
  }
  return pixels;
};

type PreviewMap = FakeMap & {
  getLayersOrder: ReturnType<typeof vi.fn>;
  moveLayer: ReturnType<typeof vi.fn>;
  setLayoutProperty: ReturnType<typeof vi.fn>;
  triggerRepaint: ReturnType<typeof vi.fn>;
  getBounds: ReturnType<typeof vi.fn>;
  setFilter: ReturnType<typeof vi.fn>;
};

function createPreviewMap(zoom: number): PreviewMap {
  const fake = createFakeMap({ zoom });
  const nw = globalPixelToLngLat(X0 - 10, Y0 - 10);
  const se = globalPixelToLngLat(X0 + 300, Y0 + 300);
  const order: string[] = ["basemap", "openplace-pixel-tiles"];
  const addLayer = fake.addLayer.getMockImplementation()!;
  fake.addLayer.mockImplementation((spec) => {
    addLayer(spec);
    order.push(spec.id);
  });
  const addSource = fake.addSource.getMockImplementation()!;
  fake.addSource.mockImplementation((id, spec) => {
    addSource(id, spec);
    Object.assign(fake.sources.get(id)!, { setCoordinates: vi.fn(), play: vi.fn(), pause: vi.fn() });
  });
  return Object.assign(fake, {
    getLayersOrder: vi.fn(() => order.filter((id) => fake.layers.has(id) || !id.startsWith("openplace-paint"))),
    moveLayer: vi.fn(),
    setLayoutProperty: vi.fn(),
    setFilter: vi.fn(),
    triggerRepaint: vi.fn(),
    getBounds: vi.fn(() => ({
      getWest: () => nw.lng,
      getNorth: () => nw.lat,
      getEast: () => se.lng,
      getSouth: () => se.lat,
    })),
  });
}

let map: PreviewMap;

beforeEach(() => {
  resetPaintStores();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
    () => ({ fillStyle: "", clearRect: vi.fn(), fillRect: vi.fn() }) as unknown as CanvasRenderingContext2D,
  );
  vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame", "setTimeout", "clearTimeout"] });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const frame = () => act(() => vi.advanceTimersByTime(20));
const detailData = () => map.sources.get(SOURCE_ID)!.setData.mock.calls.at(-1)?.[0] as GeoJSON.FeatureCollection;
const uploads = () => map.sources.get(SOURCE_ID)!.setData.mock.calls.length;
/** `count` pixels in one row, inside the fake viewport. */
const row = (count: number, colorIndex = 7): QueuedPixelInput[] =>
  Array.from({ length: count }, (_, dx) => ({ globalX: X0 + (dx % 250), globalY: Y0 + Math.floor(dx / 250), colorIndex }));

describe("PaintLayer preview on the map", () => {
  it("adds its sources and layers, keeps them above the pixel tiles, and re-adds them after a style swap", () => {
    map = createPreviewMap(14);
    resetMapContext(map);
    render(<PaintLayer />);
    expect(map.sources.has(CANVAS_SOURCE_ID)).toBe(true);
    expect(map.sources.has(SOURCE_ID)).toBe(true);
    expect([...map.layers.keys()]).toEqual(LAYER_IDS);
    // Already on top in the right order: no moveLayer (audit P1), read via getLayersOrder (R-70).
    expect(map.getLayersOrder).toHaveBeenCalled();
    expect(map.moveLayer).not.toHaveBeenCalled();
    act(() => map.resetStyle());
    expect([...map.layers.keys()]).toEqual(LAYER_IDS);
  });

  it("B-63: at vector-fill zoom a view with more than 16,000 queued pixels still shows them all", () => {
    map = createPreviewMap(16.5);
    resetMapContext(map);
    render(<PaintLayer />);
    act(() => {
      usePaintQueue.getState().enqueueMany(block());
    });
    frame();
    expect(detailData().features).toHaveLength(200 * 81);
    expect(map.setLayoutProperty).toHaveBeenLastCalledWith(FILL_LAYER_ID, "visibility", "visible");
  });

  it("below vector-fill zoom a crowded view keeps an outline: the contour of the queued area", () => {
    map = createPreviewMap(14);
    resetMapContext(map);
    render(<PaintLayer />);
    act(() => {
      usePaintQueue.getState().enqueueMany(block());
    });
    frame();
    // One feature: the four sides of the 200 x 81 block, not 16,200 squares and not nothing.
    const features = detailData().features;
    expect(features).toHaveLength(1);
    expect(features[0].properties).toEqual({ eraser: false });
    expect(features[0].geometry.type).toBe("MultiLineString");
    expect((features[0].geometry as GeoJSON.MultiLineString).coordinates).toHaveLength(4);
    expect(map.setLayoutProperty).toHaveBeenLastCalledWith(FILL_LAYER_ID, "visibility", "none");
  });

  it("bug 8: the outline does not go off and on while a large queue grows", () => {
    map = createPreviewMap(14);
    resetMapContext(map);
    render(<PaintLayer />);
    const pixels = block();
    const counts: number[] = [];
    // 3,000 then 4,500 then 6,000 ... pixels in view: across the 4,000 limit.
    for (let n = 3000; n <= 16_200; n += 1500) {
      act(() => {
        usePaintQueue.getState().enqueueMany(pixels.slice(0, n));
      });
      frame();
      counts.push(detailData().features.length);
    }
    expect(counts.every((count) => count > 0)).toBe(true);
  });

  it("P-28: a camera move does not re-upload a small queue or an empty source", () => {
    map = createPreviewMap(14);
    resetMapContext(map);
    render(<PaintLayer />);
    frame();
    const empty = uploads();
    act(() => map.emit("moveend"));
    frame();
    expect(uploads()).toBe(empty);
    act(() => {
      usePaintQueue.getState().enqueueMany(row(3));
    });
    frame();
    expect(detailData().features).toHaveLength(3);
    const withQueue = uploads();
    act(() => map.emit("moveend"));
    frame();
    act(() => map.emit("moveend"));
    frame();
    expect(uploads()).toBe(withQueue);
  });

  it("P-28: a camera move re-uploads a large queue, whose features follow the viewport", () => {
    map = createPreviewMap(14);
    resetMapContext(map);
    render(<PaintLayer />);
    act(() => {
      usePaintQueue.getState().enqueueMany(row(2000));
    });
    frame();
    expect(detailData().features).toHaveLength(2000);
    const before = uploads();
    act(() => map.emit("moveend"));
    frame();
    expect(uploads()).toBe(before + 1);
  });

  it("P-28: a style event keeps the uploaded data; a re-added source gets it again", () => {
    map = createPreviewMap(14);
    resetMapContext(map);
    render(<PaintLayer />);
    act(() => {
      usePaintQueue.getState().enqueueMany(row(3));
    });
    frame();
    const before = uploads();
    act(() => map.emit("styledata"));
    frame();
    expect(uploads()).toBe(before);
    // A theme switch drops the sources: the new source gets the queue again.
    act(() => map.resetStyle());
    frame();
    expect(detailData().features).toHaveLength(3);
  });

  it("P-29: above the canvas cap the fill layer stands in for the canvas, eraser marks included", () => {
    map = createPreviewMap(14);
    resetMapContext(map);
    render(<PaintLayer />);
    const fill = map.addLayer.mock.calls.map(([spec]) => spec).find((spec) => spec.id === FILL_LAYER_ID) as unknown as {
      filter: unknown;
      paint: Record<string, unknown>;
    };
    // The canvas draws erasers rgba(194, 39, 48, 0.55) at raster opacity 0.9: same colour and opacity.
    expect(fill.paint).toMatchObject({
      "fill-color": ["case", ["get", "eraser"], "rgba(194, 39, 48, 0.55)", ["get", "color"]],
      "fill-opacity": 0.9,
    });
    expect(fill.filter).toEqual(["!", ["get", "eraser"]]);
    act(() => {
      usePaintQueue.getState().enqueueMany([
        { globalX: X0, globalY: Y0, colorIndex: 7 },
        { globalX: X0 + 3000, globalY: Y0, colorIndex: 0 },
      ]);
    });
    frame();
    // Overflow below vector-fill zoom: fill layer on, eraser marks filled.
    expect(map.setLayoutProperty).toHaveBeenLastCalledWith(FILL_LAYER_ID, "visibility", "visible");
    expect(map.setFilter).toHaveBeenLastCalledWith(FILL_LAYER_ID, null);
    expect(detailData().features).toHaveLength(2);
    // At vector-fill zoom the fill layer shows no eraser fill (as before).
    map.getZoom.mockReturnValue(16.5);
    act(() => map.emit("zoom"));
    frame();
    expect(map.setFilter).toHaveBeenLastCalledWith(FILL_LAYER_ID, ["!", ["get", "eraser"]]);
    expect(map.setFilter).toHaveBeenCalledTimes(2);
  });

  it("P-29: a queue inside the canvas cap never touches the fill filter", () => {
    map = createPreviewMap(14);
    resetMapContext(map);
    render(<PaintLayer />);
    act(() => {
      usePaintQueue.getState().enqueueMany([
        { globalX: X0, globalY: Y0, colorIndex: 7 },
        { globalX: X0 + 1500, globalY: Y0, colorIndex: 0 },
      ]);
    });
    frame();
    expect(map.setFilter).not.toHaveBeenCalled();
    expect(map.setLayoutProperty).toHaveBeenLastCalledWith(FILL_LAYER_ID, "visibility", "none");
  });

  it("removes its layers and sources on unmount, unless the map is gone", () => {
    map = createPreviewMap(14);
    resetMapContext(map);
    const view = render(<PaintLayer />);
    view.unmount();
    expect(map.layers.size).toBe(0);
    expect(map.sources.size).toBe(0);

    const second = createPreviewMap(14);
    map = second;
    resetMapContext(second);
    const again = render(<PaintLayer />);
    second.remove();
    again.unmount();
    expect(second.removeLayer).not.toHaveBeenCalled();
  });
});
