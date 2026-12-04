import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import { RegionReadout } from "@/components/map/RegionReadout";
import { useMapUi } from "@/components/map/map-ui-store";
import { lngLatToTilePixel } from "@/game/coords";
import { apiMock, deferred, resetApiMock } from "./helpers/api-mock";
import { createFakeMap, resetMapContext, type FakeMap } from "./helpers/map-mock";
import { makePixelInfo, makeRegion } from "./helpers/fixtures";
import { flushPromises } from "./helpers/dom";
import { resetStores } from "./helpers/stores";
import type { PixelInfo } from "@/api/types";

vi.mock("@/api", async () => (await import("./helpers/api-mock")).apiModule());
vi.mock("@/map", async () => (await import("./helpers/map-mock")).mapModule());

const CENTER = { lng: 4.35, lat: 50.85 };
const flush = () => act(async () => {
  await flushPromises();
});
const advance = (ms: number) => act(() => vi.advanceTimersByTime(ms));

let map: FakeMap;

beforeEach(() => {
  vi.useFakeTimers();
  resetStores();
  resetApiMock();
  map = createFakeMap({ zoom: 12, center: CENTER });
  resetMapContext(map);
});

afterEach(() => {
  vi.useRealTimers();
  resetStores();
});

describe("RegionReadout", () => {
  it("is a polite status chip labelled Map centre", () => {
    apiMock.getRegionAt.mockReturnValue(new Promise<PixelInfo>(() => {}));
    render(<RegionReadout />);
    const chip = screen.getByRole("status", { name: "Map centre" });
    expect(chip).toHaveAttribute("aria-live", "polite");
    expect(chip).toHaveTextContent("Locating region…");
  });

  it("shows the loading text and calls nothing when the map is not ready", () => {
    resetMapContext(null);
    render(<RegionReadout />);
    expect(screen.getByRole("status")).toHaveTextContent("Locating region…");
    expect(apiMock.getRegionAt).not.toHaveBeenCalled();
  });

  it("hides the region below zoom 9 and clears the shared centre region", () => {
    useMapUi.setState({ centerRegion: makeRegion() });
    map.getZoom.mockReturnValue(8.9);
    render(<RegionReadout />);
    expect(screen.getByRole("status")).toHaveTextContent("Zoom in to see the region");
    expect(apiMock.getRegionAt).not.toHaveBeenCalled();
    expect(useMapUi.getState().centerRegion).toBeNull();
  });

  it("looks up the pixel under the map centre and shows region · country with the flag", async () => {
    const info = makePixelInfo();
    apiMock.getRegionAt.mockResolvedValue(info);
    render(<RegionReadout />);
    const { tileX, tileY, x, y } = lngLatToTilePixel(CENTER.lng, CENTER.lat);
    expect(apiMock.getRegionAt).toHaveBeenCalledWith("s0", tileX, tileY, x, y);
    await flush();
    expect(screen.getByRole("status")).toHaveTextContent("Brussels · Belgium");
    expect(screen.getByRole("img", { name: "Belgium" })).toHaveAttribute("src", "/flags/BE.svg");
    expect(useMapUi.getState().centerRegion).toBe(info.region);
  });

  it("omits the country suffix when the country id is unknown", async () => {
    apiMock.getRegionAt.mockResolvedValue(makePixelInfo({ region: makeRegion({ countryId: 999, flagId: 999 }) }));
    render(<RegionReadout />);
    await flush();
    expect(screen.getByRole("status")).toHaveTextContent(/^Brussels$/);
  });

  it("shows the error text and clears the centre region when the lookup fails", async () => {
    useMapUi.setState({ centerRegion: makeRegion() });
    apiMock.getRegionAt.mockRejectedValue(new Error("boom"));
    render(<RegionReadout />);
    await flush();
    expect(screen.getByRole("status")).toHaveTextContent("Region lookup failed.");
    expect(useMapUi.getState().centerRegion).toBeNull();
  });

  it("debounces moveend by 500 ms and re-queries once", async () => {
    apiMock.getRegionAt.mockResolvedValue(makePixelInfo());
    render(<RegionReadout />);
    await flush();
    expect(apiMock.getRegionAt).toHaveBeenCalledTimes(1);
    act(() => {
      map.emit("moveend");
      map.emit("moveend");
      map.emit("moveend");
    });
    advance(499);
    expect(apiMock.getRegionAt).toHaveBeenCalledTimes(1);
    advance(1);
    expect(apiMock.getRegionAt).toHaveBeenCalledTimes(2);
  });

  it("switches to the zoomed-out text when a move ends below the threshold", async () => {
    apiMock.getRegionAt.mockResolvedValue(makePixelInfo());
    render(<RegionReadout />);
    await flush();
    expect(screen.getByRole("status")).toHaveTextContent("Brussels");
    map.getZoom.mockReturnValue(5);
    act(() => map.emit("moveend"));
    advance(500);
    expect(screen.getByRole("status")).toHaveTextContent("Zoom in to see the region");
    expect(useMapUi.getState().centerRegion).toBeNull();
  });

  it("ignores a stale response that lands after a newer lookup (sequence guard)", async () => {
    const first = deferred<PixelInfo>();
    const second = deferred<PixelInfo>();
    apiMock.getRegionAt.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    render(<RegionReadout />);
    act(() => map.emit("moveend"));
    advance(500);
    expect(apiMock.getRegionAt).toHaveBeenCalledTimes(2);
    second.resolve(makePixelInfo({ region: makeRegion({ name: "Newer" }) }));
    await flush();
    expect(screen.getByRole("status")).toHaveTextContent("Newer");
    first.resolve(makePixelInfo({ region: makeRegion({ name: "Older" }) }));
    await flush();
    expect(screen.getByRole("status")).toHaveTextContent("Newer");
    expect(useMapUi.getState().centerRegion?.name).toBe("Newer");
  });

  it("ignores a stale rejection after a newer success", async () => {
    const first = deferred<PixelInfo>();
    apiMock.getRegionAt.mockReturnValueOnce(first.promise).mockResolvedValueOnce(makePixelInfo());
    render(<RegionReadout />);
    act(() => map.emit("moveend"));
    advance(500);
    await flush();
    expect(screen.getByRole("status")).toHaveTextContent("Brussels");
    first.reject(new Error("late"));
    await flush();
    expect(screen.getByRole("status")).toHaveTextContent("Brussels");
  });

  it("unsubscribes from moveend and drops the pending timer on unmount", async () => {
    apiMock.getRegionAt.mockResolvedValue(makePixelInfo());
    const view = render(<RegionReadout />);
    await flush();
    const handler = map.listeners("moveend")[0];
    expect(handler).toBeDefined();
    act(() => map.emit("moveend"));
    view.unmount();
    expect(map.off).toHaveBeenCalledWith("moveend", handler);
    advance(1000);
    expect(apiMock.getRegionAt).toHaveBeenCalledTimes(1);
  });

});
