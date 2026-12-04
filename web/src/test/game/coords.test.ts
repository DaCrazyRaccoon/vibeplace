import { describe, expect, it } from "vitest";
import {
  MAX_LATITUDE,
  NATIVE_ZOOM,
  TILE_COUNT,
  TILE_SIZE,
  WORLD_PIXELS,
  clampGlobalY,
  clampLat,
  edgeLat,
  edgeLng,
  globalPixelToLngLat,
  globalPixelToTilePixel,
  lngLatToGlobalPixel,
  lngLatToPixelIndex,
  lngLatToTilePixel,
  pixelRectPolygon,
  tilePixelToGlobalPixel,
  tilePixelToLngLat,
  wrapGlobalX,
  wrapLng,
} from "@/game/coords";

describe("world constants", () => {
  it("describes a 2048 x 2048 tile world of 1000 px tiles", () => {
    expect(TILE_COUNT).toBe(2048);
    expect(TILE_SIZE).toBe(1000);
    expect(WORLD_PIXELS).toBe(2_048_000);
    expect(WORLD_PIXELS).toBe(TILE_COUNT * TILE_SIZE);
  });

  it("uses zoom 11 as the native zoom (2^11 tiles)", () => {
    expect(NATIVE_ZOOM).toBe(11);
    expect(2 ** NATIVE_ZOOM).toBe(TILE_COUNT);
  });

  it("caps latitude at the Web-Mercator limit", () => {
    expect(MAX_LATITUDE).toBe(85.05112878);
  });
});

describe("wrapLng", () => {
  it("leaves in-range longitudes unchanged", () => {
    expect(wrapLng(0)).toBe(0);
    expect(wrapLng(45.5)).toBe(45.5);
    expect(wrapLng(-45.5)).toBe(-45.5);
    expect(wrapLng(179.9)).toBeCloseTo(179.9, 10);
  });

  it("maps -180 to -180 (closed lower bound)", () => {
    expect(wrapLng(-180)).toBe(-180);
  });

  it("maps +180 to -180 (open upper bound)", () => {
    expect(wrapLng(180)).toBe(-180);
  });

  it("wraps longitudes past the antimeridian", () => {
    expect(wrapLng(190)).toBeCloseTo(-170, 10);
    expect(wrapLng(-190)).toBeCloseTo(170, 10);
    expect(wrapLng(-180.5)).toBe(179.5);
  });

  it("wraps multiple turns around the world", () => {
    expect(wrapLng(360)).toBe(0);
    expect(wrapLng(-360)).toBe(0);
    expect(wrapLng(540)).toBe(-180);
    expect(wrapLng(-540)).toBe(-180);
    expect(wrapLng(720 + 10)).toBeCloseTo(10, 10);
  });

  it("normalizes negative zero to zero", () => {
    expect(Object.is(wrapLng(-0), 0)).toBe(true);
  });

  it("propagates NaN and infinities as NaN", () => {
    expect(wrapLng(NaN)).toBeNaN();
    expect(wrapLng(Infinity)).toBeNaN();
    expect(wrapLng(-Infinity)).toBeNaN();
  });
});

describe("clampLat", () => {
  it("leaves in-range latitudes unchanged", () => {
    expect(clampLat(0)).toBe(0);
    expect(clampLat(51.5)).toBe(51.5);
    expect(clampLat(-33.9)).toBe(-33.9);
  });

  it("keeps the exact limits", () => {
    expect(clampLat(MAX_LATITUDE)).toBe(MAX_LATITUDE);
    expect(clampLat(-MAX_LATITUDE)).toBe(-MAX_LATITUDE);
  });

  it("clamps past the poles instead of wrapping", () => {
    expect(clampLat(90)).toBe(MAX_LATITUDE);
    expect(clampLat(-90)).toBe(-MAX_LATITUDE);
    expect(clampLat(1e6)).toBe(MAX_LATITUDE);
    expect(clampLat(-1e6)).toBe(-MAX_LATITUDE);
    expect(clampLat(Infinity)).toBe(MAX_LATITUDE);
    expect(clampLat(-Infinity)).toBe(-MAX_LATITUDE);
  });

  it("propagates NaN", () => {
    expect(clampLat(NaN)).toBeNaN();
  });
});

