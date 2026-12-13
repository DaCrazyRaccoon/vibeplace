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

  it("has no box across the antimeridian", () => {
    expect(boxOf(at(10, 5), at(WORLD_PIXELS - 10, 9))).toBeNull();
  });

  it("a corner handle moves its two sides, a side handle only its own", () => {
    expect(resizeBox(box, "se", at(180, 260))).toEqual({ ...box, east: 180, south: 260 });
    expect(resizeBox(box, "nw", at(90, 190))).toEqual({ ...box, west: 90, north: 190 });
    expect(resizeBox(box, "e", at(120, 999))).toEqual({ ...box, east: 120 });
    expect(resizeBox(box, "n", at(-50, 210))).toEqual({ ...box, north: 210 });
  });

  it("a side stops at the opposite side and at the edge of the world", () => {
    expect(resizeBox(box, "w", at(400, 0))).toEqual({ ...box, west: 149 });
    expect(resizeBox(box, "s", at(0, 10))).toEqual({ ...box, south: 200 });
    expect(resizeBox(box, "nw", at(-5, -5))).toEqual({ ...box, west: 0, north: 0 });
    expect(resizeBox(box, "se", at(WORLD_PIXELS + 5, WORLD_PIXELS + 5))).toEqual({ ...box, east: WORLD_PIXELS - 1, south: WORLD_PIXELS - 1 });
  });

  it("puts the handles on the outer edge: corners and side middles", () => {
    expect(handleSpot(box, "nw")).toEqual({ gx: 100, gy: 200 });
    expect(handleSpot(box, "se")).toEqual({ gx: 150, gy: 230 });
    expect(handleSpot(box, "n")).toEqual({ gx: 125, gy: 200 });
    expect(handleSpot(box, "e")).toEqual({ gx: 150, gy: 215 });
    expect(new Set(RESIZE_HANDLES.map((handle) => JSON.stringify(handleSpot(box, handle)))).size).toBe(8);
  });
});
