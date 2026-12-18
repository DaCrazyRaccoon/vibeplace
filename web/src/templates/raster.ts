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
import { TEMPLATE_LIMITS, fitSize, type OutlineMode, type Template } from "./model";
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

/**
 * `skip`: 1 for a pixel to leave out (the canvas already has it: "missing
 * pixels only"). `grow`: also paint a square of this radius around each drawn
 * pixel, half see-through, so a lone missing pixel can be found zoomed out.
 * The pixel itself keeps its full colour.
 */
export function gridCanvas(
  indices: Int16Array,
  w: number,
  h: number,
  onlyColor: number | null = null,
  outline: OutlineMode = "off",
  skip: Uint8Array | null = null,
  grow = 0,
): HTMLCanvasElement {
  const { canvas, ctx } = context2d(w, h);
  const out = ctx.createImageData(w, h);
  out.data.set(gridRgba(indices, w, h, onlyColor, outline, skip, grow));
  ctx.putImageData(out, 0, 0);
  return canvas;
}

/** The RGBA pixels gridCanvas draws (see there). */
export function gridRgba(
  indices: Int16Array,
  w: number,
  h: number,
  onlyColor: number | null = null,
  outline: OutlineMode = "off",
  skip: Uint8Array | null = null,
  grow = 0,
): Uint8ClampedArray {
  const data = new Uint8ClampedArray(w * h * 4);
  const drawn: number[] = [];
  for (let p = 0, i = 0; p < indices.length; p++, i += 4) {
    const index = indices[p]!;
    if (index < 0 || (onlyColor != null && index !== onlyColor)) continue;
    if (skip && skip[p] === 1) continue;
    if (outline !== "off" && !isEdgePixel(indices, w, h, p % w, (p - (p % w)) / w, outline)) continue;
    const rgba = PALETTE[index]!.rgba;
    data[i] = rgba[0];
    data[i + 1] = rgba[1];
    data[i + 2] = rgba[2];
    data[i + 3] = 255;
    if (grow > 0) drawn.push(p);
  }
  for (const p of drawn) {
    const rgba = PALETTE[indices[p]!]!.rgba;
    const px = p % w;
    const py = (p - px) / w;
    for (let y = Math.max(0, py - grow); y <= Math.min(h - 1, py + grow); y++) {
      for (let x = Math.max(0, px - grow); x <= Math.min(w - 1, px + grow); x++) {
        const i = (y * w + x) * 4;
        if (data[i + 3] !== 0) continue;
        data[i] = rgba[0];
        data[i + 1] = rgba[1];
        data[i + 2] = rgba[2];
        data[i + 3] = 150;
      }
    }
  }
  return data;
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

/** A picked file, decoded. A GIF gives its first frame; an Aseprite file its first frame, flattened. */
async function decodeFile(file: Blob): Promise<ImageBitmap> {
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
  if (!bitmap.width || !bitmap.height) {
    bitmap.close();
    throw new ImageFileError("unreadable");
  }
  return bitmap;
}

/**
 * A picked file as a template image: a PNG data URL within the account
 * limits. An image larger than the limits is scaled down to fit.
 */
export async function imageFromFile(file: Blob): Promise<{ image: string; w: number; h: number }> {
  const bitmap = await decodeFile(file);
  try {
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

/* The image editor works on a canvas copy of the picture: its source. */

/** A picked, dropped or pasted file as an editor source, at most as large as a template may be. */
export async function editorSourceFromFile(file: Blob): Promise<HTMLCanvasElement> {
  const bitmap = await decodeFile(file);
  try {
    const { w, h } = fitSize(bitmap.width, bitmap.height);
    const { canvas, ctx } = context2d(w, h);
    ctx.imageSmoothingEnabled = w !== bitmap.width || h !== bitmap.height;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(bitmap, 0, 0, w, h);
    return canvas;
  } finally {
    bitmap.close();
  }
}

/** A template's image as an editor source. */
export async function editorSourceFromImage(url: string): Promise<HTMLCanvasElement> {
  const image = await loadImage(url);
  const { canvas, ctx } = context2d(image.naturalWidth, image.naturalHeight);
  ctx.drawImage(image, 0, 0);
  return canvas;
}

/** The source turned a quarter or mirrored, as a new canvas. */
export function turnedCanvas(source: HTMLCanvasElement, turn: "left" | "right" | "flipX" | "flipY"): HTMLCanvasElement {
  const quarter = turn === "left" || turn === "right";
  const { canvas, ctx } = context2d(quarter ? source.height : source.width, quarter ? source.width : source.height);
  if (turn === "left") ctx.setTransform(0, -1, 1, 0, 0, canvas.height);
  if (turn === "right") ctx.setTransform(0, 1, -1, 0, canvas.width, 0);
  if (turn === "flipX") ctx.setTransform(-1, 0, 0, 1, canvas.width, 0);
  if (turn === "flipY") ctx.setTransform(1, 0, 0, -1, 0, canvas.height);
  ctx.drawImage(source, 0, 0);
  return canvas;
}

/** The source at the output size: smooth (as a template scales) or crisp (nearest pixel, for pixel art). */
export function sampledRgba(source: HTMLCanvasElement, w: number, h: number, smooth: boolean): Uint8ClampedArray {
  if (smooth) return scaledRgba(source, source.width, source.height, w, h);
  const { canvas, ctx } = context2d(w, h);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(source, 0, 0, w, h);
  const data = ctx.getImageData(0, 0, w, h).data;
  canvas.width = 0;
  return data;
}

/** A canvas as a template image; null when the PNG is larger than a template may hold. */
export function templatePng(canvas: HTMLCanvasElement): string | null {
  const image = canvas.toDataURL("image/png");
  return (image.length - "data:image/png;base64,".length) * 0.75 <= TEMPLATE_LIMITS.maxImageBytes ? image : null;
}

/** Shows RGBA pixels on a canvas, which takes their size. */
export function paintRgba(canvas: HTMLCanvasElement, rgba: Uint8ClampedArray, w: number, h: number): void {
  canvas.width = w;
  canvas.height = h;
  const pixels = new ImageData(w, h);
  pixels.data.set(rgba);
  canvas.getContext("2d")?.putImageData(pixels, 0, 0);
}
