/**
 * Map module constants.
 */
import { API_BASE } from "@/api/base";

/** Base-map styles — OpenFreeMap liberty (light) / fiord (dark). */
export const MAP_STYLE_LIGHT = "https://tiles.openfreemap.org/styles/liberty";
export const MAP_STYLE_DARK = "https://tiles.openfreemap.org/styles/fiord";

/**
 * Satellite raster provider. NOTE: Google mt1 tiles are the legacy demo
 * provider — confirm provider terms/API-key/attribution before production
 * (owner decision, audit L-48). Swap the URL here only; UX stays identical.
 *
 * scale=2 returns 512 px tiles: with tileSize 512 the map asks for a quarter
 * of the tiles at the same sharpness, which is most of the load time.
 */
export const SATELLITE_ORIGIN = "https://mt1.google.com";
export const SATELLITE_SOURCE = {
  id: "openplace-satellite",
  tiles: [`${SATELLITE_ORIGIN}/vt/lyrs=s&x={x}&y={y}&z={z}&scale=2`],
  tileSize: 512,
  attribution: "Satellite imagery © Google (demo provider, confirm terms before production)",
} as const;

/**
 * Pixel tile overlay — native z11 (2048×2048 tiles of 1000×1000 px) plus a
 * server-generated overview pyramid for lower zooms: overview level k
 * (= 11 − z) covers 2^k × 2^k native tiles per 1000px tile, keeping ANY
 * painted pixel visible from far out (no reveal threshold, no burst load).
 */
export const PIXEL_TILES = {
  /** Native tile endpoint (real API mode; mock mode draws tiles in the browser). */
  httpUrl: `${API_BASE}/files/s0/tiles`,
  /** Overview pyramid endpoint (level 1..7). */
  overviewUrl: `${API_BASE}/files/s0/overview`,
  /** Custom protocol scheme registered in pixel-protocol.ts. */
  protocol: "opx",
  protocolUrl: "opx://pixels",
  sourceId: "openplace-pixel-tiles",
  layerId: "openplace-pixel-tiles",
  tileSize: 1000,
  /** z4 = overview level 7; below this the layer fades out world-view. */
  minzoom: 4,
  /**
   * Deepest source zoom. Above the native zoom the protocol cuts the native
   * tile into 2^(z − 11) sub-tiles per side (z14 = 125 × 125 px). MapLibre's
   * raster fragment shader runs at mediump on phones: over one 1000 px
   * texture magnified ~30× that precision is about half a game pixel, so
   * pixels drew at uneven sizes and out of line with the paint preview.
   * 1000 / 2^3 is the last whole-pixel split.
   */
  maxzoom: 14,
  /** Native pixel zoom. */
  nativeZoom: 11,
  /** Server tiles refresh ~every 15s. */
  refreshIntervalMs: 15_000,
} as const;

/**
 * Map zoom below which the overlay draws overview tiles instead of native
 * ones. MapLibre picks the tile zoom as round(zoom + log2(512 / tileSize)),
 * so native (z11) tiles start half a tile zoom early: about 11.47.
 */
export const PIXEL_OVERVIEW_BELOW_ZOOM = PIXEL_TILES.nativeZoom - 0.5 - Math.log2(512 / PIXEL_TILES.tileSize);

/**
 * How the pixel overlay is filtered at a map zoom. Native tiles stay crisp
 * ("nearest": every game pixel a hard square). Overview tiles are a
 * shrunk picture of the canvas (the server averages each block), drawn
 * larger than their own pixels: "linear" blends them, so art seen from far
 * away looks like the art instead of a blocky half-size copy.
 */
export function pixelResampling(zoom: number): "nearest" | "linear" {
  return zoom < PIXEL_OVERVIEW_BELOW_ZOOM ? "linear" : "nearest";
}

/** HTTP URL of one native (z11, 1000 × 1000 px) pixel tile. */
export function nativeTileUrl(tileX: number, tileY: number): string {
  return `${PIXEL_TILES.httpUrl}/${tileX}/${tileY}.png`;
}

/** Base attribution for vector mode (OSM contributors credit is REQUIRED
 *  by the ODbL — keep it wherever this string is surfaced). */
export const MAP_ATTRIBUTION =
  "© <a href='https://openfreemap.org' target='_blank' rel='noreferrer'>OpenFreeMap</a> © <a href='https://www.openmaptiles.org/' target='_blank' rel='noreferrer'>OpenMapTiles</a> © <a href='https://www.openstreetmap.org/copyright' target='_blank' rel='noreferrer'>OpenStreetMap contributors</a> · Places © <a href='https://www.geonames.org' target='_blank' rel='noreferrer'>GeoNames</a> CC BY 4.0";

/** Default camera when no deep link / stored location exists. */
export const DEFAULT_VIEW = { lng: 10, lat: 35, zoom: 2.5, bearing: 0 } as const;

export const LOCATION_STORAGE_KEY = "openplace:map:location";
