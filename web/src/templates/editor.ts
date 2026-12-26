/**
 * The image editor's arithmetic: turning any picture into game colours
 * (nearest colour or a dither, over a chosen set of palette colours), the
 * colour sets on offer, and the output size. Pure functions over pixel
 * arrays, no DOM: the canvas work is in raster.ts, the dialog in
 * TemplateEditor.tsx.
 */
import { PALETTE, isColorUnlocked, isPaidColor, isPickableColor, onPaletteChange } from "@/game/palette";
import { fitSize } from "./model";
import { ALPHA_CUTOFF } from "./progress";

export const DITHERS = ["none", "floyd", "atkinson", "jjn", "stucki", "burkes", "sierra", "sierraLite", "bayer4", "bayer8"] as const;
export type Dither = (typeof DITHERS)[number];

/** Error diffusion: [dx, dy, weight] of every neighbour that takes a share, over `div`. */
const DIFFUSION: Partial<Record<Dither, { div: number; k: readonly (readonly [number, number, number])[] }>> = {
  floyd: { div: 16, k: [[1, 0, 7], [-1, 1, 3], [0, 1, 5], [1, 1, 1]] },
  atkinson: { div: 8, k: [[1, 0, 1], [2, 0, 1], [-1, 1, 1], [0, 1, 1], [1, 1, 1], [0, 2, 1]] },
  jjn: { div: 48, k: [[1, 0, 7], [2, 0, 5], [-2, 1, 3], [-1, 1, 5], [0, 1, 7], [1, 1, 5], [2, 1, 3], [-2, 2, 1], [-1, 2, 3], [0, 2, 5], [1, 2, 3], [2, 2, 1]] },
  stucki: { div: 42, k: [[1, 0, 8], [2, 0, 4], [-2, 1, 2], [-1, 1, 4], [0, 1, 8], [1, 1, 4], [2, 1, 2], [-2, 2, 1], [-1, 2, 2], [0, 2, 4], [1, 2, 2], [2, 2, 1]] },
  burkes: { div: 32, k: [[1, 0, 8], [2, 0, 4], [-2, 1, 2], [-1, 1, 4], [0, 1, 8], [1, 1, 4], [2, 1, 2]] },
  sierra: { div: 32, k: [[1, 0, 5], [2, 0, 3], [-2, 1, 2], [-1, 1, 4], [0, 1, 5], [1, 1, 4], [2, 1, 3], [-1, 2, 2], [0, 2, 3], [1, 2, 2]] },
  sierraLite: { div: 4, k: [[1, 0, 2], [-1, 1, 1], [0, 1, 1]] },
};

/**
 * The widest random nudge (0-255 scale) an error diffusion gives a pixel before
 * it picks a colour. It breaks up the stripes and mazes a flat area turns into.
 */
const DIFFUSION_NOISE = 32;

const BAYER4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
// prettier-ignore
const BAYER8 = [
  0, 32, 8, 40, 2, 34, 10, 42, 48, 16, 56, 24, 50, 18, 58, 26,
  12, 44, 4, 36, 14, 46, 6, 38, 60, 28, 52, 20, 62, 30, 54, 22,
  3, 35, 11, 43, 1, 33, 9, 41, 51, 19, 59, 27, 49, 17, 57, 25,
  15, 47, 7, 39, 13, 45, 5, 37, 63, 31, 55, 23, 61, 29, 53, 21,
];

/** Strength does nothing without a dither. */
export const ditherHasStrength = (dither: Dither) => dither !== "none";

const allColors: number[] = [];
const listColors = () => {
  allColors.length = 0;
  for (const color of PALETTE) if (isPickableColor(color.index)) allColors.push(color.index);
};
listColors();
onPaletteChange(listColors);
/** Every colour a picture can be made of. Follows the palette (updated in place). */
export const ALL_COLORS: readonly number[] = allColors;

export const COLOR_SETS = ["full", "free", "mine", "gray", "bw", "rgb", "cmyk"] as const;
export type ColorSet = (typeof COLOR_SETS)[number];

/** The palette colours of a ready-made set; "mine" depends on what the player unlocked. */
export function colorSet(set: ColorSet, extraColorsBitmap: number): number[] {
  switch (set) {
    case "free":
      return ALL_COLORS.filter((index) => !isPaidColor(index));
    case "mine":
      return ALL_COLORS.filter((index) => isColorUnlocked(index, extraColorsBitmap));
    case "gray":
      return [1, 2, 3, 4, 5, 32];
    case "bw":
      return [1, 5];
    case "rgb":
      return [1, 5, 7, 13, 19];
    case "cmyk":
      return [1, 5, 10, 20, 27];
    default:
      return [...ALL_COLORS];
  }
}

/** The ready-made set these colours are, if any. "full" wins over "mine" for a player who owns every colour. */
export function matchColorSet(colors: ReadonlySet<number>, extraColorsBitmap: number): ColorSet | null {
  for (const set of COLOR_SETS) {
    const indices = colorSet(set, extraColorsBitmap);
    if (indices.length === colors.size && indices.every((index) => colors.has(index))) return set;
  }
  return null;
}

/**
 * Repaints an RGBA picture in place with the given palette colours only.
 * Pixels at or under the alpha cutoff become fully transparent; the rest
 * become opaque palette colours, so the template reads them back exactly.
 */