describe("wrapGlobalX", () => {
  it("leaves in-range values unchanged", () => {
    expect(wrapGlobalX(0)).toBe(0);
    expect(wrapGlobalX(1024000.5)).toBe(1024000.5);
    expect(wrapGlobalX(WORLD_PIXELS - 1)).toBe(WORLD_PIXELS - 1);
  });

  it("wraps WORLD_PIXELS back to 0", () => {
    expect(wrapGlobalX(WORLD_PIXELS)).toBe(0);
    expect(wrapGlobalX(-WORLD_PIXELS)).toBe(0);
    expect(wrapGlobalX(2 * WORLD_PIXELS)).toBe(0);
  });

  it("wraps negative values to the east edge", () => {
    expect(wrapGlobalX(-1)).toBe(WORLD_PIXELS - 1);
    expect(wrapGlobalX(-0.5)).toBe(WORLD_PIXELS - 0.5);
    expect(wrapGlobalX(-WORLD_PIXELS - 1)).toBe(WORLD_PIXELS - 1);
  });

  it("keeps the fractional part when wrapping", () => {
    expect(wrapGlobalX(WORLD_PIXELS + 1.5)).toBe(1.5);
  });

  it("propagates NaN and infinities as NaN", () => {
    expect(wrapGlobalX(NaN)).toBeNaN();
    expect(wrapGlobalX(Infinity)).toBeNaN();
  });
});

describe("clampGlobalY", () => {
  it("leaves in-range values unchanged", () => {
    expect(clampGlobalY(0)).toBe(0);
    expect(clampGlobalY(1024000.5)).toBe(1024000.5);
    expect(clampGlobalY(WORLD_PIXELS - 1)).toBe(WORLD_PIXELS - 1);
  });

  it("clamps to [0, WORLD_PIXELS - 1] instead of wrapping", () => {
    expect(clampGlobalY(-1)).toBe(0);
    expect(clampGlobalY(-1e9)).toBe(0);
    expect(clampGlobalY(WORLD_PIXELS)).toBe(WORLD_PIXELS - 1);
    // The cap is WORLD_PIXELS - 1, so even WORLD_PIXELS - 0.5 is pulled down.
    expect(clampGlobalY(WORLD_PIXELS - 0.5)).toBe(WORLD_PIXELS - 1);
    expect(clampGlobalY(WORLD_PIXELS - 1.5)).toBe(WORLD_PIXELS - 1.5);
    expect(clampGlobalY(1e9)).toBe(WORLD_PIXELS - 1);
  });

  it("propagates NaN", () => {
    expect(clampGlobalY(NaN)).toBeNaN();
  });
});

describe("globalPixelToLngLat", () => {
  it("maps the center pixel to Null Island (documented sanity check)", () => {
    const { lng, lat } = globalPixelToLngLat(1024000.5, 1024000.5);
    expect(lng).toBeCloseTo(0, 3);
    expect(lat).toBeCloseTo(0, 3);
    // The +0.5 pixel-center offset shows up as a tiny positive lng / negative lat.
    expect(lng).toBeGreaterThan(0);
    expect(lat).toBeLessThan(0);
  });

  it("maps global (0, 0) to lng -180 and the mercator max latitude", () => {
    const { lng, lat } = globalPixelToLngLat(0, 0);
    expect(lng).toBe(-180);
    expect(lat).toBeCloseTo(MAX_LATITUDE, 7);
  });

  it("maps tile (1024,1024) pixel (500,500) center just SE of Null Island", () => {
    const { lng, lat } = globalPixelToLngLat(1024500.5, 1024500.5);
    expect(lng).toBeCloseTo(0.088, 3);
    expect(lat).toBeCloseTo(-0.088, 3);
  });

  it("wraps X so WORLD_PIXELS equals 0", () => {
    expect(globalPixelToLngLat(WORLD_PIXELS, 0).lng).toBe(-180);
    expect(globalPixelToLngLat(-WORLD_PIXELS, 0).lng).toBe(-180);
  });

  it("maps the last column to just under +180", () => {
    const { lng } = globalPixelToLngLat(WORLD_PIXELS - 1, 0);
    expect(lng).toBeLessThan(180);
    expect(lng).toBeCloseTo(180 - 360 / WORLD_PIXELS, 9);
  });

  it("clamps Y past the bottom to row WORLD_PIXELS - 1 (not the exact -MAX_LATITUDE)", () => {
    const bottom = globalPixelToLngLat(0, WORLD_PIXELS - 1);
    const past = globalPixelToLngLat(0, WORLD_PIXELS);
    const farPast = globalPixelToLngLat(0, 5 * WORLD_PIXELS);
    expect(past.lat).toBe(bottom.lat);
    expect(farPast.lat).toBe(bottom.lat);
    expect(bottom.lat).toBeCloseTo(-85.0511136157, 8);
    expect(bottom.lat).toBeGreaterThan(-MAX_LATITUDE);
  });

  it("clamps negative Y to the top row", () => {
    expect(globalPixelToLngLat(0, -5).lat).toBe(globalPixelToLngLat(0, 0).lat);
  });

  it("returns lng increasing eastward and lat decreasing southward", () => {
    const a = globalPixelToLngLat(10, 10);
    const b = globalPixelToLngLat(20, 20);
    expect(b.lng).toBeGreaterThan(a.lng);
    expect(b.lat).toBeLessThan(a.lat);
  });
});

