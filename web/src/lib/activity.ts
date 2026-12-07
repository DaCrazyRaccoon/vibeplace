/** Series helpers for the staff activity page. */

export const HOUR_MS = 60 * 60 * 1000;
export const DAY_MS = 24 * HOUR_MS;

export interface Bucket {
  t: number;
  painters: number;
  pixels: number;
}

/**
 * The buckets from the first one to `end`, `step` apart, with a zero bucket
 * for each step the server left out (nobody painted then). Buckets after
 * `end` are dropped: the page passes the last COMPLETE day or hour, so the
 * chart does not dip at its right edge on a count that is still growing.
 */
export function fillGaps(buckets: Bucket[], step: number, end: number): Bucket[] {
  if (buckets.length === 0 || buckets[0]!.t > end) return [];
  const byTime = new Map(buckets.map((b) => [b.t, b]));
  const out: Bucket[] = [];
  for (let t = buckets[0]!.t; t <= end; t += step) {
    out.push(byTime.get(t) ?? { t, painters: 0, pixels: 0 });
  }
  return out;
}

/** The items at or after `end - span` (all of them when `span` is null). */
export function lastSpan<T extends { t: number }>(items: T[], span: number | null, end: number): T[] {
  if (span === null) return items;
  return items.filter((item) => item.t >= end - span);
}

export interface ChartPoint {
  /** Position on the time axis, in milliseconds. */
  t: number;
  value: number;
  /** The full text for this point, shown when it is picked. */
  label: string;
}

/** The next 1, 2 or 5 times a power of ten at or above `max` (2 at least). */
export function niceMax(max: number): number {
  if (max <= 2) return 2;
  const power = 10 ** Math.floor(Math.log10(max));
  for (const step of [1, 2, 5, 10]) if (step * power >= max) return step * power;
  return 10 * power;
}

/** The index of the point nearest to `t`. Points are in time order. */
export function nearestIndex(points: ChartPoint[], t: number): number {
  let lo = 0;
  let hi = points.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (points[mid]!.t <= t) lo = mid;
    else hi = mid;
  }
  return t - points[lo]!.t <= points[hi]!.t - t ? lo : hi;
}
