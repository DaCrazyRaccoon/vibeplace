/**
 * Custom sources and layers that must survive a style swap (audit S-20).
 *
 * A theme switch calls map.setStyle(), which drops every custom source and
 * layer. Each overlay therefore needs the same pattern: add what is missing
 * ("ensure", idempotent), push its current data or paint state ("reapply"),
 * and repeat both after every "styledata". This module is that pattern once.
 */
import { useEffect, useRef } from "react";
import type * as maplibregl from "maplibre-gl";
import { isMapUsable, trackMapRemoval } from "./map-utils";

/**
 * Run `ensure` then `reapply` now and after every "styledata". A first run
 * that finds the style mid-(re)load throws "Style is not done loading" — the
 * next "styledata" runs it again. Returns the unsubscribe.
 */
export function watchStyleLayers(
  map: maplibregl.Map,
  ensure: () => void,
  reapply?: () => void,
): () => void {
  trackMapRemoval(map);
  const run = () => {
    ensure();
    reapply?.();
  };
  try {
    run();
  } catch {
    // Style not loaded yet — "styledata" below re-runs it.
  }
  map.on("styledata", run);
  return () => {
    map.off("styledata", run);
  };
}

/**
 * Hook form of watchStyleLayers for components: the callbacks may change on
 * every render (the latest ones run); the subscription follows `map` only.
 */
export function useStyleLayers(
  map: maplibregl.Map | null,
  ensure: (map: maplibregl.Map) => void,
  reapply?: (map: maplibregl.Map) => void,
): void {
  const ensureRef = useRef(ensure);
  const reapplyRef = useRef(reapply);
  useEffect(() => {
    ensureRef.current = ensure;
    reapplyRef.current = reapply;
  });
  useEffect(() => {
    if (!map) return;
    return watchStyleLayers(
      map,
      () => ensureRef.current(map),
      () => reapplyRef.current?.(map),
    );
  }, [map]);
}

/** Remove layers, then sources — unless MapView already destroyed the map. */
export function removeStyleLayers(map: maplibregl.Map, layerIds: string[], sourceIds: string[]): void {
  if (!isMapUsable(map)) return;
  for (const id of layerIds) {
    if (map.getLayer(id)) map.removeLayer(id);
  }
  for (const id of sourceIds) {
    if (map.getSource(id)) map.removeSource(id);
  }
}
