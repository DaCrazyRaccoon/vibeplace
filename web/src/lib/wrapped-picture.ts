/**
 * A picture of the canvas at the player's top region, for the wrap-up: the
 * most painted patch near the centre of the city, read from the game's own
 * tiles. It can fail in many ways (no coordinates, nothing painted, a slow
 * or failed tile), and every one of them answers null: the slide then keeps
 * its emblem.
 */
import { lngLatToGlobalPixel } from "@/game/coords";

/** The side of the square read around the centre (at most four tiles). */
export const PICTURE_READ = 480;
/** Cell of the density search. */
const CELL = 10;
/** Window sizes tried, largest first: the picture is as wide as there is paint for. */
const WINDOWS: readonly (readonly [number, number])[] = [
  [240, 120],
  [120, 60],
  [60, 30],
];
/** A window counts when this share of it is painted; the smallest one may be sparser. */
const FULL_ENOUGH = 0.08;
const LAST_RESORT = 0.03;
const TIMEOUT_MS = 8000;
/** Behind unpainted pixels. */
const PAPER = "#f4f1ea";

export interface PictureWindow {
  x: number;
  y: number;
  width: number;
  height: number;
  /** Painted share of the window, 0 to 1. */
  share: number;
}

/** The most painted window of a square RGBA read, or null when even the best is nearly empty. */
export function densestWindow(rgba: Uint8ClampedArray, side: number): PictureWindow | null {
  const cells = Math.floor(side / CELL);
  if (cells < 1 || rgba.length < side * side * 4) return null;
  const counts = new Uint32Array(cells * cells);
  for (let y = 0; y < cells * CELL; y++) {
    for (let x = 0; x < cells * CELL; x++) {
      if (rgba[(y * side + x) * 4 + 3] !== 0) counts[Math.floor(y / CELL) * cells + Math.floor(x / CELL)]! += 1;
    }
  }
  let fallback: PictureWindow | null = null;
  for (const [width, height] of WINDOWS) {
    const w = width / CELL;
    const h = height / CELL;
    if (w > cells || h > cells) continue;
    let best = -1;
    let bestX = 0;
    let bestY = 0;
    for (let cy = 0; cy + h <= cells; cy++) {
      for (let cx = 0; cx + w <= cells; cx++) {
        let sum = 0;
        for (let dy = 0; dy < h; dy++) for (let dx = 0; dx < w; dx++) sum += counts[(cy + dy) * cells + cx + dx]!;
        if (sum > best) {
          best = sum;
          bestX = cx;
          bestY = cy;
        }
      }
    }
    const found = { x: bestX * CELL, y: bestY * CELL, width, height, share: best / (width * height) };
    if (found.share >= FULL_ENOUGH) return centred(rgba, side, found);
    fallback = found;
  }
  return fallback && fallback.share >= LAST_RESORT ? centred(rgba, side, fallback) : null;
}

/** The window moved so that the middle of its paint is in its middle, as far as the read allows. */
function centred(rgba: Uint8ClampedArray, side: number, found: PictureWindow): PictureWindow {
  let count = 0;
  let sumX = 0;
  let sumY = 0;
  for (let y = found.y; y < found.y + found.height; y++) {
    for (let x = found.x; x < found.x + found.width; x++) {
      if (rgba[(y * side + x) * 4 + 3] === 0) continue;
      count += 1;
      sumX += x;
      sumY += y;
    }
  }
  if (count === 0) return found;
  const clamp = (value: number, size: number) => Math.min(side - size, Math.max(0, Math.round(value - size / 2)));
  return { ...found, x: clamp(sumX / count + 0.5, found.width), y: clamp(sumY / count + 0.5, found.height) };
}

/** The world square read around a city centre; null for coordinates that are missing or not numbers. */
export function pictureArea(latitude: number | null | undefined, longitude: number | null | undefined): { x0: number; y0: number } | null {
  if (typeof latitude !== "number" || typeof longitude !== "number" || !Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  const { globalX, globalY } = lngLatToGlobalPixel(longitude, latitude);
  return { x0: Math.floor(globalX) - PICTURE_READ / 2, y0: Math.floor(globalY) - PICTURE_READ / 2 };
}

async function read(x0: number, y0: number): Promise<string | null> {
  const { readCanvasRegion } = await import("@/templates/raster");
  const rgba = await readCanvasRegion(x0, y0, PICTURE_READ, PICTURE_READ);
  const found = densestWindow(rgba, PICTURE_READ);
  if (!found) return null;
  const source = document.createElement("canvas");
  source.width = PICTURE_READ;
  source.height = PICTURE_READ;
  const sourceCtx = source.getContext("2d");
  const canvas = document.createElement("canvas");
  canvas.width = found.width;
  canvas.height = found.height;
  const ctx = canvas.getContext("2d");
  if (!sourceCtx || !ctx) return null;
  const image = sourceCtx.createImageData(PICTURE_READ, PICTURE_READ);
  image.data.set(rgba);
  sourceCtx.putImageData(image, 0, 0);
  ctx.fillStyle = PAPER;
  ctx.fillRect(0, 0, found.width, found.height);
  ctx.drawImage(source, found.x, found.y, found.width, found.height, 0, 0, found.width, found.height);
  const url = canvas.toDataURL("image/png");
  source.width = 0;
  canvas.width = 0;
  return url;
}

const kept = new Map<string, Promise<string | null>>();

/**
 * The picture as a data URL, or null. Never rejects and never takes longer
 * than a few seconds; one read per place and page load.
 */
export function regionPicture(latitude: number | null | undefined, longitude: number | null | undefined): Promise<string | null> {
  const area = pictureArea(latitude, longitude);
  if (!area) return Promise.resolve(null);
  const key = `${area.x0},${area.y0}`;
  const known = kept.get(key);
  if (known) return known;
  const picture = Promise.race([
    read(area.x0, area.y0).catch(() => null),
    new Promise<null>((resolve) => window.setTimeout(() => resolve(null), TIMEOUT_MS)),
  ]);
  kept.set(key, picture);
  return picture;
}
