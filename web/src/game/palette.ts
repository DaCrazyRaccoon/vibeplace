/**
 * The game palette: GAME DATA, not UI styling. All colour picking, overlay
 * dithering and paint requests use these numeric ids.
 *
 * - index 0  = Transparent (eraser)
 * - 1..63    = the built-in ("default") colours; 1..31 free and 32..63 paid
 *              unless the owner changed that
 * - 64..255  = custom colours the owner added (GET /palette)
 *
 * The list is live: `applyPalette` replaces it in place when the server's
 * copy arrives, so `PALETTE[id]` is always the colour with that id (ids have
 * no gaps; a retired custom colour stays in the list with `enabled: false`).
 * A paid colour 32..63 is owned through bit (id - 32) of extraColorsBitmap,
 * any other paid colour through the account's `ownedColors` list.
 */

export interface PaletteColor {
  /** Canonical numeric color ID sent to the paint API. */
  index: number;
  name: string;
  hex: string;
  /** [r, g, b, a] with alpha as 0 | 1 float (NOT 0-255) — matches server data. */
  rgba: readonly [number, number, number, number];
  access: "default" | "paid";
  /** Droplets to unlock it (paid colours). */
  price?: number;
  /** False: retired. It still shows on the canvas but cannot be picked. */
  enabled?: boolean;
  /** Added by the owner (id 64 and up). */
  custom?: boolean;
}

/** First id of the bitmap-owned paid colours (32..63). */
export const PAID_PALETTE_INDEX = 32;
const BITMAP_END = 64;
export const TRANSPARENT_INDEX = 0;
/** The price of a built-in paid colour until the owner sets another. */
export const DEFAULT_COLOR_PRICE = 2000;
/** Colour ids are one byte in event templates and server grids. */
export const MAX_COLOR_INDEX = 255;

const BUILT_IN: readonly PaletteColor[] = [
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

/** The 64 built-in colours, as they are without any owner change. */
export const DEFAULT_PALETTE: readonly PaletteColor[] = BUILT_IN.map((color) =>
  Object.freeze({ ...color, price: color.access === "paid" ? DEFAULT_COLOR_PRICE : 0, enabled: true, custom: false }),
);

/** The live list, indexed by colour id. Replaced in place by `applyPalette`. */
const live: PaletteColor[] = [...DEFAULT_PALETTE];
export const PALETTE: readonly PaletteColor[] = live;

const freeIndices: number[] = [];
const paidIndices: number[] = [];
/** Pickable free colours (not the eraser), in id order. Updated in place. */
export const FREE_INDICES: readonly number[] = freeIndices;
/** Pickable paid colours, in id order. Updated in place. */
export const PAID_INDICES: readonly number[] = paidIndices;

export const TRANSPARENT_COLOR: PaletteColor = DEFAULT_PALETTE[TRANSPARENT_INDEX];

let version = 0;
const listeners = new Set<() => void>();

function reindex(): void {
  freeIndices.length = 0;
  paidIndices.length = 0;
  for (const color of live) {
    if (color.index === TRANSPARENT_INDEX || color.enabled === false) continue;
    (color.access === "paid" ? paidIndices : freeIndices).push(color.index);
  }
}
reindex();

/** Grows each time the list changes. */
export function paletteVersion(): number {
  return version;
}

/** Calls back after every change of the list (lookup tables rebuild there). */
export function onPaletteChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** A value built from the palette, rebuilt when the palette changes. */
export function paletteDerived<T>(build: () => T): () => T {
  let builtAt = -1;
  let value!: T;
  return () => {
    if (builtAt !== version) {
      value = build();
      builtAt = version;
    }
    return value;
  };
}

/** One colour as GET /palette lists it. */
export interface ServerPaletteColor {
  id: number;
  name: string;
  hex: string;
  paid: boolean;
  price: number;
  enabled: boolean;
  custom: boolean;
}

function parseHex(hex: string): [number, number, number] | null {
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  return match ? [parseInt(match[1], 16), parseInt(match[2], 16), parseInt(match[3], 16)] : null;
}

/** The server's list as palette entries, or null when it cannot be this palette (a gap, a bad colour). */
export function paletteFromServer(colors: readonly ServerPaletteColor[]): PaletteColor[] | null {
  if (!Array.isArray(colors) || colors.length < DEFAULT_PALETTE.length - 1 || colors.length > MAX_COLOR_INDEX) return null;
  const next: PaletteColor[] = [DEFAULT_PALETTE[TRANSPARENT_INDEX]];
  for (const [at, color] of colors.entries()) {
    const rgb = color && typeof color.hex === "string" ? parseHex(color.hex) : null;
    if (!rgb || color.id !== at + 1 || typeof color.name !== "string") return null;
    next.push({
      index: color.id,
      name: color.name,
      hex: color.hex.toUpperCase(),
      rgba: [rgb[0], rgb[1], rgb[2], 1],
      access: color.paid ? "paid" : "default",
      price: Number.isFinite(color.price) ? Math.max(0, Math.trunc(color.price)) : 0,
      enabled: color.enabled !== false,
      custom: color.custom === true,
    });
  }
  return next;
}

const same = (a: PaletteColor, b: PaletteColor) =>
  a.index === b.index &&
  a.name === b.name &&
  a.hex === b.hex &&
  a.access === b.access &&
  (a.price ?? 0) === (b.price ?? 0) &&
  (a.enabled !== false) === (b.enabled !== false) &&
  (a.custom === true) === (b.custom === true);

/** Replaces the live list. False when the list was refused or nothing changed. */
export function applyPalette(colors: readonly ServerPaletteColor[]): boolean {
  const next = paletteFromServer(colors);
  if (!next) return false;
  if (next.length === live.length && next.every((color, at) => same(color, live[at]))) return false;
  live.length = 0;
  live.push(...next);
  reindex();
  version++;
  for (const listener of listeners) listener();
  return true;
}

/** Back to the built-in colours (tests, and a server without the palette route). */
export function resetPalette(): void {
  applyPalette(
    DEFAULT_PALETTE.slice(1).map((color) => ({
      id: color.index,
      name: color.name,
      hex: color.hex,
      paid: color.access === "paid",
      price: color.price ?? 0,
      enabled: true,
      custom: false,
    })),
  );
}

export function getColor(index: number): PaletteColor | undefined {
  return live[index];
}

/** A colour a player can pick: known, not the eraser, not retired. */
export function isPickableColor(index: number): boolean {
  const color = live[index];
  return color != null && index !== TRANSPARENT_INDEX && color.enabled !== false;
}

/** A known colour id other than the eraser (retired colours included: they are still on the canvas). */
export function isPaletteIndex(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) > TRANSPARENT_INDEX && (value as number) < live.length;
}

