/**
 * The paint bucket in components/paint/PaintInputLayer.tsx: holding a press
 * fills the connected area of one colour, slowly then faster, until release.
 * The canvas under the press comes from the test, as rows of characters
 * ("." unpainted, a digit that palette colour) centred on ORIGIN.
 */
import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/api", async () => {
  const types = await vi.importActual<typeof import("@/api/types")>("@/api/types");
  const { createApiMock } = await import("../helpers/api-fake");
  return { ...types, API_MODE: "real", api: createApiMock({ onUnexpected: "throw" }) };
});
vi.mock("@/map", async () => {
  const queue = await vi.importActual<typeof import("@/map/paint-queue")>("@/map/paint-queue");
  const { mapModule } = await import("../components/helpers/map-mock");
  return { ...queue, ...mapModule() };
});
vi.mock("sonner", () => ({ toast: { info: vi.fn(), warning: vi.fn(), success: vi.fn(), error: vi.fn() } }));
const readBucketRegion = vi.hoisted(() => vi.fn());
vi.mock("@/map/bucket-fill", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/map/bucket-fill")>()),
  readBucketRegion,
}));

import { toast } from "sonner";
import { PaintInputLayer } from "@/components/paint/PaintInputLayer";
import { toggleBrushTool, toggleBucketTool, toggleEraserTool, toggleLineTool, usePaintQueue } from "@/map/paint-queue";
import { useMapUi } from "@/components/map/map-ui-store";
import { useAuthStore } from "@/stores/auth";
import { globalPixelToLngLat } from "@/game/coords";
import { useBrush } from "@/map/brush";
import { createFakeMap, resetMapContext, type FakeMap } from "../components/helpers/map-mock";
import { makeUser, resetPaintStores } from "./helpers";

const toastMock = vi.mocked(toast);
const ORIGIN = { gx: 1_024_500, gy: 1_024_400 };
const RED = 7;
const at = (gx: number, gy: number) => globalPixelToLngLat(gx + 0.5, gy + 0.5);

/** The canvas the next press reads; ORIGIN is the middle character of the middle row. */
function canvas(rows: string[]) {
  const w = rows[0]!.length;
  const h = rows.length;
  readBucketRegion.mockResolvedValue({
    gx0: ORIGIN.gx - (w - 1) / 2,
    gy0: ORIGIN.gy - (h - 1) / 2,
    w,
    h,
    indices: Int16Array.from(rows.join(""), (c) => (c === "." ? -1 : Number(c))),
  });
}

function queued(): string[] {
  return usePaintQueue
    .getState()
    .queue.map((q) => `${q.globalX - ORIGIN.gx},${q.globalY - ORIGIN.gy}`)
    .sort();
}

let map: FakeMap;

/** A left press at ORIGIN, then the canvas read settles. */
async function hold() {
  await act(async () => {
    map.emit("mousedown", {
      lngLat: at(ORIGIN.gx, ORIGIN.gy),
      originalEvent: { button: 0, clientX: 0, clientY: 0, preventDefault: vi.fn() },
      preventDefault: vi.fn(),
    });
    await Promise.resolve();
  });
}
const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
const release = () => act(() => void window.dispatchEvent(new MouseEvent("mouseup")));

