/**
 * Pixel tile protocol — HOW THE PIXEL OVERLAY WORKS (documented choice).
 *
 * MapLibre raster sources are scheme-based ({z}/{x}/{y}); the openplace
 * server serves 1000×1000 pixel tiles at /files/s0/tiles/{x}/{y}.png with
 * NO {z} (native z11) plus an overview pyramid for lower zooms. We therefore
 * register a custom protocol "opx://" and declare a raster source with
 * tileSize 1000 for zooms 4–11: z11 maps to one native tile per 1000px game
 * tile, z < 11 to overview level 11 − z (nearest-neighbour on native tiles,
 * linear on overview tiles: applyPixelResampling in map-utils.ts).
 *
 * The protocol handler:
 *   1. real API mode → the HTTP tile; a failed fetch gives a transparent
 *      placeholder, never a fabricated tile;
 *   2. mock mode → a DETERMINISTIC seeded mock tile generated client-side,
 *      overlaid with the mock adapter's painted pixels.
 */
import * as maplibregl from "maplibre-gl";
import { PALETTE } from "@/game/palette";
import { TILE_SIZE } from "@/game/coords";
import { PIXEL_TILES, nativeTileUrl } from "./constants";
import { archiveIdOfTileUrl, archiveTileUrl } from "./archive";
import { API_MODE } from "@/api";

// The mock world is loaded on demand so a real-mode build never bundles it
// (audit P10): the helpers sit in their own chunk that a real-mode session
// never requests, and the mock's localStorage seed never runs at boot.
type MockHelpers = typeof import("@/api/mock");
let mockHelpers: Promise<MockHelpers> | null = null;
function loadMockHelpers(): Promise<MockHelpers> {
  mockHelpers ??= import("@/api/mock");
  return mockHelpers;
}

/* ------------------------------------------------------------------ */
/* Deterministic mock tile renderer                                   */
/* ------------------------------------------------------------------ */

