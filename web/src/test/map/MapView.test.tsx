/**
 * src/map/MapView.tsx — the map instance lifecycle that the embedded
 * template overlay depends on (audit T-35): `window.map` and the
 * "openplace:map" event on create and on destroy, plus the initial view
 * wiring from the page URL. maplibre-gl is replaced by a recording fake.
 */
import { act, render } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => {
  type Handler = (payload?: unknown) => void;
  class FakeMaplibreMap {
    static instances: FakeMaplibreMap[] = [];
    readonly options: Record<string, unknown>;
    readonly handlers = new Map<string, Handler[]>();
    readonly touchZoomRotate = { disableRotation: vi.fn() };
    readonly keyboard = { disableRotation: vi.fn() };
    readonly setMissingStyleImageResolver = vi.fn();
    readonly setStyle = vi.fn();
    /** Like MapLibre: remove() fires "remove" at the end. */
    readonly remove = vi.fn(() => this.fire("remove"));
    /** The pixel tile source exists unless a test says otherwise. */
    readonly getSource = vi.fn((_id: string): unknown => ({}));
    readonly refreshTiles = vi.fn();
    /** The camera moves while a test says so. */
    moving = false;
    readonly isMoving = vi.fn(() => this.moving);
    constructor(options: Record<string, unknown>) {
      this.options = options;
      FakeMaplibreMap.instances.push(this);
    }
    on(event: string, handler: Handler) {
      this.handlers.set(event, [...(this.handlers.get(event) ?? []), handler]);
      return this;
    }
    off(event: string, handler: Handler) {
      this.handlers.set(event, (this.handlers.get(event) ?? []).filter((h) => h !== handler));
      return this;
    }
    once(event: string, handler: Handler) {
      const wrapped: Handler = (payload) => {
        this.handlers.set(event, (this.handlers.get(event) ?? []).filter((h) => h !== wrapped));
        handler(payload);
      };
      return this.on(event, wrapped);
    }
    fire(event: string, payload?: unknown) {
      for (const handler of [...(this.handlers.get(event) ?? [])]) handler(payload);
    }
  }
  return { FakeMaplibreMap };
});

vi.mock("maplibre-gl", () => ({ Map: fake.FakeMaplibreMap }));
vi.mock("@/map/maplibre-worker", () => ({}));
vi.mock("@/map/pixel-protocol", () => ({ registerPixelProtocol: vi.fn() }));
vi.mock("@/map/MapProvider", async () => (await import("../components/helpers/map-mock")).mapModule());
vi.mock("@/api", async () => {
  const types = await vi.importActual<typeof import("@/api/types")>("@/api/types");
  const { createApiMock } = await import("../helpers/api-fake");
  return { ...types, API_MODE: "real", api: createApiMock({ onUnexpected: "throw" }) };
});

import MapView from "@/map/MapView";
import { ThemeProvider } from "@/lib/theme";
import { registerPixelProtocol } from "@/map/pixel-protocol";
import { isMapUsable } from "@/map/map-utils";
import { MAP_STYLE_DARK, MAP_STYLE_LIGHT, PIXEL_TILES } from "@/map/constants";
import { MAP_STYLES, useMapStyle } from "@/map/map-style";
import type * as maplibregl from "maplibre-gl";
import { mapContext, resetMapContext } from "../components/helpers/map-mock";
import { installLocalStorage } from "../components/helpers/dom";

installLocalStorage();

type SharedWindow = Window & { map?: unknown };
const shared = window as SharedWindow;

function renderMapView() {
  return render(
    <MemoryRouter initialEntries={["/"]}>
      <ThemeProvider>
        <MapView />
      </ThemeProvider>
    </MemoryRouter>,
  );
}

function listenForMapEvents() {
  const details: unknown[] = [];
  const listener = (event: Event) => details.push((event as CustomEvent).detail);
  window.addEventListener("openplace:map", listener);
  return { details, stop: () => window.removeEventListener("openplace:map", listener) };
}

let events: ReturnType<typeof listenForMapEvents>;

beforeEach(() => {
  fake.FakeMaplibreMap.instances = [];
  resetMapContext(null);
  events = listenForMapEvents();
});

afterEach(() => {
  vi.useRealTimers();
  events.stop();
  delete shared.map;
  window.history.replaceState({}, "", "/");
});