describe("lngLatToGlobalPixel", () => {
  it("maps Null Island to the world center (float, no +0.5)", () => {
    const { globalX, globalY } = lngLatToGlobalPixel(0, 0);
    expect(globalX).toBe(WORLD_PIXELS / 2);
    expect(globalY).toBe(WORLD_PIXELS / 2);
  });

  it("maps lng -180 to globalX 0", () => {
    expect(lngLatToGlobalPixel(-180, 0).globalX).toBe(0);
  });

  it("maps lng +180 to globalX 0 as well (antimeridian wraps)", () => {
    expect(lngLatToGlobalPixel(180, 0).globalX).toBe(0);
  });

  it("wraps out-of-range longitudes", () => {
    expect(lngLatToGlobalPixel(190, 0).globalX).toBeCloseTo(
      lngLatToGlobalPixel(-170, 0).globalX,
      6,
    );
    expect(lngLatToGlobalPixel(-190, 0).globalX).toBeCloseTo(
      lngLatToGlobalPixel(170, 0).globalX,
      6,
    );
    expect(lngLatToGlobalPixel(360 + 45, 0).globalX).toBeCloseTo(
      lngLatToGlobalPixel(45, 0).globalX,
      6,
    );
  });

  it("maps just under +180 to just under WORLD_PIXELS", () => {
    const { globalX } = lngLatToGlobalPixel(179.99999, 0);
    expect(globalX).toBeCloseTo(2047999.9431, 3);
    expect(globalX).toBeLessThan(WORLD_PIXELS);
  });

  it("maps the max latitude to (approximately, slightly negative) globalY 0", () => {
    const { globalY } = lngLatToGlobalPixel(0, MAX_LATITUDE);
    // Floating-point residue: the result is a hair below zero, not exactly 0.
    expect(globalY).toBeCloseTo(0, 4);
    expect(globalY).toBeLessThan(0);
  });

  it("maps the min latitude to (approximately, slightly above) globalY WORLD_PIXELS", () => {
    const { globalY } = lngLatToGlobalPixel(0, -MAX_LATITUDE);
    expect(globalY).toBeCloseTo(WORLD_PIXELS, 4);
    expect(globalY).toBeGreaterThan(WORLD_PIXELS);
  });

  it("clamps latitudes past the poles to the mercator limit", () => {
    expect(lngLatToGlobalPixel(0, 90).globalY).toBe(
      lngLatToGlobalPixel(0, MAX_LATITUDE).globalY,
    );
    expect(lngLatToGlobalPixel(0, -90).globalY).toBe(
      lngLatToGlobalPixel(0, -MAX_LATITUDE).globalY,
    );
  });

  it("maps London to the expected global pixel", () => {
    const { globalX, globalY } = lngLatToGlobalPixel(-0.1276, 51.5072);
    expect(globalX).toBeCloseTo(1023274.0978, 3);
    expect(globalY).toBeCloseTo(681014.0983, 3);
  });

  it("is the inverse of globalPixelToLngLat away from the edges", () => {
    for (const [gx, gy] of [
      [1024000.5, 1024000.5],
      [12345.25, 987654.75],
      [2000000, 100000],
      [0.5, 1024000],
    ] as const) {
      const { lng, lat } = globalPixelToLngLat(gx, gy);
      const back = lngLatToGlobalPixel(lng, lat);
      expect(back.globalX).toBeCloseTo(gx, 5);
      expect(back.globalY).toBeCloseTo(gy, 5);
    }
  });
});

