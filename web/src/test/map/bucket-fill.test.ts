/**
 * map/bucket-fill.ts: which pixels a paint bucket fill selects, and in what
 * order. The canvas is written as rows of characters: "." is unpainted, a
 * digit is that palette colour.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@/api", async () => (await import("../components/helpers/api-mock")).apiModule());

import { WORLD_PIXELS } from "@/game/coords";
import { BucketFill, type BucketRegion } from "@/map/bucket-fill";

function region(rows: string[], gx0 = 100, gy0 = 200): BucketRegion {
  const w = rows[0]!.length;
  return { gx0, gy0, w, h: rows.length, indices: Int16Array.from(rows.join(""), (c) => (c === "." ? -1 : Number(c))) };
}
const keys = (points: Array<{ gx: number; gy: number }>, gx0 = 100, gy0 = 200) => points.map((p) => `${p.gx - gx0},${p.gy - gy0}`);
const all = (fill: BucketFill) => keys(fill.next(10_000)).sort();

describe("BucketFill", () => {
  it("starts on the pressed pixel and spreads to the nearest pixels first", () => {
    const fill = new BucketFill(region([".....", ".....", ".....", ".....", "....."]), { gx: 102, gy: 202 });
    expect(fill.source).toBe(-1);
    expect(keys(fill.next(1))).toEqual(["2,2"]);
    // The four side neighbours come before the corners, the corners before the next ring.
    expect(keys(fill.next(4)).sort()).toEqual(["1,2", "2,1", "2,3", "3,2"]);
    expect(keys(fill.next(4)).sort()).toEqual(["1,1", "1,3", "3,1", "3,3"]);
    expect(fill.done).toBe(false);
    expect(fill.next(100)).toHaveLength(16);
    expect(fill.done).toBe(true);
    expect(fill.next(5)).toEqual([]);
  });

  it("on a colour, selects only connected pixels of that colour", () => {
    const fill = new BucketFill(region(["33.3", "37.3", "33.."]), { gx: 100, gy: 200 });
    expect(fill.source).toBe(3);
    // The 3s on the right are the same colour but not connected.
    expect(all(fill)).toEqual(["0,0", "0,1", "0,2", "1,0", "1,2"]);
  });

  it("on an unpainted pixel, selects the connected unpainted area and stops at any colour", () => {
    const fill = new BucketFill(region(["..5..", "..5..", "..5.."]), { gx: 100, gy: 201 });
    expect(all(fill)).toEqual(["0,0", "0,1", "0,2", "1,0", "1,1", "1,2"]);
  });

  it("does not pass between two pixels that touch only by a corner", () => {
    const fill = new BucketFill(region(["..5", ".5.", "5.."]), { gx: 100, gy: 200 });
    expect(all(fill)).toEqual(["0,0", "0,1", "1,0"]);
  });

  it("stops at the edge of the region it was given", () => {
    const fill = new BucketFill(region(["444", "444"]), { gx: 101, gy: 200 });
    expect(fill.next(100)).toHaveLength(6);
  });

  it("wraps X around the world", () => {
    const fill = new BucketFill(region(["...."], -2, 50), { gx: 0, gy: 50 });
    expect(fill.next(10).map((p) => p.gx).sort((a, b) => a - b)).toEqual([0, 1, WORLD_PIXELS - 2, WORLD_PIXELS - 1]);
  });

  it("selects nothing for a press outside the region", () => {
    const fill = new BucketFill(region(["..."]), { gx: 500, gy: 200 });
    expect(fill.done).toBe(true);
    expect(fill.next(3)).toEqual([]);
  });
});
