/**
 * Canonical 64-color game palette — GAME DATA, not UI styling.
 * Source: the upstream frontend's frontend2/app/utils/palette.ts. All color picking, overlay dithering and
 * paint API requests MUST use these exact numeric IDs.
 *
 * - index 0  = Transparent (eraser)
 * - 1..31    = free / default
 * - 32..63   = paid, unlocked via bit (colorId - 32) of extraColorsBitmap
 */

export interface PaletteColor {
  /** Canonical numeric color ID sent to the paint API. */
  index: number;
  name: string;
  hex: string;
  /** [r, g, b, a] with alpha as 0 | 1 float (NOT 0-255) — matches server data. */
  rgba: readonly [number, number, number, number];
  access: "default" | "paid";
}

export const PAID_PALETTE_INDEX = 32;
export const TRANSPARENT_INDEX = 0;

export const PALETTE: readonly PaletteColor[] = [
  { index: 0, name: "Transparent", hex: "#000000", rgba: [0, 0, 0, 0], access: "default" },
  { index: 1, name: "Black", hex: "#000000", rgba: [0, 0, 0, 1], access: "default" },
  { index: 2, name: "Dark Gray", hex: "#3C3C3C", rgba: [60, 60, 60, 1], access: "default" },
  { index: 3, name: "Gray", hex: "#787878", rgba: [120, 120, 120, 1], access: "default" },
  { index: 4, name: "Light Gray", hex: "#D2D2D2", rgba: [210, 210, 210, 1], access: "default" },
  { index: 5, name: "White", hex: "#FFFFFF", rgba: [255, 255, 255, 1], access: "default" },
  { index: 6, name: "Deep Red", hex: "#600018", rgba: [96, 0, 24, 1], access: "default" },
  { index: 7, name: "Red", hex: "#ED1C24", rgba: [237, 28, 36, 1], access: "default" },
  { index: 8, name: "Orange", hex: "#FF7F27", rgba: [255, 127, 39, 1], access: "default" },
  { index: 9, name: "Gold", hex: "#F6AA09", rgba: [246, 170, 9, 1], access: "default" },
  { index: 10, name: "Yellow", hex: "#F9DD3B", rgba: [249, 221, 59, 1], access: "default" },
  { index: 11, name: "Light Yellow", hex: "#FFFABC", rgba: [255, 250, 188, 1], access: "default" },
  { index: 12, name: "Dark Green", hex: "#0EB968", rgba: [14, 185, 104, 1], access: "default" },
  { index: 13, name: "Green", hex: "#13E67B", rgba: [19, 230, 123, 1], access: "default" },
  { index: 14, name: "Light Green", hex: "#87FF5E", rgba: [135, 255, 94, 1], access: "default" },
  { index: 15, name: "Dark Teal", hex: "#0C816E", rgba: [12, 129, 110, 1], access: "default" },
  { index: 16, name: "Teal", hex: "#10AEA6", rgba: [16, 174, 166, 1], access: "default" },
  { index: 17, name: "Light Teal", hex: "#13E1BE", rgba: [19, 225, 190, 1], access: "default" },
  { index: 18, name: "Dark Blue", hex: "#28509E", rgba: [40, 80, 158, 1], access: "default" },
  { index: 19, name: "Blue", hex: "#4093E4", rgba: [64, 147, 228, 1], access: "default" },
  { index: 20, name: "Cyan", hex: "#60F7F2", rgba: [96, 247, 242, 1], access: "default" },
  { index: 21, name: "Indigo", hex: "#6B50F6", rgba: [107, 80, 246, 1], access: "default" },
  { index: 22, name: "Light Indigo", hex: "#99B1FB", rgba: [153, 177, 251, 1], access: "default" },
  { index: 23, name: "Dark Purple", hex: "#780C99", rgba: [120, 12, 153, 1], access: "default" },
  { index: 24, name: "Purple", hex: "#AA38B9", rgba: [170, 56, 185, 1], access: "default" },
  { index: 25, name: "Light Purple", hex: "#E09FF9", rgba: [224, 159, 249, 1], access: "default" },
  { index: 26, name: "Dark Pink", hex: "#CB007A", rgba: [203, 0, 122, 1], access: "default" },
  { index: 27, name: "Pink", hex: "#EC1F80", rgba: [236, 31, 128, 1], access: "default" },
  { index: 28, name: "Light Pink", hex: "#F38DA9", rgba: [243, 141, 169, 1], access: "default" },
  { index: 29, name: "Dark Brown", hex: "#684634", rgba: [104, 70, 52, 1], access: "default" },
  { index: 30, name: "Brown", hex: "#95682A", rgba: [149, 104, 42, 1], access: "default" },
  { index: 31, name: "Beige", hex: "#F8B277", rgba: [248, 178, 119, 1], access: "default" },
  { index: 32, name: "Medium Gray", hex: "#AAAAAA", rgba: [170, 170, 170, 1], access: "paid" },
  { index: 33, name: "Dark Red", hex: "#A50E1E", rgba: [165, 14, 30, 1], access: "paid" },
  { index: 34, name: "Light Red", hex: "#FA8072", rgba: [250, 128, 114, 1], access: "paid" },
  { index: 35, name: "Dark Orange", hex: "#E45C1A", rgba: [228, 92, 26, 1], access: "paid" },
  { index: 36, name: "Light Tan", hex: "#D6B594", rgba: [214, 181, 148, 1], access: "paid" },
  { index: 37, name: "Dark Goldenrod", hex: "#9C8431", rgba: [156, 132, 49, 1], access: "paid" },
  { index: 38, name: "Goldenrod", hex: "#C5AD31", rgba: [197, 173, 49, 1], access: "paid" },
  { index: 39, name: "Light Goldenrod", hex: "#E8D45F", rgba: [232, 212, 95, 1], access: "paid" },
  { index: 40, name: "Dark Olive", hex: "#4A6B3A", rgba: [74, 107, 58, 1], access: "paid" },
  { index: 41, name: "Olive", hex: "#5A944A", rgba: [90, 148, 74, 1], access: "paid" },
  { index: 42, name: "Light Olive", hex: "#84C573", rgba: [132, 197, 115, 1], access: "paid" },
  { index: 43, name: "Dark Cyan", hex: "#0F799F", rgba: [15, 121, 159, 1], access: "paid" },
  { index: 44, name: "Light Cyan", hex: "#BBFAF2", rgba: [187, 250, 242, 1], access: "paid" },
  { index: 45, name: "Light Blue", hex: "#7DC7FF", rgba: [125, 199, 255, 1], access: "paid" },
  { index: 46, name: "Dark Indigo", hex: "#4D31B8", rgba: [77, 49, 184, 1], access: "paid" },
  { index: 47, name: "Dark Slate Blue", hex: "#4A4284", rgba: [74, 66, 132, 1], access: "paid" },
  { index: 48, name: "Slate Blue", hex: "#7A71C4", rgba: [122, 113, 196, 1], access: "paid" },
  { index: 49, name: "Light Slate Blue", hex: "#B5AEF1", rgba: [181, 174, 241, 1], access: "paid" },
  { index: 50, name: "Light Brown", hex: "#DBA463", rgba: [219, 164, 99, 1], access: "paid" },
  { index: 51, name: "Dark Beige", hex: "#D18051", rgba: [209, 128, 81, 1], access: "paid" },
  { index: 52, name: "Light Beige", hex: "#FFC5A5", rgba: [255, 197, 165, 1], access: "paid" },
  { index: 53, name: "Dark Peach", hex: "#9B5249", rgba: [155, 82, 73, 1], access: "paid" },
  { index: 54, name: "Peach", hex: "#D18078", rgba: [209, 128, 120, 1], access: "paid" },
  { index: 55, name: "Light Peach", hex: "#FAB6A4", rgba: [250, 182, 164, 1], access: "paid" },
  { index: 56, name: "Dark Tan", hex: "#7B6352", rgba: [123, 99, 82, 1], access: "paid" },
  { index: 57, name: "Tan", hex: "#9C846B", rgba: [156, 132, 107, 1], access: "paid" },
  { index: 58, name: "Dark Slate", hex: "#333941", rgba: [51, 57, 65, 1], access: "paid" },
  { index: 59, name: "Slate", hex: "#6D758D", rgba: [109, 117, 141, 1], access: "paid" },
  { index: 60, name: "Light Slate", hex: "#B3B9D1", rgba: [179, 185, 209, 1], access: "paid" },
  { index: 61, name: "Dark Stone", hex: "#6D643F", rgba: [109, 100, 63, 1], access: "paid" },
  { index: 62, name: "Stone", hex: "#948C6B", rgba: [148, 140, 107, 1], access: "paid" },
  { index: 63, name: "Light Stone", hex: "#CDC59E", rgba: [205, 197, 158, 1], access: "paid" },
] as const;

