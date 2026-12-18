/**
 * src/map/BlindOverlayLayer.tsx — a signed-in player's own pixels over a
 * running blind canvas, fetched once after a burst of paints.
 */
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const paintListeners: Array<(event: string, detail: { committedTiles: number }) => void> = [];

vi.mock("@/api", async () => {
  const types = await vi.importActual<typeof import("@/api/types")>("@/api/types");
  return { ...types, API_MODE: "real", api: { getActiveGameEvents: vi.fn(), getBlindOwnImage: vi.fn() } };
});
vi.mock("@/map/MapProvider", async () => (await import("../components/helpers/map-mock")).mapModule());
vi.mock("@/map/paint-queue", () => ({
  onPaintEvent: (listener: (event: string, detail: { committedTiles: number }) => void) => {
    paintListeners.push(listener);
    return () => paintListeners.splice(paintListeners.indexOf(listener), 1);
  },
}));

import { api } from "@/api";
import type { ActiveGameEvent } from "@/api/types";
import { BlindOverlayLayer } from "@/map/BlindOverlayLayer";
import { useAuthStore } from "@/stores/auth";
import { createFakeMap, resetMapContext, type FakeMap } from "../components/helpers/map-mock";

const getEvents = vi.mocked(api.getActiveGameEvents);
const getOwn = vi.mocked(api.getBlindOwnImage);
const blind = { id: 7, type: "blind", title: "Hidden", play: { box: { tileX: 3, tileY: 4, x: 0, y: 0, width: 50, height: 50 }, painters: 0, pixels: 0 } } as unknown as ActiveGameEvent;

let map: FakeMap;
const settle = async () => {
  await act(async () => {});
  await act(async () => {});
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
  map = createFakeMap({ zoom: 12 });
  resetMapContext(map);
  getEvents.mockReset().mockResolvedValue({ events: [blind] });
  getOwn.mockReset().mockResolvedValue("/event/7/blind/mine.png?t=1");
  paintListeners.length = 0;
  useAuthStore.setState({ user: { id: 1 } as never });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  useAuthStore.setState({ user: null });
});

describe("BlindOverlayLayer", () => {
  it("lays the player's own pixels over the blind tile", async () => {
    render(<BlindOverlayLayer />);
    await settle();
    expect(getOwn).toHaveBeenCalledWith(7);
    expect(map.sources.has("openplace-blind-own-7")).toBe(true);
  });

  it("fetches once after a burst of paints, not once per paint", async () => {
    render(<BlindOverlayLayer />);
    await settle();
    getOwn.mockClear();
    for (let i = 0; i < 10; i++) act(() => paintListeners.forEach((listener) => listener("committed", { committedTiles: 1 })));
    expect(getOwn).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(4_000));
    await settle();
    expect(getOwn).toHaveBeenCalledTimes(1);
  });

  it("does nothing when signed out", async () => {
    useAuthStore.setState({ user: null });
    render(<BlindOverlayLayer />);
    await settle();
    expect(getEvents).not.toHaveBeenCalled();
  });
});
