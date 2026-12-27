/**
 * templates/analysis.ts: what the shown templates want at a world pixel and
 * how far each one is painted. The pixel work (raster.ts) is mocked, so no
 * canvas is needed: a template's grid and the canvas under it are given here.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { quantizeTemplate, readCanvasRegion } = vi.hoisted(() => ({ quantizeTemplate: vi.fn(), readCanvasRegion: vi.fn() }));

vi.mock("@/templates/raster", () => ({ quantizeTemplate, readCanvasRegion }));

import { WORLD_PIXELS } from "@/game/coords";
import { PALETTE } from "@/game/palette";
import { colorTotals, dropRuntime, measureTemplate, notePainted, resetAnalysisForTests, templateColorAt, templateGrid, stepMissingPixel, templateTargetAt } from "@/templates/analysis";
import { normalizeTemplate, type Template } from "@/templates/model";
import { resetTemplatesForTests, useTemplates } from "@/templates/store";

const RED = 7;
const WHITE = 5;
const BLACK = 1;
const NONE = { target: -1, correct: false };

/** The grid each image "decodes" to, by image data URL. */
const grids = new Map<string, number[]>();
let imageCount = 0;

/** A template whose pixels want `grid` (row by row, -1: none). */
function template(id: string, w: number, h: number, grid: number[], overrides: Partial<Template> = {}): Template {
  const image = `data:image/png;base64,${btoa(`image-${++imageCount}`)}`;
  grids.set(image, grid);
  return normalizeTemplate({ id, name: id, image, naturalW: w, naturalH: h, gx: 100, gy: 200, w, h, updatedAt: 1, ...overrides })!;
}

const show = (...templates: Template[]) => useTemplates.setState({ templates });

/** RGBA of palette colours; null: an unpainted pixel. */
function canvas(...colors: Array<number | null>): Uint8ClampedArray {
  const out = new Uint8ClampedArray(colors.length * 4);
  colors.forEach((index, p) => {
    if (index != null) out.set([...PALETTE[index]!.rgba.slice(0, 3), 255], p * 4);
  });
  return out;
}

beforeEach(() => {
  resetTemplatesForTests();
  resetAnalysisForTests();
  grids.clear();
  quantizeTemplate.mockReset();
  readCanvasRegion.mockReset();
  quantizeTemplate.mockImplementation(async (t: Pick<Template, "image">) => {
    const grid = grids.get(t.image);
    if (!grid) throw new Error("image could not be decoded");
    return Int16Array.from(grid);
  });
  readCanvasRegion.mockImplementation(async (_gx: number, _gy: number, w: number, h: number) => new Uint8ClampedArray(w * h * 4));
});

