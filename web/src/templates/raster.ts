/**
 * Browser-side pixel work for templates: decoding the image, scaling it to
 * the placed size, turning it into palette indices, drawing the grid the map
 * shows, and reading the canvas under a template. Everything that needs a
 * <canvas> lives here; the arithmetic is in progress.ts.
 */
import { API_MODE } from "@/api";
import { TILE_COUNT, TILE_SIZE } from "@/game/coords";
import { PALETTE } from "@/game/palette";
import { nativeTileUrl } from "@/map/constants";
import { ASE_MAX_FILE_BYTES, AsepriteError, asepriteToCanvas, isAsepriteName } from "./aseprite";
import { TEMPLATE_LIMITS, fitSize, type Template } from "./model";
import { indicesFromRgba } from "./progress";

/** The largest picture the app will draw (the old template tool took up to 16 M pixels). */
export const MAX_DECODE_SIDE = 8192;
export const MAX_DECODE_PIXELS = 16_777_216;

export function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => {
      const w = image.naturalWidth;
      const h = image.naturalHeight;
      if (!w || !h) reject(new Error("empty image"));
      // A shared or old image can claim any size: one that would need a huge
      // canvas is refused before anything is drawn.
      else if (w > MAX_DECODE_SIDE || h > MAX_DECODE_SIDE || w * h > MAX_DECODE_PIXELS) reject(new Error("image too large"));
      else resolve(image);
    };
    image.onerror = () => reject(new Error("image could not be decoded"));
    image.src = url;
  });
}

function context2d(width: number, height: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("no canvas");
  return { canvas, ctx };
}

/**
 * The image at the placed size, as RGBA. Same sampling as the template tool
 * always used, so a template looks the same as before: smooth scaling, and
 * halving steps when shrinking. An image at its own size is read as is.
 */
export function scaledRgba(image: CanvasImageSource, sw: number, sh: number, dw: number, dh: number): Uint8ClampedArray {
  let { canvas, ctx } = context2d(dw < sw || dh < sh ? sw : dw, dw < sw || dh < sh ? sh : dh);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(image, 0, 0, sw, sh, 0, 0, canvas.width, canvas.height);
  let cw = canvas.width;
  let ch = canvas.height;
  while (cw > dw || ch > dh) {
    const nw = Math.max(dw, Math.ceil(cw / 2));
    const nh = Math.max(dh, Math.ceil(ch / 2));
    const next = context2d(nw, nh);
    next.ctx.imageSmoothingEnabled = true;
    next.ctx.imageSmoothingQuality = "high";
    next.ctx.drawImage(canvas, 0, 0, cw, ch, 0, 0, nw, nh);
    canvas.width = 0;
    ({ canvas, ctx } = next);
    cw = nw;
    ch = nh;
  }
  const data = ctx.getImageData(0, 0, dw, dh).data;
  canvas.width = 0;
  return data;
}

/** Palette index of every template pixel at its placed size (-1: none). */
export async function quantizeTemplate(t: Pick<Template, "image" | "w" | "h">): Promise<Int16Array> {
  const image = await loadImage(t.image);
  return indicesFromRgba(scaledRgba(image, image.naturalWidth, image.naturalHeight, t.w, t.h));
}

/** The palette grid as a canvas: one opaque palette colour per wanted pixel. */
export function gridCanvas(indices: Int16Array, w: number, h: number, onlyColor: number | null = null): HTMLCanvasElement {
  const { canvas, ctx } = context2d(w, h);
  const out = ctx.createImageData(w, h);
  const data = out.data;
  for (let p = 0, i = 0; p < indices.length; p++, i += 4) {
    const index = indices[p]!;
    if (index < 0 || (onlyColor != null && index !== onlyColor)) continue;
    const rgba = PALETTE[index]!.rgba;
    data[i] = rgba[0];
    data[i + 1] = rgba[1];
    data[i + 2] = rgba[2];
    data[i + 3] = 255;
  }
  ctx.putImageData(out, 0, 0);
  return canvas;
}

