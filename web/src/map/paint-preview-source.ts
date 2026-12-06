/**
 * The GeoJSON source of the paint preview (PaintLayer): one square per
 * queued pixel. It is the outline at close zoom, and the whole fill when the
 * queue does not fit the preview canvas (a selection wider or taller than
 * 2,000 game pixels, which a stroke only reaches when zoomed out).
 *
 * `tolerance: 0` is necessary. MapLibre simplifies GeoJSON shapes per tile
 * (default tolerance 0.375 screen pixel = 6 tile units). At tile zoom 11, the
 * lowest zoom at which a player can paint, a game pixel is 8.2 units wide and
 * the distance of a corner to the diagonal is 5.8 units: below the tolerance,
 * so the simplification dropped two corners of every square and left a shape
 * with no area. Every queued pixel then vanished from the fallback fill
 * between zoom 11 and 12 (the queue itself was intact); from zoom 12 up the
 * squares are large enough and showed again.
 */
import type * as maplibregl from "maplibre-gl";

export const PAINT_PREVIEW_TOLERANCE = 0;

export const PAINT_PREVIEW_SOURCE: maplibregl.GeoJSONSourceSpecification = {
  type: "geojson",
  data: { type: "FeatureCollection", features: [] },
  tolerance: PAINT_PREVIEW_TOLERANCE,
};