export function ditherRgba(data: Uint8ClampedArray, w: number, h: number, colors: readonly number[], dither: Dither, strength: number): void {
  const n = colors.length;
  if (n === 0 || w * h * 4 !== data.length) return;
  const pr = new Float32Array(n);
  const pg = new Float32Array(n);
  const pb = new Float32Array(n);
  colors.forEach((index, i) => {
    const rgba = PALETTE[index]!.rgba;
    pr[i] = rgba[0];
    pg[i] = rgba[1];
    pb[i] = rgba[2];
  });
  // Every whole-number colour is looked up once: a byte each, the colour's place in the list + 1 (0: not yet).
  const memo = new Uint8Array(1 << 24);
  const nearest = (r: number, g: number, b: number): number => {
    const ri = r < 0 ? 0 : r > 255 ? 255 : Math.round(r);
    const gi = g < 0 ? 0 : g > 255 ? 255 : Math.round(g);
    const bi = b < 0 ? 0 : b > 255 ? 255 : Math.round(b);
    const key = (ri << 16) | (gi << 8) | bi;
    let best = memo[key]! - 1;
    if (best < 0) {
      let distance = Infinity;
      best = 0;
      for (let i = 0; i < n; i++) {
        const dr = ri - pr[i]!;
        const dg = gi - pg[i]!;
        const db = bi - pb[i]!;
        const d = dr * dr + dg * dg + db * db;
        if (d < distance) {
          distance = d;
          best = i;
        }
      }
      memo[key] = best + 1;
    }
    return best;
  };
  const put = (i: number, c: number) => {
    data[i] = pr[c]!;
    data[i + 1] = pg[c]!;
    data[i + 2] = pb[c]!;
    data[i + 3] = 255;
  };
  const clear = (i: number) => {
    data[i] = data[i + 1] = data[i + 2] = data[i + 3] = 0;
  };
  const s = Math.min(1, Math.max(0, strength));

  if (dither === "bayer4" || dither === "bayer8") {
    const matrix = dither === "bayer4" ? BAYER4 : BAYER8;
    const size = dither === "bayer4" ? 4 : 8;
    const amount = 64 * s;
    for (let y = 0, i = 0; y < h; y++) {
      for (let x = 0; x < w; x++, i += 4) {
        if (data[i + 3]! <= ALPHA_CUTOFF) {
          clear(i);
          continue;
        }
        const bias = (matrix[(y % size) * size + (x % size)]! / (size * size) - 0.5) * amount;
        put(i, nearest(data[i]! + bias, data[i + 1]! + bias, data[i + 2]! + bias));
      }
    }
    return;
  }

  const kernel = DIFFUSION[dither];
  if (!kernel || s === 0) {
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3]! <= ALPHA_CUTOFF) clear(i);
      else put(i, nearest(data[i]!, data[i + 1]!, data[i + 2]!));
    }
    return;
  }

  const kx = Int8Array.from(kernel.k, (k) => k[0]);
  const ky = Int8Array.from(kernel.k, (k) => k[1]);
  const kf = Float32Array.from(kernel.k, (k) => k[2] / kernel.div);
  const rf = new Float32Array(w * h);
  const gf = new Float32Array(w * h);
  const bf = new Float32Array(w * h);
  for (let p = 0; p < w * h; p++) {
    rf[p] = data[p * 4]!;
    gf[p] = data[p * 4 + 1]!;
    bf[p] = data[p * 4 + 2]!;
  }
  // The same picture and settings always give the same result.
  let seed = 1;
  for (let y = 0; y < h; y++) {
    // Rows alternate direction, so the error does not drift to one side.
    const ltr = y % 2 === 0;
    for (let step = 0; step < w; step++) {
      const x = ltr ? step : w - 1 - step;
      const p = y * w + x;
      const i = p * 4;
      if (data[i + 3]! <= ALPHA_CUTOFF) {
        clear(i);
        continue;
      }
      // Kept inside 0-255: where the palette cannot reach a colour (deep blue, dark
      // green) the error would grow without end and smear over everything after it.
      const r = Math.min(255, Math.max(0, rf[p]!));
      const g = Math.min(255, Math.max(0, gf[p]!));
      const b = Math.min(255, Math.max(0, bf[p]!));
      let c = nearest(r, g, b);
      // The nudge is never wider than the miss, so a pixel already in a palette colour keeps it.
      const miss = Math.max(Math.abs(r - pr[c]!), Math.abs(g - pg[c]!), Math.abs(b - pb[c]!));
      if (miss > 0) {
        seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0;
        const nudge = (seed / 4_294_967_296 - 0.5) * Math.min(DIFFUSION_NOISE, miss * 2) * s;
        c = nearest(r + nudge, g + nudge, b + nudge);
      }
      const er = (r - pr[c]!) * s;
      const eg = (g - pg[c]!) * s;
      const eb = (b - pb[c]!) * s;
      put(i, c);
      for (let j = 0; j < kf.length; j++) {
        const nx = x + (ltr ? kx[j]! : -kx[j]!);
        const ny = y + ky[j]!;
        if (nx < 0 || nx >= w || ny >= h) continue;
        const np = ny * w + nx;
        if (data[np * 4 + 3]! <= ALPHA_CUTOFF) continue;
        const f = kf[j]!;
        rf[np]! += er * f;
        gf[np]! += eg * f;
        bf[np]! += eb * f;
      }
    }
  }
}

export type Turn = "left" | "right" | "flipX" | "flipY";

/**
 * The output size after the player typed one side. With the shape kept the
 * other side follows the picture's own proportions; either way the result
 * stays inside what a template may be.
 */
export function editedSize(natural: { w: number; h: number }, current: { w: number; h: number }, side: "w" | "h", value: number, keepShape: boolean): { w: number; h: number } {
  const typed = Math.max(1, Math.round(Number.isFinite(value) ? value : 1));
  let w = side === "w" ? typed : current.w;
  let h = side === "h" ? typed : current.h;
  if (keepShape) {
    if (side === "w") h = Math.max(1, Math.round((typed * natural.h) / natural.w));
    else w = Math.max(1, Math.round((typed * natural.w) / natural.h));
  }
  return fitSize(w, h);
}
