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
 * The canvas covers the queue's bounding box plus a growth margin, with its
 * edges on the GRID (see there: off the grid the preview is drawn slightly
 * beside the tile pixels). It is reallocated (and fully redrawn) only when a
 * stroke escapes the covered region. Selections that do not fit MAX_DIM
 * (spread over more than two tiles, or straddling the antimeridian) set
 * `overflow` — PaintLayer falls back to the GeoJSON path for those rare cases.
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
export const MAX_DIM = 2000;
/**
 * The canvas edges lie on multiples of this many world pixels.
 *
 * MapLibre places an image/canvas source by its four corners, and rounds
 * each corner to a whole unit of the tile that holds the source: 1/8192 of a
 * tile whose zoom follows from the source's size (ImageSource.setCoordinates,
 * `getTilePoint(coord)._round()`). A corner between two units moves, each
 * corner on its own, so the whole preview was shifted and stretched against
 * the pixel tiles: up to 0.06 game pixel for a small queue and 0.25 for a
 * wide one (that zoom-9 tile has 2 units per game pixel), which at zoom 15
 * on a phone is several device pixels. Players saw queued pixels "slightly
 * off the grid".
 *
 * The world is 125 × 2^14 pixels wide and a tile has 2^13 units, so a
 * multiple of 125 world pixels is a whole unit at every tile zoom from 1 up:
 * the rounding then changes nothing and the preview sits exactly on the
 * tile pixels.
 */
export const GRID = 125;
/**
 * Growth margin so ordinary strokes rarely force a reallocation. Kept small:
 * the canvas is one texture, and the fragment shader of a phone GPU has
 * about 10 bits of precision across it (mediump), so a smaller canvas is
 * also a more exact one (see PIXEL_TILES.maxzoom for the same limit).
 */
const MARGIN = 64;

const gridFloor = (value: number) => Math.floor(value / GRID) * GRID;
const gridCeil = (value: number) => Math.ceil(value / GRID) * GRID;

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

/** The grid-aligned span [from, to) of one axis for a bbox min..max (inclusive). */
function allocate(min: number, max: number): [number, number] {
  const from = gridFloor(Math.max(0, min - MARGIN));
  const to = gridCeil(Math.min(WORLD_PIXELS, max + 1 + MARGIN));
  return to - from <= MAX_DIM ? [from, to] : [gridFloor(min), gridCeil(max + 1)];
}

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

    // The smallest grid-aligned region that holds the bbox must fit.
    if (gridCeil(maxX + 1) - gridFloor(minX) > MAX_DIM || gridCeil(maxY + 1) - gridFloor(minY) > MAX_DIM) {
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
      // (Re)allocate around the bbox with margin, on the grid, clamped to
      // world bounds and MAX_DIM. When the margin does not fit, the region is
      // the bbox alone, so the far edge of the bbox always fits: a bbox
      // 3,841–4,096 px wide used to lose its far pixels off the canvas (audit
      // B-51). Setting width/height clears the canvas, so redraw everything.
      this.overflow = false;
      const [x0, x1] = allocate(minX, maxX);
      const [y0, y1] = allocate(minY, maxY);
      this.originX = x0;
      this.originY = y0;
      this.canvas.width = x1 - x0;
      this.canvas.height = y1 - y0;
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
