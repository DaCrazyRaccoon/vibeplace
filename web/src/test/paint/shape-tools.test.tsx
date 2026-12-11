/**
 * The rectangle and ellipse paint tools: the drag in PaintInputLayer, the
 * tool switches of the paint queue, and the toolbar buttons (ShapeTools).
 * Same fake map as PaintInputLayer.test.tsx: a drag is written in world
 * pixels from ORIGIN.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { useRef } from "react";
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
import { PaintInputLayer, SHAPE_FILL_MAX_PIXELS, SHAPE_MAX_SIDE, shapeBetween, type Point } from "@/components/paint/PaintInputLayer";
import { ShapeTools } from "@/components/paint/ShapeTools";
import { useToolHotkeys } from "@/components/paint/use-tool-hotkeys";
import {
  SHAPE_FILLED_STORAGE_KEY,
  toggleBrushTool,
  toggleBucketTool,
  toggleEraserTool,
  toggleLineTool,
  toggleShapeTool,
  usePaintQueue,
} from "@/map/paint-queue";
import { useMapUi } from "@/components/map/map-ui-store";
import { useAuthStore } from "@/stores/auth";
import { useBrush } from "@/map/brush";
import { LINE_TOOL_LEVEL, SHAPE_TOOL_LEVEL } from "@/game/tool-unlocks";
import { WORLD_PIXELS, globalPixelToLngLat } from "@/game/coords";
import { pixelsForLevel } from "@/game/levels";
import { translate } from "@/i18n";
import { createFakeMap, resetMapContext, type FakeMap } from "../components/helpers/map-mock";
import { installLocalStorage } from "../components/helpers/dom";
import { makeUser, resetPaintStores } from "./helpers";

const toastMock = vi.mocked(toast);
const ORIGIN = { gx: 1_024_500, gy: 1_024_400 };
const at = (gx: number, gy: number) => globalPixelToLngLat(gx + 0.5, gy + 0.5);
const p = (gx: number, gy: number): Point => ({ gx, gy });

/** The queue as rows of "X" and "." in a w×h box whose top-left is ORIGIN + (ox, oy). */
function drawn(w: number, h: number, ox = 0, oy = 0): string[] {
  const set = new Set(usePaintQueue.getState().queue.map((q) => `${q.globalX - ORIGIN.gx - ox},${q.globalY - ORIGIN.gy - oy}`));
  return Array.from({ length: h }, (_, y) => Array.from({ length: w }, (_, x) => (set.has(`${x},${y}`) ? "X" : ".")).join(""));
}
const queueLength = () => usePaintQueue.getState().queue.length;

let map: FakeMap;
let heldButtons = 0;