export const FREE_INDICES: readonly number[] = PALETTE.filter(
  (c) => c.index < PAID_PALETTE_INDEX && c.index !== TRANSPARENT_INDEX,
).map((c) => c.index);

export const PAID_INDICES: readonly number[] = PALETTE.filter(
  (c) => c.index >= PAID_PALETTE_INDEX,
).map((c) => c.index);

export const TRANSPARENT_COLOR: PaletteColor = PALETTE[TRANSPARENT_INDEX];

export function getColor(index: number): PaletteColor | undefined {
  return PALETTE[index];
}

/**
 * Paid colors 32..63 are unlocked by bit (colorIndex - 32) of the user's
 * extraColorsBitmap. Indices < 32 (incl. eraser 0) are always unlocked.
 */
export function isColorUnlocked(
  colorIndex: number,
  extraColorsBitmap: number,
): boolean {
  if (colorIndex < PAID_PALETTE_INDEX) return true;
  const mask = 1 << (colorIndex - PAID_PALETTE_INDEX);
  return (extraColorsBitmap & mask) !== 0;
}

export interface RgbaInput {
  r: number;
  g: number;
  b: number;
  /** Alpha on a 0-255 scale (e.g. from canvas ImageData). */
  a: number;
}

/**
 * Closest palette color by Euclidean RGB distance.
 * - Input alpha <= 128 (of 0-255) rounds to Transparent (index 0).
 * - With usePaidColors=false only the free palette (1..31) is considered.
 * - Transparent itself is never a distance candidate.
 */
export function getClosestColor(
  color: RgbaInput,
  usePaidColors = false,
): PaletteColor {
  if (color.a <= 128) return TRANSPARENT_COLOR;
  let best: PaletteColor = TRANSPARENT_COLOR;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const candidate of PALETTE) {
    if (candidate.index === TRANSPARENT_INDEX) continue;
    if (!usePaidColors && candidate.index >= PAID_PALETTE_INDEX) continue;
    const [r, g, b] = candidate.rgba;
    const dr = r - color.r;
    const dg = g - color.g;
    const db = b - color.b;
    const distance = dr * dr + dg * dg + db * db;
    if (distance < bestDistance) {
      bestDistance = distance;
      best = candidate;
    }
  }
  return best;
}