describe("globalPixelToTilePixel", () => {
  it("splits the world center into tile 1024 pixel 0", () => {
    expect(globalPixelToTilePixel(1024000, 1024000)).toEqual({
      tileX: 1024,
      tileY: 1024,
      x: 0,
      y: 0,
    });
  });

  it("floors fractional global pixels", () => {
    expect(globalPixelToTilePixel(1024500.7, 1024500.2)).toEqual({
      tileX: 1024,
      tileY: 1024,
      x: 500,
      y: 500,
    });
  });

  it("puts the last pixel of a tile at index 999", () => {
    expect(globalPixelToTilePixel(999, 1999)).toEqual({
      tileX: 0,
      tileY: 1,
      x: 999,
      y: 999,
    });
  });

  it("wraps X: -1 becomes the last pixel of the last tile", () => {
    expect(globalPixelToTilePixel(-1, 0)).toEqual({
      tileX: 2047,
      tileY: 0,
      x: 999,
      y: 0,
    });
  });

  it("wraps X: WORLD_PIXELS becomes tile 0 pixel 0", () => {
    expect(globalPixelToTilePixel(WORLD_PIXELS, 0)).toEqual({
      tileX: 0,
      tileY: 0,
      x: 0,
      y: 0,
    });
  });

  it("clamps Y: negative rows land on row 0, rows past the end on the last row", () => {
    expect(globalPixelToTilePixel(0, -1)).toEqual({ tileX: 0, tileY: 0, x: 0, y: 0 });
    expect(globalPixelToTilePixel(0, WORLD_PIXELS)).toEqual({
      tileX: 0,
      tileY: 2047,
      x: 0,
      y: 999,
    });
  });

  it("keeps a fractional -0.5 wrapped then floored to the last column", () => {
    expect(globalPixelToTilePixel(-0.5, 0).tileX).toBe(2047);
    expect(globalPixelToTilePixel(-0.5, 0).x).toBe(999);
  });
});

describe("tilePixelToGlobalPixel", () => {
  it("composes tile and pixel into the top-left global pixel", () => {
    expect(tilePixelToGlobalPixel(1024, 1024, 500, 500)).toEqual({
      globalX: 1024500,
      globalY: 1024500,
    });
    expect(tilePixelToGlobalPixel(0, 0, 0, 0)).toEqual({ globalX: 0, globalY: 0 });
  });

  it("maps the last pixel of the world to WORLD_PIXELS - 1", () => {
    expect(tilePixelToGlobalPixel(2047, 2047, 999, 999)).toEqual({
      globalX: WORLD_PIXELS - 1,
      globalY: WORLD_PIXELS - 1,
    });
  });

  it("wraps an X overflow past the last tile around to 0", () => {
    expect(tilePixelToGlobalPixel(2047, 0, 1000, 0).globalX).toBe(0);
    expect(tilePixelToGlobalPixel(2048, 0, 0, 0).globalX).toBe(0);
  });

  it("clamps a Y overflow past the last tile to the last row", () => {
    expect(tilePixelToGlobalPixel(0, 2047, 0, 1000).globalY).toBe(WORLD_PIXELS - 1);
    expect(tilePixelToGlobalPixel(0, 2048, 0, 0).globalY).toBe(WORLD_PIXELS - 1);
  });

  it("wraps negative tile X and clamps negative tile Y", () => {
    expect(tilePixelToGlobalPixel(-1, -1, 0, 0)).toEqual({
      globalX: WORLD_PIXELS - 1000,
      globalY: 0,
    });
  });

  it("floors fractional inputs", () => {
    expect(tilePixelToGlobalPixel(1, 1, 2.9, 3.1)).toEqual({ globalX: 1002, globalY: 1003 });
  });

  it("round-trips with globalPixelToTilePixel for integer pixels", () => {
    for (const [gx, gy] of [
      [0, 0],
      [999, 999],
      [1000, 1000],
      [1024500, 1024500],
      [WORLD_PIXELS - 1, WORLD_PIXELS - 1],
    ] as const) {
      const tp = globalPixelToTilePixel(gx, gy);
      expect(tilePixelToGlobalPixel(tp.tileX, tp.tileY, tp.x, tp.y)).toEqual({
        globalX: gx,
        globalY: gy,
      });
    }
  });
});

