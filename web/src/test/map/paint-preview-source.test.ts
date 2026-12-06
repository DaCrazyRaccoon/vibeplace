/**
 * src/map/paint-preview-source.ts: a queued pixel must survive MapLibre's
 * GeoJSON simplification at every zoom where painting is allowed.
 *
 * The test runs the tiler MapLibre uses (@maplibre/geojson-vt, a dependency
 * of maplibre-gl) with MapLibre's options for a GeoJSON source
 * (geojson_source.ts: extent 8192, tolerance in tile units = tolerance × 16).
 */
import { describe, expect, it } from "vitest";
import { GeoJSONVT } from "@maplibre/geojson-vt";
import { NATIVE_ZOOM, pixelRectPolygon } from "@/game/coords";
import { PAINT_PREVIEW_SOURCE, PAINT_PREVIEW_TOLERANCE } from "@/map/paint-preview-source";

const EXTENT = 8192;
const TILE_UNITS_PER_PIXEL = EXTENT / 512;
/** A queued pixel in the middle of tile (572, 747). */
const GX = 572_500;
const GY = 747_500;

/** Area (tile units²) of the pixel's square in the tile of `zoom` that holds it. */
function squareArea(tolerance: number, zoom: number): number {
  const index = new GeoJSONVT(
    {
      type: "FeatureCollection",
      features: [{ type: "Feature", properties: {}, geometry: pixelRectPolygon(GX, GY, GX + 1, GY + 1) }],
    },
    { maxZoom: 18, extent: EXTENT, buffer: 128 * TILE_UNITS_PER_PIXEL, tolerance: tolerance * TILE_UNITS_PER_PIXEL },
  );
  const scale = 2 ** (zoom - NATIVE_ZOOM);
  const tile = index.getTile(zoom, Math.floor((GX / 1000) * scale), Math.floor((GY / 1000) * scale));
  const ring = (tile?.features[0]?.geometry[0] ?? []) as Array<[number, number]>;
  let twice = 0;
  for (let i = 0; i < ring.length; i++) {
    const [x0, y0] = ring[i];
    const [x1, y1] = ring[(i + 1) % ring.length];
    twice += x0 * y1 - x1 * y0;
  }
  return Math.abs(twice) / 2;
}

describe("paint preview GeoJSON source", () => {
  it("does not simplify the squares", () => {
    expect(PAINT_PREVIEW_SOURCE.tolerance).toBe(0);
  });

  it("the paint zoom is 11 (the tile zoom the test is about)", () => {
    expect(NATIVE_ZOOM).toBe(11);
  });

  it("keeps a one-pixel square whole at the lowest paint zoom and above", () => {
    // 8192 units / 1000 game pixels = 8.19 units a side at zoom 11.
    expect(squareArea(PAINT_PREVIEW_TOLERANCE, 11)).toBeGreaterThan(60);
    expect(squareArea(PAINT_PREVIEW_TOLERANCE, 12)).toBeGreaterThan(240);
    expect(squareArea(PAINT_PREVIEW_TOLERANCE, 15)).toBeGreaterThan(15_000);
  });

  it("MapLibre's default tolerance collapses the square at zoom 11 (the bug)", () => {
    expect(squareArea(0.375, 11)).toBe(0);
    expect(squareArea(0.375, 12)).toBeGreaterThan(240);
  });
});
