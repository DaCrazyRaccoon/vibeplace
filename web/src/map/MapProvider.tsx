/**
 * MapProvider — the contract between the map module and feature agents.
 *
 * Render ONCE around the map page:
 *   <MapProvider>
 *     <MapView />            ← creates/registers the maplibre instance
 *     <PixelSelectionLayer/> ← optional overlay layers & corner UI
 *     <PaintLayer/>
 *   </MapProvider>
 *
 * Feature agents consume `useMap()` to reach the live maplibre instance,
 * fly the camera, switch vector/satellite and refresh pixel tiles.
 */
import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type * as maplibregl from "maplibre-gl";
import type { LngLat } from "@/game/coords";
import type { NativeTileRef } from "./tile-refresh";

export type BasemapMode = "vector" | "satellite";

/** Imperative hooks MapView wires up on load. */
export interface MapController {
  setMode: (mode: BasemapMode) => void;
  flyTo: (center: LngLat, zoom?: number) => void;
  /**
   * Force re-fetch of the pixel tile overlay: only the given native tiles
   * (after a paint commit), or every tile (no argument).
   */
  refreshPixelTiles: (tiles?: readonly NativeTileRef[]) => void;
}

export interface MapContextValue {
  /** Live maplibre instance; null until the style finished loading. */
  map: maplibregl.Map | null;
  mode: BasemapMode;
  setMode: (mode: BasemapMode) => void;
  flyTo: (center: LngLat, zoom?: number) => void;
  refreshPixelTiles: (tiles?: readonly NativeTileRef[]) => void;
  /** MapView internal: register/unregister the instance + controller. */
  _register: (map: maplibregl.Map, controller: MapController) => void;
  _unregister: (map: maplibregl.Map) => void;
}

const MapContext = createContext<MapContextValue | null>(null);

export function MapProvider({ children }: { children: ReactNode }) {
  const [map, setMap] = useState<maplibregl.Map | null>(null);
  const [mode, setModeState] = useState<BasemapMode>("vector");
  const controllerRef = useRef<MapController | null>(null);

  const _register = useCallback((instance: maplibregl.Map, controller: MapController) => {
    controllerRef.current = controller;
    setMap(instance);
  }, []);

  const _unregister = useCallback((instance: maplibregl.Map) => {
    setMap((current) => (current === instance ? null : current));
    controllerRef.current = null;
  }, []);

  const setMode = useCallback((next: BasemapMode) => {
    setModeState(next);
    controllerRef.current?.setMode(next);
  }, []);

  const flyTo = useCallback((center: LngLat, zoom?: number) => {
    controllerRef.current?.flyTo(center, zoom);
  }, []);

  const refreshPixelTiles = useCallback((tiles?: readonly NativeTileRef[]) => {
    controllerRef.current?.refreshPixelTiles(tiles);
  }, []);

  const value = useMemo<MapContextValue>(
    () => ({ map, mode, setMode, flyTo, refreshPixelTiles, _register, _unregister }),
    [map, mode, setMode, flyTo, refreshPixelTiles, _register, _unregister],
  );

  return <MapContext.Provider value={value}>{children}</MapContext.Provider>;
}

export function useMap(): MapContextValue {
  const ctx = useContext(MapContext);
  if (!ctx) throw new Error("useMap must be used within <MapProvider>");
  return ctx;
}
