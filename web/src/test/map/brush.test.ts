/** src/map/brush.ts: unlock levels, the saved size and the pixels a brush covers. */
import { beforeEach, describe, expect, it } from "vitest";
import { BRUSH_SIZES, BRUSH_SIZE_STORAGE_KEY, brushPoints, effectiveBrushSize, maxBrushSize, readStoredBrushSize, useBrush } from "@/map/brush";
import { WORLD_PIXELS } from "@/game/coords";
import { pixelsForLevel } from "@/game/levels";
import { installLocalStorage } from "../components/helpers/dom";

/** The first pixel count that shows as this level. */
const atLevel = (level: number) => Math.ceil(pixelsForLevel(level));

const keys = (points: Array<{ gx: number; gy: number }>) => points.map((p) => `${p.gx},${p.gy}`);

beforeEach(() => {
  installLocalStorage();
  window.localStorage.clear();
  useBrush.setState({ size: 1 });
});

describe("maxBrushSize", () => {
  it("gives 1×1 below level 150, 3×3 from level 150 and 5×5 from level 250", () => {
    expect(maxBrushSize(0)).toBe(1);
    expect(maxBrushSize(atLevel(100))).toBe(1);
    expect(maxBrushSize(atLevel(150) - 1)).toBe(1);
    expect(maxBrushSize(atLevel(150))).toBe(3);
    expect(maxBrushSize(atLevel(250) - 1)).toBe(3);
    expect(maxBrushSize(atLevel(250))).toBe(5);
    expect(maxBrushSize(atLevel(4000))).toBe(5);
  });

  it("asks for a higher level than the line tool for every wide brush", () => {
    for (const brush of BRUSH_SIZES) if (brush.size > 1) expect(brush.level).toBeGreaterThan(100);
  });
});

describe("effectiveBrushSize", () => {
  it("holds a picked size to what the level allows", () => {
    expect(effectiveBrushSize(5, 0)).toBe(1);
    expect(effectiveBrushSize(5, atLevel(150))).toBe(3);
    expect(effectiveBrushSize(5, atLevel(250))).toBe(5);
    expect(effectiveBrushSize(1, atLevel(250))).toBe(1);
  });
});

describe("the saved size", () => {
  it("is 1 when nothing usable is saved", () => {
    expect(readStoredBrushSize()).toBe(1);
    for (const bad of ["9", "2", "big"]) {
      window.localStorage.setItem(BRUSH_SIZE_STORAGE_KEY, bad);
      expect(readStoredBrushSize()).toBe(1);
    }
  });

  it("setSize saves the size for the next visit", () => {
    useBrush.getState().setSize(5);
    expect(useBrush.getState().size).toBe(5);
    expect(readStoredBrushSize()).toBe(5);
  });

  it("setSize still works when storage refuses the write", () => {
    const real = Object.getOwnPropertyDescriptor(window, "localStorage")!;
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      value: { getItem: () => null, setItem: () => { throw new Error("denied"); } },
    });
    try {
      useBrush.getState().setSize(3);
      expect(useBrush.getState().size).toBe(3);
    } finally {
      Object.defineProperty(window, "localStorage", real);
    }
  });
});

describe("brushPoints", () => {
  it("returns the points as they are for 1×1", () => {
    const points = [{ gx: 5, gy: 5 }];
    expect(brushPoints(points, 1)).toBe(points);
  });

  it("3×3 covers the point and its eight neighbours", () => {
    expect(keys(brushPoints([{ gx: 10, gy: 20 }], 3)).sort()).toEqual(
      ["9,19", "10,19", "11,19", "9,20", "10,20", "11,20", "9,21", "10,21", "11,21"].sort(),
    );
  });

  it("5×5 covers 25 pixels with the point in the centre", () => {
    const out = brushPoints([{ gx: 10, gy: 20 }], 5);
    expect(out).toHaveLength(25);
    expect(Math.min(...out.map((p) => p.gx))).toBe(8);
    expect(Math.max(...out.map((p) => p.gx))).toBe(12);
    expect(Math.min(...out.map((p) => p.gy))).toBe(18);
    expect(Math.max(...out.map((p) => p.gy))).toBe(22);
  });

  it("gives each pixel once when stroke points overlap", () => {
    const out = brushPoints([{ gx: 10, gy: 20 }, { gx: 11, gy: 20 }], 3);
    expect(out).toHaveLength(12);
    expect(new Set(keys(out)).size).toBe(12);
  });

  it("wraps X around the world and leaves out rows outside it", () => {
    expect(keys(brushPoints([{ gx: 0, gy: 0 }], 3)).sort()).toEqual(
      [`${WORLD_PIXELS - 1},0`, "0,0", "1,0", `${WORLD_PIXELS - 1},1`, "0,1", "1,1"].sort(),
    );
    expect(brushPoints([{ gx: WORLD_PIXELS - 1, gy: WORLD_PIXELS - 1 }], 5)).toHaveLength(15);
  });
});