describe("lngLatToTilePixel", () => {
  it("puts Null Island in tile (1024,1024) pixel (0,0)", () => {
    expect(lngLatToTilePixel(0, 0)).toEqual({ tileX: 1024, tileY: 1024, x: 0, y: 0 });
  });

  it("puts lng -180 in tile column 0 and lng +180 in the same column (wrap)", () => {
    expect(lngLatToTilePixel(-180, 0).tileX).toBe(0);
    expect(lngLatToTilePixel(-180, 0).x).toBe(0);
    expect(lngLatToTilePixel(180, 0).tileX).toBe(0);
    expect(lngLatToTilePixel(180, 0).x).toBe(0);
  });

  it("puts a longitude just under +180 in the last column of the last tile", () => {
    const tp = lngLatToTilePixel(179.99999, 0);
    expect(tp.tileX).toBe(2047);
    expect(tp.x).toBe(999);
  });

  it("clamps the top edge: the max latitude lands on tile row 0 pixel 0", () => {
    // globalY is a hair negative there; floor gives -1, which the clamp pulls to 0.
    const tp = lngLatToTilePixel(0, MAX_LATITUDE);
    expect(tp.tileY).toBe(0);
    expect(tp.y).toBe(0);
    expect(lngLatToTilePixel(0, 90)).toEqual(tp);
  });

  it("clamps the bottom edge: the min latitude lands on the last row", () => {
    const tp = lngLatToTilePixel(0, -MAX_LATITUDE);
    expect(tp.tileY).toBe(2047);
    expect(tp.y).toBe(999);
    expect(lngLatToTilePixel(0, -90)).toEqual(tp);
  });

  it("maps London to tile (1023, 681) pixel (274, 14)", () => {
    expect(lngLatToTilePixel(-0.1276, 51.5072)).toEqual({
      tileX: 1023,
      tileY: 681,
      x: 274,
      y: 14,
    });
  });

  it("always yields tile indices in 0..2047 and pixels in 0..999", () => {
    const samples: Array<[number, number]> = [
      [-180, MAX_LATITUDE],
      [180, -MAX_LATITUDE],
      [179.999999, 84.9],
      [-179.999999, -84.9],
      [0, 0],
      [539, 91],
      [-541, -91],
    ];
    for (const [lng, lat] of samples) {
      const tp = lngLatToTilePixel(lng, lat);
      expect(tp.tileX).toBeGreaterThanOrEqual(0);
      expect(tp.tileX).toBeLessThanOrEqual(2047);
      expect(tp.tileY).toBeGreaterThanOrEqual(0);
      expect(tp.tileY).toBeLessThanOrEqual(2047);
      expect(tp.x).toBeGreaterThanOrEqual(0);
      expect(tp.x).toBeLessThanOrEqual(999);
      expect(tp.y).toBeGreaterThanOrEqual(0);
      expect(tp.y).toBeLessThanOrEqual(999);
      expect(Number.isInteger(tp.tileX + tp.tileY + tp.x + tp.y)).toBe(true);
    }
  });
});

