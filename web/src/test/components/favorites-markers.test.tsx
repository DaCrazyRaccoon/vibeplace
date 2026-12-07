import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render } from "@testing-library/react";
import { FavoritesMarkers } from "@/components/map/FavoritesMarkers";
import { useMapUi } from "@/components/map/map-ui-store";
import { useAuthStore } from "@/stores/auth";
import {
  clampGlobalY,
  globalPixelToTilePixel,
  lngLatToGlobalPixel,
  tilePixelToLngLat,
  wrapGlobalX,
} from "@/game/coords";
import { createFakeMap, resetMapContext, type FakeMap } from "./helpers/map-mock";
import { makeUser } from "./helpers/fixtures";
import { resetStores, signIn } from "./helpers/stores";

vi.mock("@/map", async () => (await import("./helpers/map-mock")).mapModule());

interface MarkerRecord {
  opts: { element: HTMLElement; anchor: string };
  lngLat?: [number, number];
  map?: unknown;
  removed: boolean;
}

const markers = vi.hoisted(() => ({ instances: [] as MarkerRecord[] }));

vi.mock("maplibre-gl", () => {
  class Marker implements MarkerRecord {
    opts: { element: HTMLElement; anchor: string };
    lngLat?: [number, number];
    map?: unknown;
    removed = false;
    constructor(opts: { element: HTMLElement; anchor: string }) {
      this.opts = opts;
      markers.instances.push(this);
    }
    setLngLat(lngLat: [number, number]) {
      this.lngLat = lngLat;
      return this;
    }
    addTo(map: unknown) {
      this.map = map;
      return this;
    }
    remove() {
      this.removed = true;
    }
  }
  return { Marker };
});

const FAVS = [
  { id: 1, name: "Home", latitude: 50.85, longitude: 4.35 },
  { id: 2, name: "", latitude: -33.8688, longitude: 151.2093 },
];

let map: FakeMap;

beforeEach(() => {
  markers.instances.length = 0;
  resetStores();
  map = createFakeMap({ zoom: 10 });
  resetMapContext(map);
});

