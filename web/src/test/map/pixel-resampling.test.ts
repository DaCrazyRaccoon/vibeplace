/**
 * applyPixelResampling (map-utils.ts): the pixel layer is blended while
 * overview tiles show and crisp while native tiles show, and the paint
 * property is written only when the filter changes.
 */
import { describe, expect, it, vi } from "vitest";
import type * as maplibregl from "maplibre-gl";
import { applyPixelResampling } from "@/map/map-utils";

function fakeMap(zoom: number, hasLayer = true) {
  const paint: Record<string, unknown> = { "raster-resampling": "nearest" };
  const map = {
    zoom,
    getZoom: () => map.zoom,
    getLayer: vi.fn(() => (hasLayer ? {} : undefined)),
    getPaintProperty: vi.fn((_layer: string, name: string) => paint[name]),
    setPaintProperty: vi.fn((_layer: string, name: string, value: unknown) => {
      paint[name] = value;
    }),
  };
  return map;
}

const apply = (map: ReturnType<typeof fakeMap>) => applyPixelResampling(map as unknown as maplibregl.Map, "pixels");

describe("applyPixelResampling", () => {
  it("switches to linear below the overview zoom and back to nearest above it", () => {
    const map = fakeMap(11.23);
    apply(map);
    expect(map.setPaintProperty).toHaveBeenLastCalledWith("pixels", "raster-resampling", "linear");
    map.zoom = 11.56;
    apply(map);
    expect(map.setPaintProperty).toHaveBeenLastCalledWith("pixels", "raster-resampling", "nearest");
    expect(map.setPaintProperty).toHaveBeenCalledTimes(2);
  });

  it("writes nothing while the filter is already right", () => {
    const map = fakeMap(13);
    apply(map);
    map.zoom = 15;
    apply(map);
    expect(map.setPaintProperty).not.toHaveBeenCalled();
  });

  it("does nothing while the layer is missing (style mid-load)", () => {
    const map = fakeMap(8, false);
    apply(map);
    expect(map.getPaintProperty).not.toHaveBeenCalled();
    expect(map.setPaintProperty).not.toHaveBeenCalled();
  });
});
