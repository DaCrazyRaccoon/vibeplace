import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, waitFor } from "@testing-library/react";
import { AllianceHqMarkers, HQ_REFRESH_MS } from "@/components/map/AllianceHqMarkers";
import type { AllianceHqMarker } from "@/api";
import { apiMock, resetApiMock } from "./helpers/api-mock";
import { createFakeMap, resetMapContext, type FakeMap } from "./helpers/map-mock";
import { resetStores } from "./helpers/stores";

vi.mock("@/api", async () => (await import("./helpers/api-mock")).apiModule());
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

const ROWS: AllianceHqMarker[] = [
  { id: 1, name: "Owls", latitude: 52.52, longitude: 13.405, avatarHash: "av1" },
  { id: 2, name: "Foxes", latitude: 35.68, longitude: 139.76, avatarHash: null },
];

const live = () => markers.instances.filter((marker) => !marker.removed);

let map: FakeMap;

beforeEach(() => {
  markers.instances.length = 0;
  resetStores();
  resetApiMock();
  map = createFakeMap({ zoom: 10 });
  resetMapContext(map);
  apiMock.getAllianceHqs.mockResolvedValue(ROWS);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("AllianceHqMarkers", () => {
  it("reads the public headquarters once and adds one marker each", async () => {
    render(<AllianceHqMarkers />);
    await waitFor(() => expect(markers.instances).toHaveLength(2));
    expect(apiMock.getAllianceHqs).toHaveBeenCalledTimes(1);
    const [owls, foxes] = markers.instances;
    expect(owls.lngLat).toEqual([13.405, 52.52]);
    expect(owls.opts.anchor).toBe("center");
    expect(owls.map).toBe(map);
    const button = owls.opts.element as HTMLButtonElement;
    expect(button.tagName).toBe("BUTTON");
    expect(button.type).toBe("button");
    expect(button.getAttribute("aria-label")).toBe("Owls headquarters");
    // No native tooltip beside the label; a 44 px target around the 28 px picture.
    expect(button.title).toBe("");
    expect(button).toHaveClass("size-11");
    expect(button.firstElementChild).toHaveClass("size-7", "bg-primary", "ring-white");
    // The avatar when there is one, a shield otherwise.
    expect(button.querySelector("img")?.getAttribute("src")).toBe("/alliance/image/av1");
    expect(foxes.opts.element.querySelector("img")).toBeNull();
    expect(foxes.opts.element.querySelector("svg")).not.toBeNull();
    expect(foxes.opts.element).toHaveTextContent("Foxes HQ");
  });

  it("closes the name on a tap elsewhere, on a map move and when another marker opens", async () => {
    render(<AllianceHqMarkers />);
    await waitFor(() => expect(markers.instances).toHaveLength(2));
    const [owls, foxes] = markers.instances.map((marker) => marker.opts.element);
    owls.click();
    expect(owls.getAttribute("aria-expanded")).toBe("true");
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(owls.getAttribute("aria-expanded")).toBe("false");

    owls.click();
    act(() => map.emit("movestart"));
    expect(owls.getAttribute("aria-expanded")).toBe("false");

    owls.click();
    foxes.click();
    expect(owls.getAttribute("aria-expanded")).toBe("false");
    expect(foxes.getAttribute("aria-expanded")).toBe("true");
  });

  it("Escape closes an open name and goes no further; with no name open it is left alone", async () => {
    render(<AllianceHqMarkers />);
    await waitFor(() => expect(markers.instances).toHaveLength(2));
    const owls = markers.instances[0].opts.element;
    const reached = vi.fn();
    window.addEventListener("keydown", reached);
    try {
      owls.click();
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      expect(owls.getAttribute("aria-expanded")).toBe("false");
      expect(reached).not.toHaveBeenCalled();
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      expect(reached).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener("keydown", reached);
    }
  });

  it("an avatar that does not load gives way to the shield, and the open marker sits above its neighbours", async () => {
    render(<AllianceHqMarkers />);
    await waitFor(() => expect(markers.instances).toHaveLength(2));
    const withAvatar = markers.instances.map((marker) => marker.opts.element).find((el) => el.querySelector("img"));
    expect(withAvatar).toBeDefined();
    withAvatar!.querySelector("img")!.dispatchEvent(new Event("error"));
    expect(withAvatar!.querySelector("img")).toBeNull();
    expect(withAvatar!.querySelector("svg")).not.toBeNull();
    expect(withAvatar!).toHaveClass("aria-expanded:!z-10");
  });

  it("shows the name after a tap and hides it on the next one", async () => {
    render(<AllianceHqMarkers />);
    await waitFor(() => expect(markers.instances).toHaveLength(2));
    const button = markers.instances[1].opts.element;
    expect(button.getAttribute("aria-expanded")).toBe("false");
    button.click();
    expect(button.getAttribute("aria-expanded")).toBe("true");
    button.click();
    expect(button.getAttribute("aria-expanded")).toBe("false");
  });

  it.each(["click", "pointerdown", "mousedown", "touchstart", "dblclick"])(
    "keeps a %s on the marker away from the map (no paint, no selection under it)",
    async (type) => {
      render(<AllianceHqMarkers />);
      await waitFor(() => expect(markers.instances).toHaveLength(2));
      const container = document.createElement("div");
      const reached = vi.fn();
      container.addEventListener(type, reached);
      container.append(markers.instances[0].opts.element);
      markers.instances[0].opts.element.dispatchEvent(new Event(type, { bubbles: true }));
      expect(reached).not.toHaveBeenCalled();
    },
  );

  it("adds nothing without a map, without rows, or when the read fails", async () => {
    resetMapContext(null);
    const first = render(<AllianceHqMarkers />);
    await waitFor(() => expect(apiMock.getAllianceHqs).toHaveBeenCalledTimes(1));
    expect(markers.instances).toHaveLength(0);
    first.unmount();

    resetMapContext(map);
    apiMock.getAllianceHqs.mockResolvedValue([]);
    const second = render(<AllianceHqMarkers />);
    await waitFor(() => expect(apiMock.getAllianceHqs).toHaveBeenCalledTimes(2));
    expect(markers.instances).toHaveLength(0);
    second.unmount();

    apiMock.getAllianceHqs.mockRejectedValue(new Error("offline"));
    render(<AllianceHqMarkers />);
    await waitFor(() => expect(apiMock.getAllianceHqs).toHaveBeenCalledTimes(3));
    expect(markers.instances).toHaveLength(0);
  });

  it("reads again every few minutes while the page is visible, and rebuilds only on a change", async () => {
    vi.useFakeTimers();
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    render(<AllianceHqMarkers />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(live()).toHaveLength(2);
    const before = live();

    // The same list: the markers stay.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(HQ_REFRESH_MS);
    });
    expect(apiMock.getAllianceHqs).toHaveBeenCalledTimes(2);
    expect(live()).toEqual(before);

    // A hidden page does not ask.
    visibility.mockReturnValue("hidden");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(HQ_REFRESH_MS);
    });
    expect(apiMock.getAllianceHqs).toHaveBeenCalledTimes(2);

    // A new headquarters: the old markers go, three new ones come.
    visibility.mockReturnValue("visible");
    apiMock.getAllianceHqs.mockResolvedValue([...ROWS, { id: 3, name: "Cats", latitude: 1, longitude: 2, avatarHash: null }]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(HQ_REFRESH_MS);
    });
    expect(apiMock.getAllianceHqs).toHaveBeenCalledTimes(3);
    expect(before.every((marker) => marker.removed)).toBe(true);
    expect(live()).toHaveLength(3);
    visibility.mockRestore();
  });

  it("removes its markers when it unmounts", async () => {
    const view = render(<AllianceHqMarkers />);
    await waitFor(() => expect(markers.instances).toHaveLength(2));
    view.unmount();
    expect(live()).toHaveLength(0);
  });
});