describe("templateTargetAt", () => {
  it("asks for the grid once and answers nothing until it is ready", async () => {
    const t = template("a", 2, 1, [RED, WHITE]);
    show(t);
    expect(templateTargetAt(100, 200)).toEqual(NONE);
    expect(templateTargetAt(101, 200)).toEqual(NONE);
    await vi.waitFor(() => expect(templateTargetAt(100, 200)).toEqual({ target: RED, correct: false }));
    expect(templateTargetAt(101, 200)).toEqual({ target: WHITE, correct: false });
    expect(quantizeTemplate).toHaveBeenCalledTimes(1);
  });

  it("maps a world pixel to the template's pixel, row by row", async () => {
    const t = template("a", 2, 2, [RED, WHITE, BLACK, -1]);
    show(t);
    await templateGrid(t);
    expect(templateTargetAt(100, 200).target).toBe(RED);
    expect(templateTargetAt(101, 200).target).toBe(WHITE);
    expect(templateTargetAt(100, 201).target).toBe(BLACK);
    // A pixel the image leaves empty.
    expect(templateTargetAt(101, 201)).toEqual(NONE);
    // Outside on every side.
    for (const [gx, gy] of [
      [99, 200],
      [102, 200],
      [100, 199],
      [100, 202],
    ] as const) {
      expect(templateTargetAt(gx, gy)).toEqual(NONE);
    }
  });

  it("follows a template across the edge of the world", async () => {
    const t = template("a", 4, 1, [RED, WHITE, BLACK, RED], { gx: WORLD_PIXELS - 2 });
    show(t);
    await templateGrid(t);
    expect(templateTargetAt(WORLD_PIXELS - 2, 200).target).toBe(RED);
    expect(templateTargetAt(WORLD_PIXELS - 1, 200).target).toBe(WHITE);
    expect(templateTargetAt(0, 200).target).toBe(BLACK);
    expect(templateTargetAt(1, 200).target).toBe(RED);
    expect(templateTargetAt(2, 200)).toEqual(NONE);
  });

  it("ignores hidden templates and the one being placed", async () => {
    const hidden = template("hidden", 1, 1, [RED], { visible: false });
    const placed = template("placed", 1, 1, [WHITE]);
    const below = template("below", 1, 1, [BLACK]);
    show(hidden, placed, below);
    await Promise.all([hidden, placed, below].map(templateGrid));
    useTemplates.setState({ placing: { id: "placed", gx: 100, gy: 200, w: 1, h: 1, opacity: 0.7, aspectLock: true, isNew: false } });
    expect(templateTargetAt(100, 200).target).toBe(BLACK);
    useTemplates.setState({ placing: null });
    expect(templateTargetAt(100, 200).target).toBe(WHITE);
    show(hidden);
    expect(templateTargetAt(100, 200)).toEqual(NONE);
  });

  it("the first template in the list with a pixel there wins", async () => {
    const top = template("top", 3, 1, [RED, -1, WHITE], { disabled: [WHITE] });
    const bottom = template("bottom", 3, 1, [BLACK, BLACK, BLACK]);
    show(top, bottom);
    await Promise.all([top, bottom].map(templateGrid));
    expect(templateTargetAt(100, 200).target).toBe(RED);
    // Empty in the top one, and a colour the top one leaves out: the next template answers.
    expect(templateTargetAt(101, 200).target).toBe(BLACK);
    expect(templateTargetAt(102, 200).target).toBe(BLACK);
    show(bottom, top);
    expect(templateTargetAt(100, 200).target).toBe(BLACK);
  });

  it("with easyOnly, answers for the template on top, and only when it has Easy paint on", async () => {
    const yellow = template("yellow", 2, 1, [WHITE, -1], { easyPaint: true });
    const red = template("red", 3, 1, [RED, RED, RED], { easyPaint: true });
    show(yellow, red);
    await Promise.all([yellow, red].map(templateGrid));
    // Covered by the template on top: its colour, never the one underneath.
    expect(templateTargetAt(100, 200, true).target).toBe(WHITE);
    // A hole in the top one, and beside it: the template underneath shows and answers.
    expect(templateTargetAt(101, 200, true).target).toBe(RED);
    expect(templateTargetAt(102, 200, true).target).toBe(RED);
    // Easy paint off on the top one: its pixels are left alone, the rest still answers.
    show({ ...yellow, easyPaint: false }, red);
    expect(templateTargetAt(100, 200, true)).toEqual(NONE);
    expect(templateTargetAt(101, 200, true).target).toBe(RED);
    expect(templateTargetAt(100, 200).target).toBe(WHITE);
    // Off on the one underneath: only the top one answers.
    show(yellow, { ...red, easyPaint: false });
    expect(templateTargetAt(100, 200, true).target).toBe(WHITE);
    expect(templateTargetAt(101, 200, true)).toEqual(NONE);
    // A hidden template covers nothing.
    show({ ...yellow, visible: false }, red);
    expect(templateTargetAt(100, 200, true).target).toBe(RED);
  });

  it("makes a new grid when the template is resized or gets another image", async () => {
    const t = template("a", 2, 1, [RED, WHITE]);
    show(t);
    await templateGrid(t);
    const wider = { ...t, w: 3 };
    grids.set(t.image, [BLACK, BLACK, BLACK]);
    show(wider);
    // The old grid no longer fits: nothing until the new one is there.
    expect(templateTargetAt(100, 200)).toEqual(NONE);
    await templateGrid(wider);
    expect(templateTargetAt(102, 200).target).toBe(BLACK);
  });

  it("skips a template whose image cannot be read", async () => {
    const broken = template("broken", 1, 1, [RED]);
    grids.delete(broken.image);
    const fine = template("fine", 1, 1, [WHITE]);
    show(broken, fine);
    await templateGrid(fine);
    expect(templateTargetAt(100, 200).target).toBe(WHITE);
    await expect(templateGrid(broken)).rejects.toThrow();
    expect(templateTargetAt(100, 200).target).toBe(WHITE);
  });

  it("forgets a dropped template's grid", async () => {
    const t = template("a", 1, 1, [RED]);
    show(t);
    await templateGrid(t);
    expect(templateTargetAt(100, 200).target).toBe(RED);
    dropRuntime("a");
    expect(templateTargetAt(100, 200)).toEqual(NONE);
  });
});