export function isPaidColor(index: number): boolean {
  return live[index]?.access === "paid";
}

/** What a paid colour costs in the store. */
export function colorPrice(index: number): number {
  return live[index]?.price ?? DEFAULT_COLOR_PRICE;
}

/** Paid colours outside 32..63 that the signed-in account owns (`ownedColors` of /me). */
let ownedColors: ReadonlySet<number> = new Set();
let ownedKey = "";

export function setOwnedColors(ids: readonly number[] | undefined): void {
  const key = (ids ?? []).join(",");
  if (key === ownedKey) return;
  ownedKey = key;
  ownedColors = new Set(ids ?? []);
}

/**
 * May this account paint the colour? The eraser and free colours: always. A
 * retired or unknown colour: never. A paid colour 32..63: bit (id - 32) of
 * extraColorsBitmap. Any other paid colour: the account's owned list.
 */
export function isColorUnlocked(
  colorIndex: number,
  extraColorsBitmap: number,
): boolean {
  if (colorIndex === TRANSPARENT_INDEX) return true;
  const color = live[colorIndex];
  if (!color || color.enabled === false) return false;
  if (color.access !== "paid") return true;
  if (colorIndex >= PAID_PALETTE_INDEX && colorIndex < BITMAP_END) {
    return (extraColorsBitmap & (1 << (colorIndex - PAID_PALETTE_INDEX))) !== 0;
  }
  return ownedColors.has(colorIndex);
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
 * - With usePaidColors=false only the free colours are considered.
 * - Retired colours are never candidates.
 * - Transparent itself is never a distance candidate.
 */
export function getClosestColor(
  color: RgbaInput,
  usePaidColors = false,
): PaletteColor {
  if (color.a <= 128) return TRANSPARENT_COLOR;
  let best: PaletteColor = TRANSPARENT_COLOR;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const candidate of live) {
    if (candidate.index === TRANSPARENT_INDEX || candidate.enabled === false) continue;
    if (!usePaidColors && candidate.access === "paid") continue;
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
