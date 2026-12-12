/**
 * Fake MapLibre instance + `useMap()` context for components that only need
 * a handful of map methods. maplibre-gl itself is never loaded in jsdom.
 *
 *   vi.mock("@/map", async () => (await import("./helpers/map-mock")).mapModule());
 */
import { vi, type Mock } from "vitest";
import type { MapContextValue } from "@/map/MapProvider";

type Handler = (payload?: unknown) => void;

export interface FakeGeoJsonSource {
  type: "geojson";
  data: unknown;
  setData: Mock<(data: unknown) => void>;
}

export interface FakeMap {
  on: Mock<(event: string, handler: Handler) => void>;
  off: Mock<(event: string, handler: Handler) => void>;
  /** One-shot listener (isMapUsable() tracks "remove" with it). */
  once: Mock<(event: string, handler: Handler) => void>;
  /** Fire every handler registered for `event`. */
  emit: (event: string, payload?: unknown) => void;
  listeners: (event: string) => Handler[];
  getZoom: Mock<() => number>;
  getCenter: Mock<() => { lng: number; lat: number }>;
  getCanvas: Mock<() => HTMLCanvasElement>;
  getSource: Mock<(id: string) => FakeGeoJsonSource | undefined>;
  addSource: Mock<(id: string, spec: { type: string; data: unknown }) => void>;
  getLayer: Mock<(id: string) => { id: string } | undefined>;
  addLayer: Mock<(spec: { id: string }, before?: string) => void>;
  triggerRepaint: Mock<() => void>;
  removeLayer: Mock<(id: string) => void>;
  removeSource: Mock<(id: string) => void>;
  flyTo: Mock<(opts: unknown) => void>;
  panBy: Mock<(offset: [number, number], opts?: unknown) => void>;
  /** Screen point → lngLat. Default: x is the longitude, y the latitude. */
  unproject: Mock<(point: [number, number]) => { lng: number; lat: number }>;
  /** lngLat → screen point, the inverse of the default unproject. */
  project: Mock<(lngLat: [number, number]) => { x: number; y: number }>;
  dragPan: FakeHandler;
  doubleClickZoom: FakeHandler;
  /** Like map.remove(): fires "remove", after which isMapUsable() is false. */
  remove: () => void;
  sources: Map<string, FakeGeoJsonSource>;
  layers: Map<string, { id: string }>;
  canvas: HTMLCanvasElement;
  /** Simulate a style switch: sources/layers vanish, then "styledata" fires. */
  resetStyle: () => void;
}

/** MapLibre interaction handler (dragPan, doubleClickZoom). */
export interface FakeHandler {
  enable: Mock<() => void>;
  disable: Mock<() => void>;
  isEnabled: Mock<() => boolean>;
}

function createHandler(): FakeHandler {
  let enabled = true;
  return {
    enable: vi.fn(() => {
      enabled = true;
    }),
    disable: vi.fn(() => {
      enabled = false;
    }),
    isEnabled: vi.fn(() => enabled),
  };
}

export function createFakeMap(opts: { zoom?: number; center?: { lng: number; lat: number } } = {}): FakeMap {
  const handlers = new Map<string, Set<Handler>>();
  const canvas = document.createElement("canvas");
  const sources = new Map<string, FakeGeoJsonSource>();
  const layers = new Map<string, { id: string }>();
  const map: FakeMap = {
    on: vi.fn((event, handler) => {
      if (!handlers.has(event)) handlers.set(event, new Set());
      handlers.get(event)!.add(handler);
    }),
    off: vi.fn((event, handler) => {
      handlers.get(event)?.delete(handler);
    }),
    once: vi.fn((event, handler) => {
      const wrapped: Handler = (payload) => {
        handlers.get(event)?.delete(wrapped);
        handler(payload);
      };
      if (!handlers.has(event)) handlers.set(event, new Set());
      handlers.get(event)!.add(wrapped);
    }),
    emit: (event, payload) => {
      for (const handler of [...(handlers.get(event) ?? [])]) handler(payload);
    },
    listeners: (event) => [...(handlers.get(event) ?? [])],
    getZoom: vi.fn(() => opts.zoom ?? 12),
    getCenter: vi.fn(() => opts.center ?? { lng: 0, lat: 0 }),
    getCanvas: vi.fn(() => canvas),
    getSource: vi.fn((id) => sources.get(id)),
    addSource: vi.fn((id, spec) => {
      sources.set(id, { type: "geojson", data: spec.data, setData: vi.fn() });
    }),
    getLayer: vi.fn((id) => layers.get(id)),
    addLayer: vi.fn((spec) => {
      layers.set(spec.id, { id: spec.id });
    }),
    triggerRepaint: vi.fn(),
    removeLayer: vi.fn((id) => {
      layers.delete(id);
    }),
    removeSource: vi.fn((id) => {
      sources.delete(id);
    }),
    flyTo: vi.fn(),
    panBy: vi.fn(),
    unproject: vi.fn(([x, y]) => ({ lng: x, lat: y })),
    project: vi.fn(([lng, lat]) => ({ x: lng, y: lat })),
    dragPan: createHandler(),
    doubleClickZoom: createHandler(),
    remove: () => map.emit("remove"),
    sources,
    layers,
    canvas,
    resetStyle: () => {
      sources.clear();
      layers.clear();
      map.emit("styledata");
    },
  };
  return map;
}

/** Live context object — tests mutate `mapContext.map` before rendering. */
export const mapContext: MapContextValue = {
  map: null,
  mode: "vector",
  setMode: vi.fn(),
  flyTo: vi.fn(),
  refreshPixelTiles: vi.fn(),
  _register: vi.fn(),
  _unregister: vi.fn(),
};

export function resetMapContext(map: FakeMap | null = null): void {
  mapContext.map = map as unknown as MapContextValue["map"];
  mapContext.mode = "vector";
  for (const key of ["setMode", "flyTo", "refreshPixelTiles", "_register", "_unregister"] as const) {
    (mapContext[key] as Mock).mockReset();
  }
}

export function mapModule() {
  return {
    useMap: () => mapContext,
    MapProvider: ({ children }: { children: unknown }) => children,
  };
}
