/**
 * Mock archive (mock API mode only): a small made-up world that grows from
 * one snapshot to the next, drawn in the browser. It has lone pixels and
 * large pieces, so the page can be checked at every zoom without a server.
 */
import { PALETTE } from "@/game/palette";
import { TILE_SIZE, lngLatToGlobalPixel } from "@/game/coords";
import type { ArchiveSnapshot } from "@/api/types";

const DAY_MS = 86_400_000;
export const MOCK_SNAPSHOT_COUNT = 14;

/** Daily snapshots, just after 00:00 UTC, ending today. Oldest first. */
export function mockArchiveSnapshots(now = new Date()): ArchiveSnapshot[] {
  const today = Math.floor(now.getTime() / DAY_MS) * DAY_MS;
  const snapshots: ArchiveSnapshot[] = [];
  for (let i = MOCK_SNAPSHOT_COUNT - 1; i >= 0; i--) {
    const takenAt = new Date(today - i * DAY_MS + 60_000);
    const iso = takenAt.toISOString();
    snapshots.push({
      id: `${iso.slice(0, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}-${iso.slice(11, 13)}${iso.slice(14, 16)}`,
      takenAt: iso,
      tiles: 40 + (MOCK_SNAPSHOT_COUNT - 1 - i) * 6,
    });
  }
  return snapshots;
}

interface Piece {
  /** Top-left world pixel and size. */
  x: number;
  y: number;
  w: number;
  h: number;
  colorA: number;
  colorB: number;
  /** Snapshots ago this piece was first painted (0 = only in the newest). */
  age: number;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ANCHORS: readonly [number, number][] = [
  [-73.57, 45.5], [-74.0, 40.71], [2.35, 48.86], [-0.13, 51.51], [13.4, 52.52], [139.69, 35.69],
  [-46.63, -23.55], [151.21, -33.87], [28.98, 41.01], [77.21, 28.61], [-99.13, 19.43], [18.42, -33.92],
];

let pieces: Piece[] | null = null;

function mockPieces(): Piece[] {
  if (pieces) return pieces;
  const rng = mulberry32(20261204);
  const list: Piece[] = [];
  for (const [lng, lat] of ANCHORS) {
    const center = lngLatToGlobalPixel(lng, lat);
    for (let i = 0; i < 9; i++) {
      // Sizes from one lone pixel to a piece several tiles wide.
      const size = i === 0 ? 1 : Math.round(4 * 3.2 ** (rng() * 5.5));
      const spread = 6000;
      list.push({
        x: Math.round(center.globalX + (rng() - 0.5) * spread),
        y: Math.round(center.globalY + (rng() - 0.5) * spread),
        w: size,
        h: Math.max(1, Math.round(size * (0.5 + rng()))),
        colorA: 1 + Math.floor(rng() * 31),
        colorB: 1 + Math.floor(rng() * 31),
        age: Math.floor(rng() * MOCK_SNAPSHOT_COUNT),
      });
    }
  }
  pieces = list;
  return list;
}

/**
 * RGBA pixels of one mock archive tile. `snapshotsAgo` 0 = the newest
 * snapshot. An output pixel is painted when any world pixel of its block is,
 * like the real overview pyramid.
 */
export function mockArchiveTilePixels(snapshotsAgo: number, level: number, tileX: number, tileY: number): Uint8ClampedArray {
  const data = new Uint8ClampedArray(TILE_SIZE * TILE_SIZE * 4);
  const scale = 2 ** level;
  const originX = tileX * TILE_SIZE;
  const originY = tileY * TILE_SIZE;
  for (const piece of mockPieces()) {
    if (piece.age < snapshotsAgo) continue;
    const x0 = Math.max(0, Math.floor(piece.x / scale) - originX);
    const y0 = Math.max(0, Math.floor(piece.y / scale) - originY);
    const x1 = Math.min(TILE_SIZE - 1, Math.floor((piece.x + piece.w - 1) / scale) - originX);
    const y1 = Math.min(TILE_SIZE - 1, Math.floor((piece.y + piece.h - 1) / scale) - originY);
    if (x1 < x0 || y1 < y0) continue;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        // Diagonal stripes, 4 world pixels wide, read at the block's first world pixel.
        const dx = Math.max(0, (x + originX) * scale - piece.x);
        const dy = Math.max(0, (y + originY) * scale - piece.y);
        const [r, g, b] = PALETTE[((dx + dy) >> 2) % 2 === 0 ? piece.colorA : piece.colorB].rgba;
        const o = (y * TILE_SIZE + x) * 4;
        data[o] = r;
        data[o + 1] = g;
        data[o + 2] = b;
        data[o + 3] = 255;
      }
    }
  }
  return data;
}

/** PNG of one mock archive tile of snapshot `id` (an unknown id shows the newest). */
export async function renderMockArchiveTile(id: string, level: number, tileX: number, tileY: number): Promise<ArrayBuffer> {
  const snapshots = mockArchiveSnapshots();
  const index = snapshots.findIndex((snapshot) => snapshot.id === id);
  const snapshotsAgo = index < 0 ? 0 : snapshots.length - 1 - index;
  const canvas = document.createElement("canvas");
  canvas.width = TILE_SIZE;
  canvas.height = TILE_SIZE;
  const ctx = canvas.getContext("2d");
  if (!ctx) return new ArrayBuffer(0);
  const image = ctx.createImageData(TILE_SIZE, TILE_SIZE);
  image.data.set(mockArchiveTilePixels(snapshotsAgo, level, tileX, tileY));
  ctx.putImageData(image, 0, 0);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  return blob ? await blob.arrayBuffer() : new ArrayBuffer(0);
}
