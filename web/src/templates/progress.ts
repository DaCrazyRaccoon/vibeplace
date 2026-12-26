/**
 * Template progress: which palette colour every template pixel wants, and
 * how much of it the canvas already has. Pure functions over pixel arrays,
 * no DOM: the same calculation serves the list (percent, pixels left), the
 * colours still needed, Easy paint and the eyedropper, and can run on any
 * template plus any canvas region (an alliance template, a restore check).
 * The backend has the same idea for link previews (template-progress.ts).
 */
import { PALETTE, TRANSPARENT_INDEX, paletteDerived } from "@/game/palette";
import type { OutlineMode } from "./model";

/** Alpha at or below this is "no pixel", as everywhere in the game. */
export const ALPHA_CUTOFF = 128;

/** Exact colours, retired ones included: they are still on the canvas. */
const byRgb = paletteDerived(() => {
  const map = new Map<number, number>();
  for (const color of PALETTE) {
    if (color.index !== TRANSPARENT_INDEX) map.set((color.rgba[0] << 16) | (color.rgba[1] << 8) | color.rgba[2], color.index);
  }
  return map;
});
const MEMO_LIMIT = 65_536;

/** Palette index of an opaque colour: exact when it is a palette colour, else the nearest. */
export function paletteIndexOf(r: number, g: number, b: number, memo: Map<number, number>): number {
  const key = (r << 16) | (g << 8) | b;
  const exact = byRgb().get(key);
  if (exact !== undefined) return exact;
  let index = memo.get(key);
  if (index === undefined) {
    let best = Infinity;
    index = -1;
    for (const color of PALETTE) {
      if (color.index === TRANSPARENT_INDEX || color.enabled === false) continue;
      const dr = r - color.rgba[0];
      const dg = g - color.rgba[1];
      const db = b - color.rgba[2];
      const d = dr * dr + dg * dg + db * db;
      if (d < best) {
        best = d;
        index = color.index;
      }
    }
    if (memo.size < MEMO_LIMIT) memo.set(key, index);
  }
  return index;
}

/** Palette index per pixel of an RGBA image; -1 where there is no pixel. */
export function indicesFromRgba(rgba: Uint8ClampedArray | Uint8Array): Int16Array {
  const n = rgba.length >> 2;
  const indices = new Int16Array(n);
  const memo = new Map<number, number>();
  for (let p = 0, i = 0; p < n; p++, i += 4) {
    indices[p] = rgba[i + 3]! <= ALPHA_CUTOFF ? -1 : paletteIndexOf(rgba[i]!, rgba[i + 1]!, rgba[i + 2]!, memo);
  }
  return indices;
}

/** The pixels without the left-out colours (the same array when none are left out). */
export function withoutColors(indices: Int16Array, disabled: readonly number[]): Int16Array {
  if (disabled.length === 0) return indices;
  const off = new Set(disabled);
  const target = Int16Array.from(indices);
  for (let p = 0; p < target.length; p++) if (target[p]! >= 0 && off.has(target[p]!)) target[p] = -1;
  return target;
}

/**
 * Is the pixel on an edge? "outer": it touches a transparent pixel or the
 * image border (corners count). "all": it also touches another colour.
 */
export function isEdgePixel(indices: Int16Array, w: number, h: number, x: number, y: number, mode: OutlineMode): boolean {
  if (x === 0 || y === 0 || x === w - 1 || y === h - 1) return true;
  const own = indices[y * w + x]!;
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      if (dx === 0 && dy === 0) continue;
      const other = indices[(y + dy) * w + x + dx]!;
      if (other < 0 || (mode === "all" && other !== own)) return true;
    }
  }
  return false;
}

/** The pixels an outline mode draws: the rest are -1 (the same array when every pixel is drawn). */
export function outlinedPixels(indices: Int16Array, w: number, h: number, mode: OutlineMode): Int16Array {
  if (mode === "off") return indices;
  const out = Int16Array.from(indices);
  for (let p = 0; p < out.length; p++) {
    if (out[p]! >= 0 && !isEdgePixel(indices, w, h, p % w, Math.floor(p / w), mode)) out[p] = -1;
  }
  return out;
}

export interface ColorProgress {
  /** Palette index. */
  index: number;
  total: number;
  correct: number;
}

