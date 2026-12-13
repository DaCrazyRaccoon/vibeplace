import { describe, expect, it } from "vitest";
import { BucketFill, nextSelected, type BucketRegion } from "@/map/bucket-fill";

/** A 40 x 1 strip of unpainted pixels, pressed at its left end. */
function strip(): BucketFill {
  const region: BucketRegion = { gx0: 1000, gy0: 500, w: 40, h: 1, indices: new Int16Array(40).fill(-1) };
  return new BucketFill(region, { gx: 1000, gy: 500 });
}
const all = (points: Array<{ gx: number; gy: number }>) => points;
/** Easy paint that wants only every tenth pixel. */
const tenth = (points: Array<{ gx: number; gy: number }>) => points.filter((p) => p.gx % 10 === 9);

describe("bucket step", () => {
  it("without a filter it takes exactly the pixels of the step", () => {
    const { picked, scanned } = nextSelected(strip(), 5, all);
    expect(picked.map((p) => p.gx)).toEqual([1000, 1001, 1002, 1003, 1004]);
    expect(scanned).toBe(5);
  });

  it("reads past the pixels the filter drops, so the step is still full", () => {
    const fill = strip();
    const { picked, scanned } = nextSelected(fill, 3, tenth);
    expect(picked.map((p) => p.gx)).toEqual([1009, 1019, 1029]);
    expect(scanned).toBe(30);
    expect(nextSelected(fill, 3, tenth).picked.map((p) => p.gx)).toEqual([1039]);
    expect(fill.done).toBe(true);
    expect(nextSelected(fill, 3, tenth)).toEqual({ picked: [], scanned: 0 });
  });

  it("reads no more than the scan limit in one step", () => {
    const fill = strip();
    expect(nextSelected(fill, 3, () => [], 16)).toEqual({ picked: [], scanned: 16 });
    expect(fill.done).toBe(false);
  });
});
