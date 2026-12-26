/**
 * The image editor's arithmetic: turning any picture into game colours
 * (nearest colour or a dither, over a chosen set of palette colours), the
 * colour sets on offer, and the output size. Pure functions over pixel
 * arrays, no DOM: the canvas work is in raster.ts, the dialog in
 * TemplateEditor.tsx.
 */
import { PALETTE, isColorUnlocked, isPaidColor, isPickableColor, onPaletteChange } from "@/game/palette";
import { BLUE_SIZE, blueNoise } from "./blue-noise";
import { fitSize } from "./model";
import { ALPHA_CUTOFF } from "./progress";

export const DITHERS = ["none", "floyd", "atkinson", "jjn", "stucki", "burkes", "sierra", "sierraLite", "blue", "bayer4", "bayer8"] as const;
export type Dither = (typeof DITHERS)[number];

/** Error diffusion: [dx, dy, weight] of every neighbour that takes a share, over `div`. */
const DIFFUSION: Partial<Record<Dither, { div: number; k: readonly (readonly [number, number, number])[] }>> = {
  floyd: { div: 16, k: [[1, 0, 7], [-1, 1, 3], [0, 1, 5], [1, 1, 1]] },
  atkinson: { div: 8, k: [[1, 0, 1], [2, 0, 1], [-1, 1, 1], [0, 1, 1], [1, 1, 1], [0, 2, 1]] },
  jjn: { div: 48, k: [[1, 0, 7], [2, 0, 5], [-2, 1, 3], [-1, 1, 5], [0, 1, 7], [1, 1, 5], [2, 1, 3], [-2, 2, 1], [-1, 2, 3], [0, 2, 5], [1, 2, 3], [2, 2, 1]] },
  stucki: { div: 42, k: [[1, 0, 8], [2, 0, 4], [-2, 1, 2], [-1, 1, 4], [0, 1, 8], [1, 1, 4], [2, 1, 2], [-2, 2, 1], [-1, 2, 2], [0, 2, 4], [1, 2, 2], [2, 2, 1]] },
  burkes: { div: 32, k: [[1, 0, 8], [2, 0, 4], [-2, 1, 2], [-1, 1, 4], [0, 1, 8], [1, 1, 4], [2, 1, 2]] },
  sierra: { div: 32, k: [[1, 0, 5], [2, 0, 3], [-2, 1, 2], [-1, 1, 4], [0, 1, 5], [1, 1, 4], [2, 1, 2], [-1, 2, 2], [0, 2, 3], [1, 2, 2]] },
  sierraLite: { div: 4, k: [[1, 0, 2], [-1, 1, 1], [0, 1, 1]] },
};

/**
 * The widest random nudge (0-255 scale) an error diffusion gives a pixel before
 * it picks a colour. It breaks up the stripes and mazes a flat area turns into.
 */
const DIFFUSION_NOISE = 32;

/**
 * What mixing colours that lie far apart costs, against missing the wanted
 * colour: higher gives calmer areas, lower gives truer colours.
 */
const MIX_COST = 0.05;
/** Pixels a mix is made of, where no grid sets the number. */
const MIX_PIXELS = 24;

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

/** The palette colours that together stand for one colour. */
interface Mix {
  /** One per mask level, darkest first; a colour takes as many levels as its share. */
  levels: Uint8Array;
  /** Each colour once. */
  parts: Uint8Array;
  /** How far the mix's average lies from the wanted colour. */
  dr: number;
  dg: number;
  db: number;
}

