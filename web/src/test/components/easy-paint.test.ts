/**
 * src/components/map/easy-paint.ts: with Easy paint on a stroke selects only
 * the pixels where a template wants the selected colour. The template's
 * pixels come from templates/analysis.ts; its pixel work (raster.ts) is
 * mocked, so no canvas is needed.
 */
import { renderHook, act } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { quantizeTemplate, readCanvasRegion } = vi.hoisted(() => ({ quantizeTemplate: vi.fn(), readCanvasRegion: vi.fn() }));

vi.mock("@/templates/raster", () => ({ quantizeTemplate, readCanvasRegion }));

import { JUST_PAINTED_MS, easyPaintOn, easyPaintPixels, setEasyPaint, useEasyPaint } from "@/components/map/easy-paint";
import { PALETTE } from "@/game/palette";
import { usePaintQueue } from "@/map/paint-queue";
import { measureTemplate, templateGrid } from "@/templates/analysis";
import { normalizeTemplate, type Template } from "@/templates/model";
import { initTemplates, useTemplates } from "@/templates/store";
import { memoryStorage } from "@/templates/storage";

const RED = 7;
const TEAL = 15;
const PNG = "data:image/png;base64,iVBORw0KGgo=";

const template = (id: string, overrides: Partial<Template> = {}): Template =>
  normalizeTemplate({ id, name: id, image: PNG, naturalW: 5, naturalH: 1, gx: 1, gy: 1, w: 5, h: 1, updatedAt: 1, ...overrides })!;

/** Templates in the list, their grids ready. Every one wants `grid` (5 x 1). */
async function show(grid: number[], ...templates: Template[]) {
  quantizeTemplate.mockResolvedValue(Int16Array.from(grid));
  await initTemplates(memoryStorage(templates, true));
  await Promise.all(templates.map(templateGrid));
}

function canvas(...colors: Array<number | null>): Uint8ClampedArray {
  const out = new Uint8ClampedArray(colors.length * 4);
  colors.forEach((index, p) => {
    if (index != null) out.set([...PALETTE[index]!.rgba.slice(0, 3), 255], p * 4);
  });
  return out;
}

const points = [1, 2, 3, 4, 5].map((gx) => ({ gx, gy: 1 }));

beforeEach(() => {
  quantizeTemplate.mockReset();
  readCanvasRegion.mockReset();
});

describe("easyPaintOn / useEasyPaint", () => {
  it("is on while at least one shown template has Easy paint on", () => {
    expect(easyPaintOn([])).toBe(false);
    expect(easyPaintOn([{ easyPaint: false, visible: true }])).toBe(false);
    expect(easyPaintOn([{ easyPaint: true, visible: false }])).toBe(false);
    expect(
      easyPaintOn([
        { easyPaint: false, visible: true },
        { easyPaint: true, visible: true },
      ]),
    ).toBe(true);
  });

  it("the hook follows the template list", async () => {
    await show([RED, RED, RED, RED, RED], template("a"));
    const { result } = renderHook(() => useEasyPaint());
    expect(result.current).toBe(false);
    act(() => useTemplates.getState().update("a", { easyPaint: true }));
    expect(result.current).toBe(true);
    act(() => useTemplates.getState().update("a", { visible: false }));
    expect(result.current).toBe(false);
  });
});

describe("setEasyPaint", () => {
  it("is false, and changes nothing, when there is no shown template to turn it on for", async () => {
    expect(setEasyPaint(true)).toBe(false);
    await show([RED, RED, RED, RED, RED], template("hidden", { visible: false }));
    expect(setEasyPaint(true)).toBe(false);
    expect(useTemplates.getState().templates[0]!.easyPaint).toBe(false);
  });

  it("turns it on for every shown template, and off everywhere", async () => {
    await show([RED, RED, RED, RED, RED], template("a", { sortOrder: 0 }), template("b", { sortOrder: 1 }), template("hidden", { visible: false, sortOrder: 2 }));
    expect(setEasyPaint(true)).toBe(true);
    expect(useTemplates.getState().templates.map((t) => t.easyPaint)).toEqual([true, true, false]);
    expect(setEasyPaint(false)).toBe(true);
    expect(useTemplates.getState().templates.map((t) => t.easyPaint)).toEqual([false, false, false]);
  });

  it("a template added while it is on gets it too, so a stroke over it selects pixels", async () => {
    await show([TEAL, TEAL, TEAL, TEAL, TEAL], template("old", { gx: 100, sortOrder: 1 }));
    expect(setEasyPaint(true)).toBe(true);
    const added = useTemplates.getState().add({ name: "new", image: PNG, naturalW: 5, naturalH: 1, gx: 1, gy: 1, w: 5, h: 1, sortOrder: 0 } as never);
    expect(useTemplates.getState().templates.find((t) => t.id === added.id)!.easyPaint).toBe(true);
    await templateGrid(useTemplates.getState().templates.find((t) => t.id === added.id)!);
    expect(easyPaintPixels(points, TEAL)).toHaveLength(5);
  });

  it("a template shown again while it is on gets it too, but turning it off is left alone", async () => {
    await show([RED, RED, RED, RED, RED], template("a"), template("b", { visible: false }));
    setEasyPaint(true);
    useTemplates.getState().update("b", { visible: true });
    expect(useTemplates.getState().templates.find((t) => t.id === "b")!.easyPaint).toBe(true);
    setEasyPaint(false);
    expect(useTemplates.getState().templates.map((t) => t.easyPaint)).toEqual([false, false]);
  });

  it("turning it off always works, even with no template", () => {
    expect(setEasyPaint(false)).toBe(true);
  });
});