function hashTile(tileX: number, tileY: number): number {
  // cheap stable 32-bit hash of the tile coordinate
  let h = 2166136261;
  h = Math.imul(h ^ (tileX & 0xffff), 16777619);
  h = Math.imul(h ^ (tileY & 0xffff), 16777619);
  h = Math.imul(h ^ (tileX >>> 16), 16777619);
  return h >>> 0;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const TILE_CACHE_LIMIT = 128;
const tileCache = new Map<string, ArrayBuffer>();

function cacheTile(key: string, data: ArrayBuffer) {
  if (tileCache.size >= TILE_CACHE_LIMIT) {
    const oldest = tileCache.keys().next().value;
    if (oldest !== undefined) tileCache.delete(oldest);
  }
  tileCache.set(key, data);
}

/** Drop cached tiles when the mock world changes (paint, eraser, reset). */
let cacheVersion = -1;
async function ensureCacheFresh(): Promise<void> {
  const { getMockPixelsVersion } = await loadMockHelpers();
  const version = getMockPixelsVersion();
  if (version !== cacheVersion) {
    tileCache.clear();
    cacheVersion = version;
  }
}

/**
 * Mock tile renderer. level 0 = native; level ≥ 1 downsamples the mock
 * pixels of the covered 2^level × 2^level native tiles (any-painted-wins),
 * mirroring the real overview pyramid. Deep levels cap the tile scan.
 */
export async function generateMockTile(tileX: number, tileY: number, level = 0): Promise<ArrayBuffer> {
  await ensureCacheFresh();
  const { getMockTilePixels } = await loadMockHelpers();
  const cacheKey = `${level}:${tileX},${tileY}`;
  const cached = tileCache.get(cacheKey);
  if (cached) return cached.slice(0);

  const canvas = document.createElement("canvas");
  canvas.width = TILE_SIZE;
  canvas.height = TILE_SIZE;
  const ctx = canvas.getContext("2d");
  if (!ctx) return new ArrayBuffer(0);

  if (level === 0) {
    // Seeded "old world" noise: some tiles carry faint painted speckles so
    // zoomed-out browsing doesn't look empty. Deterministic per tile.
    const rng = mulberry32(hashTile(tileX, tileY));
    if (rng() < 0.4) {
      const speckles = 8 + Math.floor(rng() * 90);
      for (let i = 0; i < speckles; i++) {
        const colorIndex = 1 + Math.floor(rng() * 31);
        const [r, g, b] = PALETTE[colorIndex].rgba;
        ctx.fillStyle = `rgb(${r},${g},${b})`;
        const x = Math.floor(rng() * 998);
        const y = Math.floor(rng() * 998);
        const size = rng() < 0.8 ? 1 : 2;
        ctx.fillRect(x, y, size, size);
      }
    }

    // Real painted pixels from the mock adapter, 1px each, exact palette color.
    for (const pixel of getMockTilePixels(tileX, tileY)) {
      const color = PALETTE[pixel.colorId];
      if (!color || pixel.colorId === 0) continue;
      const [r, g, b] = color.rgba;
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.fillRect(pixel.x, pixel.y, 1, 1);
    }
  } else {
    // Overview: 1 output px = `block` world px; painted mock pixels win.
    const span = 2 ** level;
    const block = span; // world px per output px
    for (let dy = 0; dy < span; dy++) {
      for (let dx = 0; dx < span; dx++) {
        for (const pixel of getMockTilePixels(tileX * span + dx, tileY * span + dy)) {
          const color = PALETTE[pixel.colorId];
          if (!color || pixel.colorId === 0) continue;
          const [r, g, b] = color.rgba;
          ctx.fillStyle = `rgb(${r},${g},${b})`;
          ctx.fillRect(
            Math.floor((dx * TILE_SIZE + pixel.x) / block),
            Math.floor((dy * TILE_SIZE + pixel.y) / block),
            1,
            1,
          );
        }
      }
    }
  }

  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  const data = blob ? await blob.arrayBuffer() : new ArrayBuffer(0);
  cacheTile(cacheKey, data);
  return data.slice(0);
}

/* ------------------------------------------------------------------ */
/* Protocol registration                                              */
/* ------------------------------------------------------------------ */

let registered = false;

/** 1×1 transparent PNG: what a failed tile renders until the next refresh (audit BUG-38). */
const TRANSPARENT_TILE = Uint8Array.from(
  atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="),
  (c) => c.charCodeAt(0),
).buffer;

/**
 * Native tiles decoded for sub-tiles. The sub-tiles of one native tile are
 * requested together (up to 64 at z14): they share one download and one
 * decode (decoding the whole tile again for each piece was most of the cost).
 * An entry is reused for SHARE_MS only, so a refresh still gets fresh pixels.
 */
const SHARE_MS = 2000;
/** A dropped bitmap is closed this much later: a crop may still be reading it. */
const CLOSE_AFTER_MS = 5000;
const sharedNative = new Map<string, { at: number; data: Promise<ImageBitmap | null> }>();

/** The decoded native tile, or null for a missing, empty or placeholder tile. */
function sharedNativeTile(key: string, load: () => Promise<ArrayBuffer | null>): Promise<ImageBitmap | null> {
  const now = Date.now();
  const entry = sharedNative.get(key);
  if (entry && now - entry.at < SHARE_MS) return entry.data;
  for (const [k, e] of sharedNative) {
    if (now - e.at < SHARE_MS) continue;
    sharedNative.delete(k);
    void e.data.then((bitmap) => {
      if (bitmap) setTimeout(() => bitmap.close(), CLOSE_AFTER_MS);
    });
  }
  const data = load()
    .then(async (png) => {
      if (!png || png.byteLength === 0) return null;
      const bitmap = await createImageBitmap(new Blob([png], { type: "image/png" }));
      // Not a full native tile (the transparent placeholder): nothing to cut.
      if (bitmap.width !== TILE_SIZE || bitmap.height !== TILE_SIZE) {
        bitmap.close();
        return null;
      }
      return bitmap;
    })
    .catch(() => null);
  sharedNative.set(key, { at: now, data });
  return data;
}

/**
 * Piece (subX, subY) of `split` per side of a decoded native tile, as PNG
 * bytes. MapLibre gets encoded bytes, as for every other tile: handing it the
 * cropped ImageBitmap directly was faster still, but pixels above the native
 * zoom then vanished in at least one browser (reported 2026-12-04).
 */
async function cutPiece(native: ImageBitmap, split: number, subX: number, subY: number): Promise<ArrayBuffer> {
  const size = TILE_SIZE / split;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return TRANSPARENT_TILE.slice(0);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(native, subX * size, subY * size, size, size, 0, 0, size, size);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  return blob ? await blob.arrayBuffer() : TRANSPARENT_TILE.slice(0);
}

/** Idempotent — safe to call from every MapView mount. */
export function registerPixelProtocol() {
  if (registered) return;
  registered = true;

  // MapLibre's promise-based protocol API. URLs carry {z}/{x}/{y}:
  // z = 11 hits the native tile endpoint, z < 11 the overview pyramid
  // (level = 11 − z), so the map has real tiles at every zoom.
  maplibregl.addProtocol(PIXEL_TILES.protocol, async (params, abortController) => {
    const match = /pixels\/(-?\d+)\/(-?\d+)\/(-?\d+)\.png/.exec(params.url);
    if (!match) throw new Error(`Malformed pixel tile url: ${params.url}`);
    const z = Number(match[1]);
    const tileX = Number(match[2]);
    const tileY = Number(match[3]);
    const level = PIXEL_TILES.nativeZoom - z;
    // A tile of an archived snapshot (archive.ts): same scheme, other endpoints.
    const archiveId = archiveIdOfTileUrl(params.url);
    const mockArchiveTile = async (x: number, y: number, mockLevel: number) =>
      (await import("./archive-mock")).renderMockArchiveTile(archiveId ?? "", mockLevel, x, y);

    if (level < 0) {
      // Above the native zoom: a piece of the native tile (see PIXEL_TILES.maxzoom).
      const split = 2 ** -level;
      const nativeX = Math.floor(tileX / split);
      const nativeY = Math.floor(tileY / split);
      const native = await sharedNativeTile(`${archiveId ?? ""}:${nativeX},${nativeY}`, async () => {
        if (API_MODE !== "real") {
          return archiveId ? mockArchiveTile(nativeX, nativeY, 0) : generateMockTile(nativeX, nativeY, 0);
        }
        const res = await fetch(archiveId ? archiveTileUrl(archiveId, 0, nativeX, nativeY) : nativeTileUrl(nativeX, nativeY));
        return res.ok ? res.arrayBuffer() : null;
      });
      if (!native) return { data: TRANSPARENT_TILE.slice(0) };
      try {
        return { data: await cutPiece(native, split, tileX - nativeX * split, tileY - nativeY * split) };
      } catch {
        return { data: TRANSPARENT_TILE.slice(0) };
      }
    }

    if (API_MODE === "real") {
      // Live tiles only — a failed fetch renders a transparent placeholder,
      // never the mock renderer: fabricated pixels on a production map are
      // worse than a briefly missing tile. MapLibre skips errored tiles on
      // reload, so the placeholder is what lets the 15 s refresh cycle bring
      // the real tile back (audit BUG-38). Cancelled fetches stop downloading
      // (audit P16) and are reported as aborted, as MapLibre expects.
      const url = archiveId
        ? archiveTileUrl(archiveId, level, tileX, tileY)
        : level <= 0
          ? nativeTileUrl(tileX, tileY)
          : overviewTileUrl(level, tileX, tileY);
      let res: Response;
      try {
        res = await fetch(url, { signal: abortController?.signal });
      } catch (error) {
        if (abortController?.signal.aborted) throw error;
        return { data: TRANSPARENT_TILE.slice(0) };
      }
      if (!res.ok) return { data: TRANSPARENT_TILE.slice(0) };
      return { data: await res.arrayBuffer() };
    }
    if (archiveId) return { data: await mockArchiveTile(tileX, tileY, Math.max(0, level)) };
    return { data: await generateMockTile(tileX, tileY, Math.max(0, level)) };
  });

  // Repaint tiles promptly after local paint commits in mock mode.
  if (API_MODE !== "real") {
    void loadMockHelpers().then(({ subscribeMockPixelChanges }) => {
      subscribeMockPixelChanges(() => {
        void ensureCacheFresh();
      });
    });
  }
}

/**
 * Address of a zoomed-out tile. The server lets browsers and proxies keep one
 * for 60 s, but a proxy in front (Cloudflare's browser cache time, 4 hours by
 * default) can stretch that, and then an erased or reset canvas stays visible
 * zoomed out. The minute in the address makes every kept copy end with it.
 */
export function overviewTileUrl(level: number, tileX: number, tileY: number, now = Date.now()): string {
  return `${PIXEL_TILES.overviewUrl}/${level}/${tileX}/${tileY}.png?m=${Math.floor(now / 60_000)}`;
}

/** Test/dev helper. */
export function unregisterPixelProtocol() {
  if (!registered) return;
  registered = false;
  maplibregl.removeProtocol(PIXEL_TILES.protocol);
}
