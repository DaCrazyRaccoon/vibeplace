/**
 * Canvas archive: tiles of a dated, read-only snapshot of the whole canvas.
 *
 * The server mirrors the live tile URLs under `archive/<snapshot id>`, and
 * its overview pyramid goes up to level 11 (one tile for the whole world)
 * instead of 7, so pixels stay visible at every zoom. The map reads them
 * through the same "opx" protocol as the live tiles (pixel-protocol.ts),
 * with the snapshot id in the URL.
 */
import { API_BASE } from "@/api/base";
import { PIXEL_TILES } from "./constants";

export const ARCHIVE_TILES = {
  sourceId: "openplace-archive-tiles",
  layerId: "openplace-archive-tiles",
  /** Highest overview level: 2048 = 2^11 native tiles per side fit in one tile. */
  maxLevel: 11,
  /** z0 = overview level 11. */
  minzoom: 0,
} as const;

/** Snapshot ids are the UTC minute of the snapshot: "YYYYMMDD-HHmm". */
export function isSnapshotId(id: string): boolean {
  return /^\d{8}-\d{4}$/.test(id);
}

/** HTTP URL of one tile of a snapshot; level 0 = native, 1..11 = overview. */
export function archiveTileUrl(id: string, level: number, tileX: number, tileY: number): string {
  const base = `${API_BASE}/files/s0/archive/${id}`;
  return level <= 0 ? `${base}/tiles/${tileX}/${tileY}.png` : `${base}/overview/${level}/${tileX}/${tileY}.png`;
}

/** The `tiles` entry of the MapLibre raster source that shows snapshot `id`. */
export function archiveSourceTiles(id: string): string {
  return `${PIXEL_TILES.protocol}://archive/${id}/pixels/{z}/{x}/{y}.png`;
}

/** The snapshot id in an "opx" tile URL, or null for a live tile. */
export function archiveIdOfTileUrl(url: string): string | null {
  return /archive\/(\d{8}-\d{4})\/pixels\//.exec(url)?.[1] ?? null;
}
