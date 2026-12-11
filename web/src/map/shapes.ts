/**
 * Shape geometry for the rectangle and ellipse paint tools: exact pixel sets
 * in a bounding box, no pixel twice, no map and no store in here.
 *
 * A box is given by two opposite corners (both included), in any order. The
 * coordinates are plain integers: the caller wraps X around the world.
 *
 * ELLIPSE: a pixel belongs to the filled ellipse when its centre lies inside
 * the ellipse that touches the four sides of the box (the midpoint test). A
 * row or column of the box that no centre reaches (the tips of a thin
 * ellipse) gets its middle pixel, or its two middle pixels when the box is
 * even there, so the shape always spans its box and stays symmetric. The
 * outline is every filled pixel with a neighbour (up, down, left, right)
 * outside the shape: a closed line one pixel thick.
 */

export interface ShapePoint {
  gx: number;
  gy: number;
}

export type ShapeKind = "rect" | "ellipse";

interface Box {
  x0: number;
  y0: number;
  w: number;
  h: number;
}

function boxOf(a: ShapePoint, b: ShapePoint): Box {
  const x0 = Math.min(a.gx, b.gx);
  const y0 = Math.min(a.gy, b.gy);
  return { x0, y0, w: Math.abs(a.gx - b.gx) + 1, h: Math.abs(a.gy - b.gy) + 1 };
}

/** Every pixel of the box, row by row. */
export function rectFilled(a: ShapePoint, b: ShapePoint): ShapePoint[] {
  const { x0, y0, w, h } = boxOf(a, b);
  const points: ShapePoint[] = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) points.push({ gx: x0 + x, gy: y0 + y });
  }
  return points;
}

/** The border of the box, one pixel thick. A box one pixel wide or high is a line. */
export function rectOutline(a: ShapePoint, b: ShapePoint): ShapePoint[] {
  const { x0, y0, w, h } = boxOf(a, b);
  const points: ShapePoint[] = [];
  for (let x = 0; x < w; x++) points.push({ gx: x0 + x, gy: y0 });
  for (let y = 1; y < h - 1; y++) {
    points.push({ gx: x0, gy: y0 + y });
    if (w > 1) points.push({ gx: x0 + w - 1, gy: y0 + y });
  }
  if (h > 1) for (let x = 0; x < w; x++) points.push({ gx: x0 + x, gy: y0 + h - 1 });
  return points;
}

/** The middle pixel of a side of `size` pixels, or its two middle pixels when the size is even: [from, to]. */
function middle(size: number): [number, number] {
  return [Math.floor((size - 1) / 2), Math.ceil((size - 1) / 2)];
}

/**
 * The filled ellipse as a w×h grid of 0/1, row by row. Symmetric about both
 * axes of the box; every row and every column holds at least one pixel.
 */
function ellipseMask(w: number, h: number): Uint8Array {
  const mask = new Uint8Array(w * h);
  const rx = w / 2;
  const ry = h / 2;
  const [midX0, midX1] = middle(w);
  const [midY0, midY1] = middle(h);
  for (let y = 0; y < h; y++) {
    const dy = (y + 0.5 - ry) / ry;
    const half = rx * Math.sqrt(Math.max(0, 1 - dy * dy));
    // Pixel centres x + 0.5 within `half` of the centre line (a hair of slack for rounding).
    let from = Math.ceil(rx - half - 0.5 - 1e-9);
    let to = Math.floor(rx + half - 0.5 + 1e-9);
    if (from > to) {
      from = midX0;
      to = midX1;
    }
    for (let x = Math.max(0, from); x <= Math.min(w - 1, to); x++) mask[y * w + x] = 1;
  }
  // A column no row reached (a flat ellipse): its middle pixels.
  for (let x = 0; x < w; x++) {
    let any = false;
    for (let y = 0; y < h && !any; y++) any = mask[y * w + x] === 1;
    if (!any) {
      mask[midY0 * w + x] = 1;
      mask[midY1 * w + x] = 1;
    }
  }
  return mask;
}

/** Every pixel of the ellipse that touches the four sides of the box. */
export function ellipseFilled(a: ShapePoint, b: ShapePoint): ShapePoint[] {
  const { x0, y0, w, h } = boxOf(a, b);
  const mask = ellipseMask(w, h);
  const points: ShapePoint[] = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) if (mask[y * w + x]) points.push({ gx: x0 + x, gy: y0 + y });
  }
  return points;
}

/** The border of that ellipse: a closed line one pixel thick. */
export function ellipseOutline(a: ShapePoint, b: ShapePoint): ShapePoint[] {
  const { x0, y0, w, h } = boxOf(a, b);
  const mask = ellipseMask(w, h);
  const inside = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && mask[y * w + x] === 1;
  const points: ShapePoint[] = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!mask[y * w + x]) continue;
      if (!inside(x - 1, y) || !inside(x + 1, y) || !inside(x, y - 1) || !inside(x, y + 1)) {
        points.push({ gx: x0 + x, gy: y0 + y });
      }
    }
  }
  return points;
}

/** The pixels of a shape between two corners. */
export function shapePixels(kind: ShapeKind, a: ShapePoint, b: ShapePoint, filled: boolean): ShapePoint[] {
  if (kind === "rect") return filled ? rectFilled(a, b) : rectOutline(a, b);
  return filled ? ellipseFilled(a, b) : ellipseOutline(a, b);
}

/**
 * The far corner of a shape drag as an offset from the anchor: `square`
 * (SHIFT) makes both sides the longer one, then each side is held to
 * `maxSide` pixels and, for a filled shape, the box to `maxArea` pixels
 * (both sides shrink alike). `capped` tells that a limit cut the drag.
 */
export function constrainShape(
  dx: number,
  dy: number,
  options: { square: boolean; maxSide: number; maxArea?: number },
): { dx: number; dy: number; capped: boolean } {
  let w = Math.abs(dx) + 1;
  let h = Math.abs(dy) + 1;
  if (options.square) w = h = Math.max(w, h);
  let capped = false;
  if (w > options.maxSide || h > options.maxSide) {
    w = Math.min(w, options.maxSide);
    h = Math.min(h, options.maxSide);
    capped = true;
  }
  if (options.maxArea !== undefined && w * h > options.maxArea) {
    const scale = Math.sqrt(options.maxArea / (w * h));
    w = Math.max(1, Math.floor(w * scale));
    h = Math.max(1, Math.floor(h * scale));
    capped = true;
  }
  // A zero offset keeps the sign of the other side, so a square grows down-right from a straight drag.
  const sx = dx < 0 ? -1 : 1;
  const sy = dy < 0 ? -1 : 1;
  return { dx: sx * (w - 1), dy: sy * (h - 1), capped };
}
