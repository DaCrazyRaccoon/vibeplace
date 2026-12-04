/**
 * src/map/style-layers.ts — the shared "ensure source/layers + re-apply on
 * styledata" pattern (audit S-20, B-44) and the guarded layer removal.
 */
import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as maplibregl from "maplibre-gl";
import { removeStyleLayers, useStyleLayers, watchStyleLayers } from "@/map/style-layers";
import { isMapUsable } from "@/map/map-utils";
import { createFakeMap, type FakeMap } from "../components/helpers/map-mock";

let map: FakeMap;
const asMap = (fake: FakeMap) => fake as unknown as maplibregl.Map;

beforeEach(() => {
  map = createFakeMap();
});

describe("watchStyleLayers", () => {
  it("runs ensure then reapply now and after every styledata", () => {
    const calls: string[] = [];
    const ensure = vi.fn(() => calls.push("ensure"));
    const reapply = vi.fn(() => calls.push("reapply"));
    watchStyleLayers(asMap(map), ensure, reapply);
    expect(calls).toEqual(["ensure", "reapply"]);
    map.emit("styledata");
    expect(calls).toEqual(["ensure", "reapply", "ensure", "reapply"]);
  });

  it("waits for styledata when the style is not loaded yet (ensure throws)", () => {
    let loaded = false;
    const ensure = vi.fn(() => {
      if (!loaded) throw new Error("Style is not done loading.");
    });
    const reapply = vi.fn();
    watchStyleLayers(asMap(map), ensure, reapply);
    expect(reapply).not.toHaveBeenCalled();
    loaded = true;
    map.emit("styledata");
    expect(reapply).toHaveBeenCalledTimes(1);
  });

  it("stops on unsubscribe", () => {
    const ensure = vi.fn();
    const stop = watchStyleLayers(asMap(map), ensure);
    stop();
    map.emit("styledata");
    expect(ensure).toHaveBeenCalledTimes(1);
  });

  it("tracks the map, so isMapUsable() turns false after remove", () => {
    watchStyleLayers(asMap(map), vi.fn());
    expect(isMapUsable(asMap(map))).toBe(true);
    map.remove();
    expect(isMapUsable(asMap(map))).toBe(false);
  });
});

describe("useStyleLayers", () => {
  function Probe({ ensure, reapply, fake }: { ensure: () => void; reapply?: () => void; fake: FakeMap | null }) {
    useStyleLayers(fake ? asMap(fake) : null, ensure, reapply);
    return null;
  }

  it("does nothing without a map", () => {
    const ensure = vi.fn();
    render(<Probe fake={null} ensure={ensure} />);
    expect(ensure).not.toHaveBeenCalled();
  });

  it("calls the latest callbacks on styledata without re-subscribing", () => {
    const first = vi.fn();
    const second = vi.fn();
    const view = render(<Probe fake={map} ensure={first} />);
    expect(first).toHaveBeenCalledTimes(1);
    view.rerender(<Probe fake={map} ensure={second} />);
    expect(map.listeners("styledata")).toHaveLength(1);
    map.emit("styledata");
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
  });

  it("unsubscribes on unmount", () => {
    const view = render(<Probe fake={map} ensure={vi.fn()} />);
    view.unmount();
    expect(map.listeners("styledata")).toHaveLength(0);
  });
});

describe("removeStyleLayers", () => {
  it("removes the existing layers, then the sources", () => {
    map.addSource("s", { type: "geojson", data: null });
    map.addLayer({ id: "a" });
    removeStyleLayers(asMap(map), ["a", "missing"], ["s", "gone"]);
    expect(map.removeLayer.mock.calls).toEqual([["a"]]);
    expect(map.removeSource.mock.calls).toEqual([["s"]]);
  });

  it("leaves a removed map alone", () => {
    watchStyleLayers(asMap(map), vi.fn());
    map.addLayer({ id: "a" });
    map.remove();
    removeStyleLayers(asMap(map), ["a"], []);
    expect(map.removeLayer).not.toHaveBeenCalled();
  });
});