describe("MapView instance lifecycle", () => {
  it("creates one map, exposes it as window.map and announces it with openplace:map", () => {
    renderMapView();
    expect(fake.FakeMaplibreMap.instances).toHaveLength(1);
    const map = fake.FakeMaplibreMap.instances[0];
    expect(shared.map).toBe(map);
    expect(events.details).toEqual([map]);
    expect(registerPixelProtocol).toHaveBeenCalled();
  });

  it("creates the map without rotation, pitch or the attribution control", () => {
    renderMapView();
    const map = fake.FakeMaplibreMap.instances[0];
    expect(map.options).toMatchObject({
      bearing: 0,
      minZoom: 0,
      maxZoom: 22,
      attributionControl: false,
      dragRotate: false,
      pitchWithRotate: false,
      touchPitch: false,
    });
    expect(map.touchZoomRotate.disableRotation).toHaveBeenCalled();
    expect(map.keyboard.disableRotation).toHaveBeenCalled();
  });

  it("opens at the ?lat&lng&zoom deep link of the page URL", () => {
    window.history.replaceState({}, "", "/?lat=48.85&lng=2.35&zoom=13");
    renderMapView();
    expect(fake.FakeMaplibreMap.instances[0].options).toMatchObject({ center: [2.35, 48.85], zoom: 13 });
  });

  it("on unmount removes the map, clears window.map and announces null", () => {
    const view = renderMapView();
    const map = fake.FakeMaplibreMap.instances[0];
    view.unmount();
    expect(map.remove).toHaveBeenCalledTimes(1);
    expect(shared.map).toBeUndefined();
    expect(events.details).toEqual([map, null]);
    expect(mapContext._unregister).toHaveBeenCalledWith(map);
  });

  it("leaves a newer window.map alone on unmount and announces nothing", () => {
    const view = renderMapView();
    const newer = { newer: true };
    shared.map = newer;
    view.unmount();
    expect(shared.map).toBe(newer);
    expect(events.details).toHaveLength(1);
  });
});

describe("MapView after removal (audit R-70)", () => {
  it("marks the map unusable once it is removed (flag set on the 'remove' event)", () => {
    const view = renderMapView();
    const map = fake.FakeMaplibreMap.instances[0] as unknown as maplibregl.Map;
    expect(isMapUsable(map)).toBe(true);
    view.unmount();
    expect(isMapUsable(map)).toBe(false);
  });
});

describe("MapView pixel tile refresh (audit R-70)", () => {
  it("re-requests the pixel tiles with refreshTiles() every 15 s", () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
    renderMapView();
    const map = fake.FakeMaplibreMap.instances[0];
    vi.advanceTimersByTime(PIXEL_TILES.refreshIntervalMs - 1);
    expect(map.refreshTiles).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(map.refreshTiles).toHaveBeenCalledTimes(1);
    expect(map.refreshTiles).toHaveBeenCalledWith(PIXEL_TILES.sourceId);
  });

  it("P-6: a tick while the camera moves waits for the next idle, then refreshes once", () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
    renderMapView();
    const map = fake.FakeMaplibreMap.instances[0];
    map.moving = true;
    vi.advanceTimersByTime(PIXEL_TILES.refreshIntervalMs);
    expect(map.refreshTiles).not.toHaveBeenCalled();
    map.moving = false;
    map.fire("idle");
    expect(map.refreshTiles).toHaveBeenCalledTimes(1);
    expect(map.refreshTiles).toHaveBeenCalledWith(PIXEL_TILES.sourceId);
    // The 15 s cadence goes on as before.
    vi.advanceTimersByTime(PIXEL_TILES.refreshIntervalMs);
    expect(map.refreshTiles).toHaveBeenCalledTimes(2);
  });

  it("P-6: unmounting drops a refresh that waits for idle", () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
    const view = renderMapView();
    const map = fake.FakeMaplibreMap.instances[0];
    map.moving = true;
    vi.advanceTimersByTime(PIXEL_TILES.refreshIntervalMs);
    view.unmount();
    map.fire("idle");
    expect(map.refreshTiles).not.toHaveBeenCalled();
  });

  it("skips the refresh while the pixel source is missing (style mid-swap)", () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
    renderMapView();
    const map = fake.FakeMaplibreMap.instances[0];
    map.getSource.mockReturnValue(undefined);
    vi.advanceTimersByTime(PIXEL_TILES.refreshIntervalMs);
    expect(map.refreshTiles).not.toHaveBeenCalled();
  });
});

describe("MapView base style (map style choice)", () => {
  beforeEach(() => {
    useMapStyle.setState({ choice: "auto" });
    document.documentElement.dataset.theme = "light";
  });

  it("auto follows the UI theme: liberty in light", () => {
    renderMapView();
    expect(fake.FakeMaplibreMap.instances[0].options.style).toBe(MAP_STYLE_LIGHT);
  });

  it("opens with the saved choice, whatever the theme", () => {
    useMapStyle.setState({ choice: "night" });
    renderMapView();
    expect(fake.FakeMaplibreMap.instances[0].options.style).toBe(MAP_STYLES.night.url);
  });

  it("a new choice swaps the style once; the same style again does nothing", () => {
    renderMapView();
    const map = fake.FakeMaplibreMap.instances[0];
    act(() => useMapStyle.getState().setChoice("positron"));
    expect(map.setStyle).toHaveBeenCalledTimes(1);
    expect(map.setStyle).toHaveBeenLastCalledWith(MAP_STYLES.positron.url);
    act(() => useMapStyle.getState().setChoice("positron"));
    expect(map.setStyle).toHaveBeenCalledTimes(1);
    // Back to auto in the light theme: liberty again. "Light" is the same style, so no swap.
    act(() => useMapStyle.getState().setChoice("auto"));
    expect(map.setStyle).toHaveBeenLastCalledWith(MAP_STYLE_LIGHT);
    act(() => useMapStyle.getState().setChoice("light"));
    expect(map.setStyle).toHaveBeenCalledTimes(2);
    act(() => useMapStyle.getState().setChoice("dark"));
    expect(map.setStyle).toHaveBeenLastCalledWith(MAP_STYLE_DARK);
  });
});
