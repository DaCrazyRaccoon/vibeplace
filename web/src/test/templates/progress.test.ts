/** templates/progress.ts: what a template wants per pixel and how much the canvas has. */
import { describe, expect, it } from "vitest";
import { PALETTE } from "@/game/palette";
import { stepMissing, computeProgress, indicesFromRgba, paletteIndexOf, progressPercent, withoutColors } from "@/templates/progress";

const RED = 7;
const WHITE = 5;
const BLACK = 1;
const TEAL = 15;

/** RGBA of palette colours; null: an unpainted pixel. */
function rgba(...colors: Array<number | null>): Uint8ClampedArray {
  const out = new Uint8ClampedArray(colors.length * 4);
  colors.forEach((index, p) => {
    if (index == null) return;
    const [r, g, b] = PALETTE[index]!.rgba;
    out.set([r, g, b, 255], p * 4);
  });
  return out;
}

describe("paletteIndexOf / indicesFromRgba", () => {
  it("finds exact palette colours and the nearest one otherwise", () => {
    const memo = new Map<number, number>();
    expect(paletteIndexOf(237, 28, 36, memo)).toBe(RED);
    expect(paletteIndexOf(236, 29, 35, memo)).toBe(RED);
    expect(paletteIndexOf(254, 254, 254, memo)).toBe(WHITE);
    // Black is the palette's black, never the transparent entry (also 0,0,0).
    expect(paletteIndexOf(0, 0, 0, memo)).toBe(BLACK);
  });

  it("gives -1 for pixels at or below the alpha cut-off", () => {
    const pixels = rgba(RED, RED, RED, WHITE);
    pixels[3] = 0;
    pixels[7] = 128;
    pixels[11] = 129;
    expect([...indicesFromRgba(pixels)]).toEqual([-1, -1, RED, WHITE]);
  });
});

describe("withoutColors", () => {
  it("returns the same array when no colour is left out", () => {
    const indices = Int16Array.from([RED, WHITE, -1]);
    expect(withoutColors(indices, [])).toBe(indices);
  });

  it("blanks the left-out colours in a copy", () => {
    const indices = Int16Array.from([RED, WHITE, -1, RED, BLACK]);
    const out = withoutColors(indices, [RED, TEAL]);
    expect([...out]).toEqual([-1, WHITE, -1, -1, BLACK]);
    expect([...indices]).toEqual([RED, WHITE, -1, RED, BLACK]);
  });
});

describe("computeProgress", () => {
  it("counts correct, missing and wrong pixels", () => {
    const target = Int16Array.from([RED, RED, RED, WHITE, WHITE, BLACK]);
    const canvas = rgba(RED, null, WHITE, WHITE, RED, BLACK);
    const progress = computeProgress(target, canvas);
    expect(progress.total).toBe(6);
    expect(progress.correct).toBe(3);
    expect(progress.missing).toBe(1);
    expect(progress.wrong).toBe(2);
    expect([...progress.correctMask]).toEqual([1, 0, 0, 1, 0, 1]);
  });

  it("ignores the pixels the template does not want, whatever the canvas has", () => {
    const target = Int16Array.from([-1, RED, -1, -1]);
    const progress = computeProgress(target, rgba(RED, RED, null, WHITE));
    expect(progress).toMatchObject({ total: 1, correct: 1, missing: 0, wrong: 0 });
    expect([...progress.correctMask]).toEqual([0, 1, 0, 0]);
    expect(progress.colors).toEqual([{ index: RED, total: 1, correct: 1 }]);
  });

  it("treats a canvas pixel at the alpha cut-off as unpainted", () => {
    const canvas = rgba(RED, RED);
    canvas[3] = 128;
    canvas[7] = 129;
    expect(computeProgress(Int16Array.from([RED, RED]), canvas)).toMatchObject({ correct: 1, missing: 1, wrong: 0 });
  });

  it("lists every colour, most pixels left first, then by palette index", () => {
    //                              red x4 (1 right), white x2 (0 right), black x3 (3 right), teal x2 (0 right)
    const target = Int16Array.from([RED, RED, RED, RED, WHITE, WHITE, BLACK, BLACK, BLACK, TEAL, TEAL]);
    const canvas = rgba(RED, null, null, WHITE, null, RED, BLACK, BLACK, BLACK, null, null);
    expect(computeProgress(target, canvas).colors).toEqual([
      { index: RED, total: 4, correct: 1 },
      { index: WHITE, total: 2, correct: 0 },
      { index: TEAL, total: 2, correct: 0 },
      { index: BLACK, total: 3, correct: 3 },
    ]);
  });

  it("counts a canvas colour that is only near a palette colour as that colour", () => {
    const canvas = Uint8ClampedArray.from([236, 29, 35, 255]);
    expect(computeProgress(Int16Array.from([RED]), canvas).correct).toBe(1);
  });

  it("is empty for an empty template", () => {
    const progress = computeProgress(new Int16Array(0), new Uint8ClampedArray(0));
    expect(progress).toMatchObject({ total: 0, correct: 0, missing: 0, wrong: 0, colors: [] });
    expect(progress.correctMask).toHaveLength(0);
  });

  it("drops left-out colours from the totals", () => {
    const target = withoutColors(Int16Array.from([RED, WHITE, WHITE]), [WHITE]);
    expect(computeProgress(target, rgba(null, null, null))).toMatchObject({ total: 1, missing: 1 });
  });
});

