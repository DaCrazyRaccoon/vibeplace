/**
 * Decoded native pixel tiles for one-off reads: the eyedropper (one pixel)
 * and the report snapshot (up to four tiles) — audit P-53, S-21.
 *
 * A small LRU keeps the last few decoded 1000 × 1000 tiles, so picking
 * several colours or reporting pixels close together does not download and
 * decode the same PNG again. Reads never lag behind the map: an entry is
 * dropped whenever the map re-requests that tile (every periodic refresh,
 * and the committed tiles after a paint, see tile-refresh.ts), and it
 * expires after one refresh interval in any case. Downloads bypass the HTTP
 * cache (`cache: "no-store"`), as the report snapshot always did. A failed
 * download is not kept: the next read tries again.
 *
 * Bitmaps are closed when they leave the cache (audit P-52k), one task
 * later, so a reader that got the bitmap in the current task can still draw
 * it.
 */
import { PIXEL_TILES, nativeTileUrl } from "./constants";

/** Decoded tiles kept (4 MB of pixels each). Covers one report snapshot. */
const MAX_TILES = 4;
/** No entry outlives one map refresh interval. */
const MAX_AGE_MS = PIXEL_TILES.refreshIntervalMs;

interface Entry {
  at: number;
  bitmap: Promise<ImageBitmap | null>;
}

const entries = new Map<string, Entry>();

const tileKey = (tileX: number, tileY: number) => `${tileX},${tileY}`;

function release(entry: Entry): void {
  void entry.bitmap.then((bitmap) => {
    if (bitmap) window.setTimeout(() => bitmap.close(), 0);
  });
}

async function download(tileX: number, tileY: number): Promise<ImageBitmap | null> {
  try {
    const res = await fetch(nativeTileUrl(tileX, tileY), { cache: "no-store" });
    if (!res.ok) return null;
    return await createImageBitmap(await res.blob());
  } catch {
    return null;
  }
}

/**
 * The decoded native tile (tileX, tileY), or null when it cannot be read
 * (missing tile, network error, bad image). Do not close the bitmap: the
 * cache owns it.
 */
export function fetchNativeTile(tileX: number, tileY: number): Promise<ImageBitmap | null> {
  const key = tileKey(tileX, tileY);
  const now = Date.now();
  const cached = entries.get(key);
  if (cached && now - cached.at < MAX_AGE_MS) {
    // Most recently used goes last.
    entries.delete(key);
    entries.set(key, cached);
    return cached.bitmap;
  }
  if (cached) {
    entries.delete(key);
    release(cached);
  }
  const entry: Entry = { at: now, bitmap: download(tileX, tileY) };
  entries.set(key, entry);
  // A failure is not remembered.
  void entry.bitmap.then((bitmap) => {
    if (!bitmap && entries.get(key) === entry) entries.delete(key);
  });
  while (entries.size > MAX_TILES) {
    const oldest = entries.keys().next().value as string;
    const evicted = entries.get(oldest)!;
    entries.delete(oldest);
    release(evicted);
  }
  return entry.bitmap;
}

/**
 * Drop cached tiles: the given native tiles, or all of them. The map calls
 * this whenever it re-requests pixel tiles.
 */
export function invalidateNativeTiles(tiles?: ReadonlyArray<{ tileX: number; tileY: number }>): void {
  const keys = tiles ? tiles.map((t) => tileKey(t.tileX, t.tileY)) : [...entries.keys()];
  for (const key of keys) {
    const entry = entries.get(key);
    if (!entry) continue;
    entries.delete(key);
    release(entry);
  }
}
