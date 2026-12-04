/**
 * src/map/tile-refresh.ts — which pixel tiles the map re-requests (audit
 * P-6): the periodic refresh waits for "idle" while the camera moves, and a
 * paint commit refreshes only the tiles it changed, in view and in the
 * out-of-view cache. MapLibre is a small recording fake.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/map/native-tiles", () => ({ invalidateNativeTiles: vi.fn() }));

import type * as maplibregl from "maplibre-gl";
import { createPixelTileRefresher, pixelSourceTileIds, type TileId } from "@/map/tile-refresh";
import { invalidateNativeTiles } from "@/map/native-tiles";
import { PIXEL_TILES } from "@/map/constants";

const SOURCE = PIXEL_TILES.sourceId;
const invalidate = vi.mocked(invalidateNativeTiles);

type Handler = () => void;

function fakeMap() {
  const handlers = new Map<string, Set<Handler>>();
  /** Canonical ids of the tiles in MapLibre's out-of-view cache. */
  const cached: TileId[] = [];
  const cache = {
    filter: vi.fn((keep: (tile: { tileID: { canonical: TileId } }) => boolean) => {
      const kept = cached.filter((canonical) => keep({ tileID: { canonical } }));
      cached.splice(0, cached.length, ...kept);
    }),
  };
  const map = {
    moving: false,
    sourceLoaded: true,
    hasSource: true,
    cached,
    cache,
    style: { tileManagers: { [SOURCE]: { _outOfViewCache: cache } } as Record<string, unknown> },
    isMoving: vi.fn(() => map.moving),
    isSourceLoaded: vi.fn(() => map.sourceLoaded),
    getSource: vi.fn(() => (map.hasSource ? {} : undefined)),
    refreshTiles: vi.fn(),
    on: vi.fn((event: string, handler: Handler) => {
      if (!handlers.has(event)) handlers.set(event, new Set());
      handlers.get(event)!.add(handler);
    }),
    off: vi.fn((event: string, handler: Handler) => {
      handlers.get(event)?.delete(handler);
    }),
    fire(event: string) {
      for (const handler of [...(handlers.get(event) ?? [])]) handler();
    },
    listeners: (event: string) => handlers.get(event)?.size ?? 0,
  };
  return map;
}

function setup() {
  const map = fakeMap();
  const refresher = createPixelTileRefresher(map as unknown as maplibregl.Map, SOURCE);
  return { map, refresher };
}

beforeEach(() => {
  invalidate.mockClear();
});

describe("pixelSourceTileIds", () => {
  it("lists the native tile and its overview ancestor at every zoom down to the source minzoom", () => {
    expect(pixelSourceTileIds([{ tileX: 1037, tileY: 704 }]).filter((id) => id.z <= 11)).toEqual([
      { x: 1037, y: 704, z: 11 },
      { x: 518, y: 352, z: 10 },
      { x: 259, y: 176, z: 9 },
      { x: 129, y: 88, z: 8 },
      { x: 64, y: 44, z: 7 },
      { x: 32, y: 22, z: 6 },
      { x: 16, y: 11, z: 5 },
      { x: 8, y: 5, z: 4 },
    ]);
  });

  it("lists every sub-tile the native tile is cut into above the native zoom", () => {
    const ids = pixelSourceTileIds([{ tileX: 1037, tileY: 704 }]);
    expect(ids.filter((id) => id.z === 12)).toHaveLength(4);
    expect(ids.filter((id) => id.z === 13)).toHaveLength(16);
    const z14 = ids.filter((id) => id.z === 14);
    expect(z14).toHaveLength(64);
    expect(z14).toContainEqual({ x: 1037 * 8, y: 704 * 8, z: 14 });
    expect(z14).toContainEqual({ x: 1037 * 8 + 7, y: 704 * 8 + 7, z: 14 });
  });

  it("lists a shared ancestor once", () => {
    const ids = pixelSourceTileIds([
      { tileX: 1036, tileY: 704 },
      { tileX: 1037, tileY: 704 },
    ]);
    // z11: two tiles; z10 and above: one common ancestor each.
    expect(ids.filter((id) => id.z <= 11)).toHaveLength(2 + 7);
    expect(ids.filter((id) => id.z === 10)).toEqual([{ x: 518, y: 352, z: 10 }]);
  });
});

