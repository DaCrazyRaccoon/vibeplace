/**
 * Paint bucket: the pixels a fill selects, nearest to the press first.
 *
 * A fill starts on one canvas pixel and spreads through the pixels that
 * touch it by a side and have the same colour (or are all unpainted). It
 * never crosses another colour. It works on a square of the canvas read once
 * at the press, so it also stops at the edge of that square.
 */
import { WORLD_PIXELS, wrapGlobalX } from "@/game/coords";
import { indicesFromRgba } from "@/templates/progress";
import { readCanvasRegion } from "@/templates/raster";

/** How far a fill reaches from the press, in pixels, each way. */
export const BUCKET_RADIUS = 128;

export interface BucketRegion {
  /** World pixel of the region's top-left corner (gx0 may be outside 0..WORLD_PIXELS: X wraps). */
  gx0: number;
  gy0: number;
  w: number;
  h: number;
  /** Palette index per pixel, row by row; -1 where nothing is painted. */
  indices: Int16Array;
}

/** The canvas around a world pixel, as palette colours. */
export async function readBucketRegion(origin: { gx: number; gy: number }, radius = BUCKET_RADIUS): Promise<BucketRegion> {
  const gx0 = origin.gx - radius;
  const gy0 = Math.max(0, origin.gy - radius);
  const w = radius * 2 + 1;
  const h = Math.min(WORLD_PIXELS, origin.gy + radius + 1) - gy0;
  return { gx0, gy0, w, h, indices: indicesFromRgba(await readCanvasRegion(gx0, gy0, w, h)) };
}

/** The most pixels one step reads from the fill while it looks for pixels to paint. */
export const BUCKET_SCAN_MAX = 4096;

/**
 * The next pixels of the fill that `select` keeps, up to `want` of them.
 * With Easy paint on, `select` drops the pixels the template does not want in
 * this colour: the step reads on past them, so the fill paints at its full
 * pace and does not spend its steps on pixels it skips. One step reads at
 * most `scanMax` pixels, which bounds its work.
 */
export function nextSelected<T>(
  fill: BucketFill,
  want: number,
  select: (points: Array<{ gx: number; gy: number }>) => T[],
  scanMax = BUCKET_SCAN_MAX,
): { picked: T[]; scanned: number } {
  const picked: T[] = [];
  let scanned = 0;
  while (picked.length < want && scanned < scanMax && !fill.done) {
    const points = fill.next(Math.min(want - picked.length, scanMax - scanned));
    scanned += points.length;
    for (const pixel of select(points)) picked.push(pixel);
  }
  return { picked, scanned };
}

export class BucketFill {
  /** The colour the fill spreads through (-1: unpainted pixels). */
  readonly source: number;
  private readonly region: BucketRegion;
  private readonly ox: number;
  private readonly oy: number;
  private readonly seen: Uint8Array;
  /** Binary min-heap of the frontier: squared distance to the press, then the pixel's index. */
  private readonly heapD: number[] = [];
  private readonly heapI: number[] = [];

  constructor(region: BucketRegion, origin: { gx: number; gy: number }) {
    this.region = region;
    this.ox = origin.gx - region.gx0;
    this.oy = origin.gy - region.gy0;
    this.seen = new Uint8Array(region.w * region.h);
    const inside = this.ox >= 0 && this.oy >= 0 && this.ox < region.w && this.oy < region.h;
    this.source = inside ? region.indices[this.oy * region.w + this.ox]! : -2;
    if (inside) this.push(this.ox, this.oy);
  }

  /** Nothing is left to select. */
  get done(): boolean {
    return this.heapI.length === 0;
  }

  private push(x: number, y: number) {
    const { w, h, indices } = this.region;
    if (x < 0 || y < 0 || x >= w || y >= h) return;
    const index = y * w + x;
    if (this.seen[index] || indices[index] !== this.source) return;
    this.seen[index] = 1;
    const d = (x - this.ox) ** 2 + (y - this.oy) ** 2;
    const { heapD, heapI } = this;
    let at = heapI.length;
    heapD.push(d);
    heapI.push(index);
    while (at > 0) {
      const parent = (at - 1) >> 1;
      if (heapD[parent]! <= d) break;
      heapD[at] = heapD[parent]!;
      heapI[at] = heapI[parent]!;
      at = parent;
    }
    heapD[at] = d;
    heapI[at] = index;
  }

  private pop(): number {
    const { heapD, heapI } = this;
    const top = heapI[0]!;
    const d = heapD.pop()!;
    const index = heapI.pop()!;
    const n = heapI.length;
    if (n > 0) {
      let at = 0;
      for (;;) {
        let child = at * 2 + 1;
        if (child >= n) break;
        if (child + 1 < n && heapD[child + 1]! < heapD[child]!) child++;
        if (heapD[child]! >= d) break;
        heapD[at] = heapD[child]!;
        heapI[at] = heapI[child]!;
        at = child;
      }
      heapD[at] = d;
      heapI[at] = index;
    }
    return top;
  }

  /** The next `count` pixels of the fill, nearest first (fewer when the area runs out). */
  next(count: number): Array<{ gx: number; gy: number }> {
    const { w, gx0, gy0 } = this.region;
    const out: Array<{ gx: number; gy: number }> = [];
    while (out.length < count && this.heapI.length > 0) {
      const index = this.pop();
      const x = index % w;
      const y = (index - x) / w;
      out.push({ gx: wrapGlobalX(gx0 + x), gy: gy0 + y });
      this.push(x + 1, y);
      this.push(x - 1, y);
      this.push(x, y + 1);
      this.push(x, y - 1);
    }
    return out;
  }
}