export interface TemplateProgress {
  /** Template pixels that count (left-out colours excluded). */
  total: number;
  correct: number;
  /** Nothing painted there yet. */
  missing: number;
  /** Painted in another colour. */
  wrong: number;
  /** Every colour of the template, most pixels left first. */
  colors: ColorProgress[];
  /** 1 where the canvas already has the wanted colour. */
  correctMask: Uint8Array;
}

/**
 * Compare a template with the canvas under it. `target` and `canvas` cover
 * the same rectangle, row by row: `target` holds the wanted palette index
 * per pixel (-1: none), `canvas` the canvas RGBA.
 */
export function computeProgress(target: Int16Array, canvas: Uint8ClampedArray | Uint8Array): TemplateProgress {
  const n = target.length;
  const correctMask = new Uint8Array(n);
  const totals = new Int32Array(PALETTE.length);
  const corrects = new Int32Array(PALETTE.length);
  const memo = new Map<number, number>();
  let correct = 0;
  let missing = 0;
  let wrong = 0;
  for (let p = 0, i = 0; p < n; p++, i += 4) {
    const want = target[p]!;
    if (want < 0) continue;
    totals[want]!++;
    if (canvas[i + 3]! <= ALPHA_CUTOFF) {
      missing++;
    } else if (paletteIndexOf(canvas[i]!, canvas[i + 1]!, canvas[i + 2]!, memo) === want) {
      correct++;
      corrects[want]!++;
      correctMask[p] = 1;
    } else {
      wrong++;
    }
  }
  const colors: ColorProgress[] = [];
  for (let index = 0; index < totals.length; index++) {
    if (totals[index]! > 0) colors.push({ index, total: totals[index]!, correct: corrects[index]! });
  }
  colors.sort((a, b) => b.total - b.correct - (a.total - a.correct) || a.index - b.index);
  return { total: correct + missing + wrong, correct, missing, wrong, colors, correctMask };
}

/** A colour offers "go to a missing pixel" once this few are left, or a quarter of the colour if that is more. */
export const MISSING_STEP_LIMIT = 100;
const MISSING_STEP_SHARE = 0.25;

/** How many pixels of a colour with `total` pixels may be missing for "go to a missing pixel". */
export function missingStepLimit(total: number): number {
  return Math.max(MISSING_STEP_LIMIT, Math.floor(total * MISSING_STEP_SHARE));
}

export interface MissingStep {
  /** Pixel index inside the template. */
  p: number;
  /** 1-based place among the colour's missing pixels. */
  at: number;
  count: number;
}

/**
 * Step through a colour's missing pixels in reading order. `cursor` is the
 * pixel visited last (null: none): next is the first gap after it, previous
 * the last one before it, both wrapping round. Null when the colour has no
 * missing pixel or more than the limit.
 */
export function stepMissing(
  target: Int16Array,
  correctMask: Uint8Array,
  colorIndex: number,
  cursor: number | null,
  back = false,
  limit?: number,
): MissingStep | null {
  let cap = limit;
  if (cap === undefined) {
    let total = 0;
    for (let p = 0; p < target.length; p++) if (target[p] === colorIndex) total++;
    cap = missingStepLimit(total);
  }
  const gaps: number[] = [];
  for (let p = 0; p < target.length; p++) {
    if (target[p] !== colorIndex || correctMask[p]) continue;
    if (gaps.length >= cap) return null;
    gaps.push(p);
  }
  if (gaps.length === 0) return null;
  let at: number;
  if (cursor == null) at = back ? gaps.length - 1 : 0;
  else if (back) {
    at = gaps.length - 1;
    while (at >= 0 && gaps[at]! >= cursor) at--;
    if (at < 0) at = gaps.length - 1;
  } else {
    at = gaps.findIndex((p) => p > cursor);
    if (at < 0) at = 0;
  }
  return { p: gaps[at]!, at: at + 1, count: gaps.length };
}

/** Whole percent painted, never 100 while a pixel is left. */
export function progressPercent(progress: Pick<TemplateProgress, "total" | "correct">): number {
  if (progress.total <= 0) return 0;
  if (progress.correct >= progress.total) return 100;
  return Math.min(99, Math.floor((progress.correct / progress.total) * 100));
}