/** A small PNG of the grid for share codes, at most 512 px on a side. */
export function previewDataUrl(grid: HTMLCanvasElement): string {
  const scale = Math.min(1, 512 / Math.max(grid.width, grid.height));
  const { canvas, ctx } = context2d(Math.max(1, Math.round(grid.width * scale)), Math.max(1, Math.round(grid.height * scale)));
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(grid, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/png");
}

/** One native canvas tile, decoded; null when nothing is painted there or it cannot be read. */
async function readTile(tileX: number, tileY: number): Promise<ImageBitmap | null> {
  try {
    if (API_MODE !== "real") {
      const { generateMockTile } = await import("@/map/pixel-protocol");
      const bytes = await generateMockTile(tileX, tileY, 0);
      return bytes.byteLength ? await createImageBitmap(new Blob([bytes], { type: "image/png" })) : null;
    }
    // "no-cache" revalidates: an unchanged tile costs a 304, not a download.
    const response = await fetch(nativeTileUrl(tileX, tileY), { cache: "no-cache" });
    return response.ok ? await createImageBitmap(await response.blob()) : null;
  } catch {
    return null;
  }
}

/**
 * The canvas under the world rectangle (gx, gy, w, h) as RGBA; unpainted
 * pixels are transparent. Tiles are read one after another and released at
 * once, so a large template never holds more than one decoded tile.
 */
export async function readCanvasRegion(gx: number, gy: number, w: number, h: number): Promise<Uint8ClampedArray> {
  const { canvas, ctx } = context2d(w, h);
  ctx.imageSmoothingEnabled = false;
  const tx0 = Math.floor(gx / TILE_SIZE);
  const tx1 = Math.floor((gx + w - 1) / TILE_SIZE);
  const ty0 = Math.floor(gy / TILE_SIZE);
  const ty1 = Math.floor((gy + h - 1) / TILE_SIZE);
  for (let ty = ty0; ty <= ty1; ty++) {
    if (ty < 0 || ty >= TILE_COUNT) continue;
    for (let tx = tx0; tx <= tx1; tx++) {
      const bitmap = await readTile(((tx % TILE_COUNT) + TILE_COUNT) % TILE_COUNT, ty);
      if (!bitmap) continue;
      const left = tx * TILE_SIZE;
      const top = ty * TILE_SIZE;
      const x0 = Math.max(gx, left);
      const y0 = Math.max(gy, top);
      const sw = Math.min(gx + w, left + TILE_SIZE) - x0;
      const sh = Math.min(gy + h, top + TILE_SIZE) - y0;
      if (sw > 0 && sh > 0) ctx.drawImage(bitmap, x0 - left, y0 - top, sw, sh, x0 - gx, y0 - gy, sw, sh);
      bitmap.close();
    }
  }
  const data = ctx.getImageData(0, 0, w, h).data;
  canvas.width = 0;
  return data;
}

export class ImageFileError extends Error {
  readonly reason: "unreadable" | "tooLarge";
  constructor(reason: "unreadable" | "tooLarge") {
    super(reason);
    this.reason = reason;
  }
}

/**
 * A picked file as a template image: a PNG data URL within the account
 * limits. An image larger than the limits is scaled down to fit. A GIF gives
 * its first frame; an Aseprite file its first frame, flattened.
 */
export async function imageFromFile(file: Blob): Promise<{ image: string; w: number; h: number }> {
  let bitmap: ImageBitmap;
  try {
    if (file instanceof File && isAsepriteName(file.name)) {
      if (file.size > ASE_MAX_FILE_BYTES) throw new AsepriteError("file too large", true);
      const sprite = await asepriteToCanvas(await file.arrayBuffer(), MAX_DECODE_SIDE, MAX_DECODE_PIXELS);
      try {
        bitmap = await createImageBitmap(sprite);
      } finally {
        sprite.width = 0;
      }
    } else {
      bitmap = await createImageBitmap(file);
    }
  } catch (error) {
    throw new ImageFileError(error instanceof AsepriteError && error.tooLarge ? "tooLarge" : "unreadable");
  }
  try {
    if (!bitmap.width || !bitmap.height) throw new ImageFileError("unreadable");
    let { w, h } = fitSize(bitmap.width, bitmap.height);
    for (;;) {
      const { canvas, ctx } = context2d(w, h);
      ctx.imageSmoothingEnabled = w !== bitmap.width || h !== bitmap.height;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(bitmap, 0, 0, w, h);
      const image = canvas.toDataURL("image/png");
      canvas.width = 0;
      // base64 length * 3/4 is the PNG's size.
      if ((image.length - "data:image/png;base64,".length) * 0.75 <= TEMPLATE_LIMITS.maxImageBytes) return { image, w, h };
      if (w <= 64 || h <= 64) throw new ImageFileError("tooLarge");
      w = Math.max(1, Math.floor(w * 0.8));
      h = Math.max(1, Math.floor(h * 0.8));
    }
  } finally {
    bitmap.close();
  }
}
