/**
 * src/map/PixelSelectionLayer.tsx — the click → pixel contract and the
 * highlight source/layers (audit T-5). The MapLibre instance is the shared
 * fake map (sources, layers, click handlers, style switch). The highlight
 * follows the ui store's inspected pixel (audit B-44), so highlight tests
 * wire onSelect to selectPixel like MapChrome does.
 */
import { act, render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/map/MapProvider", async () => (await import("../components/helpers/map-mock")).mapModule());

import { PixelSelectionLayer, type PixelSelection } from "@/map/PixelSelectionLayer";
import { useMapUi } from "@/components/map/map-ui-store";
import { edgeLat, edgeLng, globalPixelToLngLat, tilePixelToLngLat } from "@/game/coords";
import { createFakeMap, resetMapContext, type FakeMap } from "../components/helpers/map-mock";

const SOURCE_ID = "openplace-pixel-selection";
const FILL_LAYER_ID = "openplace-pixel-selection-fill";
const LINE_LAYER_ID = "openplace-pixel-selection-line";

let map: FakeMap;

/** A map click on the centre of a world pixel. */
function clickPixel(globalX: number, globalY: number) {
  act(() => map.emit("click", { lngLat: globalPixelToLngLat(globalX + 0.5, globalY + 0.5) }));
}

/** MapChrome's wiring: a click selects (and inspects) the pixel in the ui store. */
const selectInStore = (selection: PixelSelection | null) => useMapUi.getState().selectPixel(selection);

const EMPTY = { type: "FeatureCollection", features: [] };

/** The highlight polygon of one world pixel. */
function footprint(globalX: number, globalY: number) {
  const [west, east] = [edgeLng(globalX), edgeLng(globalX + 1)];
  const [north, south] = [edgeLat(globalY), edgeLat(globalY + 1)];
  return {
    type: "Feature",
    properties: {},
    geometry: {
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
    },
  };
}

beforeEach(() => {
  useMapUi.setState(useMapUi.getInitialState(), true);
  map = createFakeMap({ zoom: 12 });
  resetMapContext(map);
});

describe("PixelSelectionLayer highlight source and layers", () => {
  it("adds an empty GeoJSON source and the fill and outline layers once the map exists", () => {
    render(<PixelSelectionLayer />);
    expect(map.addSource).toHaveBeenCalledTimes(1);
    expect(map.addSource).toHaveBeenCalledWith(SOURCE_ID, {
      type: "geojson",
      data: { type: "FeatureCollection", features: [] },
    });
    expect(map.addLayer.mock.calls.map(([spec]) => spec)).toEqual([
      expect.objectContaining({ id: FILL_LAYER_ID, type: "fill", source: SOURCE_ID }),
      expect.objectContaining({ id: LINE_LAYER_ID, type: "line", source: SOURCE_ID }),
    ]);
  });

  it("does nothing while there is no map", () => {
    resetMapContext(null);
    render(<PixelSelectionLayer />);
    expect(map.addSource).not.toHaveBeenCalled();
    expect(map.listeners("click")).toHaveLength(0);
  });

  it("does not add a source or a layer that already exists", () => {
    map.addSource(SOURCE_ID, { type: "geojson", data: null });
    map.addLayer({ id: FILL_LAYER_ID });
    map.addSource.mockClear();
    map.addLayer.mockClear();
    render(<PixelSelectionLayer />);
    expect(map.addSource).not.toHaveBeenCalled();
    expect(map.addLayer).toHaveBeenCalledTimes(1);
    expect(map.addLayer).toHaveBeenCalledWith(expect.objectContaining({ id: LINE_LAYER_ID }));
  });

  it("removes its layers and source on unmount", () => {
    const view = render(<PixelSelectionLayer />);
    view.unmount();
    expect(map.removeLayer).toHaveBeenCalledWith(FILL_LAYER_ID);
    expect(map.removeLayer).toHaveBeenCalledWith(LINE_LAYER_ID);
    expect(map.removeSource).toHaveBeenCalledWith(SOURCE_ID);
    expect(map.layers.size).toBe(0);
    expect(map.sources.size).toBe(0);
  });

  it("leaves a removed map alone on unmount", () => {
    const view = render(<PixelSelectionLayer />);
    map.remove();
    view.unmount();
    expect(map.removeLayer).not.toHaveBeenCalled();
    expect(map.removeSource).not.toHaveBeenCalled();
  });

  it("B-44 (fixed in Batch 7): re-adds the source and both layers after a style change ('styledata')", () => {
    render(<PixelSelectionLayer />);
    act(() => map.resetStyle());
    expect(map.sources.has(SOURCE_ID)).toBe(true);
    expect(map.layers.has(FILL_LAYER_ID)).toBe(true);
    expect(map.layers.has(LINE_LAYER_ID)).toBe(true);
  });

  it("B-44: the re-added source still shows the inspected pixel", () => {
    render(<PixelSelectionLayer onSelect={selectInStore} />);
    clickPixel(1_024_512, 998_007);
    act(() => map.resetStyle());
    expect(map.addSource).toHaveBeenLastCalledWith(SOURCE_ID, {
      type: "geojson",
      data: footprint(1_024_512, 998_007),
    });
  });
});

describe("PixelSelectionLayer highlight follows the inspected pixel (B-44)", () => {
  const lastData = () => map.sources.get(SOURCE_ID)!.setData.mock.calls.at(-1)?.[0];

  it("clears when the pixel panel closes", () => {
    render(<PixelSelectionLayer onSelect={selectInStore} />);
    clickPixel(10, 10);
    expect(lastData()).toEqual(footprint(10, 10));
    act(() => useMapUi.getState().closePixelInfo());
    expect(lastData()).toEqual(EMPTY);
  });

  it("clears on selectPixel(null)", () => {
    render(<PixelSelectionLayer onSelect={selectInStore} />);
    clickPixel(10, 10);
    act(() => useMapUi.getState().selectPixel(null));
    expect(lastData()).toEqual(EMPTY);
  });

  it("clears in paint mode and comes back when paint mode ends", () => {
    render(<PixelSelectionLayer onSelect={selectInStore} />);
    clickPixel(10, 10);
    act(() => useMapUi.getState().setPaintMode(true));
    expect(lastData()).toEqual(EMPTY);
    act(() => useMapUi.getState().setPaintMode(false));
    expect(lastData()).toEqual(footprint(10, 10));
  });

  it("moves to a pixel selected elsewhere (a favourite marker)", () => {
    render(<PixelSelectionLayer />);
    const selection: PixelSelection = {
      tileX: 0,
      tileY: 0,
      x: 5,
      y: 6,
      globalX: 5,
      globalY: 6,
      lngLat: tilePixelToLngLat(0, 0, 5, 6),
    };
    act(() => useMapUi.getState().selectPixel(selection));
    expect(lastData()).toEqual(footprint(5, 6));
  });

  it("does not push the same highlight twice", () => {
    render(<PixelSelectionLayer onSelect={selectInStore} />);
    clickPixel(10, 10);
    clickPixel(10, 10);
    expect(map.sources.get(SOURCE_ID)!.setData).toHaveBeenCalledTimes(1);
  });
});

describe("PixelSelectionLayer clicks", () => {
  it("turns a click into the tile, in-tile pixel, global pixel and pixel centre", () => {
    const onSelect = vi.fn<(selection: PixelSelection | null) => void>();
    render(<PixelSelectionLayer onSelect={onSelect} />);
    clickPixel(1_024_512, 998_007);
    expect(onSelect).toHaveBeenCalledTimes(1);
    const selection = onSelect.mock.calls[0][0]!;
    expect(selection).toEqual({
      tileX: 1024,
      tileY: 998,
      x: 512,
      y: 7,
      globalX: 1_024_512,
      globalY: 998_007,
      lngLat: tilePixelToLngLat(1024, 998, 512, 7),
    });
  });

  it("highlights exactly the clicked pixel's footprint", () => {
    render(<PixelSelectionLayer onSelect={selectInStore} />);
    clickPixel(1_024_512, 998_007);
    const source = map.sources.get(SOURCE_ID)!;
    expect(source.setData).toHaveBeenCalledTimes(1);
    expect(source.setData).toHaveBeenCalledWith(footprint(1_024_512, 998_007));
  });

  it("the last pixel column's east edge is +180°, not -180°", () => {
    render(<PixelSelectionLayer onSelect={selectInStore} />);
    clickPixel(2_047_999, 1_000_000);
    const feature = map.sources.get(SOURCE_ID)!.setData.mock.calls[0][0] as GeoJSON.Feature<GeoJSON.Polygon>;
    expect(feature.geometry.coordinates[0][1][0]).toBe(180);
  });

  it("below the minimum zoom a click clears the selection and draws nothing", () => {
    map.getZoom.mockReturnValue(10.9);
    const onSelect = vi.fn();
    render(<PixelSelectionLayer onSelect={onSelect} />);
    clickPixel(1_024_512, 998_007);
    expect(onSelect).toHaveBeenCalledWith(null);
    expect(map.sources.get(SOURCE_ID)!.setData).not.toHaveBeenCalled();
  });

  it("honours a custom minZoom", () => {
    map.getZoom.mockReturnValue(8);
    const onSelect = vi.fn();
    render(<PixelSelectionLayer minZoom={8} onSelect={onSelect} />);
    clickPixel(10, 10);
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ globalX: 10, globalY: 10 }));
  });

  it("ignores clicks while disabled and listens again once enabled", () => {
    const onSelect = vi.fn();
    const view = render(<PixelSelectionLayer enabled={false} onSelect={onSelect} />);
    expect(map.listeners("click")).toHaveLength(0);
    view.rerender(<PixelSelectionLayer enabled onSelect={onSelect} />);
    expect(map.listeners("click")).toHaveLength(1);
    clickPixel(10, 10);
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it("calls the latest onSelect without re-registering the click handler", () => {
    const first = vi.fn();
    const second = vi.fn();
    const view = render(<PixelSelectionLayer onSelect={first} />);
    const handler = map.listeners("click")[0];
    view.rerender(<PixelSelectionLayer onSelect={second} />);
    expect(map.listeners("click")).toEqual([handler]);
    clickPixel(10, 10);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it("stops listening on unmount", () => {
    const view = render(<PixelSelectionLayer />);
    view.unmount();
    expect(map.listeners("click")).toHaveLength(0);
  });
});
