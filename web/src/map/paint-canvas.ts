/**
 * PaintQueueCanvas — offscreen raster mirror of the paint queue.
 *
 * Rendering thousands of queued pixels as GeoJSON polygons re-tessellates and
 * re-serializes every feature on each update, which freezes multi-thousand
 * pixel strokes. Instead the queue is drawn onto a canvas at ONE canvas pixel
 * per world pixel and shown through a MapLibre canvas source (raster layer,
 * nearest-neighbour). Updates are O(changed pixels): a stroke segment only
 * touches the pixels it added/removed.
 *
 * The canvas covers the queue's bounding box plus a growth margin; it is
 * reallocated (and fully redrawn) only when a stroke escapes the covered
 * region. Selections whose bounding box exceeds MAX_DIM (spread over more
 * than two tiles, or straddling the antimeridian) set `overflow` — PaintLayer
 * falls back to the GeoJSON path for those rare cases.
 */
import { WORLD_PIXELS, edgeLat, edgeLng } from "@/game/coords";
import { PALETTE, TRANSPARENT_INDEX } from "@/game/palette";
import type { QueuedPixel } from "./paint-queue";

/**
 * Largest canvas dimension we allocate (world pixels; 2048² RGBA = 16 MB).
 * MapLibre uploads the whole canvas on every frame of a stroke, so this is
 * also the per-frame upload cap; it was 4096 (64 MB per frame, above what
 * iOS Safari allows for one canvas) until audit P-29.
 */
export const MAX_DIM = 2048;
/** Growth margin so ordinary strokes rarely force a reallocation. */
const MARGIN = 256;

/** Eraser marks: translucent danger red (the dashed outline's colour). */
export const ERASER_FILL = "rgba(194, 39, 48, 0.55)";

export type CanvasSyncResult =
  /** Nothing changed. */
  | "none"
  /** Pixels changed inside the current canvas region. */
  | "content"
  /** The canvas was reallocated/cleared — coordinates must be re-set. */
  | "geometry";

const key = (p: { globalX: number; globalY: number }) => p.globalX * WORLD_PIXELS + p.globalY;

export class PaintQueueCanvas {
  readonly canvas: HTMLCanvasElement;
  /** Queue bbox exceeded MAX_DIM — render via GeoJSON instead. */
  overflow = false;

  private readonly ctx: CanvasRenderingContext2D;
  /** coordinate key → colorIndex of what is currently DRAWN on the canvas. */
  private mirror = new Map<number, number>();
  /** The queue array of the last sync. */
  private synced: QueuedPixel[] | null = null;
  /** World pixel of the canvas' top-left corner. */
  private originX = 0;
  private originY = 0;

  constructor() {
    this.canvas = document.createElement("canvas");
    // Idle size. MapLibre 6 builds canvas-source textures without mipmaps and
    // recreates them on resize, so any size is safe; the MapLibre 4
    // power-of-two workaround (2×1 idle, width + 1) is gone (audit R-70).
    this.canvas.width = 1;
    this.canvas.height = 1;
    const ctx = this.canvas.getContext("2d");
    if (!ctx) throw new Error("2d canvas unavailable");
    this.ctx = ctx;
  }

  /** MapLibre image-source corner quad for the current allocation. */
  coordinates(): [[number, number], [number, number], [number, number], [number, number]] {
    const west = edgeLng(this.originX);
    const east = edgeLng(this.originX + this.canvas.width);
    const north = edgeLat(this.originY);
    const south = edgeLat(this.originY + this.canvas.height);
    return [
      [west, north],
      [east, north],
      [east, south],
      [west, south],
    ];
  }

  /** Reconcile the canvas with the queue. O(queue) bookkeeping, O(changed) drawing. */
  sync(queue: QueuedPixel[]): CanvasSyncResult {
    // The queue store makes a new array on every change: the same array
    // (every zoom frame calls sync) needs no work at all (audit P-52c).
    if (queue === this.synced) return "none";
    this.synced = queue;
    const current = new Map<number, number>();
    for (const p of queue) current.set(key(p), p.colorIndex);

    if (current.size === 0) {
      if (this.mirror.size === 0 && !this.overflow && this.canvas.height === 1) return "none";
      this.reset();
      return "geometry";
    }

    // Bounding box of the whole queue (cheap: pure integer math per entry).
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const k of current.keys()) {
      const gx = Math.floor(k / WORLD_PIXELS);
      const gy = k - gx * WORLD_PIXELS;
      if (gx < minX) minX = gx;
      if (gx > maxX) maxX = gx;
      if (gy < minY) minY = gy;
      if (gy > maxY) maxY = gy;
    }

    if (maxX - minX + 1 > MAX_DIM || maxY - minY + 1 > MAX_DIM) {
      const entered = !this.overflow;
      this.reset();
      this.overflow = true;
      return entered ? "geometry" : "none";
    }

    const fits =
      !this.overflow &&
      this.mirror.size > 0 &&
      minX >= this.originX &&
      minY >= this.originY &&
      maxX < this.originX + this.canvas.width &&
      maxY < this.originY + this.canvas.height;

    if (!fits) {
      // (Re)allocate around the bbox with margin, clamped to world bounds and
      // MAX_DIM. The origin moves east/south when needed so the far edge of
      // the bbox always fits: a bbox 3,841–4,096 px wide used to lose its far
      // pixels off the canvas (audit B-51). Setting width/height clears the
      // canvas, so redraw everything.
      this.overflow = false;
      this.originX = Math.max(0, minX - MARGIN, maxX + 1 - MAX_DIM);
      this.originY = Math.max(0, minY - MARGIN, maxY + 1 - MAX_DIM);
      this.canvas.width = Math.min(MAX_DIM, Math.min(WORLD_PIXELS, maxX + 1 + MARGIN) - this.originX);
      this.canvas.height = Math.min(MAX_DIM, Math.min(WORLD_PIXELS, maxY + 1 + MARGIN) - this.originY);
      for (const [k, colorIndex] of current) this.draw(k, colorIndex);
      this.mirror = current;
      return "geometry";
    }

    // Incremental diff: draw additions/recolours, erase removals.
    let changed = 0;
    for (const [k, colorIndex] of current) {
      if (this.mirror.get(k) !== colorIndex) {
        this.draw(k, colorIndex);
        changed++;
      }
    }
    for (const k of this.mirror.keys()) {
      if (!current.has(k)) {
        this.clearPixel(k);
        changed++;
      }
    }
    this.mirror = current;
    return changed > 0 ? "content" : "none";
  }

  private reset() {
    this.mirror = new Map();
    this.overflow = false;
    this.originX = 0;
    this.originY = 0;
    this.canvas.width = 1;
    this.canvas.height = 1;
  }

  private draw(k: number, colorIndex: number) {
    const gx = Math.floor(k / WORLD_PIXELS);
    const gy = k - gx * WORLD_PIXELS;
    const x = gx - this.originX;
    const y = gy - this.originY;
    // clearRect first: fillRect over old content would alpha-blend.
    this.ctx.clearRect(x, y, 1, 1);
    this.ctx.fillStyle =
      colorIndex === TRANSPARENT_INDEX ? ERASER_FILL : (PALETTE[colorIndex]?.hex ?? "#000000");
    this.ctx.fillRect(x, y, 1, 1);
  }

  private clearPixel(k: number) {
    const gx = Math.floor(k / WORLD_PIXELS);
    const gy = k - gx * WORLD_PIXELS;
    this.ctx.clearRect(gx - this.originX, gy - this.originY, 1, 1);
  }
}