describe("periodic refresh", () => {
  it("re-requests every tile at once while the camera stands still", () => {
    const { map, refresher } = setup();
    refresher.refreshAll();
    expect(map.refreshTiles).toHaveBeenCalledTimes(1);
    expect(map.refreshTiles).toHaveBeenCalledWith(SOURCE);
    expect(invalidate).toHaveBeenCalledWith();
  });

  it("is skipped while the camera moves and runs on the next idle", () => {
    const { map, refresher } = setup();
    map.moving = true;
    refresher.refreshAll();
    expect(map.refreshTiles).not.toHaveBeenCalled();
    expect(map.listeners("idle")).toBe(1);
    map.moving = false;
    map.fire("idle");
    expect(map.refreshTiles).toHaveBeenCalledTimes(1);
    expect(map.refreshTiles).toHaveBeenCalledWith(SOURCE);
    expect(map.listeners("idle")).toBe(0);
    // A later idle does not refresh again.
    map.fire("idle");
    expect(map.refreshTiles).toHaveBeenCalledTimes(1);
  });

  it("waits for one idle only, however many ticks pass while waiting", () => {
    const { map, refresher } = setup();
    map.moving = true;
    refresher.refreshAll();
    map.moving = false;
    // The next tick finds the camera still: it refreshes and drops the wait.
    refresher.refreshAll();
    expect(map.refreshTiles).toHaveBeenCalledTimes(1);
    expect(map.listeners("idle")).toBe(0);
  });

  it("refreshes anyway when the camera still moves one interval later (bounded age)", () => {
    const { map, refresher } = setup();
    map.moving = true;
    refresher.refreshAll();
    refresher.refreshAll();
    expect(map.refreshTiles).toHaveBeenCalledTimes(1);
    expect(map.listeners("idle")).toBe(0);
    // The tick after that waits again.
    refresher.refreshAll();
    expect(map.refreshTiles).toHaveBeenCalledTimes(1);
    expect(map.listeners("idle")).toBe(1);
  });

  it("does nothing while the pixel source is missing (style mid-swap)", () => {
    const { map, refresher } = setup();
    map.hasSource = false;
    refresher.refreshAll();
    expect(map.refreshTiles).not.toHaveBeenCalled();
    expect(invalidate).not.toHaveBeenCalled();
  });

  it("refreshNow re-requests every tile even while the camera moves", () => {
    const { map, refresher } = setup();
    map.moving = true;
    refresher.refreshAll();
    refresher.refreshNow();
    expect(map.refreshTiles).toHaveBeenCalledWith(SOURCE);
    expect(map.listeners("idle")).toBe(0);
  });

  it("dispose drops a refresh that waits for idle", () => {
    const { map, refresher } = setup();
    map.moving = true;
    refresher.refreshAll();
    refresher.dispose();
    map.fire("idle");
    expect(map.refreshTiles).not.toHaveBeenCalled();
  });
});

describe("refresh after a paint commit", () => {
  it("re-requests only the committed tiles (native + overview ids), not every tile", () => {
    const { map, refresher } = setup();
    refresher.refreshTouched([{ tileX: 1037, tileY: 704 }]);
    expect(map.refreshTiles).toHaveBeenCalledTimes(1);
    expect(map.refreshTiles).toHaveBeenCalledWith(SOURCE, pixelSourceTileIds([{ tileX: 1037, tileY: 704 }]));
    expect(invalidate).toHaveBeenCalledWith([{ tileX: 1037, tileY: 704 }]);
  });

  it("drops the committed tiles from the out-of-view cache and keeps the others", () => {
    const { map, refresher } = setup();
    map.cached.push({ x: 1037, y: 704, z: 11 }, { x: 518, y: 352, z: 10 }, { x: 1036, y: 704, z: 11 }, { x: 8, y: 5, z: 4 });
    refresher.refreshTouched([{ tileX: 1037, tileY: 704 }]);
    // (8, 5, 4) is an ancestor of the committed tile too; (1036, 704) is not.
    expect(map.cached).toEqual([{ x: 1036, y: 704, z: 11 }]);
  });

  it("runs even while the camera moves (the player waits for their pixels)", () => {
    const { map, refresher } = setup();
    map.moving = true;
    refresher.refreshTouched([{ tileX: 1, tileY: 2 }]);
    expect(map.refreshTiles).toHaveBeenCalledWith(SOURCE, pixelSourceTileIds([{ tileX: 1, tileY: 2 }]));
  });

  it("falls back to the full refresh while a tile still loads (its bytes may predate the commit)", () => {
    const { map, refresher } = setup();
    map.sourceLoaded = false;
    refresher.refreshTouched([{ tileX: 1, tileY: 2 }]);
    expect(map.refreshTiles).toHaveBeenCalledTimes(1);
    expect(map.refreshTiles).toHaveBeenCalledWith(SOURCE);
    expect(map.cache.filter).not.toHaveBeenCalled();
  });

  it("falls back to the full refresh when the out-of-view cache is not reachable", () => {
    const { map, refresher } = setup();
    map.style.tileManagers = {};
    refresher.refreshTouched([{ tileX: 1, tileY: 2 }]);
    expect(map.refreshTiles).toHaveBeenCalledWith(SOURCE);
  });

  it("does nothing for an empty tile list or a missing source", () => {
    const { map, refresher } = setup();
    refresher.refreshTouched([]);
    map.hasSource = false;
    refresher.refreshTouched([{ tileX: 1, tileY: 2 }]);
    expect(map.refreshTiles).not.toHaveBeenCalled();
  });
});
