/**
 * src/map/EventOutlineLayer.tsx — the event outline is uploaded when the
 * running events change, not on every poll and not on every style event
 * (audit P-52i); a style swap still gets the outline back.
 */
import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/api", async () => {
  const types = await vi.importActual<typeof import("@/api/types")>("@/api/types");
  return { ...types, API_MODE: "real", api: { getActiveGameEvents: vi.fn(), getGameEventTemplateImage: vi.fn() } };
});
vi.mock("@/map/MapProvider", async () => (await import("../components/helpers/map-mock")).mapModule());

import { api } from "@/api";
import type { ActiveGameEvent } from "@/api/types";
import { useEventGhost } from "@/map/event-ghost";
import { EventOutlineLayer } from "@/map/EventOutlineLayer";
import { createFakeMap, resetMapContext, type FakeMap } from "../components/helpers/map-mock";

const SOURCE_ID = "openplace-event-outline";
const getEvents = vi.mocked(api.getActiveGameEvents);

const event = (title: string, tiles: Array<{ x: number; y: number }>) => ({ title, tiles }) as unknown as ActiveGameEvent;

let map: FakeMap;

/** Let the poll's promise chain settle. */
const settle = () => act(async () => {});
const uploads = () => map.sources.get(SOURCE_ID)?.setData.mock.calls.length ?? 0;
const sourceData = () => map.sources.get(SOURCE_ID)!.data as GeoJSON.FeatureCollection;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  map = createFakeMap({ zoom: 8 });
  resetMapContext(map);
  getEvents.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("EventOutlineLayer uploads", () => {
  it("uploads the outline when the events change and not on a poll with the same events", async () => {
    getEvents.mockResolvedValue({ events: [event("Paris", [{ x: 1, y: 2 }])] });
    render(<EventOutlineLayer />);
    await settle();
    expect(uploads()).toBe(1);
    const first = map.sources.get(SOURCE_ID)!.setData.mock.calls[0][0] as GeoJSON.FeatureCollection;
    expect(first.features).toHaveLength(1);

    act(() => vi.advanceTimersByTime(60_000));
    await settle();
    expect(getEvents).toHaveBeenCalledTimes(2);
    expect(uploads()).toBe(1);

    getEvents.mockResolvedValue({ events: [event("Paris", [{ x: 1, y: 2 }, { x: 2, y: 2 }])] });
    act(() => vi.advanceTimersByTime(60_000));
    await settle();
    expect(uploads()).toBe(2);
  });

  it("a style event uploads nothing; a style swap re-adds the source with the current outline", async () => {
    getEvents.mockResolvedValue({ events: [event("Lyon", [{ x: 5, y: 5 }])] });
    render(<EventOutlineLayer />);
    await settle();
    const before = uploads();
    act(() => map.emit("styledata"));
    expect(uploads()).toBe(before);

    act(() => map.resetStyle());
    expect(map.sources.has(SOURCE_ID)).toBe(true);
    expect(sourceData().features).toHaveLength(1);
    expect((sourceData().features[0].properties as { title: string }).title).toBe("Lyon");
  });

  it("an outline that ends becomes an empty upload", async () => {
    getEvents.mockResolvedValue({ events: [event("Paris", [{ x: 1, y: 2 }])] });
    render(<EventOutlineLayer />);
    await settle();
    getEvents.mockResolvedValue({ events: [] });
    act(() => vi.advanceTimersByTime(60_000));
    await settle();
    const last = map.sources.get(SOURCE_ID)!.setData.mock.calls.at(-1)![0] as GeoJSON.FeatureCollection;
    expect(last.features).toEqual([]);
  });
});

describe("EventOutlineLayer templates", () => {
  const getImage = vi.mocked(api.getGameEventTemplateImage);
  const typed = (stop: number, tile: { x: number; y: number }) =>
    ({ id: 4, title: "Build", tiles: [{ x: 1, y: 1 }, { x: 2, y: 1 }], type: "tilebuild", activeTiles: [tile], play: { stop } }) as unknown as ActiveGameEvent;
  const ghostIds = () => [...map.layers.keys()].filter((id) => id.startsWith("openplace-event-ghost-"));

  beforeEach(() => {
    getImage.mockReset();
    getImage.mockImplementation(async (id, stop, x, y) => `/event/${id}/template/${stop}/${x}/${y}`);
  });

  it("fills the tiles to paint now and draws their template; classic events get neither", async () => {
    getEvents.mockResolvedValue({ events: [event("Paris", [{ x: 9, y: 9 }]), typed(0, { x: 1, y: 1 })] });
    render(<EventOutlineLayer />);
    await settle();
    await settle();
    const active = map.sources.get("openplace-event-active")!.setData.mock.calls.at(-1)![0] as GeoJSON.FeatureCollection;
    expect(active.features).toHaveLength(1);
    expect(getImage).toHaveBeenCalledTimes(1);
    expect(getImage).toHaveBeenCalledWith(4, 0, 1, 1);
    expect(ghostIds()).toEqual(["openplace-event-ghost-4-0-1-1"]);
    expect(map.addSource).toHaveBeenCalledWith(
      "openplace-event-ghost-4-0-1-1",
      expect.objectContaining({ type: "image", url: "/event/4/template/0/1/1" }),
    );
  });

  it("swaps the template when the next tile opens and asks for no image on an unchanged poll", async () => {
    getEvents.mockResolvedValue({ events: [typed(0, { x: 1, y: 1 })] });
    render(<EventOutlineLayer />);
    await settle();
    await settle();
    act(() => vi.advanceTimersByTime(60_000));
    await settle();
    expect(getImage).toHaveBeenCalledTimes(1);

    getEvents.mockResolvedValue({ events: [typed(1, { x: 2, y: 1 })] });
    act(() => vi.advanceTimersByTime(60_000));
    await settle();
    await settle();
    expect(ghostIds()).toEqual(["openplace-event-ghost-4-1-2-1"]);
    expect(map.sources.has("openplace-event-ghost-4-0-1-1")).toBe(false);
  });

  it("switching one event's template off leaves the other event's template on", async () => {
    useEventGhost.setState({ hidden: [] });
    const other = { ...typed(0, { x: 5, y: 5 }), id: 7, title: "Mosaic", tiles: [{ x: 5, y: 5 }] } as ActiveGameEvent;
    getEvents.mockResolvedValue({ events: [typed(0, { x: 1, y: 1 }), other] });
    render(<EventOutlineLayer />);
    await settle();
    await settle();
    expect(ghostIds()).toEqual(["openplace-event-ghost-4-0-1-1", "openplace-event-ghost-7-0-5-5"]);

    const setLayoutProperty = vi.fn();
    Object.assign(map, { setLayoutProperty });
    act(() => useEventGhost.getState().setShown(4, false));
    expect(setLayoutProperty).toHaveBeenCalledWith("openplace-event-ghost-4-0-1-1", "visibility", "none");
    expect(setLayoutProperty).toHaveBeenLastCalledWith("openplace-event-ghost-7-0-5-5", "visibility", "visible");
    useEventGhost.setState({ hidden: [] });
  });

  it("leaves a tile without a template image alone", async () => {
    getImage.mockResolvedValue(null);
    getEvents.mockResolvedValue({ events: [typed(0, { x: 1, y: 1 })] });
    render(<EventOutlineLayer />);
    await settle();
    await settle();
    expect(ghostIds()).toEqual([]);
  });
});
