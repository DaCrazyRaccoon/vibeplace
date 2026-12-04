/**
 * Web Mercator coordinate math for the openplace world.
 *
 * World geometry:
 * - 2048 × 2048 tiles × 1000 px per tile = 2,048,000 × 2,048,000 global pixels.
 * - The full world maps to the standard Web-Mercator square, canonical zoom 11
 *   (2^11 = 2048 tiles). One global pixel == one z11 map unit.
 * - Horizontal coordinates WRAP (the world repeats east/west).
 * - Vertical coordinates CLAMP (no wrap past the poles).
 *
 * Sanity checks (unit examples verified against the server formula in
 * RegionService.pixelsToCoordinates):
 * - global pixel (1024000.5, 1024000.5) — the center pixel — → lng ≈ 0, lat ≈ 0.
 * - global pixel (0, 0) → lng = -180, lat ≈ +85.05112878 (mercator max).
 * - tile (1024, 1024), pixel (500, 500) → global (1024500.5, 1024500.5)
 *   → lng ≈ 0.088, lat ≈ -0.088 (just SE of Null Island).
 */

export const TILE_COUNT = 2048;
export const TILE_SIZE = 1000;
export const WORLD_PIXELS = TILE_COUNT * TILE_SIZE; // 2,048,000
export const NATIVE_ZOOM = 11;
/** Web-Mercator latitude limit in degrees. */
export const MAX_LATITUDE = 85.05112878;

export interface TilePixel {
  tileX: number;
  tileY: number;
  /** Pixel within the tile, 0..999. */
  x: number;
  y: number;
}

export interface LngLat {
  lng: number;
  lat: number;
}

/** Wrap a longitude into [-180, 180). */
export function wrapLng(lng: number): number {
  return ((((lng + 180) % 360) + 360) % 360) - 180;
}

/** Clamp latitude to the Web-Mercator range. */
export function clampLat(lat: number): number {
  return Math.min(MAX_LATITUDE, Math.max(-MAX_LATITUDE, lat));
}

/** Wrap a global pixel X into [0, WORLD_PIXELS). */
export function wrapGlobalX(globalX: number): number {
  return ((globalX % WORLD_PIXELS) + WORLD_PIXELS) % WORLD_PIXELS;
}

/** Clamp a global pixel Y into [0, WORLD_PIXELS - 1]. */
export function clampGlobalY(globalY: number): number {
  return Math.min(WORLD_PIXELS - 1, Math.max(0, globalY));
}

/**
 * Global pixel (pixel-center convention, matches server: gx = tileX*1000 + x + 0.5)
 * → geographic coordinates. X is wrapped, Y clamped.
 */
export function globalPixelToLngLat(globalX: number, globalY: number): LngLat {
  const gx = wrapGlobalX(globalX);
  const gy = clampGlobalY(globalY);
  const lng = (gx / WORLD_PIXELS) * 360 - 180;
  const lat =
    (Math.atan(Math.sinh(Math.PI * (1 - (2 * gy) / WORLD_PIXELS))) * 180) /
    Math.PI;
  return { lng, lat };
}

/** Longitude of a global-pixel EDGE (g may equal WORLD_PIXELS = +180°). */
export function edgeLng(g: number): number {
  return (g / WORLD_PIXELS) * 360 - 180;
}

/** Latitude of a global-pixel EDGE (no wrap — edges are monotonic). */
export function edgeLat(g: number): number {
  return (Math.atan(Math.sinh(Math.PI * (1 - (2 * g) / WORLD_PIXELS))) * 180) / Math.PI;
}

/**
 * Geographic coordinates → global pixel as FLOATS (pixel-center convention:
 * add 0.5 happens on the caller side when flooring to a pixel index).
 */
export function lngLatToGlobalPixel(lng: number, lat: number): {
  globalX: number;
  globalY: number;
} {
  const clampedLat = clampLat(lat);
  const globalX = ((wrapLng(lng) + 180) / 360) * WORLD_PIXELS;
  const latRad = (clampedLat * Math.PI) / 180;
  const globalY =
    ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) *
    WORLD_PIXELS;
  return { globalX, globalY };
}

/**
 * Geographic coordinates → the integer tile + pixel that contains the point.
 * Pixel indices are 0..999 within a tile; tile indices 0..2047.
 */
export function lngLatToTilePixel(lng: number, lat: number): TilePixel {
  const { globalX, globalY } = lngLatToGlobalPixel(lng, lat);
  return globalPixelToTilePixel(Math.floor(globalX), Math.floor(globalY));
}

/** Integer global pixel indices → tile + pixel-in-tile decomposition. */
export function globalPixelToTilePixel(globalX: number, globalY: number): TilePixel {
  const gx = Math.floor(wrapGlobalX(globalX));
  const gy = Math.floor(clampGlobalY(globalY));
  return {
    tileX: Math.floor(gx / TILE_SIZE),
    tileY: Math.floor(gy / TILE_SIZE),
    x: gx % TILE_SIZE,
    y: gy % TILE_SIZE,
  };
}

/** Tile + pixel-in-tile → integer global pixel indices (top-left of the pixel). */
export function tilePixelToGlobalPixel(
  tileX: number,
  tileY: number,
  x: number,
  y: number,
): { globalX: number; globalY: number } {
  return {
    globalX: Math.floor(wrapGlobalX(tileX * TILE_SIZE + x)),
    globalY: Math.floor(clampGlobalY(tileY * TILE_SIZE + y)),
  };
}

/** Tile + pixel → geographic center of that pixel (server convention +0.5). */
export function tilePixelToLngLat(
  tileX: number,
  tileY: number,
  x: number,
  y: number,
): LngLat {
  return globalPixelToLngLat(
    tileX * TILE_SIZE + x + 0.5,
    tileY * TILE_SIZE + y + 0.5,
  );
}

/**
 * Geographic coordinates → the integer global pixel that contains the point
 * (X wrapped, Y clamped) — what every map click resolves to.
 */
export function lngLatToPixelIndex(lng: number, lat: number): { globalX: number; globalY: number } {
  const { globalX, globalY } = lngLatToGlobalPixel(lng, lat);
  return {
    globalX: wrapGlobalX(Math.floor(globalX)),
    globalY: clampGlobalY(Math.floor(globalY)),
  };
}

/**
 * Exact geographic footprint of the global-pixel rectangle [x0, x1) × [y0, y1)
 * as one clockwise GeoJSON ring (north-west first). Edges are NOT wrapped:
 * x1 = WORLD_PIXELS is +180°, and x1 > WORLD_PIXELS continues east of the
 * antimeridian (MapLibre draws such rings across it).
 */
export function pixelRectPolygon(x0: number, y0: number, x1: number, y1: number): GeoJSON.Polygon {
  const west = edgeLng(x0);
  const east = edgeLng(x1);
  const north = edgeLat(y0);
  const south = edgeLat(y1);
  return {
    type: "Polygon",
    coordinates: [
      [
        [west, north],
        [east, north],
        [east, south],
        [west, south],
        [west, north],
      ],
    ],
  };
}