describe("tilePixelToLngLat", () => {
  it("returns the pixel center (+0.5 convention) of tile (1024,1024) pixel (500,500)", () => {
    const { lng, lat } = tilePixelToLngLat(1024, 1024, 500, 500);
    expect(lng).toBeCloseTo(0.088, 3);
    expect(lat).toBeCloseTo(-0.088, 3);
    expect(lng).toBe(globalPixelToLngLat(1024500.5, 1024500.5).lng);
    expect(lat).toBe(globalPixelToLngLat(1024500.5, 1024500.5).lat);
  });

  it("returns the center of the very first pixel just inside the world corner", () => {
    const { lng, lat } = tilePixelToLngLat(0, 0, 0, 0);
    expect(lng).toBeGreaterThan(-180);
    expect(lng).toBeCloseTo(-180 + 180 / WORLD_PIXELS, 9);
    expect(lat).toBeLessThan(MAX_LATITUDE);
    expect(lat).toBeCloseTo(MAX_LATITUDE, 4);
  });

  it("wraps an X overflow (tile 2047 pixel 1000 -> lng just east of -180)", () => {
    const { lng } = tilePixelToLngLat(2047, 0, 1000, 0);
    expect(lng).toBe(tilePixelToLngLat(0, 0, 0, 0).lng);
  });

  it("clamps a Y overflow to the last row", () => {
    const { lat } = tilePixelToLngLat(0, 2047, 0, 1000);
    expect(lat).toBe(globalPixelToLngLat(0, WORLD_PIXELS - 1).lat);
  });

  it("round-trips through lngLatToTilePixel for interior pixels", () => {
    for (const [tileX, tileY, x, y] of [
      [1024, 1024, 500, 500],
      [0, 0, 0, 0],
      [2047, 2047, 999, 999],
      [1023, 681, 274, 14],
      [100, 1900, 1, 998],
    ] as const) {
      const { lng, lat } = tilePixelToLngLat(tileX, tileY, x, y);
      expect(lngLatToTilePixel(lng, lat)).toEqual({ tileX, tileY, x, y });
    }
  });
});

describe("lngLatToPixelIndex", () => {
  it("floors to the integer pixel that contains the point", () => {
    const center = globalPixelToLngLat(1_024_500.5, 998_007.5);
    expect(lngLatToPixelIndex(center.lng, center.lat)).toEqual({ globalX: 1_024_500, globalY: 998_007 });
  });

  it("matches lngLatToTilePixel for any point", () => {
    for (const [lng, lat] of [
      [0, 0],
      [-179.9999, 84],
      [179.9999, -84],
      [13.4, 52.5],
    ]) {
      const { tileX, tileY, x, y } = lngLatToTilePixel(lng, lat);
      expect(lngLatToPixelIndex(lng, lat)).toEqual({ globalX: tileX * TILE_SIZE + x, globalY: tileY * TILE_SIZE + y });
    }
  });

  it("wraps +180° to column 0 and clamps beyond the poles", () => {
    expect(lngLatToPixelIndex(180, 0).globalX).toBe(0);
    expect(lngLatToPixelIndex(0, 89.9).globalY).toBe(0);
    expect(lngLatToPixelIndex(0, -89.9).globalY).toBe(WORLD_PIXELS - 1);
  });
});

describe("pixelRectPolygon", () => {
  it("is the clockwise ring of the rectangle's edges, north-west first", () => {
    expect(pixelRectPolygon(10, 20, 13, 25)).toEqual({
      type: "Polygon",
      coordinates: [
        [
          [edgeLng(10), edgeLat(20)],
          [edgeLng(13), edgeLat(20)],
          [edgeLng(13), edgeLat(25)],
          [edgeLng(10), edgeLat(25)],
          [edgeLng(10), edgeLat(20)],
        ],
      ],
    });
  });

  it("does not wrap the east edge: the last column ends at +180°, past it continues east", () => {
    expect(pixelRectPolygon(WORLD_PIXELS - 1, 0, WORLD_PIXELS, 1).coordinates[0][1][0]).toBe(180);
    expect(pixelRectPolygon(WORLD_PIXELS - 1, 0, WORLD_PIXELS + 1000, 1).coordinates[0][1][0]).toBeGreaterThan(180);
  });

  it("reaches the south edge of the world", () => {
    expect(pixelRectPolygon(0, WORLD_PIXELS - 1, 1, WORLD_PIXELS).coordinates[0][2][1]).toBeCloseTo(-MAX_LATITUDE, 6);
  });
});