/**
 * Repaints an RGBA picture in place with the given palette colours only.
 * Pixels at or under the alpha cutoff become fully transparent; the rest
 * become opaque palette colours, so the template reads them back exactly.
 *
 * Every dither first works out which palette colours mix into each colour.
 * The masks (blue noise, ordered) lay that mix out; error diffusion picks from
 * it and aims for what the mix can reach, so a colour outside the palette
 * neither smears nor drags in unrelated colours.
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

  if (dither === "none" || s === 0) {
    // Every colour is looked up once: a byte each, the colour's place in the list + 1 (0: not yet).
    const memo = new Uint8Array(1 << 24);
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3]! <= ALPHA_CUTOFF) {
        clear(i);
        continue;
      }
      const r = data[i]!;
      const g = data[i + 1]!;
      const b = data[i + 2]!;
      const key = (r << 16) | (g << 8) | b;
      let best = memo[key]! - 1;
      if (best < 0) {
        let distance = Infinity;
        for (let c = 0; c < n; c++) {
          const d = (r - pr[c]!) ** 2 + (g - pg[c]!) ** 2 + (b - pb[c]!) ** 2;
          if (d < distance) {
            distance = d;
            best = c;
          }
        }
        memo[key] = best + 1;
      }
      put(i, best);
    }
    return;
  }

  const kernel = DIFFUSION[dither];
  const mask = dither === "blue" ? blueNoise() : dither === "bayer4" ? BAYER4 : BAYER8;
  const size = dither === "blue" ? BLUE_SIZE : dither === "bayer4" ? 4 : 8;
  const count = dither === "bayer4" ? 16 : dither === "bayer8" ? 32 : MIX_PIXELS;
  // With few colours to pick from, far apart ones have to be mixed. A mask has
  // no other way to be weaker than calmer mixes.
  const cost = (MIX_COST * Math.min(1, n / 32)) / (kernel ? 1 : s * s);
  const lum = (c: number) => pr[c]! * 0.299 + pg[c]! * 0.587 + pb[c]! * 0.114;

  /** Built a pixel at a time, always adding the colour that brings the average closest. */
  const mixOf = (r: number, g: number, b: number): Mix => {
    const levels = new Uint8Array(count);
    let sr = 0;
    let sg = 0;
    let sb = 0;
    for (let k = 1; k <= count; k++) {
      let best = Infinity;
      let add = 0;
      for (let c = 0; c < n; c++) {
        const d =
          ((sr + pr[c]!) / k - r) ** 2 +
          ((sg + pg[c]!) / k - g) ** 2 +
          ((sb + pb[c]!) / k - b) ** 2 +
          (cost / k) * ((pr[c]! - r) ** 2 + (pg[c]! - g) ** 2 + (pb[c]! - b) ** 2);
        if (d < best) {
          best = d;
          add = c;
        }
      }
      levels[k - 1] = add;
      sr += pr[add]!;
      sg += pg[add]!;
      sb += pb[add]!;
    }
    levels.sort((a, b) => lum(a) - lum(b));
    return { levels, parts: Uint8Array.from(new Set(levels)), dr: sr / count - r, dg: sg / count - g, db: sb / count - b };
  };
  // A colour that is in the palette stays as it is.
  const mixes: (Mix | undefined)[] = [];
  const exact = new Map<number, Mix>();
  for (let c = 0; c < n; c++) exact.set((pr[c]! << 16) | (pg[c]! << 8) | pb[c]!, { levels: new Uint8Array(count).fill(c), parts: Uint8Array.of(c), dr: 0, dg: 0, db: 0 });
  // Otherwise one mix per block of 4 x 4 x 4 near colours: a finer step would not show.
  const mixAt = (i: number): Mix => {
    const r = data[i]!;
    const g = data[i + 1]!;
    const b = data[i + 2]!;
    const own = exact.get((r << 16) | (g << 8) | b);
    if (own) return own;
    return (mixes[((r >> 2) << 12) | ((g >> 2) << 6) | (b >> 2)] ??= mixOf((r & 252) + 1.5, (g & 252) + 1.5, (b & 252) + 1.5));
  };

  if (!kernel) {
    for (let y = 0, i = 0; y < h; y++) {
      for (let x = 0; x < w; x++, i += 4) {
        if (data[i + 3]! <= ALPHA_CUTOFF) clear(i);
        else put(i, mixAt(i).levels[Math.floor((mask[(y % size) * size + (x % size)]! * count) / (size * size))]!);
      }
    }
    return;
  }

  const kx = Int8Array.from(kernel.k, (k) => k[0]);
  const ky = Int8Array.from(kernel.k, (k) => k[1]);
  const kf = Float32Array.from(kernel.k, (k) => (k[2] / kernel.div) * s);
  // The error each pixel was handed.
  const rf = new Float32Array(w * h);
  const gf = new Float32Array(w * h);
  const bf = new Float32Array(w * h);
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
      const { parts, dr, dg, db } = mixAt(i);
      if (parts.length === 1) {
        put(i, parts[0]!);
        continue;
      }
      const r = data[i]! + dr * s + rf[p]!;
      const g = data[i + 1]! + dg * s + gf[p]!;
      const b = data[i + 2]! + db * s + bf[p]!;
      seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0;
      const nudge = (seed / 4_294_967_296 - 0.5) * DIFFUSION_NOISE * s;
      let c = 0;
      let distance = Infinity;
      for (let j = 0; j < parts.length; j++) {
        const at = parts[j]!;
        const er = r + nudge - pr[at]!;
        const eg = g + nudge - pg[at]!;
        const eb = b + nudge - pb[at]!;
        const d = er * er + eg * eg + eb * eb;
        if (d < distance) {
          distance = d;
          c = at;
        }
      }
      put(i, c);
      const er = r - pr[c]!;
      const eg = g - pg[c]!;
      const eb = b - pb[c]!;
      for (let j = 0; j < kf.length; j++) {
        const nx = x + (ltr ? kx[j]! : -kx[j]!);
        const ny = y + ky[j]!;
        if (nx < 0 || nx >= w || ny >= h) continue;
        const np = ny * w + nx;
        const f = kf[j]!;
        rf[np]! += er * f;
        gf[np]! += eg * f;
        bf[np]! += eb * f;
      }
    }
  }
}

