/** map/TileGridLayer.tsx: the tile edges drawn for a view. */
import { describe, expect, it } from "vitest";
import { tileGridLines } from "@/map/TileGridLayer";
import { edgeLat, edgeLng } from "@/game/coords";

describe("tileGridLines", () => {
  it("draws every tile edge in and around the view, on exact tile borders", () => {
    // Tile 1024 starts at lng 0; a view a bit over one tile wide and tall.
    const west = edgeLng(1_024_000) + 0.01;
    const east = edgeLng(1_025_000) + 0.01;
    const north = edgeLat(1_024_000) - 0.01;
    const south = edgeLat(1_025_000) - 0.01;
    const { features } = tileGridLines(west, south, east, north);
    const lngs = features.map((f) => (f.geometry as GeoJSON.LineString).coordinates[0]![0]).filter((lng, i, all) => all.indexOf(lng) === i);
    // Three vertical edges (1024, 1025, 1026) and three horizontal ones.
    expect(features).toHaveLength(6);
    expect(lngs).toContain(edgeLng(1_025_000));
  });

  it("reaches the east edge of the world", () => {
    const { features } = tileGridLines(179.5, -1, 180, 1);
    const xs = features.map((f) => (f.geometry as GeoJSON.LineString).coordinates[0]![0]);
    expect(Math.max(...xs)).toBeCloseTo(180, 5);
  });

  it("draws nothing for a view far too wide to read", () => {
    expect(tileGridLines(-180, -80, 180, 80).features).toHaveLength(0);
  });
});