describe("stepMissing", () => {
  // Colour 3 at 0, 2, 4, 6; pixel 2 is already right.
  const target = Int16Array.from([3, 1, 3, -1, 3, 1, 3]);
  const mask = Uint8Array.from([0, 0, 1, 0, 0, 0, 0]);

  it("walks the missing pixels in reading order and wraps", () => {
    expect(stepMissing(target, mask, 3, null)).toEqual({ p: 0, at: 1, count: 3 });
    expect(stepMissing(target, mask, 3, 0)).toEqual({ p: 4, at: 2, count: 3 });
    expect(stepMissing(target, mask, 3, 4)).toEqual({ p: 6, at: 3, count: 3 });
    expect(stepMissing(target, mask, 3, 6)).toEqual({ p: 0, at: 1, count: 3 });
  });

  it("walks backwards and wraps", () => {
    expect(stepMissing(target, mask, 3, null, true)).toEqual({ p: 6, at: 3, count: 3 });
    expect(stepMissing(target, mask, 3, 6, true)).toEqual({ p: 4, at: 2, count: 3 });
    expect(stepMissing(target, mask, 3, 0, true)).toEqual({ p: 6, at: 3, count: 3 });
  });

  it("goes on from a pixel painted since the last visit", () => {
    // The cursor sat on pixel 2, now correct: next is the first gap after it.
    expect(stepMissing(target, mask, 3, 2)).toEqual({ p: 4, at: 2, count: 3 });
  });

  it("gives nothing for a finished colour or one with too many left", () => {
    expect(stepMissing(target, Uint8Array.from([1, 0, 1, 0, 1, 0, 1]), 3, null)).toBeNull();
    expect(stepMissing(target, mask, 3, null, false, 2)).toBeNull();
    expect(stepMissing(target, mask, 3, null, false, 3)).not.toBeNull();
  });
});

describe("progressPercent", () => {
  it("is 0 for a template with no pixels", () => {
    expect(progressPercent({ total: 0, correct: 0 })).toBe(0);
  });

  it("is the whole percent painted", () => {
    expect(progressPercent({ total: 200, correct: 0 })).toBe(0);
    expect(progressPercent({ total: 200, correct: 1 })).toBe(0);
    expect(progressPercent({ total: 200, correct: 101 })).toBe(50);
    expect(progressPercent({ total: 3, correct: 2 })).toBe(66);
  });

  it("is never 100 while a pixel is left", () => {
    expect(progressPercent({ total: 1_000_000, correct: 999_999 })).toBe(99);
    expect(progressPercent({ total: 1_000_000, correct: 1_000_000 })).toBe(100);
    expect(progressPercent({ total: 1, correct: 1 })).toBe(100);
  });
});

describe("missingStepLimit", () => {
  it("is 100 pixels or a quarter of the colour, whichever is higher", async () => {
    const { missingStepLimit, stepMissing } = await import("@/templates/progress");
    expect(missingStepLimit(10)).toBe(100);
    expect(missingStepLimit(400)).toBe(100);
    expect(missingStepLimit(401)).toBe(100);
    expect(missingStepLimit(1000)).toBe(250);
    expect(missingStepLimit(40_002)).toBe(10_000);
    // 1,000 pixels of one colour: 250 missing may be stepped through, 251 may not.
    const target = new Int16Array(1000).fill(5);
    const mask = new Uint8Array(1000).fill(1);
    mask.fill(0, 0, 250);
    expect(stepMissing(target, mask, 5, null)).toEqual({ p: 0, at: 1, count: 250 });
    mask[250] = 0;
    expect(stepMissing(target, mask, 5, null)).toBeNull();
  });
});