describe("easyPaintPixels", () => {
  it("is null while no shown template has it on: the stroke paints as usual", async () => {
    expect(easyPaintPixels(points, RED)).toBeNull();
    await show([RED, RED, RED, RED, RED], template("a"));
    expect(easyPaintPixels(points, RED)).toBeNull();
    useTemplates.getState().update("a", { easyPaint: true, visible: false });
    expect(easyPaintPixels(points, RED)).toBeNull();
  });

  it("selects only the pixels where the template wants the selected colour and the canvas lacks it", async () => {
    await show([RED, RED, -1, TEAL, RED], template("a", { easyPaint: true }));
    readCanvasRegion.mockResolvedValue(canvas(null, RED, null, null, TEAL));
    await measureTemplate("a");
    // Red selected: the pixel that is already red, the empty one and the teal one stay out.
    expect(easyPaintPixels(points, RED)).toEqual([
      { globalX: 1, globalY: 1, colorIndex: RED },
      { globalX: 5, globalY: 1, colorIndex: RED },
    ]);
    // Teal selected: only the teal pixel. Never the other colours of the stroke.
    expect(easyPaintPixels(points, TEAL)).toEqual([{ globalX: 4, globalY: 1, colorIndex: TEAL }]);
    // A colour the template does not have here: nothing.
    expect(easyPaintPixels(points, 19)).toEqual([]);
  });

  it("selects nothing outside the template", async () => {
    await show([RED, RED, RED, RED, RED], template("a", { easyPaint: true }));
    expect(easyPaintPixels([{ gx: 0, gy: 1 }, { gx: 6, gy: 1 }, { gx: 3, gy: 2 }], RED)).toEqual([]);
  });

  it("paints for the template on top only: one underneath is never painted through it", async () => {
    // "plain" lies on top and has it off; "easy" under it has it on and is fully covered here.
    await show([RED, RED, RED, RED, RED], template("plain", { sortOrder: 0 }), template("easy", { easyPaint: true, gx: 3, sortOrder: 1 }));
    expect(easyPaintPixels(points, RED)).toEqual([]);
  });

  it("paints for the template on top where two overlap", async () => {
    await show([RED, RED, RED, RED, RED], template("easy", { easyPaint: true, gx: 3, sortOrder: 0 }), template("plain", { sortOrder: 1 }));
    expect(easyPaintPixels(points, RED)).toEqual([
      { globalX: 3, globalY: 1, colorIndex: RED },
      { globalX: 4, globalY: 1, colorIndex: RED },
      { globalX: 5, globalY: 1, colorIndex: RED },
    ]);
  });

  it("leaves out the colours the template leaves out", async () => {
    await show([RED, TEAL, RED, TEAL, RED], template("a", { easyPaint: true, disabled: [TEAL] }));
    expect(easyPaintPixels(points, TEAL)).toEqual([]);
    expect(easyPaintPixels(points, RED)).toHaveLength(3);
  });
});

describe("pixels painted a moment ago", () => {
  afterEach(() => {
    usePaintQueue.setState({ queue: [], queueCost: 0, committing: false });
  });

  const stroke = [
    { gx: 1, gy: 1 },
    { gx: 2, gy: 1 },
  ];

  /** One commit: `sent` went to the server, `refused` stayed queued. */
  function commit(sent: Array<{ globalX: number; globalY: number; colorIndex: number; cost: number }>, refused: typeof sent = []) {
    usePaintQueue.setState({ queue: [...sent, ...refused], queueCost: sent.length + refused.length });
    usePaintQueue.setState({ committing: true });
    usePaintQueue.setState({ queue: refused, queueCost: refused.length, committing: false });
  }

  it("are not selected again until the measurement has had time to see them", async () => {
    vi.useFakeTimers();
    await show([RED, RED, RED, RED, RED], template("a", { easyPaint: true }));
    // The server took the first pixel; the second stays queued.
    commit([{ globalX: 1, globalY: 1, colorIndex: RED, cost: 1 }], [{ globalX: 2, globalY: 1, colorIndex: RED, cost: 1 }]);
    expect(easyPaintPixels(stroke, RED)).toEqual([{ globalX: 2, globalY: 1, colorIndex: RED }]);
    vi.advanceTimersByTime(JUST_PAINTED_MS);
    expect(easyPaintPixels(stroke, RED)).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(easyPaintPixels(stroke, RED)).toHaveLength(2);
  });

  it("a pixel painted in another colour is still selected", async () => {
    vi.useFakeTimers();
    await show([RED, RED, RED, RED, RED], template("a", { easyPaint: true, gx: 11, gy: 11 }));
    commit([{ globalX: 11, globalY: 11, colorIndex: TEAL, cost: 1 }]);
    expect(easyPaintPixels([{ gx: 11, gy: 11 }], RED)).toEqual([{ globalX: 11, globalY: 11, colorIndex: RED }]);
  });

  it("a queue change that is not a commit marks nothing", async () => {
    vi.useFakeTimers();
    await show([RED, RED, RED, RED, RED], template("a", { easyPaint: true, gx: 21, gy: 21 }));
    // Queued and then undone, never sent.
    usePaintQueue.setState({ queue: [{ globalX: 21, globalY: 21, colorIndex: RED, cost: 1 }], queueCost: 1 });
    usePaintQueue.setState({ queue: [], queueCost: 0 });
    expect(easyPaintPixels([{ gx: 21, gy: 21 }], RED)).toHaveLength(1);
  });
});