describe("FavoritesMarkers", () => {
  it("adds no markers without a map", () => {
    resetMapContext(null);
    signIn(makeUser({ favoriteLocations: FAVS }));
    render(<FavoritesMarkers />);
    expect(markers.instances).toHaveLength(0);
  });

  it("adds no markers when signed out or without favourites", () => {
    signIn(null);
    const view = render(<FavoritesMarkers />);
    expect(markers.instances).toHaveLength(0);
    view.unmount();
    signIn(makeUser({ favoriteLocations: [] }));
    render(<FavoritesMarkers />);
    expect(markers.instances).toHaveLength(0);
  });

  it("creates one accessible bottom-anchored marker per favourite", () => {
    signIn(makeUser({ favoriteLocations: FAVS }));
    render(<FavoritesMarkers />);
    expect(markers.instances).toHaveLength(2);
    const [home, unnamed] = markers.instances;
    expect(home.opts.anchor).toBe("bottom");
    expect(home.lngLat).toEqual([4.35, 50.85]);
    expect(home.map).toBe(map);
    const button = home.opts.element as HTMLButtonElement;
    expect(button.tagName).toBe("BUTTON");
    expect(button.type).toBe("button");
    expect(button.className).toBe("openplace-fav-marker");
    expect(button.getAttribute("aria-label")).toBe("Fly to Home");
    expect(button.title).toBe("Home");
    expect(button.querySelector("svg")).not.toBeNull();
    expect(unnamed.opts.element.getAttribute("aria-label")).toBe("Fly to Saved location");
    expect(unnamed.opts.element.title).toBe("Saved location");
    expect(unnamed.lngLat).toEqual([151.2093, -33.8688]);
  });

  it("clicking a marker flies there (never below zoom 15) and selects the pixel under the pin", () => {
    signIn(makeUser({ favoriteLocations: FAVS }));
    render(<FavoritesMarkers />);
    act(() => {
      markers.instances[0].opts.element.click();
    });
    expect(map.flyTo).toHaveBeenCalledWith({ center: [4.35, 50.85], zoom: 15, essential: true });
    const g = lngLatToGlobalPixel(4.35, 50.85);
    const globalX = wrapGlobalX(Math.floor(g.globalX));
    const globalY = clampGlobalY(Math.floor(g.globalY));
    const tile = globalPixelToTilePixel(globalX, globalY);
    expect(useMapUi.getState().selection).toEqual({
      ...tile,
      globalX,
      globalY,
      lngLat: tilePixelToLngLat(tile.tileX, tile.tileY, tile.x, tile.y),
    });
    expect(useMapUi.getState().pixelInfoOpen).toBe(true);
  });

  it("keeps the current zoom when already closer than 15", () => {
    map.getZoom.mockReturnValue(16.5);
    signIn(makeUser({ favoriteLocations: FAVS }));
    render(<FavoritesMarkers />);
    act(() => {
      markers.instances[1].opts.element.click();
    });
    expect(map.flyTo).toHaveBeenCalledWith({ center: [151.2093, -33.8688], zoom: 16.5, essential: true });
  });

  it("B-63: jumps instead of flying when the player prefers reduced motion", () => {
    const matchMedia = vi.spyOn(window, "matchMedia").mockImplementation(
      (query: string) => ({ matches: query.includes("reduce"), media: query }) as MediaQueryList,
    );
    signIn(makeUser({ favoriteLocations: FAVS }));
    render(<FavoritesMarkers />);
    act(() => {
      markers.instances[0].opts.element.click();
    });
    matchMedia.mockRestore();
    expect(map.flyTo).toHaveBeenCalledWith({ center: [4.35, 50.85], zoom: 15, essential: true, duration: 0 });
  });

  it("a click on a marker does not reach the map: the map would select the pixel under the cursor", () => {
    signIn(makeUser({ favoriteLocations: FAVS }));
    render(<FavoritesMarkers />);
    const button = markers.instances[0].opts.element;
    const container = document.createElement("div");
    container.append(button);
    document.body.append(container);
    const seen: string[] = [];
    for (const type of ["click", "dblclick", "mousedown", "pointerdown", "touchstart"]) {
      container.addEventListener(type, () => seen.push(type));
      act(() => {
        button.dispatchEvent(new Event(type, { bubbles: true, cancelable: true }));
      });
    }
    container.remove();
    expect(seen).toEqual([]);
    // The click itself still worked.
    expect(map.flyTo).toHaveBeenCalledTimes(1);
    expect(useMapUi.getState().pixelInfoOpen).toBe(true);
  });

  it("removes every marker on unmount", () => {
    signIn(makeUser({ favoriteLocations: FAVS }));
    const view = render(<FavoritesMarkers />);
    view.unmount();
    expect(markers.instances.every((m) => m.removed)).toBe(true);
  });

  it("rebuilds the markers when the favourite list changes", () => {
    const user = makeUser({ favoriteLocations: FAVS });
    signIn(user);
    render(<FavoritesMarkers />);
    act(() => {
      useAuthStore.getState().patchUser({ favoriteLocations: [FAVS[0]] });
    });
    expect(markers.instances).toHaveLength(3);
    expect(markers.instances[0].removed).toBe(true);
    expect(markers.instances[1].removed).toBe(true);
    expect(markers.instances[2].removed).toBe(false);
    expect(markers.instances[2].opts.element.getAttribute("aria-label")).toBe("Fly to Home");
  });

  it("keeps the markers when the user object changes but the array reference does not", () => {
    const user = makeUser({ favoriteLocations: FAVS });
    signIn(user);
    render(<FavoritesMarkers />);
    act(() => {
      useAuthStore.getState().patchUser({ droplets: 9 });
    });
    expect(markers.instances).toHaveLength(2);
    expect(markers.instances.some((m) => m.removed)).toBe(false);
  });

  it("keeps the markers when a /me refresh returns the same favourites in a new array (Batch 4, P18/F3-2)", () => {
    signIn(makeUser({ favoriteLocations: FAVS }));
    render(<FavoritesMarkers />);
    act(() => {
      useAuthStore.getState().patchUser({ favoriteLocations: FAVS.map((f) => ({ ...f })) });
    });
    expect(markers.instances).toHaveLength(2);
    expect(markers.instances.every((m) => !m.removed)).toBe(true);
    // A real change (renamed favourite) still rebuilds.
    act(() => {
      useAuthStore.getState().patchUser({ favoriteLocations: FAVS.map((f, i) => (i === 0 ? { ...f, name: "Renamed" } : f)) });
    });
    expect(markers.instances).toHaveLength(4);
    expect(markers.instances.slice(0, 2).every((m) => m.removed)).toBe(true);
  });

});
