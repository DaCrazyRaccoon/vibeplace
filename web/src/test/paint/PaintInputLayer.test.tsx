/**
 * src/components/paint/PaintInputLayer.tsx — the map input contract for
 * painting (audit T-5): mouse strokes, the line tool, right-button removal,
 * touch strokes, the zoom gate and the clean-up. The MapLibre instance is the
 * shared fake map; its `unproject` turns a window event's clientX/clientY
 * into a pixel offset from ORIGIN, so a drag is written in world pixels.
 */
import { act, render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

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

import { toast } from "sonner";
import {
  LINE_MAX_PIXELS,
  PaintInputLayer,
  lineBetween,
  lineEndpoint,
  toPoint,
  type Point,
} from "@/components/paint/PaintInputLayer";
import { usePaintQueue } from "@/map/paint-queue";
import { useMapUi } from "@/components/map/map-ui-store";
import { useAuthStore } from "@/stores/auth";
import { WORLD_PIXELS, globalPixelToLngLat } from "@/game/coords";
import { translate } from "@/i18n";
import { trackMapRemoval } from "@/map/map-utils";
import type * as maplibregl from "maplibre-gl";
import { createFakeMap, resetMapContext, type FakeMap } from "../components/helpers/map-mock";
import { makeUser, resetPaintStores } from "./helpers";
import { useBrush } from "@/map/brush";
import { pixelsForLevel } from "@/game/levels";

const toastMock = vi.mocked(toast);

/** The stroke tests paint around this world pixel. */
const ORIGIN = { gx: 1_024_500, gy: 1_024_400 };

/** Geographic centre of a world pixel — toPoint() maps it back exactly. */
const at = (gx: number, gy: number) => globalPixelToLngLat(gx + 0.5, gy + 0.5);
const p = (gx: number, gy: number): Point => ({ gx, gy });
/** Pixel offsets from ORIGIN, "dx,dy", sorted: easy to read in a failure. */
function queued(): string[] {
  return usePaintQueue
    .getState()
    .queue.map((q) => `${q.globalX - ORIGIN.gx},${q.globalY - ORIGIN.gy}`)
    .sort();
}
const row = (from: number, to: number, dy = 0) =>
  Array.from({ length: to - from + 1 }, (_, i) => `${from + i},${dy}`).sort();

let map: FakeMap;

function mapEvent(dx: number, dy: number, button = 0) {
  return {
    lngLat: at(ORIGIN.gx + dx, ORIGIN.gy + dy),
    originalEvent: { button, clientX: dx, clientY: dy, preventDefault: vi.fn() },
    preventDefault: vi.fn(),
  };
}

/** MouseEvent.buttons while the test "holds" a button (set by press, cleared by release). */
let heldButtons = 0;

/** A mouse press on the map at pixel offset (dx, dy). */
function press(dx: number, dy: number, button = 0) {
  const event = mapEvent(dx, dy, button);
  heldButtons = button === 2 ? 2 : button === 1 ? 4 : 1;
  act(() => map.emit("mousedown", event));
  return event;
}

/** A window mousemove to pixel offset (dx, dy), reporting the held buttons. */
function moveTo(dx: number, dy: number, shiftKey = false, buttons = heldButtons) {
  act(() => {
    window.dispatchEvent(new MouseEvent("mousemove", { clientX: dx, clientY: dy, shiftKey, buttons }));
  });
}

function release() {
  heldButtons = 0;
  act(() => {
    window.dispatchEvent(new MouseEvent("mouseup"));
  });
}

function windowEvent(type: string, touches?: Array<{ clientX: number; clientY: number }>) {
  const event = new Event(type, { cancelable: true });
  if (touches) Object.defineProperty(event, "touches", { value: touches });
  act(() => {
    window.dispatchEvent(event);
  });
  return event;
}

function touchStart(dx: number, dy: number, fingers = 1) {
  const touches = Array.from({ length: fingers }, () => ({ clientX: dx, clientY: dy }));
  act(() => map.emit("touchstart", { lngLat: at(ORIGIN.gx + dx, ORIGIN.gy + dy), originalEvent: { touches } }));
}

function enterPaintMode() {
  act(() => useMapUi.getState().setPaintMode(true));
}

beforeEach(() => {
  resetPaintStores();
  useBrush.setState({ size: 1 });
  heldButtons = 0;
  map = createFakeMap({ zoom: 12 });
  map.unproject.mockImplementation(([x, y]) => at(ORIGIN.gx + x, ORIGIN.gy + y));
  resetMapContext(map);
  vi.clearAllMocks();
});

/* ------------------------------------------------------------------ */
/* Pure helpers                                                        */
/* ------------------------------------------------------------------ */

describe("toPoint", () => {
  it("floors a lngLat to the world pixel that contains it", () => {
    expect(toPoint(at(1_024_500, 1_024_400))).toEqual(p(1_024_500, 1_024_400));
    expect(toPoint(globalPixelToLngLat(1_024_500.99, 1_024_400.01))).toEqual(p(1_024_500, 1_024_400));
  });

  it("wraps the longitude and clamps the latitude into the world", () => {
    expect(toPoint({ lng: 180, lat: 0 }).gx).toBe(0);
    expect(toPoint({ lng: -180, lat: 0 }).gx).toBe(0);
    expect(toPoint({ lng: 0, lat: 89.9 }).gy).toBe(0);
    expect(toPoint({ lng: 0, lat: -89.9 }).gy).toBe(WORLD_PIXELS - 1);
  });
});

describe("lineBetween", () => {
  it("returns the single pixel for a zero-length line", () => {
    expect(lineBetween(p(5, 5), p(5, 5))).toEqual([p(5, 5)]);
  });

  it("walks a horizontal line in either direction, end points included", () => {
    expect(lineBetween(p(0, 0), p(3, 0))).toEqual([p(0, 0), p(1, 0), p(2, 0), p(3, 0)]);
    expect(lineBetween(p(3, 0), p(0, 0))).toEqual([p(3, 0), p(2, 0), p(1, 0), p(0, 0)]);
  });

  it("walks a 45° diagonal one pixel per step", () => {
    expect(lineBetween(p(0, 0), p(3, 3))).toEqual([p(0, 0), p(1, 1), p(2, 2), p(3, 3)]);
  });

  it("covers a steep line without gaps (one pixel per row)", () => {
    const line = lineBetween(p(0, 0), p(2, 6));
    expect(line).toHaveLength(7);
    expect(line.map((q) => q.gy)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    for (let i = 1; i < line.length; i++) expect(Math.abs(line[i].gx - line[i - 1].gx)).toBeLessThanOrEqual(1);
  });

  it("B-61: takes the short way across the antimeridian and wraps at the edge", () => {
    const a = p(WORLD_PIXELS - 2, 10);
    const b = p(1, 10);
    expect(lineBetween(a, b)).toEqual([p(WORLD_PIXELS - 2, 10), p(WORLD_PIXELS - 1, 10), p(0, 10), p(1, 10)]);
    expect(lineBetween(b, a)).toEqual([p(1, 10), p(0, 10), p(WORLD_PIXELS - 1, 10), p(WORLD_PIXELS - 2, 10)]);
  });

  it("B-61: a diagonal across the antimeridian has no gaps", () => {
    const line = lineBetween(p(WORLD_PIXELS - 3, 0), p(2, 5));
    expect(line).toHaveLength(6);
    expect(line.map((q) => q.gy)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(line.at(-1)).toEqual(p(2, 5));
  });
});

describe("lineEndpoint", () => {
  it("returns the cursor unchanged without snapping", () => {
    expect(lineEndpoint(p(100, 100), p(107, 103), false)).toEqual(p(107, 103));
  });

  it("snaps to the nearest 45° with SHIFT", () => {
    expect(lineEndpoint(p(100, 100), p(110, 101), true)).toEqual(p(110, 100));
    expect(lineEndpoint(p(100, 100), p(101, 110), true)).toEqual(p(100, 110));
    expect(lineEndpoint(p(100, 100), p(110, 108), true)).toEqual(p(109, 109));
  });

  it("does not snap a zero-length line", () => {
    expect(lineEndpoint(p(100, 100), p(100, 100), true)).toEqual(p(100, 100));
  });

  it("caps the line at LINE_MAX_PIXELS pixels and shows the hint", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2030-01-01T00:00:00Z"));
    const end = lineEndpoint(p(1000, 1000), p(1000 + 2000, 1000 + 1000), false);
    expect(lineBetween(p(1000, 1000), end)).toHaveLength(LINE_MAX_PIXELS);
    expect(end).toEqual(p(1000 + 499, 1000 + 250));
    expect(toastMock.info).toHaveBeenCalledWith(translate("paint.line.max", { max: LINE_MAX_PIXELS }));
  });

  it("treats a move across the antimeridian as a short move", () => {
    expect(lineEndpoint(p(WORLD_PIXELS - 1, 50), p(2, 50), false)).toEqual(p(2, 50));
    expect(lineBetween(p(WORLD_PIXELS - 1, 50), p(2, 50))).toHaveLength(4);
  });
});

/* ------------------------------------------------------------------ */
/* The component                                                       */
/* ------------------------------------------------------------------ */

describe("PaintInputLayer outside paint mode", () => {
  it("registers no map handler and leaves panning alone", () => {
    render(<PaintInputLayer />);
    expect(map.listeners("mousedown")).toHaveLength(0);
    expect(map.listeners("touchstart")).toHaveLength(0);
    expect(map.dragPan.disable).not.toHaveBeenCalled();
    expect(map.getCanvas().style.cursor).toBe("");
  });
});

describe("PaintInputLayer map setup", () => {
  it("disables drag-pan and double-click zoom and shows a crosshair in paint mode", () => {
    render(<PaintInputLayer />);
    enterPaintMode();
    expect(map.dragPan.disable).toHaveBeenCalledTimes(1);
    expect(map.doubleClickZoom.disable).toHaveBeenCalledTimes(1);
    expect(map.getCanvas().style.cursor).toBe("crosshair");
    // B-56: every touch belongs to painting — no browser pan or pull-to-refresh.
    expect(map.getCanvas().style.touchAction).toBe("none");
    expect(map.getCanvas().style.overscrollBehavior).toBe("none");
    expect(map.listeners("mousedown")).toHaveLength(1);
    expect(map.listeners("touchstart")).toHaveLength(1);
    expect(map.listeners("contextmenu")).toHaveLength(1);
  });

  it("restores the map when paint mode ends", () => {
    render(<PaintInputLayer />);
    enterPaintMode();
    act(() => useMapUi.getState().setPaintMode(false));
    expect(map.dragPan.enable).toHaveBeenCalledTimes(1);
    expect(map.doubleClickZoom.enable).toHaveBeenCalledTimes(1);
    expect(map.getCanvas().style.cursor).toBe("");
    expect(map.getCanvas().style.touchAction).toBe("");
    expect(map.getCanvas().style.overscrollBehavior).toBe("");
    expect(map.listeners("mousedown")).toHaveLength(0);
    expect(map.listeners("touchstart")).toHaveLength(0);
    expect(map.listeners("contextmenu")).toHaveLength(0);
  });

  it("restores the map on unmount", () => {
    const view = render(<PaintInputLayer />);
    enterPaintMode();
    view.unmount();
    expect(map.dragPan.enable).toHaveBeenCalledTimes(1);
    expect(map.listeners("mousedown")).toHaveLength(0);
  });

  it("B-63: leaves a removed map's handlers alone on unmount", () => {
    const view = render(<PaintInputLayer />);
    enterPaintMode();
    trackMapRemoval(map as unknown as maplibregl.Map);
    map.remove();
    view.unmount();
    expect(map.dragPan.enable).not.toHaveBeenCalled();
    expect(map.doubleClickZoom.enable).not.toHaveBeenCalled();
    expect(map.listeners("mousedown")).toHaveLength(0);
  });

  it("suppresses the browser context menu and native drags while painting", () => {
    render(<PaintInputLayer />);
    enterPaintMode();
    const contextMenu = { preventDefault: vi.fn() };
    act(() => map.emit("contextmenu", contextMenu));
    expect(contextMenu.preventDefault).toHaveBeenCalled();
    expect(windowEvent("dragstart").defaultPrevented).toBe(true);
  });
});

describe("PaintInputLayer mouse strokes", () => {
  it("a left press queues the pixel under the cursor in the selected colour", () => {
    render(<PaintInputLayer />);
    enterPaintMode();
    usePaintQueue.getState().setSelectedColor(19);
    const event = press(0, 0);
    expect(usePaintQueue.getState().queue).toEqual([
      { globalX: ORIGIN.gx, globalY: ORIGIN.gy, colorIndex: 19, cost: 1 },
    ]);
    // Both the MapLibre event and the DOM event: no map pan, no native drag.
    expect(event.preventDefault).toHaveBeenCalled();
    expect(event.originalEvent.preventDefault).toHaveBeenCalled();
  });

  it("a drag queues a gap-free Bresenham stroke", () => {
    render(<PaintInputLayer />);
    enterPaintMode();
    press(0, 0);
    moveTo(4, 0);
    expect(queued()).toEqual(row(0, 4));
    moveTo(4, 2);
    expect(queued()).toEqual([...row(0, 4), "4,1", "4,2"].sort());
  });

  it("P-52e: reads the canvas box once per stroke, and again after a resize", () => {
    render(<PaintInputLayer />);
    enterPaintMode();
    const rect = vi.spyOn(map.canvas, "getBoundingClientRect");
    press(0, 0);
    moveTo(1, 0);
    moveTo(2, 0);
    moveTo(3, 0);
    expect(rect).toHaveBeenCalledTimes(1);
    act(() => {
      window.dispatchEvent(new Event("resize"));
    });
    moveTo(4, 0);
    expect(rect).toHaveBeenCalledTimes(2);
    release();
    press(0, 1);
    moveTo(1, 1);
    expect(rect).toHaveBeenCalledTimes(3);
    expect(queued()).toEqual([...row(0, 4), ...row(0, 1, 1)].sort());
  });

  it("a move inside the same pixel adds nothing", () => {
    render(<PaintInputLayer />);
    enterPaintMode();
    press(0, 0);
    const before = usePaintQueue.getState().queue;
    moveTo(0, 0);
    expect(usePaintQueue.getState().queue).toBe(before);
  });

  it("mouseup ends the stroke: a later move queues nothing", () => {
    render(<PaintInputLayer />);
    enterPaintMode();
    press(0, 0);
    moveTo(2, 0);
    release();
    moveTo(6, 0);
    expect(queued()).toEqual(row(0, 2));
  });

  it("a new press after a release starts a new stroke, not a line from the old point", () => {
    render(<PaintInputLayer />);
    enterPaintMode();
    press(0, 0);
    release();
    press(10, 0);
    expect(queued()).toEqual(["0,0", "10,0"]);
  });

  it("a middle-button drag moves the map and paints nothing", () => {
    render(<PaintInputLayer />);
    enterPaintMode();
    const event = press(10, 10, 1);
    // No browser auto-scroll.
    expect(event.originalEvent.preventDefault).toHaveBeenCalled();
    expect(map.getCanvas().style.cursor).toBe("grabbing");
    moveTo(14, 7);
    moveTo(15, 7);
    expect(map.panBy.mock.calls).toEqual([
      [[-4, 3], { animate: false }],
      [[-1, 0], { animate: false }],
    ]);
    release();
    expect(map.getCanvas().style.cursor).toBe("crosshair");
    moveTo(30, 30);
    expect(map.panBy).toHaveBeenCalledTimes(2);
    expect(queued()).toEqual([]);
  });

  it("a middle-button move ends when a move reports the button is up (lost mouseup)", () => {
    render(<PaintInputLayer />);
    enterPaintMode();
    press(0, 0, 1);
    moveTo(5, 0, false, 0);
    moveTo(9, 0, false, 4);
    expect(map.panBy).not.toHaveBeenCalled();
    expect(map.getCanvas().style.cursor).toBe("crosshair");
  });

  it("a middle press during a paint stroke does not move the map; the stroke goes on", () => {
    render(<PaintInputLayer />);
    enterPaintMode();
    press(0, 0);
    act(() => map.emit("mousedown", mapEvent(0, 0, 1)));
    moveTo(2, 0);
    expect(map.panBy).not.toHaveBeenCalled();
    expect(queued()).toEqual(row(0, 2));
  });

  it("a right drag still removes after a middle-button move", () => {
    render(<PaintInputLayer />);
    enterPaintMode();
    press(0, 0);
    moveTo(3, 0);
    release();
    press(0, 5, 1);
    moveTo(4, 5);
    release();
    press(1, 0, 2);
    moveTo(2, 0);
    release();
    expect(queued()).toEqual(["0,0", "3,0"]);
  });

  it("ending paint mode mid-stroke ends the stroke", () => {
    render(<PaintInputLayer />);
    enterPaintMode();
    press(0, 0);
    act(() => useMapUi.getState().setPaintMode(false));
    moveTo(5, 0);
    expect(queued()).toEqual(["0,0"]);
  });

  it("refuses input below the native zoom with a zoom hint", () => {
    map.getZoom.mockReturnValue(10.5);
    render(<PaintInputLayer />);
    enterPaintMode();
    const event = press(0, 0);
    expect(queued()).toEqual([]);
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(toastMock.info).toHaveBeenCalledWith(translate("mapx.zoomToPaint", { zoom: 11 }));
  });

  it("stops at the charge cap and warns once", () => {
    act(() => useAuthStore.setState({ user: makeUser({ charges: { cooldownMs: 30_000, count: 3, max: 10, boost: null } }), status: "authenticated" }));
    render(<PaintInputLayer />);
    enterPaintMode();
    press(0, 0);
    moveTo(5, 0);
    expect(queued()).toEqual(row(0, 2));
    expect(toastMock.warning).toHaveBeenCalledWith(translate("paint.capReached"));
  });

  it("B-43 (fixed in Batch 7): a freehand stroke ends on window blur, so the next move queues no line", () => {
    render(<PaintInputLayer />);
    enterPaintMode();
    press(0, 0);
    windowEvent("blur");
    moveTo(5, 0);
    expect(queued()).toEqual(["0,0"]);
  });

  it("B-43: a move without the button held (lost mouseup) ends the stroke", () => {
    render(<PaintInputLayer />);
    enterPaintMode();
    press(0, 0);
    moveTo(2, 0);
    moveTo(6, 0, false, 0);
    // The button is back down (a new drag outside the map): still no line.
    moveTo(9, 0, false, 1);
    expect(queued()).toEqual(row(0, 2));
  });

  it("B-43: a right-button stroke ends when a move reports only the left button", () => {
    usePaintQueue.getState().enqueueMany([0, 1, 2, 3, 4, 5].map((dx) => ({ globalX: ORIGIN.gx + dx, globalY: ORIGIN.gy, colorIndex: 7 })));
    render(<PaintInputLayer />);
    enterPaintMode();
    press(0, 0, 2);
    moveTo(1, 0);
    moveTo(5, 0, false, 1);
    expect(queued()).toEqual(["2,0", "3,0", "4,0", "5,0"]);
  });
});

describe("PaintInputLayer right-button removal", () => {
  function queueRow(from: number, to: number) {
    usePaintQueue.getState().enqueueMany(
      Array.from({ length: to - from + 1 }, (_, i) => ({
        globalX: ORIGIN.gx + from + i,
        globalY: ORIGIN.gy,
        colorIndex: 7,
      })),
    );
  }

  it("a right press unqueues the pixel under the cursor", () => {
    queueRow(0, 4);
    render(<PaintInputLayer />);
    enterPaintMode();
    press(2, 0, 2);
    expect(queued()).toEqual(["0,0", "1,0", "3,0", "4,0"]);
  });

  it("a right drag unqueues every pixel it crosses and queues nothing new", () => {
    queueRow(0, 6);
    render(<PaintInputLayer />);
    enterPaintMode();
    press(1, 0, 2);
    moveTo(4, 0);
    moveTo(4, 3);
    release();
    expect(queued()).toEqual(["0,0", "5,0", "6,0"]);
  });

  it("a right press removes even while the line tool is on", () => {
    queueRow(0, 2);
    usePaintQueue.getState().setLineTool(true);
    render(<PaintInputLayer />);
    enterPaintMode();
    press(1, 0, 2);
    expect(queued()).toEqual(["0,0", "2,0"]);
    expect(usePaintQueue.getState().lineDragging).toBe(false);
  });
});

describe("PaintInputLayer line tool", () => {
  beforeEach(() => {
    usePaintQueue.getState().setLineTool(true);
  });

  it("a press anchors the line and marks the drag", () => {
    render(<PaintInputLayer />);
    enterPaintMode();
    press(0, 0);
    expect(queued()).toEqual(["0,0"]);
    expect(usePaintQueue.getState().lineDragging).toBe(true);
  });

  it("the preview follows the cursor and retracts pixels that fall off the line", () => {
    render(<PaintInputLayer />);
    enterPaintMode();
    press(0, 0);
    moveTo(5, 0);
    expect(queued()).toEqual(row(0, 5));
    moveTo(2, 0);
    expect(queued()).toEqual(row(0, 2));
    moveTo(0, 3);
    expect(queued()).toEqual(["0,0", "0,1", "0,2", "0,3"]);
  });

  it("never retracts pixels that were queued before the drag", () => {
    usePaintQueue.getState().enqueue({ globalX: ORIGIN.gx + 4, globalY: ORIGIN.gy, colorIndex: 7 });
    render(<PaintInputLayer />);
    enterPaintMode();
    press(0, 0);
    moveTo(6, 0);
    moveTo(1, 0);
    expect(queued()).toEqual(["0,0", "1,0", "4,0"]);
  });

  it("B-63: a pixel queued before the drag gets its own colour back when the line moves away", () => {
    usePaintQueue.getState().enqueue({ globalX: ORIGIN.gx + 4, globalY: ORIGIN.gy, colorIndex: 19 });
    usePaintQueue.getState().setSelectedColor(7);
    render(<PaintInputLayer />);
    enterPaintMode();
    press(0, 0);
    moveTo(6, 0);
    const colourAt4 = () =>
      usePaintQueue.getState().queue.find((q) => q.globalX === ORIGIN.gx + 4)!.colorIndex;
    expect(colourAt4()).toBe(7);
    moveTo(0, 3);
    expect(colourAt4()).toBe(19);
    moveTo(6, 0);
    release();
    // Released over it: the line colour stays, like painting over it.
    expect(colourAt4()).toBe(7);
  });

  it("B-63: a pre-drag pixel sent by a commit meanwhile is not queued again", () => {
    usePaintQueue.getState().enqueue({ globalX: ORIGIN.gx + 4, globalY: ORIGIN.gy, colorIndex: 19 });
    render(<PaintInputLayer />);
    enterPaintMode();
    press(0, 0);
    moveTo(6, 0);
    // A commit lands and removes the pixel at 4 from the queue.
    act(() => usePaintQueue.getState().removeAt(ORIGIN.gx + 4, ORIGIN.gy));
    moveTo(2, 0);
    expect(queued()).toEqual(row(0, 2));
  });

  it("SHIFT snaps the preview to 45°", () => {
    render(<PaintInputLayer />);
    enterPaintMode();
    press(0, 0);
    moveTo(6, 1, true);
    expect(queued()).toEqual(row(0, 6));
  });

  it("mouseup keeps the line and ends the drag", () => {
    render(<PaintInputLayer />);
    enterPaintMode();
    press(0, 0);
    moveTo(3, 0);
    release();
    expect(usePaintQueue.getState().lineDragging).toBe(false);
    moveTo(8, 0);
    expect(queued()).toEqual(row(0, 3));
  });

  it("window blur ends the line drag", () => {
    render(<PaintInputLayer />);
    enterPaintMode();
    press(0, 0);
    moveTo(2, 0);
    windowEvent("blur");
    expect(usePaintQueue.getState().lineDragging).toBe(false);
    moveTo(6, 0);
    expect(queued()).toEqual(row(0, 2));
  });
});

describe("PaintInputLayer touch strokes", () => {
  it("B-56: one finger paints nothing until it moves; the move draws the stroke from the start", () => {
    render(<PaintInputLayer />);
    enterPaintMode();
    touchStart(0, 0);
    expect(queued()).toEqual([]);
    windowEvent("touchmove", [{ clientX: 3, clientY: 0 }]);
    expect(queued()).toEqual(row(0, 3));
  });

  it("B-56: a tap (touchend without a move) queues the pixel, and the stroke ends", () => {
    render(<PaintInputLayer />);
    enterPaintMode();
    touchStart(0, 0);
    windowEvent("touchend");
    expect(queued()).toEqual(["0,0"]);
    windowEvent("touchmove", [{ clientX: 3, clientY: 0 }]);
    expect(queued()).toEqual(["0,0"]);
  });

  it("touchcancel ends the stroke; a cancelled first touch paints nothing", () => {
    render(<PaintInputLayer />);
    enterPaintMode();
    touchStart(0, 0);
    windowEvent("touchcancel");
    windowEvent("touchmove", [{ clientX: 3, clientY: 0 }]);
    expect(queued()).toEqual([]);
    touchStart(0, 0);
    windowEvent("touchmove", [{ clientX: 2, clientY: 0 }]);
    windowEvent("touchcancel");
    windowEvent("touchmove", [{ clientX: 5, clientY: 0 }]);
    expect(queued()).toEqual(row(0, 2));
  });

  it("window blur ends a touch stroke", () => {
    render(<PaintInputLayer />);
    enterPaintMode();
    touchStart(0, 0);
    windowEvent("touchmove", [{ clientX: 1, clientY: 0 }]);
    windowEvent("blur");
    windowEvent("touchmove", [{ clientX: 3, clientY: 0 }]);
    expect(queued()).toEqual(row(0, 1));
  });

  it("B-56: the first finger of a pinch queues nothing (a second finger cancels it)", () => {
    render(<PaintInputLayer />);
    enterPaintMode();
    touchStart(0, 0);
    touchStart(0, 0, 2);
    windowEvent("touchmove", [{ clientX: 3, clientY: 0 }]);
    windowEvent("touchend");
    expect(queued()).toEqual([]);
  });

  it("two fingers move the map (MapLibre's own pan) until all fingers are up", () => {
    render(<PaintInputLayer />);
    enterPaintMode();
    touchStart(0, 0);
    expect(map.dragPan.enable).not.toHaveBeenCalled();
    touchStart(0, 0, 2);
    expect(map.dragPan.enable).toHaveBeenCalledTimes(1);
    // One finger stays down: the pan goes on, nothing paints.
    act(() => map.emit("touchend", { originalEvent: { touches: [{ clientX: 0, clientY: 0 }] } }));
    expect(map.dragPan.disable).toHaveBeenCalledTimes(1);
    act(() => map.emit("touchend", { originalEvent: { touches: [] } }));
    expect(map.dragPan.disable).toHaveBeenCalledTimes(2);
    expect(queued()).toEqual([]);
    // The next single finger paints again.
    touchStart(0, 0);
    windowEvent("touchend");
    expect(queued()).toEqual(["0,0"]);
    expect(map.dragPan.enable).toHaveBeenCalledTimes(1);
  });

  it("a new single touch ends a two-finger move whose last finger went up outside the map", () => {
    render(<PaintInputLayer />);
    enterPaintMode();
    touchStart(0, 0, 2);
    // The map finger goes up while another finger is on a control.
    act(() => map.emit("touchend", { originalEvent: { touches: [{ clientX: 0, clientY: 0 }] } }));
    expect(map.dragPan.disable).toHaveBeenCalledTimes(1);
    touchStart(0, 0);
    expect(map.dragPan.disable).toHaveBeenCalledTimes(2);
  });

  it("a left press during a middle-button move starts no stroke", () => {
    render(<PaintInputLayer />);
    enterPaintMode();
    press(0, 0, 1);
    act(() => map.emit("mousedown", mapEvent(0, 0, 0)));
    expect(queued()).toEqual([]);
    release();
  });

  it("B-56: a two-finger move cancels a pending touch and ends a stroke", () => {
    render(<PaintInputLayer />);
    enterPaintMode();
    touchStart(0, 0, 2);
    expect(queued()).toEqual([]);
    touchStart(0, 0);
    windowEvent("touchmove", [
      { clientX: 3, clientY: 0 },
      { clientX: 9, clientY: 9 },
    ]);
    windowEvent("touchend");
    expect(queued()).toEqual([]);
    touchStart(0, 0);
    windowEvent("touchmove", [{ clientX: 1, clientY: 0 }]);
    windowEvent("touchmove", [
      { clientX: 3, clientY: 0 },
      { clientX: 9, clientY: 9 },
    ]);
    windowEvent("touchmove", [{ clientX: 5, clientY: 0 }]);
    expect(queued()).toEqual(row(0, 1));
  });

  it("with the line tool a finger drags a line preview (from its first move)", () => {
    usePaintQueue.getState().setLineTool(true);
    render(<PaintInputLayer />);
    enterPaintMode();
    touchStart(0, 0);
    expect(usePaintQueue.getState().lineDragging).toBe(false);
    windowEvent("touchmove", [{ clientX: 0, clientY: 2 }]);
    expect(usePaintQueue.getState().lineDragging).toBe(true);
    expect(queued()).toEqual(["0,0", "0,1", "0,2"]);
    windowEvent("touchend");
    expect(usePaintQueue.getState().lineDragging).toBe(false);
  });

  it("with the line tool a tap queues the single pixel", () => {
    usePaintQueue.getState().setLineTool(true);
    render(<PaintInputLayer />);
    enterPaintMode();
    touchStart(0, 0);
    windowEvent("touchend");
    expect(queued()).toEqual(["0,0"]);
    expect(usePaintQueue.getState().lineDragging).toBe(false);
  });

  it("refuses a touch below the native zoom", () => {
    map.getZoom.mockReturnValue(9);
    render(<PaintInputLayer />);
    enterPaintMode();
    touchStart(0, 0);
    expect(queued()).toEqual([]);
  });
});

describe("PaintInputLayer eraser on queued pixels", () => {
  it("an eraser drag takes queued pixels out of the queue and queues transparent elsewhere", () => {
    render(<PaintInputLayer />);
    enterPaintMode();
    press(0, 0);
    moveTo(2, 0);
    release();
    act(() => usePaintQueue.getState().setSelectedColor(0));
    press(1, 0);
    moveTo(4, 0);
    release();
    // 1,0 and 2,0 left the queue; 3,0 and 4,0 were never queued: transparent.
    expect(usePaintQueue.getState().queue.map((q) => [q.globalX - ORIGIN.gx, q.colorIndex])).toEqual([
      [0, 7],
      [3, 0],
      [4, 0],
    ]);
    expect(usePaintQueue.getState().queueCost).toBe(3);
  });

  it("a slow eraser drag does not queue transparent where it just took a pixel out", () => {
    render(<PaintInputLayer />);
    enterPaintMode();
    press(0, 0);
    moveTo(1, 0);
    release();
    act(() => usePaintQueue.getState().setSelectedColor(0));
    // Each move starts on the pixel the last one ended on.
    press(0, 0);
    moveTo(1, 0);
    moveTo(0, 0);
    release();
    expect(queued()).toEqual([]);
    // A second stroke over the same (now empty) place does queue transparent.
    press(0, 0);
    release();
    expect(usePaintQueue.getState().queue).toEqual([
      { globalX: ORIGIN.gx, globalY: ORIGIN.gy, colorIndex: 0, cost: 1 },
    ]);
  });

  it("an eraser tap on a phone takes the queued pixel out", () => {
    render(<PaintInputLayer />);
    enterPaintMode();
    touchStart(0, 0);
    windowEvent("touchend");
    act(() => usePaintQueue.getState().setSelectedColor(0));
    touchStart(0, 0);
    windowEvent("touchend");
    expect(queued()).toEqual([]);
  });
});

describe("PaintInputLayer undo steps", () => {
  const undo = () => act(() => void usePaintQueue.getState().undo());
  const depth = () => usePaintQueue.getState().undoStack.length;

  it("a whole mouse drag is one step", () => {
    render(<PaintInputLayer />);
    enterPaintMode();
    press(0, 0);
    release();
    press(2, 0);
    moveTo(5, 0);
    moveTo(5, 3);
    release();
    expect(depth()).toBe(2);
    undo();
    expect(queued()).toEqual(["0,0"]);
    undo();
    expect(queued()).toEqual([]);
  });

  it("a tap and a finger drag are one step each", () => {
    render(<PaintInputLayer />);
    enterPaintMode();
    touchStart(0, 0);
    windowEvent("touchend");
    touchStart(2, 0);
    windowEvent("touchmove", [{ clientX: 4, clientY: 0 }]);
    windowEvent("touchmove", [{ clientX: 6, clientY: 0 }]);
    windowEvent("touchend");
    expect(depth()).toBe(2);
    undo();
    expect(queued()).toEqual(["0,0"]);
  });

  it("a pinch (no paint) is no step", () => {
    render(<PaintInputLayer />);
    enterPaintMode();
    touchStart(0, 0);
    touchStart(0, 0, 2);
    expect(depth()).toBe(0);
    expect(usePaintQueue.getState().strokeBase).toBeNull();
  });

  it("a line drag is one step, however far the preview moved", () => {
    render(<PaintInputLayer />);
    enterPaintMode();
    press(0, 5);
    release();
    act(() => usePaintQueue.getState().setLineTool(true));
    press(0, 0);
    moveTo(6, 0);
    moveTo(3, 0);
    release();
    expect(queued()).toEqual([...row(0, 3), "0,5"].sort());
    expect(depth()).toBe(2);
    undo();
    expect(queued()).toEqual(["0,5"]);
  });

  it("a right-button removal is one step", () => {
    render(<PaintInputLayer />);
    enterPaintMode();
    press(0, 0);
    moveTo(3, 0);
    release();
    press(1, 0, 2);
    moveTo(2, 0);
    release();
    expect(queued()).toEqual(["0,0", "3,0"]);
    undo();
    expect(queued()).toEqual(row(0, 3));
  });

  it("a stroke cut short (blur, paint mode off) still ends its step", () => {
    render(<PaintInputLayer />);
    enterPaintMode();
    press(0, 0);
    moveTo(2, 0);
    act(() => {
      window.dispatchEvent(new Event("blur"));
    });
    expect(depth()).toBe(1);
    press(5, 0);
    act(() => useMapUi.getState().setPaintMode(false));
    expect(depth()).toBe(2);
    expect(usePaintQueue.getState().strokeBase).toBeNull();
  });
});

describe("PaintInputLayer brush sizes", () => {
  function signIn(level: number, charges = 100) {
    act(() =>
      useAuthStore.setState({
        user: makeUser({ pixelsPainted: Math.ceil(pixelsForLevel(level)), charges: { cooldownMs: 30_000, count: charges, max: 100, boost: null } }),
        status: "authenticated",
      }),
    );
  }
  const block = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => row(from, to, from + i)).flat().sort();

  it("a 3×3 press queues nine pixels, each one charge", () => {
    signIn(150);
    useBrush.setState({ size: 3 });
    render(<PaintInputLayer />);
    enterPaintMode();
    press(0, 0);
    expect(queued()).toEqual(block(-1, 1));
    expect(usePaintQueue.getState().queueCost).toBe(9);
  });

  it("a 5×5 drag queues a band five pixels high", () => {
    signIn(250);
    useBrush.setState({ size: 5 });
    render(<PaintInputLayer />);
    enterPaintMode();
    press(0, 0);
    moveTo(3, 0);
    expect(queued()).toEqual([-2, -1, 0, 1, 2].flatMap((dy) => row(-2, 5, dy)).sort());
  });

  it("a saved size above the player's level paints the largest size the level allows", () => {
    signIn(149);
    useBrush.setState({ size: 5 });
    const { unmount } = render(<PaintInputLayer />);
    enterPaintMode();
    press(0, 0);
    expect(queued()).toEqual(["0,0"]);
    release();
    unmount();
    act(() => usePaintQueue.getState().clear());
    signIn(150);
    render(<PaintInputLayer />);
    press(0, 0);
    expect(queued()).toEqual(block(-1, 1));
  });

  it("never queues more pixels than the charges allow", () => {
    signIn(250, 7);
    useBrush.setState({ size: 5 });
    render(<PaintInputLayer />);
    enterPaintMode();
    press(0, 0);
    expect(usePaintQueue.getState().queue).toHaveLength(7);
    expect(usePaintQueue.getState().queueCost).toBe(7);
  });

  it("the eraser and the right button use the brush size", () => {
    signIn(150);
    useBrush.setState({ size: 3 });
    render(<PaintInputLayer />);
    enterPaintMode();
    press(0, 0);
    release();
    press(10, 0);
    release();
    press(0, 0, 2);
    release();
    expect(queued()).toEqual([-1, 0, 1].flatMap((dy) => row(9, 11, dy)).sort());
    act(() => usePaintQueue.getState().toggleEraser());
    press(10, 0);
    expect(queued()).toEqual([]);
  });

  it("the line tool paints as wide as the brush", () => {
    signIn(250);
    useBrush.setState({ size: 5 });
    render(<PaintInputLayer />);
    enterPaintMode();
    act(() => usePaintQueue.getState().setLineTool(true));
    press(0, 0);
    moveTo(3, 0);
    release();
    // Four line pixels, each the centre of a 5×5 brush: columns -2..5, rows -2..2.
    const pixels = queued();
    expect(pixels).toHaveLength(8 * 5);
    expect(pixels).toEqual(expect.arrayContaining(["-2,-2", "5,2", "0,0", "3,0"]));
  });
});
