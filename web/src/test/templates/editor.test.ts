/**
 * templates/editor.ts: the image editor's arithmetic. Any picture becomes
 * the chosen palette colours, exactly, so the template reads them back.
 */
import { describe, expect, it } from "vitest";
import { PALETTE } from "@/game/palette";
import { TEMPLATE_LIMITS } from "@/templates/model";
import { indicesFromRgba } from "@/templates/progress";
import { ALL_COLORS, COLOR_SETS, DITHERS, colorSet, ditherRgba, editedSize, matchColorSet } from "@/templates/editor";

const BLACK = 1;
const WHITE = 5;

/** A w × h picture of one colour, or of whatever `at` says per pixel. */
function picture(w: number, h: number, at: (x: number, y: number) => [number, number, number, number]): Uint8ClampedArray {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data.set(at(x, y), (y * w + x) * 4);
  return data;
}

describe("ditherRgba", () => {
  it("gives every opaque pixel one of the chosen colours and clears the rest, for every dither", () => {
    for (const dither of DITHERS) {
      const data = picture(16, 16, (x, y) => [x * 16, y * 16, (x + y) * 8, x === 3 ? 100 : 255]);
      ditherRgba(data, 16, 16, [BLACK, WHITE], dither, 1);
      const indices = indicesFromRgba(data);
      for (let p = 0; p < indices.length; p++) {
        if (p % 16 === 3) expect(data.slice(p * 4, p * 4 + 4), dither).toEqual(new Uint8ClampedArray(4));
        else expect([BLACK, WHITE], dither).toContain(indices[p]);
      }
    }
  });

  it("without a dither takes the nearest chosen colour", () => {
    const data = picture(2, 1, (x) => (x === 0 ? [20, 20, 20, 255] : [240, 240, 240, 255]));
    ditherRgba(data, 2, 1, [BLACK, WHITE], "none", 1);
    expect([...indicesFromRgba(data)]).toEqual([BLACK, WHITE]);
  });

  it("a dither mixes two colours to stand for the one between them", () => {
    const [br, bg, bb] = PALETTE[BLACK]!.rgba;
    const [wr, wg, wb] = PALETTE[WHITE]!.rgba;
    const mid = (): [number, number, number, number] => [(br + wr) / 2, (bg + wg) / 2, (bb + wb) / 2, 255];
    for (const dither of ["floyd", "bayer8"] as const) {
      const data = picture(32, 32, mid);
      ditherRgba(data, 32, 32, [BLACK, WHITE], dither, 1);
      const white = [...indicesFromRgba(data)].filter((index) => index === WHITE).length;
      expect(white / 1024, dither).toBeGreaterThan(0.35);
      expect(white / 1024, dither).toBeLessThan(0.65);
    }
  });

  it("a colour the palette cannot reach does not smear over what follows it", () => {
    // 60 rows of pure blue, then 20 of mid gray, in black, white, indigo and gray.
    const w = 40;
    const data = new Uint8ClampedArray(w * 80 * 4);
    for (let p = 0; p < w * 80; p++) data.set(p < w * 60 ? [0, 0, 255, 255] : [120, 120, 120, 255], p * 4);
    for (const dither of ["floyd", "stucki", "atkinson"] as const) {
      const out = data.slice();
      ditherRgba(out, w, 80, [BLACK, WHITE, 3, 21], dither, 1);
      const late = indicesFromRgba(out).slice(w * 66);
      expect(late.filter((index) => index === 3).length / late.length, dither).toBeGreaterThan(0.95);
    }
  });

  it("a picture already in palette colours comes out unchanged, for every error diffusion", () => {
    const data = new Uint8ClampedArray(32 * 32 * 4);
    // Dark Gray beside Dark Slate: the closest pair of the palette.
    for (let p = 0; p < 1024; p++) data.set((p >> 2) % 2 ? [60, 60, 60, 255] : [51, 57, 65, 255], p * 4);
    for (const dither of ["floyd", "atkinson", "jjn", "stucki", "burkes", "sierra", "sierraLite"] as const) {
      const out = data.slice();
      ditherRgba(out, 32, 32, ALL_COLORS, dither, 1);
      expect(out, dither).toEqual(data);
    }
  });

  it("at strength 0 a dither is the nearest colour", () => {
    const flat = picture(8, 8, () => [120, 120, 120, 255]);
    const plain = Uint8ClampedArray.from(flat);
    ditherRgba(flat, 8, 8, [BLACK, WHITE], "floyd", 0);
    ditherRgba(plain, 8, 8, [BLACK, WHITE], "none", 1);
    expect(flat).toEqual(plain);
  });

  it("leaves the picture alone with no colours", () => {
    const data = picture(2, 2, () => [9, 9, 9, 255]);
    ditherRgba(data, 2, 2, [], "floyd", 1);
    expect(data[0]).toBe(9);
  });
});

describe("colour sets", () => {
  it("every set is made of real colours, and is found again", () => {
    for (const set of COLOR_SETS) {
      const indices = colorSet(set, 0);
      expect(indices.length, set).toBeGreaterThan(0);
      for (const index of indices) expect(ALL_COLORS, set).toContain(index);
      // With nothing unlocked "mine" is the free set, which is listed first.
      expect(matchColorSet(new Set(indices), 0)).toBe(set === "mine" ? "free" : set);
    }
  });

  it("my colours follow what the player unlocked", () => {
    expect(colorSet("mine", 0)).toEqual(colorSet("free", 0));
    expect(colorSet("mine", 0b1)).toEqual([...colorSet("free", 0), 32]);
    expect(matchColorSet(new Set(colorSet("mine", 0b1)), 0b1)).toBe("mine");
  });

  it("a hand-picked set is no set", () => {
    expect(matchColorSet(new Set([1, 2, 9]), 0)).toBeNull();
    expect(matchColorSet(new Set(), 0)).toBeNull();
  });
});

describe("editedSize", () => {
  const natural = { w: 400, h: 200 };

  it("keeps the picture's shape when asked", () => {
    expect(editedSize(natural, { w: 400, h: 200 }, "w", 100, true)).toEqual({ w: 100, h: 50 });
    expect(editedSize(natural, { w: 400, h: 200 }, "h", 20, true)).toEqual({ w: 40, h: 20 });
  });

  it("changes one side alone otherwise", () => {
    expect(editedSize(natural, { w: 400, h: 200 }, "w", 64, false)).toEqual({ w: 64, h: 200 });
  });

  it("never leaves what a template may be", () => {
    const { w, h } = editedSize(natural, { w: 400, h: 200 }, "w", 9999, true);
    expect(w).toBeLessThanOrEqual(TEMPLATE_LIMITS.maxSide);
    expect(w * h).toBeLessThanOrEqual(TEMPLATE_LIMITS.maxPixels);
    expect(editedSize(natural, { w: 400, h: 200 }, "h", 0, false).h).toBe(1);
  });
});
