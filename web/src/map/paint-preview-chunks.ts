/**
 * The paint queue as small square textures ("chunks"), for the preview layer
 * (paint-preview-layer.ts).
 *
 * The world is cut into CHUNK × CHUNK game pixels. A chunk that holds a queued
 * pixel owns two bytes a pixel: the colour index and a "queued" flag. The
 * preview layer draws the fill AND the border of every queued pixel from
 * these bytes in one pass, so the two cannot disagree.
 *
 * There is no size limit and no fallback: a queue spread over the world is
 * more chunks, and a chunk at the date line is drawn once for each copy of
 * the world in view. An update costs O(queue) bookkeeping and O(changed
 * pixels) writes.
 */
import { WORLD_PIXELS } from "@/game/coords";
import type { QueuedPixel } from "./paint-queue";

/** Side of one chunk in game pixels (a power of two: also the texture size). */
export const CHUNK = 256;
/** Bytes a pixel: colour index, then 255 when the pixel is queued. */
export const CHUNK_CHANNELS = 2;

const CHUNKS_PER_AXIS = Math.ceil(WORLD_PIXELS / CHUNK);

export interface PreviewChunk {
  /** World pixel of the chunk's top-left corner. */
  readonly originX: number;
  readonly originY: number;
  readonly data: Uint8Array;
  /** Queued pixels in the chunk. */
  count: number;
  /** `data` changed since the last upload. */
  dirty: boolean;
  /** The layer's texture of this chunk, when it has one. */
  texture: WebGLTexture | null;
}

/** A chunk to draw, at the world copy it is seen in. */
export interface VisibleChunk {
  chunk: PreviewChunk;
  /** World pixel of the drawn corner: the chunk's origin plus whole worlds. */
  x: number;
  y: number;
}

/** The view in world pixels. `minX`/`maxX` are not wrapped: they may lie outside the world. */
export interface PixelBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

const pixelKey = (p: { globalX: number; globalY: number }) => p.globalX * WORLD_PIXELS + p.globalY;

/**
 * Marked pixels as chunk textures. The base of the paint preview (below) and
 * of the staff outline (area-outline-layer.ts).
 *
 * `cell` is the side of one texel in game pixels: 1 for exact pixels, more
 * for a coarser grid whose texel is marked when any pixel in it is.
 */
export class PixelChunks {
  readonly chunks = new Map<number, PreviewChunk>();
  readonly cell: number;
  /** Game pixels one chunk covers along an axis. */
  readonly span: number;
  /** Textures of chunks that emptied: the layer deletes them (takeDropped). */
  private dropped: WebGLTexture[] = [];

  constructor(cell = 1) {
    this.cell = cell;
    this.span = CHUNK * cell;
  }

  /** Mark the texel that holds world pixel (globalX, globalY) with `value`. */
  mark(globalX: number, globalY: number, value: number): void {
    this.write(globalX * WORLD_PIXELS + globalY, value);
  }

  /** Empty every chunk; their textures go to takeDropped. */
  clear(): void {
    for (const chunk of this.chunks.values()) {
      if (chunk.texture) this.dropped.push(chunk.texture);
    }
    this.chunks.clear();
  }

  /** The chunks that touch the view, once for each copy of the world they show in. */
  visible(bounds: PixelBounds): VisibleChunk[] {
    const out: VisibleChunk[] = [];
    const firstWorld = Math.floor(bounds.minX / WORLD_PIXELS);
    const lastWorld = Math.floor(bounds.maxX / WORLD_PIXELS);
    for (const chunk of this.chunks.values()) {
      if (chunk.originY >= bounds.maxY || chunk.originY + this.span <= bounds.minY) continue;
      for (let world = firstWorld; world <= lastWorld; world++) {
        const x = chunk.originX + world * WORLD_PIXELS;
        if (x < bounds.maxX && x + this.span > bounds.minX) out.push({ chunk, x, y: chunk.originY });
      }
    }
    return out;
  }

  /** Textures to delete: their chunks are gone. Empties the list. */
  takeDropped(): WebGLTexture[] {
    const out = this.dropped;
    this.dropped = [];
    return out;
  }

  /** The GL context is gone (style swap, context loss): every chunk uploads again. */
  forgetTextures(): void {
    this.dropped = [];
    for (const chunk of this.chunks.values()) {
      chunk.texture = null;
      chunk.dirty = true;
    }
  }

  private locate(key: number): { chunkKey: number; originX: number; originY: number; offset: number } {
    const globalX = Math.floor(key / WORLD_PIXELS);
    const globalY = key - globalX * WORLD_PIXELS;
    const cx = Math.floor(globalX / this.span);
    const cy = Math.floor(globalY / this.span);
    const tx = Math.floor((globalX - cx * this.span) / this.cell);
    const ty = Math.floor((globalY - cy * this.span) / this.cell);
    return {
      chunkKey: cx * CHUNKS_PER_AXIS + cy,
      originX: cx * this.span,
      originY: cy * this.span,
      offset: (ty * CHUNK + tx) * CHUNK_CHANNELS,
    };
  }