describe("measureTemplate", () => {
  it("publishes the progress and marks the pixels the canvas already has", async () => {
    const t = template("a", 2, 2, [RED, RED, WHITE, -1], { gx: 300, gy: 400 });
    show(t);
    readCanvasRegion.mockResolvedValue(canvas(RED, null, BLACK, RED));
    await measureTemplate("a");
    expect(readCanvasRegion).toHaveBeenCalledWith(300, 400, 2, 2);
    const progress = useTemplates.getState().progress.a!;
    expect(progress).toMatchObject({ total: 3, correct: 1, missing: 1, wrong: 1 });
    expect(progress.colors).toEqual([
      { index: WHITE, total: 1, correct: 0 },
      { index: RED, total: 2, correct: 1 },
    ]);
    expect(typeof progress.at).toBe("number");
    expect("correctMask" in progress).toBe(false);
    expect(templateTargetAt(300, 400)).toEqual({ target: RED, correct: true });
    expect(templateTargetAt(301, 400)).toEqual({ target: RED, correct: false });
    expect(templateTargetAt(300, 401)).toEqual({ target: WHITE, correct: false });
  });

  it("leaves the left-out colours out of the progress", async () => {
    const t = template("a", 3, 1, [RED, WHITE, WHITE], { disabled: [WHITE] });
    show(t);
    readCanvasRegion.mockResolvedValue(canvas(RED, null, null));
    await measureTemplate("a");
    expect(useTemplates.getState().progress.a).toMatchObject({ total: 1, correct: 1, missing: 0 });
  });

  it("counts the left-out colours beside the progress, so the list can keep them in place", async () => {
    const t = template("a", 3, 1, [RED, BLACK, BLACK], { disabled: [BLACK] });
    show(t);
    readCanvasRegion.mockResolvedValue(canvas(RED, BLACK, null));
    await measureTemplate("a");
    const progress = useTemplates.getState().progress.a!;
    expect(progress).toMatchObject({ total: 1, correct: 1, colors: [{ index: RED, total: 1, correct: 1 }] });
    expect(progress.everyColor).toEqual([
      { index: BLACK, total: 2, correct: 1 },
      { index: RED, total: 1, correct: 1 },
    ]);
    // With nothing left out the progress already has every colour.
    show({ ...t, disabled: [] });
    await measureTemplate("a");
    expect(useTemplates.getState().progress.a).not.toHaveProperty("everyColor");
  });

  it("counts only the pixels an outline mode draws, per colour too", async () => {
    // 5 x 5 red with one white pixel in the middle: 16 border pixels, 8 around the white one.
    const pixels = Array.from({ length: 25 }, (_, p) => (p === 12 ? WHITE : RED));
    const t = template("a", 5, 5, pixels);
    show(t);
    // Painted: the top row and the inner ring's first pixel.
    readCanvasRegion.mockResolvedValue(canvas(...pixels.map((_, p) => (p < 5 || p === 6 ? RED : null))));
    const seen = () => useTemplates.getState().progress.a!;
    await measureTemplate("a");
    expect(seen()).toMatchObject({ outline: "off", total: 25, correct: 6 });

    useTemplates.getState().setSettings({ outline: "outer" });
    await measureTemplate("a");
    expect(seen()).toMatchObject({ outline: "outer", total: 16, correct: 5, colors: [{ index: RED, total: 16, correct: 5 }] });
    const outer = colorTotals(t, Int16Array.from(pixels), "outer");
    expect([outer[RED], outer[WHITE]]).toEqual([16, 0]);
    // Going to a missing pixel stays on the outline; Easy paint still knows the pixels inside.
    expect(stepMissingPixel(t, RED)).toMatchObject({ count: 11 });
    expect(stepMissingPixel(t, WHITE)).toBeNull();
    expect(templateTargetAt(101, 201)).toEqual({ target: RED, correct: true });

    useTemplates.getState().setSettings({ outline: "all" });
    await measureTemplate("a");
    expect(seen()).toMatchObject({ total: 25, correct: 6 });
  });

  it("with an outline mode, a colour left out keeps a count and gives its neighbours an edge", async () => {
    const pixels = Array.from({ length: 25 }, (_, p) => (p === 12 ? WHITE : RED));
    const t = template("a", 5, 5, pixels, { disabled: [WHITE] });
    show(t);
    useTemplates.getState().setSettings({ outline: "outer" });
    await measureTemplate("a");
    expect(useTemplates.getState().progress.a!.colors).toEqual([{ index: RED, total: 24, correct: 0 }]);
    expect(colorTotals(t, Int16Array.from(pixels), "outer")[RED]).toBe(24);
    useTemplates.getState().setSettings({ outline: "all" });
    await measureTemplate("a");
    expect(useTemplates.getState().progress.a!.everyColor).toEqual([
      { index: RED, total: 24, correct: 0 },
      { index: WHITE, total: 1, correct: 0 },
    ]);
  });

  it("knows the pixels just painted before the canvas is read again", async () => {
    const t = template("a", 2, 1, [RED, RED]);
    show(t);
    readCanvasRegion.mockResolvedValue(canvas(null, RED));
    await measureTemplate("a");
    notePainted([
      { globalX: 100, globalY: 200, colorIndex: RED },
      { globalX: 101, globalY: 200, colorIndex: BLACK },
      { globalX: 5, globalY: 5, colorIndex: RED },
    ]);
    expect(templateTargetAt(100, 200).correct).toBe(true);
    expect(templateTargetAt(101, 200).correct).toBe(false);
  });

  it("a measurement stops counting once the template moves or its colours change", async () => {
    const t = template("a", 1, 1, [RED]);
    show(t);
    readCanvasRegion.mockResolvedValue(canvas(RED));
    await measureTemplate("a");
    expect(templateTargetAt(100, 200)).toEqual({ target: RED, correct: true });
    show({ ...t, gx: 500 });
    expect(templateTargetAt(500, 200)).toEqual({ target: RED, correct: false });
    show({ ...t, disabled: [WHITE] });
    expect(templateTargetAt(100, 200)).toEqual({ target: RED, correct: false });
    await measureTemplate("a");
    expect(templateTargetAt(100, 200)).toEqual({ target: RED, correct: true });
  });

  it("publishes nothing for a template that changed while the canvas was read", async () => {
    const t = template("a", 1, 1, [RED]);
    show(t);
    let release!: (value: Uint8ClampedArray) => void;
    readCanvasRegion.mockReturnValue(new Promise<Uint8ClampedArray>((resolve) => (release = resolve)));
    const job = measureTemplate("a");
    await vi.waitFor(() => expect(readCanvasRegion).toHaveBeenCalled());
    show({ ...t, gx: 500 });
    release(canvas(RED));
    await job;
    expect(useTemplates.getState().progress.a).toBeUndefined();
    expect(templateTargetAt(500, 200)).toEqual({ target: RED, correct: false });
  });

  it("does nothing for a template that is not in the list", async () => {
    await measureTemplate("missing");
    expect(quantizeTemplate).not.toHaveBeenCalled();
    expect(readCanvasRegion).not.toHaveBeenCalled();
    expect(useTemplates.getState().progress).toEqual({});
  });

  it("runs one job at a time, and a failed one does not stop the next", async () => {
    const a = template("a", 1, 1, [RED]);
    const b = template("b", 1, 1, [WHITE], { gx: 300 });
    show(a, b);
    let active = 0;
    let most = 0;
    readCanvasRegion.mockImplementation(async (gx: number) => {
      most = Math.max(most, ++active);
      await new Promise((resolve) => setTimeout(resolve, 1));
      active--;
      if (gx === 100) throw new Error("tile could not be read");
      return canvas(WHITE);
    });
    const first = measureTemplate("a");
    const second = measureTemplate("b");
    await expect(first).rejects.toThrow("tile could not be read");
    await second;
    expect(most).toBe(1);
    expect(useTemplates.getState().progress.a).toBeUndefined();
    expect(useTemplates.getState().progress.b).toMatchObject({ total: 1, correct: 1 });
  });
});

