/**
 * src/map/constants.ts — the map/pixel-tile configuration other modules
 * depend on (URL shapes, source/layer ids, zoom bands, refresh cadence).
 */
import { describe, expect, it } from "vitest";
import {
  DEFAULT_VIEW,
  LOCATION_STORAGE_KEY,
  MAP_ATTRIBUTION,
  MAP_STYLE_DARK,
  MAP_STYLE_LIGHT,
  PIXEL_OVERVIEW_BELOW_ZOOM,
  PIXEL_TILES,
  SATELLITE_SOURCE,
  pixelResampling,
} from "@/map/constants";

const API_BASE = (import.meta.env.VITE_API_BASE as string | undefined) ?? "";

describe("base-map styles", () => {
  it("point at OpenFreeMap liberty (light) and fiord (dark)", () => {
    expect(MAP_STYLE_LIGHT).toBe("https://tiles.openfreemap.org/styles/liberty");
    expect(MAP_STYLE_DARK).toBe("https://tiles.openfreemap.org/styles/fiord");
  });
});

describe("SATELLITE_SOURCE", () => {
  it("is a 256 px raster source with a {z}/{x}/{y} template and attribution", () => {
    expect(SATELLITE_SOURCE.id).toBe("openplace-satellite");
    expect(SATELLITE_SOURCE.tileSize).toBe(512);
    expect(SATELLITE_SOURCE.tiles[0]).toContain("scale=2");
    expect(SATELLITE_SOURCE.tiles).toHaveLength(1);
    expect(SATELLITE_SOURCE.tiles[0]).toContain("{x}");
    expect(SATELLITE_SOURCE.tiles[0]).toContain("{y}");
    expect(SATELLITE_SOURCE.tiles[0]).toContain("{z}");
    expect(SATELLITE_SOURCE.attribution).toContain("Google");
  });
});

describe("PIXEL_TILES", () => {
  it("builds the tile endpoints from VITE_API_BASE", () => {
    expect(PIXEL_TILES.httpUrl).toBe(`${API_BASE}/files/s0/tiles`);
    expect(PIXEL_TILES.overviewUrl).toBe(`${API_BASE}/files/s0/overview`);
  });

  it("declares the custom protocol and source/layer ids", () => {
    expect(PIXEL_TILES.protocol).toBe("opx");
    expect(PIXEL_TILES.protocolUrl).toBe("opx://pixels");
    expect(PIXEL_TILES.sourceId).toBe("openplace-pixel-tiles");
    expect(PIXEL_TILES.layerId).toBe("openplace-pixel-tiles");
  });

  it("blends overview tiles and keeps native tiles crisp, switching where MapLibre switches tiles", () => {
    // MapLibre: tile zoom = round(zoom + log2(512 / 1000)); z11 from about 11.47.
    expect(PIXEL_OVERVIEW_BELOW_ZOOM).toBeCloseTo(11.466, 3);
    expect(Math.round(PIXEL_OVERVIEW_BELOW_ZOOM - 0.001 + Math.log2(512 / PIXEL_TILES.tileSize))).toBe(10);
    expect(Math.round(PIXEL_OVERVIEW_BELOW_ZOOM + 0.001 + Math.log2(512 / PIXEL_TILES.tileSize))).toBe(11);
    expect(pixelResampling(4)).toBe("linear");
    expect(pixelResampling(11.23)).toBe("linear");
    expect(pixelResampling(11.56)).toBe("nearest");
    expect(pixelResampling(17)).toBe("nearest");
  });

  it("uses 1000 px tiles, native zoom 11, sub-tiles up to z14 and an overview band down to z4", () => {
    expect(PIXEL_TILES.tileSize).toBe(1000);
    expect(PIXEL_TILES.nativeZoom).toBe(11);
    expect(PIXEL_TILES.maxzoom).toBe(14);
    // Sub-tiles must be a whole number of game pixels wide.
    expect(Number.isInteger(PIXEL_TILES.tileSize / 2 ** (PIXEL_TILES.maxzoom - PIXEL_TILES.nativeZoom))).toBe(true);
    expect(PIXEL_TILES.minzoom).toBe(4);
    // level = nativeZoom − z; the deepest overview level served is 7.
    expect(PIXEL_TILES.nativeZoom - PIXEL_TILES.minzoom).toBe(7);
  });

  it("refreshes tiles every 15 s", () => {
    expect(PIXEL_TILES.refreshIntervalMs).toBe(15_000);
  });
});

describe("MAP_ATTRIBUTION", () => {
  it("credits OpenFreeMap, OpenMapTiles, OpenStreetMap contributors (ODbL) and GeoNames", () => {
    expect(MAP_ATTRIBUTION).toContain("https://openfreemap.org");
    expect(MAP_ATTRIBUTION).toContain("https://www.openmaptiles.org/");
    expect(MAP_ATTRIBUTION).toContain("https://www.openstreetmap.org/copyright");
    expect(MAP_ATTRIBUTION).toContain("OpenStreetMap contributors");
    expect(MAP_ATTRIBUTION).toContain("https://www.geonames.org");
  });
});

describe("camera defaults", () => {
  it("DEFAULT_VIEW centres on Europe/Africa at zoom 2.5 with no bearing", () => {
    expect(DEFAULT_VIEW).toEqual({ lng: 10, lat: 35, zoom: 2.5, bearing: 0 });
  });

  it("LOCATION_STORAGE_KEY is namespaced", () => {
    expect(LOCATION_STORAGE_KEY).toBe("openplace:map:location");
  });
});
