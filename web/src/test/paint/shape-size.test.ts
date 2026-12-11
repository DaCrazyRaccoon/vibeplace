import { describe, expect, it } from "vitest";
import { SHAPE_FILL_MAX_PIXELS, SHAPE_MAX_SIDE, shapeExtent } from "@/components/paint/PaintInputLayer";
import { shapeSizeText } from "@/components/paint/ShapeSizeReadout";
import { toastClearance } from "@/hooks/use-toast-clearance";
import { WORLD_PIXELS } from "@/game/coords";

describe("shapeExtent", () => {
  it("counts both corners", () => {
    expect(shapeExtent({ gx: 10, gy: 10 }, { gx: 10, gy: 10 }, false, false)).toMatchObject({ w: 1, h: 1 });
    expect(shapeExtent({ gx: 10, gy: 10 }, { gx: 129, gy: 89 }, false, false)).toEqual({ w: 120, h: 80, gx: 129, gy: 89 });
    expect(shapeExtent({ gx: 100, gy: 100 }, { gx: 91, gy: 96 }, false, false)).toMatchObject({ w: 10, h: 5 });
  });
  it("stops at the side limit", () => {
    const size = shapeExtent({ gx: 1000, gy: 1000 }, { gx: 9000, gy: 1040 }, false, false);
    expect(size.w).toBe(SHAPE_MAX_SIDE);
    expect(size.h).toBe(41);
  });
  it("a filled shape stays inside the pixel limit", () => {
    const size = shapeExtent({ gx: 1000, gy: 1000 }, { gx: 1499, gy: 1499 }, false, true);
    expect(size.w * size.h).toBeLessThanOrEqual(SHAPE_FILL_MAX_PIXELS);
  });
  it("shift makes a square", () => {
    const size = shapeExtent({ gx: 50, gy: 50 }, { gx: 80, gy: 60 }, true, false);
    expect(size.w).toBe(size.h);
  });
  it("crosses the date line the short way", () => {
    const size = shapeExtent({ gx: WORLD_PIXELS - 3, gy: 500 }, { gx: 2, gy: 500 }, false, false);
    expect(size).toMatchObject({ w: 6, h: 1, gx: WORLD_PIXELS + 2 });
  });
});

describe("shapeSizeText", () => {
  it("formats both sides", () => {
    expect(shapeSizeText(120, 80)).toBe("120 × 80");
    expect(shapeSizeText(1, 1)).toBe("1 × 1");
  });
});

describe("toastClearance", () => {
  const viewport = { width: 1280, height: 800 };
  it("is 0 while the paint buttons are left of the toast column", () => {
    expect(toastClearance({ right: 400, top: 700 }, viewport)).toBe(0);
  });
  it("is the height of the buttons once they reach the column", () => {
    expect(toastClearance({ right: 600, top: 716 }, viewport)).toBe(84);
  });
});