  protected write(key: number, colorIndex: number) {
    const at = this.locate(key);
    let chunk = this.chunks.get(at.chunkKey);
    if (!chunk) {
      chunk = {
        originX: at.originX,
        originY: at.originY,
        data: new Uint8Array(CHUNK * CHUNK * CHUNK_CHANNELS),
        count: 0,
        dirty: true,
        texture: null,
      };
      this.chunks.set(at.chunkKey, chunk);
    }
    if (chunk.data[at.offset + 1] === 0) chunk.count++;
    chunk.data[at.offset] = colorIndex;
    chunk.data[at.offset + 1] = 255;
    chunk.dirty = true;
  }

  protected erase(key: number) {
    const at = this.locate(key);
    const chunk = this.chunks.get(at.chunkKey);
    if (!chunk || chunk.data[at.offset + 1] === 0) return;
    chunk.data[at.offset] = 0;
    chunk.data[at.offset + 1] = 0;
    chunk.dirty = true;
    if (--chunk.count === 0) {
      this.chunks.delete(at.chunkKey);
      if (chunk.texture) this.dropped.push(chunk.texture);
    }
  }
}

/** The paint queue as chunks: sync() brings them in line with the queue. */
export class PaintPreviewChunks extends PixelChunks {
  /** pixel key → colour index of what the chunks hold. */
  private mirror = new Map<number, number>();
  /** The queue array of the last sync. */
  private synced: QueuedPixel[] | null = null;

  /** Bring the chunks in line with the queue. True when a pixel changed. */
  sync(queue: QueuedPixel[]): boolean {
    // The queue store makes a new array on every change: the same array
    // (every frame calls sync) needs no work at all.
    if (queue === this.synced) return false;
    this.synced = queue;
    const current = new Map<number, number>();
    for (const p of queue) {
      if (p.globalX < 0 || p.globalX >= WORLD_PIXELS || p.globalY < 0 || p.globalY >= WORLD_PIXELS) continue;
      current.set(pixelKey(p), p.colorIndex);
    }
    let changed = false;
    for (const [key, colorIndex] of current) {
      if (this.mirror.get(key) !== colorIndex) {
        this.write(key, colorIndex);
        changed = true;
      }
    }
    for (const key of this.mirror.keys()) {
      if (!current.has(key)) {
        this.erase(key);
        changed = true;
      }
    }
    this.mirror = current;
    return changed;
  }
}

/**
 * The matrix that takes a chunk's own pixels (0..CHUNK) to clip space.
 *
 * `main` is MapLibre's matrix for mercator 0..1 (64-bit). The product is made
 * here in 64-bit and only then narrowed to 32-bit: its numbers are small near
 * the view, so the corners stay exact at any zoom. (One big quad placed with
 * 32-bit world coordinates drifted by several screen pixels above zoom 16.)
 * `shiftX`/`shiftY` move everything by a fraction of the world (alignShift).
 * `cell` is the chunk's texel size in game pixels (PixelChunks.cell).
 */
export function chunkMatrix(main: ArrayLike<number>, x: number, y: number, shiftX = 0, shiftY = 0, cell = 1): Float32Array {
  const tx = x / WORLD_PIXELS + shiftX;
  const ty = y / WORLD_PIXELS + shiftY;
  const out = new Float32Array(16);
  for (let row = 0; row < 4; row++) {
    out[row] = (main[row]! * cell) / WORLD_PIXELS;
    out[4 + row] = (main[4 + row]! * cell) / WORLD_PIXELS;
    out[8 + row] = main[8 + row]!;
    out[12 + row] = main[row]! * tx + main[4 + row]! * ty + main[12 + row]!;
  }
  return out;
}

/** MapLibre's tile size: the world is this many CSS pixels wide at zoom 0. */
const TILE_SIZE = 512;
const MAX_MERCATOR_LAT = 85.051129;

/**
 * The shift MapLibre gives raster tiles while the map is still: it moves them
 * by under half a CSS pixel so tile pixels land on screen pixels. The preview
 * takes the same shift, or its pixels would sit a fraction beside the painted
 * ones. Returned as a fraction of the world; valid for a map with no bearing
 * and no pitch (this app has neither).
 */
export function alignShift(
  center: { lng: number; lat: number },
  zoom: number,
  width: number,
  height: number,
): [number, number] {
  const worldSize = TILE_SIZE * 2 ** zoom;
  const lat = Math.max(-MAX_MERCATOR_LAT, Math.min(MAX_MERCATOR_LAT, center.lat));
  const x = ((center.lng + 180) / 360) * worldSize;
  const y = ((180 - (180 / Math.PI) * Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360))) / 360) * worldSize;
  const dx = x - Math.round(x) + (width % 2) / 2;
  const dy = y - Math.round(y) + (height % 2) / 2;
  return [(dx > 0.5 ? dx - 1 : dx) / worldSize, (dy > 0.5 ? dy - 1 : dy) / worldSize];
}
