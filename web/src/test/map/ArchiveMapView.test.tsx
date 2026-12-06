/**
 * src/map/ArchiveMapView.tsx: the position write-back keeps the rest of the
 * URL. A move of the map used to drop the ?date the slider had set, so the
 * page jumped to the newest snapshot (after a zoom, a pan or a resize).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useEffect } from "react";
import { act, render } from "@testing-library/react";
import { MemoryRouter, useLocation, useSearchParams } from "react-router";

type Handler = (event?: unknown) => void;
const maps = vi.hoisted(() => [] as Array<{ handlers: Map<string, Handler[]>; fire(type: string): void }>);

vi.mock("maplibre-gl", () => {
  class FakeMap {
    handlers = new Map<string, Handler[]>();
    touchZoomRotate = { disableRotation: vi.fn() };
    keyboard = { disableRotation: vi.fn() };
    constructor() {
      maps.push(this);
    }
    on(type: string, handler: Handler) {
      this.handlers.set(type, [...(this.handlers.get(type) ?? []), handler]);
      return this;
    }
    once(type: string, handler: Handler) {
      return this.on(type, handler);
    }
    fire(type: string) {
      for (const handler of this.handlers.get(type) ?? []) handler({});
    }
    getCenter = () => ({ lat: 50.5, lng: 4.25 });
    getZoom = () => 12.5;
    getSource = () => undefined;
    getLayer = () => undefined;
    setMissingStyleImageResolver = vi.fn();
    setStyle = vi.fn();
    remove = vi.fn();
  }
  return { Map: FakeMap };
});
vi.mock("maplibre-gl/dist/maplibre-gl.css", () => ({}));
vi.mock("@/map/maplibre-worker", () => ({}));
vi.mock("@/map/pixel-protocol", () => ({ registerPixelProtocol: vi.fn() }));
vi.mock("@/lib/theme", () => ({ useTheme: () => ({ resolvedTheme: "dark" }) }));

import ArchiveMapView from "@/map/ArchiveMapView";

const page = { search: "", pickDate: (_id: string) => {} };

/** Stands in for the page: shows the URL and sets ?date like the slider does. */
function Page() {
  const location = useLocation();
  const [, setSearchParams] = useSearchParams();
  useEffect(() => {
    page.search = location.search;
    page.pickDate = (id) =>
      setSearchParams(
        (previous) => {
          const params = new URLSearchParams(previous);
          params.set("date", id);
          return params;
        },
        { replace: true },
      );
  }, [location.search, setSearchParams]);
  return <ArchiveMapView snapshotId="any" />;
}

beforeEach(() => {
  vi.useFakeTimers();
  maps.length = 0;
});
afterEach(() => {
  vi.useRealTimers();
});

/** The map moved (zoom, pan or resize) and the debounce ran out. */
function mapMoved() {
  act(() => {
    maps[0].fire("moveend");
    vi.advanceTimersByTime(400);
  });
}

describe("ArchiveMapView position write-back", () => {
  it("keeps the date the player chose after the page opened", () => {
    render(
      <MemoryRouter initialEntries={["/archive"]}>
        <Page />
      </MemoryRouter>,
    );
    act(() => page.pickDate("20261201-0001"));
    expect(page.search).toBe("?date=20261201-0001");

    mapMoved();
    expect(new URLSearchParams(page.search).get("date")).toBe("20261201-0001");
    expect(new URLSearchParams(page.search).get("zoom")).toBe("12.50");

    // Again and again (zoom in and out), and after another date.
    mapMoved();
    act(() => page.pickDate("20261202-0001"));
    mapMoved();
    const params = new URLSearchParams(page.search);
    expect(params.get("date")).toBe("20261202-0001");
    expect(params.get("lat")).toBe("50.50000");
    expect(params.get("lng")).toBe("4.25000");
  });

  it("keeps a date that was in the link", () => {
    render(
      <MemoryRouter initialEntries={["/archive?date=20261201-0001"]}>
        <Page />
      </MemoryRouter>,
    );
    mapMoved();
    expect(new URLSearchParams(page.search).get("date")).toBe("20261201-0001");
  });
});
