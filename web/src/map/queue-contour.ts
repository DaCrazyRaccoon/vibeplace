/**
 * The outline of a crowded paint queue: only the edges between a queued pixel
 * and a pixel that is not queued, joined into long runs.
 *
 * One outline for each pixel is four line segments a pixel. A view with many
 * thousands of queued pixels made that too heavy, and the outlines were
 * dropped: while a player selected more, they came and went with the number
 * of pixels in view. The contour is light at any count, so a crowded view
 * keeps an outline. Eraser marks get their own contour.
 */
import { WORLD_PIXELS, edgeLat, edgeLng } from "@/game/coords";
import type { QueuedPixel } from "./paint-queue";

const key = (x: number, y: number) => x * WORLD_PIXELS + y;

/** Sorted positions joined into [from, to) runs. */
function runs(positions: number[]): Array<[number, number]> {
  positions.sort((a, b) => a - b);
  const out: Array<[number, number]> = [];
  for (const p of positions) {
    const last = out[out.length - 1];
    if (last && last[1] === p) last[1] = p + 1;
    else out.push([p, p + 1]);
  }
  return out;
}

function push(map: Map<number, number[]>, line: number, position: number): void {
  const list = map.get(line);
  if (list) list.push(position);
  else map.set(line, [position]);
}

/** The boundary of one set of pixels as line segments, clockwise (the line offset points inward). */
function boundary(pixels: QueuedPixel[]): GeoJSON.Position[][] {
  const set = new Set<number>();
  for (const p of pixels) set.add(key(p.globalX, p.globalY));
  const top = new Map<number, number[]>();
  const bottom = new Map<number, number[]>();
  const left = new Map<number, number[]>();
  const right = new Map<number, number[]>();
  for (const { globalX: x, globalY: y } of pixels) {
    if (!set.has(key(x, y - 1))) push(top, y, x);
    if (!set.has(key(x, y + 1))) push(bottom, y + 1, x);
    if (!set.has(key(x - 1, y))) push(left, x, y);
    if (!set.has(key(x + 1, y))) push(right, x + 1, y);
  }
  const lines: GeoJSON.Position[][] = [];
  for (const [y, xs] of top) for (const [a, b] of runs(xs)) lines.push([[edgeLng(a), edgeLat(y)], [edgeLng(b), edgeLat(y)]]);
  for (const [y, xs] of bottom) for (const [a, b] of runs(xs)) lines.push([[edgeLng(b), edgeLat(y)], [edgeLng(a), edgeLat(y)]]);
  for (const [x, ys] of right) for (const [a, b] of runs(ys)) lines.push([[edgeLng(x), edgeLat(a)], [edgeLng(x), edgeLat(b)]]);
  for (const [x, ys] of left) for (const [a, b] of runs(ys)) lines.push([[edgeLng(x), edgeLat(b)], [edgeLng(x), edgeLat(a)]]);
  return lines;
}

/** Contour features for the queue's preview source: one for painted pixels, one for eraser marks. */
export function queueContour(queue: QueuedPixel[]): GeoJSON.FeatureCollection {
  const paint: QueuedPixel[] = [];
  const erase: QueuedPixel[] = [];
  for (const p of queue) (p.colorIndex === 0 ? erase : paint).push(p);
  const features: GeoJSON.Feature[] = [];
  for (const [pixels, eraser] of [[paint, false], [erase, true]] as const) {
    if (pixels.length === 0) continue;
    features.push({
      type: "Feature",
      properties: { eraser },
      geometry: { type: "MultiLineString", coordinates: boundary(pixels) },
    });
  }
  return { type: "FeatureCollection", features };
}