beforeEach(() => {
  vi.useFakeTimers();
  resetPaintStores();
  useBrush.setState({ size: 1 });
  useAuthStore.setState({ user: makeUser({ charges: { cooldownMs: 30_000, count: 500, max: 500, boost: null } }) });
  map = createFakeMap({ zoom: 12 });
  map.unproject.mockImplementation(([x, y]) => at(ORIGIN.gx + x, ORIGIN.gy + y));
  resetMapContext(map);
  vi.clearAllMocks();
  usePaintQueue.getState().setSelectedColor(RED);
  act(() => toggleBucketTool());
  render(<PaintInputLayer />);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("paint bucket", () => {
  it("selects the pressed pixel first, then spreads while the press is held", async () => {
    canvas([".....", ".....", ".....", ".....", "....."]);
    await hold();
    expect(queued()).toEqual(["0,0"]);
    expect(usePaintQueue.getState().queue[0]!.colorIndex).toBe(RED);
    await wait(50);
    const early = queued().length;
    expect(early).toBeGreaterThan(1);
    expect(early).toBeLessThan(25);
    await wait(2000);
    expect(queued()).toHaveLength(25);
  });

  it("over a colour, fills only the connected pixels of that colour and stops at other colours", async () => {
    canvas(["3.333", "3.353", "3.333"]);
    await hold();
    await wait(3000);
    // The 5 inside, the gap and the 3s on the left stay as they are.
    expect(queued()).toEqual(["0,-1", "0,0", "0,1", "1,-1", "1,1", "2,-1", "2,0", "2,1"].sort());
  });

  it("stops on release, and the whole fill is one undo step", async () => {
    canvas(Array.from({ length: 21 }, () => ".".repeat(21)));
    await hold();
    await wait(300);
    release();
    const count = queued().length;
    expect(count).toBeGreaterThan(1);
    expect(count).toBeLessThan(441);
    await wait(3000);
    expect(queued()).toHaveLength(count);
    act(() => usePaintQueue.getState().undo());
    expect(queued()).toEqual([]);
  });

  it("stays where it was pressed when the pointer moves", async () => {
    canvas(["...", "...", "..."]);
    await hold();
    act(() => void window.dispatchEvent(new MouseEvent("mousemove", { clientX: 40, clientY: 40, buttons: 1 })));
    await wait(2000);
    expect(queued()).toHaveLength(9);
  });

  it("stops at the charge cap and says so", async () => {
    useAuthStore.setState({ user: makeUser({ charges: { cooldownMs: 30_000, count: 4, max: 4, boost: null } }) });
    canvas(Array.from({ length: 9 }, () => ".".repeat(9)));
    await hold();
    await wait(3000);
    expect(queued()).toHaveLength(4);
    expect(toastMock.warning).toHaveBeenCalled();
  });

  it("says there is nothing to fill on an area that already has the selected colour", async () => {
    canvas(["777", "777", "777"]);
    await hold();
    await wait(1000);
    expect(queued()).toEqual([]);
    expect(toastMock.info).toHaveBeenCalledWith("Nothing to fill here.", { id: "paint-bucket" });
  });

  it("a press released before the canvas is read fills nothing", async () => {
    let settle!: (value: unknown) => void;
    readBucketRegion.mockReturnValue(new Promise((resolve) => (settle = resolve)));
    await hold();
    release();
    await act(async () => settle({ gx0: ORIGIN.gx, gy0: ORIGIN.gy, w: 1, h: 1, indices: Int16Array.from([-1]) }));
    await wait(1000);
    expect(queued()).toEqual([]);
  });

  it("a finger must rest to fill: a tap does nothing, a hold fills", async () => {
    canvas(["...", "...", "..."]);
    const touch = () =>
      act(() => map.emit("touchstart", { lngLat: at(ORIGIN.gx, ORIGIN.gy), originalEvent: { touches: [{ clientX: 0, clientY: 0 }] } }));
    touch();
    act(() => void window.dispatchEvent(new Event("touchend")));
    await wait(2000);
    expect(queued()).toEqual([]);
    touch();
    await act(async () => {
      vi.advanceTimersByTime(200);
      await Promise.resolve();
    });
    await wait(2000);
    expect(queued()).toHaveLength(9);
  });
});

describe("paint bucket and the other tools", () => {
  const tools = () => {
    const { bucketTool, lineTool, eraser } = usePaintQueue.getState();
    return { bucketTool, lineTool, eraser, paintMode: useMapUi.getState().paintMode };
  };

  it("is one tool at a time with the brush, the line tool and the eraser", () => {
    expect(tools()).toEqual({ bucketTool: true, lineTool: false, eraser: false, paintMode: true });
    act(() => toggleLineTool());
    expect(tools()).toEqual({ bucketTool: false, lineTool: true, eraser: false, paintMode: true });
    act(() => toggleBucketTool());
    expect(tools()).toEqual({ bucketTool: true, lineTool: false, eraser: false, paintMode: true });
    act(() => toggleBrushTool());
    expect(tools()).toEqual({ bucketTool: false, lineTool: false, eraser: false, paintMode: true });
  });

  it("the eraser gives the bucket back on its second press", () => {
    act(() => toggleEraserTool());
    expect(tools()).toEqual({ bucketTool: false, lineTool: false, eraser: true, paintMode: true });
    act(() => toggleEraserTool());
    expect(tools()).toEqual({ bucketTool: true, lineTool: false, eraser: false, paintMode: true });
  });

  it("pressing the bucket again leaves paint mode", () => {
    act(() => toggleBucketTool());
    expect(tools()).toEqual({ bucketTool: false, lineTool: false, eraser: false, paintMode: false });
  });
});