function press(dx: number, dy: number, button = 0) {
  heldButtons = button === 2 ? 2 : 1;
  act(() =>
    map.emit("mousedown", {
      lngLat: at(ORIGIN.gx + dx, ORIGIN.gy + dy),
      originalEvent: { button, clientX: dx, clientY: dy, preventDefault: vi.fn() },
      preventDefault: vi.fn(),
    }),
  );
}
function moveTo(dx: number, dy: number, shiftKey = false) {
  act(() => {
    window.dispatchEvent(new MouseEvent("mousemove", { clientX: dx, clientY: dy, shiftKey, buttons: heldButtons }));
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
}
function touchStart(dx: number, dy: number, fingers = 1) {
  const touches = Array.from({ length: fingers }, () => ({ clientX: dx, clientY: dy }));
  act(() => map.emit("touchstart", { lngLat: at(ORIGIN.gx + dx, ORIGIN.gy + dy), originalEvent: { touches } }));
}
function startPainting(kind: "rect" | "ellipse", filled = false) {
  usePaintQueue.getState().setShapeTool(kind);
  usePaintQueue.getState().setShapeFilled(filled);
  render(<PaintInputLayer />);
  act(() => useMapUi.getState().setPaintMode(true));
}

beforeEach(() => {
  installLocalStorage();
  resetPaintStores();
  usePaintQueue.setState({ shapeFilled: false });
  useBrush.setState({ size: 1 });
  heldButtons = 0;
  map = createFakeMap({ zoom: 12 });
  map.unproject.mockImplementation(([x, y]) => at(ORIGIN.gx + x, ORIGIN.gy + y));
  resetMapContext(map);
  vi.clearAllMocks();
});

describe("unlock level", () => {
  it("shapes unlock with the line tool", () => {
    expect(SHAPE_TOOL_LEVEL).toBe(LINE_TOOL_LEVEL);
    expect(SHAPE_MAX_SIDE).toBe(500);
    expect(SHAPE_FILL_MAX_PIXELS).toBe(40_000);
  });
});

describe("shapeBetween", () => {
  it("a rectangle outline between two corners, any direction", () => {
    expect(shapeBetween("rect", p(10, 10), p(13, 12), false, false)).toHaveLength(10);
    expect(shapeBetween("rect", p(13, 12), p(10, 10), false, false)).toHaveLength(10);
    expect(shapeBetween("rect", p(10, 10), p(13, 12), false, true)).toHaveLength(12);
  });

  it("SHIFT makes a square from the longer side", () => {
    const square = shapeBetween("rect", p(100, 100), p(105, 102), true, true);
    expect(square).toHaveLength(36);
    expect(Math.max(...square.map((q) => q.gy))).toBe(105);
  });

  it("caps a side at 500 pixels and a filled shape at 40,000 pixels, with a hint", () => {
    const outline = shapeBetween("rect", p(1000, 1000), p(3000, 1010), false, false);
    expect(Math.max(...outline.map((q) => q.gx)) - 1000 + 1).toBe(SHAPE_MAX_SIDE);
    expect(toastMock.info).toHaveBeenCalledWith(translate("paint.shape.max", { max: SHAPE_MAX_SIDE }), { id: "shape-max" });
    const filled = shapeBetween("rect", p(1000, 1000), p(1400, 1400), false, true);
    expect(filled.length).toBeLessThanOrEqual(SHAPE_FILL_MAX_PIXELS);
    expect(filled).toHaveLength(200 * 200);
  });

  it("takes the short way across the antimeridian and wraps; no pixel twice", () => {
    const points = shapeBetween("rect", p(WORLD_PIXELS - 2, 50), p(1, 52), false, true);
    expect(points).toHaveLength(12);
    expect(new Set(points.map((q) => q.gx))).toEqual(new Set([WORLD_PIXELS - 2, WORLD_PIXELS - 1, 0, 1]));
    expect(new Set(points.map((q) => `${q.gx},${q.gy}`)).size).toBe(12);
  });

  it("stops at the top and bottom of the world", () => {
    const top = shapeBetween("ellipse", p(100, 3), p(110, 0), true, true);
    expect(Math.min(...top.map((q) => q.gy))).toBe(0);
    const bottom = shapeBetween("rect", p(100, WORLD_PIXELS - 3), p(104, WORLD_PIXELS - 1), true, false);
    expect(Math.max(...bottom.map((q) => q.gy))).toBe(WORLD_PIXELS - 1);
  });
});

describe("PaintInputLayer shape drags", () => {
  it("a press anchors the shape; the drag previews a rectangle outline and follows the cursor", () => {
    startPainting("rect");
    press(0, 0);
    expect(drawn(1, 1)).toEqual(["X"]);
    expect(usePaintQueue.getState().lineDragging).toBe(true);
    moveTo(4, 3);
    expect(drawn(5, 4)).toEqual(["XXXXX", "X...X", "X...X", "XXXXX"]);
    // Smaller again: the pixels that fell off leave the queue.
    moveTo(2, 2);
    expect(drawn(5, 4)).toEqual(["XXX..", "X.X..", "XXX..", "....."]);
    release();
    expect(usePaintQueue.getState().lineDragging).toBe(false);
    moveTo(9, 9);
    expect(queueLength()).toBe(8);
  });

  it("drags up and left from the anchor too", () => {
    startPainting("rect");
    press(0, 0);
    moveTo(-3, -2);
    expect(drawn(4, 3, -3, -2)).toEqual(["XXXX", "X..X", "XXXX"]);
  });

  it("filled rectangle", () => {
    startPainting("rect", true);
    press(0, 0);
    moveTo(3, 2);
    expect(drawn(4, 3)).toEqual(["XXXX", "XXXX", "XXXX"]);
  });

  it("ellipse outline and filled", () => {
    startPainting("ellipse");
    press(0, 0);
    moveTo(4, 4);
    expect(drawn(5, 5)).toEqual([".XXX.", "X...X", "X...X", "X...X", ".XXX."]);
    release();
    act(() => usePaintQueue.getState().clear());
    act(() => usePaintQueue.getState().setShapeFilled(true));
    press(0, 0);
    moveTo(4, 4);
    expect(drawn(5, 5)).toEqual([".XXX.", "XXXXX", "XXXXX", "XXXXX", ".XXX."]);
  });

  it("SHIFT constrains to a square and a circle", () => {
    startPainting("rect");
    press(0, 0);
    moveTo(4, 1, true);
    expect(drawn(5, 5)).toEqual(["XXXXX", "X...X", "X...X", "X...X", "XXXXX"]);
    moveTo(4, 1, false);
    expect(drawn(5, 5)).toEqual(["XXXXX", "XXXXX", ".....", ".....", "....."]);
  });

  it("the whole shape is one undo step", () => {
    startPainting("rect");
    act(() => {
      usePaintQueue.getState().enqueue({ globalX: ORIGIN.gx + 20, globalY: ORIGIN.gy, colorIndex: 7 });
    });
    press(0, 0);
    moveTo(5, 5);
    moveTo(3, 3);
    release();
    expect(queueLength()).toBe(13);
    act(() => {
      usePaintQueue.getState().undo();
    });
    expect(queueLength()).toBe(1);
  });

  it("a pixel queued before the drag stays, and gets its own colour back when the shape moves away", () => {
    usePaintQueue.getState().enqueue({ globalX: ORIGIN.gx + 3, globalY: ORIGIN.gy, colorIndex: 19 });
    usePaintQueue.getState().setSelectedColor(7);
    startPainting("rect");
    const colourAt3 = () => usePaintQueue.getState().queue.find((q) => q.globalX === ORIGIN.gx + 3 && q.globalY === ORIGIN.gy)?.colorIndex;
    press(0, 0);
    moveTo(5, 2);
    expect(colourAt3()).toBe(7);
    moveTo(1, 1);
    expect(colourAt3()).toBe(19);
    expect(queueLength()).toBe(5);
  });

  it("the brush widens an outline, not a filled shape", () => {
    useAuthStore.setState({ user: makeUser({ pixelsPainted: pixelsForLevel(300), charges: { cooldownMs: 30_000, count: 5000, max: 5000, boost: null } }) });
    useBrush.setState({ size: 3 });
    startPainting("rect");
    press(0, 0);
    moveTo(9, 9);
    // A 10×10 outline with a 3×3 brush: the 12×12 box without its 6×6 inside.
    expect(queueLength()).toBe(144 - 36);
    release();
    act(() => usePaintQueue.getState().clear());
    act(() => usePaintQueue.getState().setShapeFilled(true));
    press(0, 0);
    moveTo(9, 9);
    expect(queueLength()).toBe(100);
  });

  it("stops at the available charges and says so, like a line", () => {
    useAuthStore.setState({ user: makeUser({ pixelsPainted: pixelsForLevel(SHAPE_TOOL_LEVEL), charges: { cooldownMs: 30_000, count: 10, max: 10, boost: null } }) });
    startPainting("rect", true);
    press(0, 0);
    moveTo(5, 5);
    expect(queueLength()).toBe(10);
    expect(toastMock.warning).toHaveBeenCalledWith(translate("paint.capReached"));
  });

  it("with the transparent colour a shape queues erasing pixels, as a line does", () => {
    startPainting("rect");
    act(() => usePaintQueue.getState().setSelectedColor(0));
    act(() => usePaintQueue.getState().setShapeTool("rect"));
    press(0, 0);
    moveTo(2, 2);
    expect(usePaintQueue.getState().queue.every((q) => q.colorIndex === 0)).toBe(true);
    expect(queueLength()).toBe(8);
  });

  it("the right button still removes queued pixels while a shape tool is on", () => {
    startPainting("rect", true);
    press(0, 0);
    moveTo(2, 2);
    release();
    press(1, 1, 2);
    release();
    expect(drawn(3, 3)).toEqual(["XXX", "X.X", "XXX"]);
  });

  it("touch: one finger drags the shape; a tap queues one pixel; a second finger ends it", () => {
    startPainting("ellipse");
    touchStart(0, 0);
    expect(queueLength()).toBe(0);
    windowEvent("touchmove", [{ clientX: 4, clientY: 4 }]);
    expect(drawn(5, 5)).toEqual([".XXX.", "X...X", "X...X", "X...X", ".XXX."]);
    windowEvent("touchend");
    expect(usePaintQueue.getState().lineDragging).toBe(false);
    expect(usePaintQueue.getState().undoStack).toHaveLength(1);

    act(() => usePaintQueue.getState().clear());
    touchStart(8, 8);
    windowEvent("touchend");
    expect(queueLength()).toBe(1);

    act(() => usePaintQueue.getState().clear());
    touchStart(0, 0);
    windowEvent("touchmove", [{ clientX: 3, clientY: 3 }]);
    windowEvent("touchmove", [
      { clientX: 3, clientY: 3 },
      { clientX: 9, clientY: 9 },
    ]);
    windowEvent("touchmove", [{ clientX: 6, clientY: 6 }]);
    // The pinch ended the drag: the last move changed nothing.
    expect(drawn(4, 4)).toEqual([".XX.", "X..X", "X..X", ".XX."]);
  });
});

describe("tool switches", () => {
  const tools = () => {
    const { lineTool, bucketTool, shapeTool, eraser } = usePaintQueue.getState();
    return { lineTool, bucketTool, shapeTool, eraser, paintMode: useMapUi.getState().paintMode };
  };

  it("a shape tool turns paint mode on; the same shape again turns it off; the other shape switches", () => {
    toggleShapeTool("rect");
    expect(tools()).toEqual({ lineTool: false, bucketTool: false, shapeTool: "rect", eraser: false, paintMode: true });
    toggleShapeTool("ellipse");
    expect(tools()).toMatchObject({ shapeTool: "ellipse", paintMode: true });
    toggleShapeTool("ellipse");
    expect(tools()).toMatchObject({ shapeTool: null, paintMode: false });
  });

  it("line, bucket, brush and shapes exclude each other", () => {
    toggleShapeTool("rect");
    toggleLineTool();
    expect(tools()).toMatchObject({ lineTool: true, shapeTool: null });
    toggleShapeTool("ellipse");
    expect(tools()).toMatchObject({ lineTool: false, shapeTool: "ellipse" });
    toggleBucketTool();
    expect(tools()).toMatchObject({ bucketTool: true, shapeTool: null });
    toggleShapeTool("rect");
    expect(tools()).toMatchObject({ bucketTool: false, shapeTool: "rect" });
    toggleBrushTool();
    expect(tools()).toMatchObject({ shapeTool: null, paintMode: true });
  });

  it("the eraser replaces a shape tool and a second eraser toggle brings it back", () => {
    toggleShapeTool("ellipse");
    toggleEraserTool();
    expect(tools()).toMatchObject({ eraser: true, shapeTool: null, paintMode: true });
    toggleEraserTool();
    expect(tools()).toMatchObject({ eraser: false, shapeTool: "ellipse", paintMode: true });
  });

  it("a shape tool turns the eraser off", () => {
    toggleEraserTool();
    toggleShapeTool("rect");
    expect(tools()).toMatchObject({ eraser: false, shapeTool: "rect" });
  });

  it("the filled choice is remembered on this device", () => {
    usePaintQueue.getState().setShapeFilled(true);
    expect(window.localStorage.getItem(SHAPE_FILLED_STORAGE_KEY)).toBe("1");
    usePaintQueue.getState().setShapeFilled(false);
    expect(window.localStorage.getItem(SHAPE_FILLED_STORAGE_KEY)).toBe("0");
  });
});

function Toolbar({ level, compact = false }: { level: number; compact?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useToolHotkeys(ref);
  return (
    <div ref={ref}>
      <ShapeTools level={level} compact={compact} />
    </div>
  );
}

describe("ShapeTools buttons", () => {
  it("locked below the level: dimmed, aria-disabled, a toast on click, nothing switches", () => {
    render(<Toolbar level={SHAPE_TOOL_LEVEL - 1} />);
    const buttons = screen.getAllByRole("button", { name: "Shapes unlock at level 100" });
    expect(buttons).toHaveLength(3);
    for (const button of buttons) {
      expect(button).toHaveAttribute("aria-disabled", "true");
      expect(button).toHaveClass("opacity-50");
      fireEvent.click(button);
    }
    expect(toastMock.info).toHaveBeenCalledTimes(3);
    expect(toastMock.info).toHaveBeenCalledWith("Shapes unlock at level 100", { id: "shape-locked" });
    expect(usePaintQueue.getState()).toMatchObject({ shapeTool: null, shapeFilled: false });
    expect(useMapUi.getState().paintMode).toBe(false);
  });

  it("unlocked: rectangle and circle toggle their tool; the filled button toggles the choice", () => {
    render(<Toolbar level={SHAPE_TOOL_LEVEL} />);
    const rect = screen.getByRole("button", { name: "Rectangle (R)" });
    const circle = screen.getByRole("button", { name: "Circle (O)" });
    const filled = screen.getByRole("button", { name: "Filled shapes (F)" });
    expect(rect).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(rect);
    expect(usePaintQueue.getState().shapeTool).toBe("rect");
    expect(useMapUi.getState().paintMode).toBe(true);
    expect(rect).toHaveAttribute("aria-pressed", "true");
    expect(rect).toHaveAttribute("title", "Rectangle on");
    fireEvent.click(circle);
    expect(usePaintQueue.getState().shapeTool).toBe("ellipse");
    expect(rect).toHaveAttribute("aria-pressed", "false");
    expect(circle).toHaveAttribute("title", "Circle on");
    fireEvent.click(filled);
    expect(usePaintQueue.getState().shapeFilled).toBe(true);
    expect(filled).toHaveAttribute("aria-pressed", "true");
    expect(filled).toHaveAttribute("title", "Filled shapes on");
    fireEvent.click(circle);
    expect(useMapUi.getState().paintMode).toBe(false);
  });

  it("hotkeys R, O and F press the buttons", () => {
    render(<Toolbar level={SHAPE_TOOL_LEVEL} />);
    fireEvent.keyDown(window, { key: "r" });
    expect(usePaintQueue.getState().shapeTool).toBe("rect");
    fireEvent.keyDown(window, { key: "o" });
    expect(usePaintQueue.getState().shapeTool).toBe("ellipse");
    fireEvent.keyDown(window, { key: "F" });
    expect(usePaintQueue.getState().shapeFilled).toBe(true);
  });

  it("a phone has one button that opens the three choices", () => {
    render(<Toolbar level={SHAPE_TOOL_LEVEL} compact />);
    const trigger = screen.getByRole("button", { name: "Shapes" });
    expect(trigger).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole("button", { name: "Filled" }));
    expect(usePaintQueue.getState().shapeFilled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Circle" }));
    expect(usePaintQueue.getState().shapeTool).toBe("ellipse");
    expect(useMapUi.getState().paintMode).toBe(true);
    expect(screen.queryByRole("button", { name: "Circle" })).toBeNull();
    expect(screen.getByRole("button", { name: "Shapes" })).toHaveAttribute("aria-pressed", "true");
  });

  it("a phone's button is locked below the level and opens nothing", () => {
    render(<Toolbar level={1} compact />);
    const trigger = screen.getByRole("button", { name: "Shapes unlock at level 100" });
    fireEvent.click(trigger);
    expect(toastMock.info).toHaveBeenCalledWith("Shapes unlock at level 100", { id: "shape-locked" });
    expect(screen.queryByRole("button", { name: "Circle" })).toBeNull();
  });
});
