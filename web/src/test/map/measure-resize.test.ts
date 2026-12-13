import { describe, expect, it } from "vitest";
import { WORLD_PIXELS } from "@/game/coords";
import { RESIZE_HANDLES, boxOf, handleSpot, resizeBox } from "@/map/measure-resize";

const box = { west: 100, north: 200, east: 149, south: 229 };
const at = (globalX: number, globalY: number) => ({ globalX, globalY });

describe("measure resize", () => {
  it("makes one box from two corners in any order", () => {
    expect(boxOf(at(149, 200), at(100, 229))).toEqual(box);
    expect(boxOf(at(100, 229), at(149, 200))).toEqual(box);
  });


  it("a corner handle moves its two sides, a side handle only its own", () => {
    expect(resizeBox(box, "se", at(180, 260))).toEqual({ ...box, east: 180, south: 260 });
    expect(resizeBox(box, "nw", at(90, 190))).toEqual({ ...box, west: 90, north: 190 });
    expect(resizeBox(box, "e", at(120, 999))).toEqual({ ...box, east: 120 });
    expect(resizeBox(box, "n", at(-50, 210))).toEqual({ ...box, north: 210 });
  });

  it("a side stops at the opposite side, and top and bottom at the edge of the world", () => {
    expect(resizeBox(box, "w", at(400, 0))).toEqual({ ...box, west: 149 });
    expect(resizeBox(box, "s", at(0, 10))).toEqual({ ...box, south: 200 });
    expect(resizeBox(box, "n", at(0, -5))).toEqual({ ...box, north: 0 });
    expect(resizeBox(box, "s", at(0, WORLD_PIXELS + 5))).toEqual({ ...box, south: WORLD_PIXELS - 1 });
  });

  it("puts the handles on the outer edge: corners and side middles", () => {
    expect(handleSpot(box, "nw")).toEqual({ gx: 100, gy: 200 });
    expect(handleSpot(box, "se")).toEqual({ gx: 150, gy: 230 });
    expect(handleSpot(box, "n")).toEqual({ gx: 125, gy: 200 });
    expect(handleSpot(box, "e")).toEqual({ gx: 150, gy: 215 });
    expect(new Set(RESIZE_HANDLES.map((handle) => JSON.stringify(handleSpot(box, handle)))).size).toBe(8);
  });

  describe("across the edge of the world", () => {
    const W = 2_048_000;
    it("reads two corners on either side as one narrow box", () => {
      expect(boxOf({ globalX: W - 10, globalY: 5 }, { globalX: 20, globalY: 9 })).toEqual({ west: W - 10, east: W + 20, north: 5, south: 9 });
    });
    it("pulls the east side over the edge and back", () => {
      const box = { west: W - 10, east: W - 5, north: 0, south: 4 };
      const over = resizeBox(box, "e", { globalX: 30, globalY: 2 });
      expect(over).toEqual({ ...box, east: W + 30 });
      expect(resizeBox(over, "e", { globalX: W - 3, globalY: 2 })).toEqual({ ...box, east: W - 3 });
    });
    it("pulls the west side over the edge, keeping west inside the world", () => {
      const box = { west: 5, east: 40, north: 0, south: 4 };
      expect(resizeBox(box, "w", { globalX: W - 20, globalY: 2 })).toEqual({ west: W - 20, east: W + 40, north: 0, south: 4 });
    });
    it("puts the handles of a crossing box on its own sides", () => {
      const box = boxOf({ globalX: W - 10, globalY: 0 }, { globalX: 20, globalY: 9 });
      expect(handleSpot(box, "e").gx).toBe(W + 21);
      expect(handleSpot(box, "w").gx).toBe(W - 10);
    });
  });
});