/** The largest patch the clean-up can melt away, in pixels. */
export const CLEAN_MAX = 12;

/**
 * Melts patches of up to `size` pixels into the neighbour colour nearest to
 * their own, in place. Pixels that touch by a corner are one patch, so thin
 * slanted outlines stay. Transparent pixels are neither filled nor spread.
 */
export function cleanRgba(data: Uint8ClampedArray, w: number, h: number, size: number): void {
  if (size < 1 || w * h * 4 !== data.length) return;
  const px = new Uint32Array(w * h);
  for (let p = 0, i = 0; p < px.length; p++, i += 4) px[p] = data[i + 3] ? 0x1000000 | (data[i]! << 16) | (data[i + 1]! << 8) | data[i + 2]! : 0;
  const apart = (a: number, b: number) => {
    const dr = ((a >> 16) & 255) - ((b >> 16) & 255);
    const dg = ((a >> 8) & 255) - ((b >> 8) & 255);
    const db = (a & 255) - (b & 255);
    return dr * dr + dg * dg + db * db;
  };
  const queue = new Int32Array(w * h);
  // Smallest patches first: specks join their area before the area is judged.
  const limits = [1, 2, 4, 8].filter((limit) => limit < size);
  limits.push(size, size);
  for (const limit of limits) {
    const seen = new Uint8Array(w * h);
    let changed = false;
    for (let start = 0; start < px.length; start++) {
      const own = px[start]!;
      if (!own || seen[start]) continue;
      seen[start] = 1;
      queue[0] = start;
      let count = 1;
      for (let q = 0; q < count; q++) {
        const p = queue[q]!;
        const x = p % w;
        const y = (p - x) / w;
        for (let ny = y ? y - 1 : 0; ny <= y + 1 && ny < h; ny++) {
          for (let nx = x ? x - 1 : 0; nx <= x + 1 && nx < w; nx++) {
            const at = ny * w + nx;
            if (px[at] !== own || seen[at]) continue;
            seen[at] = 1;
            queue[count++] = at;
          }
        }
      }
      if (count > limit) continue;
      const touching = new Map<number, number>();
      for (let q = 0; q < count; q++) {
        const p = queue[q]!;
        const x = p % w;
        const y = (p - x) / w;
        for (let ny = y ? y - 1 : 0; ny <= y + 1 && ny < h; ny++) {
          for (let nx = x ? x - 1 : 0; nx <= x + 1 && nx < w; nx++) {
            const other = px[ny * w + nx]!;
            if (other && other !== own) touching.set(other, (touching.get(other) ?? 0) + (nx === x || ny === y ? 2 : 1));
          }
        }
      }
      let to = 0;
      let best = Infinity;
      for (const [color, edge] of touching) {
        const d = apart(color, own) / (edge + 2);
        if (d < best) {
          best = d;
          to = color;
        }
      }
      if (!to) continue;
      for (let q = 0; q < count; q++) px[queue[q]!] = to;
      changed = true;
    }
    if (!changed && limit === size) break;
  }
  for (let p = 0, i = 0; p < px.length; p++, i += 4) {
    if (!px[p]) continue;
    data[i] = (px[p]! >> 16) & 255;
    data[i + 1] = (px[p]! >> 8) & 255;
    data[i + 2] = px[p]! & 255;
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
