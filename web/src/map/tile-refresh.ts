/**
 * Pixel-tile refresh (audit P-6).
 *
 * Other players change the pixel tiles all the time, so MapView re-requests
 * them every PIXEL_TILES.refreshIntervalMs, and PaintLayer asks for the
 * tiles of each paint commit. This module decides what to re-request:
 *
 * - Periodic refresh: every tile of the source, as before (MapLibre's
 *   refreshTiles without ids, which also empties the out-of-view cache).
 *   While the camera moves, the refresh waits for the next "idle": a
 *   refresh mid-pan re-downloads tiles that are about to leave the view.
 *   If the camera still moves one interval later, the refresh runs anyway,
 *   so a long pan never shows tiles older than two intervals.
 * - After a commit: only the tiles the commit changed — the native tile and
 *   every overview tile above it — in view (refreshTiles with ids) and in
 *   the out-of-view cache (dropped, so they load again when they come back
 *   into view). The other tiles did not change with this commit; the next
 *   periodic refresh brings other players' changes, as before. When a tile
 *   of the source is still loading, its bytes may predate the commit and
 *   refreshTiles would skip it, so the full refresh runs instead. The full
 *   refresh also runs when the out-of-view cache is not reachable (another
 *   MapLibre version).
 *
 * Both paths drop the matching decoded tiles of native-tiles.ts, so the
 * eyedropper and the report snapshot never read older pixels than the map.
 */
import type * as maplibregl from "maplibre-gl";
import { PIXEL_TILES } from "./constants";
import { invalidateNativeTiles } from "./native-tiles";

/** One native (z11, 1000 × 1000 px) pixel tile. */
export interface NativeTileRef {
  tileX: number;
  tileY: number;
}

export interface TileId {
  x: number;
  y: number;
  z: number;
}

/**
 * MapLibre tile ids of the pixel source that show the given native tiles:
 * the tile at the native zoom and its overview ancestor at every zoom down
 * to the source minzoom (overview level k = native zoom − z covers
 * 2^k × 2^k native tiles, see pixel-protocol.ts). No duplicates.
 */
export function pixelSourceTileIds(tiles: readonly NativeTileRef[]): TileId[] {
  const seen = new Set<string>();
  const ids: TileId[] = [];
  for (const { tileX, tileY } of tiles) {
    for (let z = PIXEL_TILES.maxzoom; z >= PIXEL_TILES.minzoom; z--) {
      const level = PIXEL_TILES.nativeZoom - z;
      if (level < 0) {
        // Sub-tiles: every piece the native tile is cut into at this zoom.
        const split = 2 ** -level;
        for (let dy = 0; dy < split; dy++) {
          for (let dx = 0; dx < split; dx++) {
            const key = `${z}/${tileX * split + dx}/${tileY * split + dy}`;
            if (seen.has(key)) continue;
            seen.add(key);
            ids.push({ x: tileX * split + dx, y: tileY * split + dy, z });
          }
        }
        continue;
      }
      const id = { x: Math.floor(tileX / 2 ** level), y: Math.floor(tileY / 2 ** level), z };
      const key = `${id.z}/${id.x}/${id.y}`;
      if (seen.has(key)) continue;
      seen.add(key);
      ids.push(id);
    }
  }
  return ids;
}

/** The part of MapLibre's tile manager that the commit refresh uses. */
interface OutOfViewCache {
  filter(keep: (tile: { tileID: { canonical: TileId } }) => boolean): void;
}

function outOfViewCache(map: maplibregl.Map, sourceId: string): OutOfViewCache | null {
  const style = (map as unknown as { style?: { tileManagers?: Record<string, { _outOfViewCache?: unknown }> } }).style;
  const cache = style?.tileManagers?.[sourceId]?._outOfViewCache as Partial<OutOfViewCache> | undefined;
  return typeof cache?.filter === "function" ? (cache as OutOfViewCache) : null;
}

export interface PixelTileRefresher {
  /** The periodic (and tab-visible) refresh of every tile. */
  refreshAll(): void;
  /** Every tile, now, also while the camera moves (staff area clear). */
  refreshNow(): void;
  /** The tiles one commit changed. */
  refreshTouched(tiles: readonly NativeTileRef[]): void;
  /** Cancel a refresh that waits for "idle". */
  dispose(): void;
}

export function createPixelTileRefresher(
  map: maplibregl.Map,
  sourceId: string = PIXEL_TILES.sourceId,
): PixelTileRefresher {
  let waitingForIdle = false;

  const reloadEverything = () => {
    if (!map.getSource(sourceId)) return;
    map.refreshTiles(sourceId);
    invalidateNativeTiles();
  };

  const stopWaiting = () => {
    if (!waitingForIdle) return;
    waitingForIdle = false;
    map.off("idle", onIdle);
  };

  function onIdle() {
    stopWaiting();
    reloadEverything();
  }

  return {
    refreshAll() {
      if (map.isMoving() && !waitingForIdle) {
        waitingForIdle = true;
        map.on("idle", onIdle);
        return;
      }
      // Not moving, or still moving one interval later: refresh now.
      stopWaiting();
      reloadEverything();
    },

    refreshNow() {
      stopWaiting();
      reloadEverything();
    },

    refreshTouched(tiles) {
      if (tiles.length === 0 || !map.getSource(sourceId)) return;
      const cache = outOfViewCache(map, sourceId);
      if (!cache || !map.isSourceLoaded(sourceId)) {
        reloadEverything();
        return;
      }
      const ids = pixelSourceTileIds(tiles);
      const touched = new Set(ids.map((id) => `${id.z}/${id.x}/${id.y}`));
      cache.filter(({ tileID: { canonical: c } }) => !touched.has(`${c.z}/${c.x}/${c.y}`));
      map.refreshTiles(sourceId, ids);
      invalidateNativeTiles(tiles);
    },

    dispose: stopWaiting,
  };
}
