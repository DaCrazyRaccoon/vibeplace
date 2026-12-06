import type * as maplibregl from "maplibre-gl";
import { pixelResampling } from "./constants";

/** Maps whose "remove" event has fired (see trackMapRemoval). */
const removedMaps = new WeakSet<maplibregl.Map>();
const trackedMaps = new WeakSet<maplibregl.Map>();

/**
 * Remember when `map` is destroyed. MapView calls this right after it creates
 * the map; calling it again is a no-op. MapLibre fires "remove" at the end of
 * map.remove(), before React runs the overlay clean-ups.
 */
export function trackMapRemoval(map: maplibregl.Map): void {
  if (trackedMaps.has(map)) return;
  trackedMaps.add(map);
  map.once("remove", () => removedMaps.add(map));
}

/**
 * True while the map instance can still be safely queried/mutated.
 * After map.remove() any getLayer/getSource call throws — overlay components
 * must check this in effect cleanups, because React tears the overlays down
 * AFTER MapView removed the map. Reads the flag set on "remove" (audit R-70)
 * instead of MapLibre's private `style` field.
 */
export function isMapUsable(map: maplibregl.Map): boolean {
  return !removedMaps.has(map);
}

/**
 * Keep a pixel raster layer's filter in step with the zoom (see
 * pixelResampling). Cheap to call on every zoom frame: the paint property
 * is written only when the filter changes.
 */
export function applyPixelResampling(map: maplibregl.Map, layerId: string): void {
  if (!map.getLayer(layerId)) return;
  const wanted = pixelResampling(map.getZoom());
  if (map.getPaintProperty(layerId, "raster-resampling") !== wanted) {
    map.setPaintProperty(layerId, "raster-resampling", wanted);
  }
}

/** The player asked the OS for less motion: camera moves jump instead of fly. */
export function prefersReducedMotion(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}