describe("templateColorAt", () => {
  it("is the colour the first shown template draws there, waiting for its grid", async () => {
    const top = template("top", 2, 1, [RED, -1]);
    const bottom = template("bottom", 2, 1, [BLACK, WHITE]);
    show(top, bottom);
    expect(await templateColorAt(100, 200)).toBe(RED);
    expect(await templateColorAt(101, 200)).toBe(WHITE);
    expect(await templateColorAt(102, 200)).toBeNull();
    expect(await templateColorAt(100, 201)).toBeNull();
  });

  it("ignores hidden templates, the one being placed and left-out colours", async () => {
    const hidden = template("hidden", 1, 1, [RED], { visible: false });
    const placed = template("placed", 1, 1, [WHITE]);
    const leftOut = template("left out", 1, 1, [BLACK], { disabled: [BLACK] });
    show(hidden, placed, leftOut);
    useTemplates.setState({ placing: { id: "placed", gx: 100, gy: 200, w: 1, h: 1, opacity: 0.7, aspectLock: true, isNew: false } });
    expect(await templateColorAt(100, 200)).toBeNull();
    useTemplates.setState({ placing: null });
    expect(await templateColorAt(100, 200)).toBe(WHITE);
  });

  it("does not need Easy paint", async () => {
    show(template("a", 1, 1, [RED], { easyPaint: false }));
    expect(await templateColorAt(100, 200)).toBe(RED);
  });

  it("passes over a template whose image cannot be read", async () => {
    const broken = template("broken", 1, 1, [RED]);
    grids.delete(broken.image);
    show(broken, template("fine", 1, 1, [WHITE]));
    expect(await templateColorAt(100, 200)).toBe(WHITE);
    show(broken);
    expect(await templateColorAt(100, 200)).toBeNull();
  });
});

describe("Easy paint with an outline mode", () => {
  it("wants only the pixels the mode draws, and a template below shows through", async () => {
    show(template("a", 3, 3, Array(9).fill(RED), { easyPaint: true }));
    templateTargetAt(100, 200);
    await vi.waitFor(() => expect(templateTargetAt(101, 201, true).target).toBe(RED));
    useTemplates.setState((s) => ({ settings: { ...s.settings, outline: "outer" } }));
    expect(templateTargetAt(100, 200, true).target).toBe(RED);
    expect(templateTargetAt(101, 201, true)).toEqual(NONE);
    // The rest of the page still knows the whole template.
    expect(templateTargetAt(101, 201).target).toBe(RED);
  });
});
