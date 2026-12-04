import { describe, expect, it } from "vitest";
import { ARCHIVE_TILES, archiveIdOfTileUrl, archiveSourceTiles, archiveTileUrl, isSnapshotId } from "@/map/archive";
import { parseArchiveView } from "@/map/ArchiveMapView";
import { MOCK_SNAPSHOT_COUNT, mockArchiveSnapshots, mockArchiveTilePixels } from "@/map/archive-mock";
import { DEFAULT_VIEW } from "@/map/constants";
import { TILE_COUNT, TILE_SIZE } from "@/game/coords";

describe("map/archive", () => {
  it("covers the whole world in one tile at the highest level", () => {
    expect(2 ** ARCHIVE_TILES.maxLevel).toBe(TILE_COUNT);
    expect(ARCHIVE_TILES.minzoom).toBe(0);
  });

  it("accepts only snapshot ids", () => {
    expect(isSnapshotId("20261204-0001")).toBe(true);
    for (const bad of ["", "latest", "20261204", "20261204-00011", "../20261204-0001"]) {
      expect(isSnapshotId(bad), bad).toBe(false);
    }
  });

  it("builds the native and overview URLs of a snapshot", () => {
    expect(archiveTileUrl("20261204-0001", 0, 5, 6)).toBe("/files/s0/archive/20261204-0001/tiles/5/6.png");
    expect(archiveTileUrl("20261204-0001", 11, 0, 0)).toBe("/files/s0/archive/20261204-0001/overview/11/0/0.png");
  });

  it("carries the snapshot id through the tile protocol URL", () => {
    const template = archiveSourceTiles("20261204-0001");
    expect(template).toBe("opx://archive/20261204-0001/pixels/{z}/{x}/{y}.png");
    expect(archiveIdOfTileUrl(template.replace("{z}/{x}/{y}", "3/1/2"))).toBe("20261204-0001");
    expect(archiveIdOfTileUrl("opx://pixels/3/1/2.png")).toBeNull();
    expect(archiveIdOfTileUrl("opx://archive/nope/pixels/3/1/2.png")).toBeNull();
  });
});

describe("parseArchiveView", () => {
  it("opens on the world view without a position", () => {
    expect(parseArchiveView(new URLSearchParams("date=20261204-0001"))).toEqual({
      lng: DEFAULT_VIEW.lng,
      lat: DEFAULT_VIEW.lat,
      zoom: DEFAULT_VIEW.zoom,
    });
    // Empty values are not 0 (audit B-59).
    expect(parseArchiveView(new URLSearchParams("lat=&lng=")).zoom).toBe(DEFAULT_VIEW.zoom);
  });

  it("reads and clamps a position", () => {
    expect(parseArchiveView(new URLSearchParams("lat=45.5&lng=-73.5&zoom=9"))).toEqual({ lat: 45.5, lng: -73.5, zoom: 9 });
    expect(parseArchiveView(new URLSearchParams("lat=99&lng=10&zoom=40"))).toEqual({ lat: 85, lng: 10, zoom: 22 });
    expect(parseArchiveView(new URLSearchParams("lat=10&lng=10&zoom=x")).zoom).toBe(DEFAULT_VIEW.zoom);
  });
});

describe("map/archive-mock", () => {
  const painted = (data: Uint8ClampedArray) => {
    let count = 0;
    for (let i = 3; i < data.length; i += 4) if (data[i] !== 0) count++;
    return count;
  };

  it("lists daily snapshots, oldest first, ending today", () => {
    const snapshots = mockArchiveSnapshots(new Date("2026-12-04T15:00:00Z"));
    expect(snapshots).toHaveLength(MOCK_SNAPSHOT_COUNT);
    expect(snapshots.at(-1)).toMatchObject({ id: "20261204-0001", takenAt: "2026-12-04T00:01:00.000Z" });
    expect(snapshots[0].id).toBe("20261121-0001");
    expect([...snapshots].sort((a, b) => a.id.localeCompare(b.id))).toEqual(snapshots);
  });

  it("keeps pixels visible in the single world tile", () => {
    const world = mockArchiveTilePixels(0, ARCHIVE_TILES.maxLevel, 0, 0);
    expect(world).toHaveLength(TILE_SIZE * TILE_SIZE * 4);
    expect(painted(world)).toBeGreaterThan(0);
  });

  it("shows no more in an older snapshot than in a newer one", () => {
    const newest = painted(mockArchiveTilePixels(0, ARCHIVE_TILES.maxLevel, 0, 0));
    const oldest = painted(mockArchiveTilePixels(MOCK_SNAPSHOT_COUNT - 1, ARCHIVE_TILES.maxLevel, 0, 0));
    expect(oldest).toBeGreaterThan(0);
    expect(oldest).toBeLessThan(newest);
  });

  it("paints the block of a painted pixel at every level", () => {
    // Find one painted pixel of the world tile and follow it down to level 8.
    const world = mockArchiveTilePixels(0, 11, 0, 0);
    let at = -1;
    for (let i = 3; i < world.length; i += 4) {
      if (world[i] !== 0) {
        at = (i - 3) / 4;
        break;
      }
    }
    const worldX = (at % TILE_SIZE) * 2 ** 11;
    const worldY = Math.floor(at / TILE_SIZE) * 2 ** 11;
    for (let level = 10; level >= 8; level--) {
      const scale = 2 ** level;
      // The four children blocks of the painted block: at least one is painted.
      const tileX = Math.floor(worldX / scale / TILE_SIZE);
      const tileY = Math.floor(worldY / scale / TILE_SIZE);
      expect(painted(mockArchiveTilePixels(0, level, tileX, tileY)), `level ${level}`).toBeGreaterThan(0);
    }
  });
});
