import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { SearchBar } from "@/components/map/SearchBar";
import { tilePixelToLngLat } from "@/game/coords";
import { apiMock, deferred, resetApiMock } from "./helpers/api-mock";
import { mapContext, resetMapContext } from "./helpers/map-mock";
import { resetToastMock, toastMock } from "./helpers/ui-mocks";
import { flushPromises } from "./helpers/dom";
import type { AutocompleteFeatureCollection, RandomTileResponse } from "@/api/types";

vi.mock("@/api", async () => (await import("./helpers/api-mock")).apiModule());
vi.mock("@/map", async () => (await import("./helpers/map-mock")).mapModule());
vi.mock("sonner", async () => (await import("./helpers/ui-mocks")).sonnerModule());

type Feature = AutocompleteFeatureCollection["features"][number];

function feature(id: number, label: string, lng: number, lat: number): Feature {
  return {
    type: "Feature",
    geometry: { type: "Point", coordinates: [lng, lat] },
    properties: { id, name: label.split(",")[0], label },
    bbox: [lng, lat, lng, lat],
  };
}

function collection(...features: Feature[]): AutocompleteFeatureCollection {
  return { type: "FeatureCollection", features };
}

const BRUSSELS = feature(1, "Brussels, Belgium", 4.35, 50.85);
const BRUGES = feature(2, "Bruges, Belgium", 3.22, 51.21);

const flush = () => act(async () => {
  await flushPromises();
});
const advance = (ms: number) => act(() => vi.advanceTimersByTime(ms));
const input = () => screen.getByRole("combobox", { name: "Search for a place" });
const type = (text: string) => fireEvent.change(input(), { target: { value: text } });

async function typeAndSettle(text: string, fc: AutocompleteFeatureCollection) {
  apiMock.autocomplete.mockResolvedValueOnce(fc);
  type(text);
  advance(300);
  await flush();
}

beforeEach(() => {
  vi.useFakeTimers();
  resetApiMock();
  resetMapContext();
  resetToastMock();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("SearchBar initial render", () => {
  it("renders a collapsed combobox and the random button", () => {
    render(<SearchBar />);
    expect(input()).toHaveAttribute("aria-expanded", "false");
    expect(input()).toHaveAttribute("aria-autocomplete", "list");
    expect(input()).toHaveAttribute("placeholder", "Search places…");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(screen.getByRole("button", { name: "Go to a random painted pixel" })).toBeEnabled();
    expect(apiMock.autocomplete).not.toHaveBeenCalled();
  });

  it("applies className to the wrapper", () => {
    const { container } = render(<SearchBar className="grow" />);
    expect(container.firstElementChild).toHaveClass("grow");
  });
});

describe("SearchBar debounce", () => {
  it("waits 300 ms after the last keystroke before querying", () => {
    apiMock.autocomplete.mockReturnValue(new Promise(() => {}));
    render(<SearchBar />);
    type("p");
    advance(200);
    type("pa");
    advance(200);
    type("par");
    expect(apiMock.autocomplete).not.toHaveBeenCalled();
    advance(299);
    expect(apiMock.autocomplete).not.toHaveBeenCalled();
    advance(1);
    expect(apiMock.autocomplete).toHaveBeenCalledTimes(1);
    expect(apiMock.autocomplete).toHaveBeenCalledWith("par", expect.any(AbortSignal));
  });

  it("trims the query and shows a spinner while loading", () => {
    apiMock.autocomplete.mockReturnValue(new Promise(() => {}));
    const { container } = render(<SearchBar />);
    type("  paris ");
    advance(300);
    expect(apiMock.autocomplete).toHaveBeenCalledWith("paris", expect.any(AbortSignal));
    expect(container.querySelector(".animate-spin")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Clear search" })).toBeNull();
  });

  it("clears results immediately (0 ms) when the query becomes empty or whitespace", async () => {
    render(<SearchBar />);
    await typeAndSettle("bru", collection(BRUSSELS, BRUGES));
    expect(screen.getByRole("listbox")).toBeInTheDocument();
    type("   ");
    advance(0);
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(input()).toHaveAttribute("aria-expanded", "false");
    expect(apiMock.autocomplete).toHaveBeenCalledTimes(1);
  });
});

describe("SearchBar results", () => {
  it("lists results with the first one active and wires aria attributes", async () => {
    render(<SearchBar />);
    await typeAndSettle("bru", collection(BRUSSELS, BRUGES));
    const listbox = screen.getByRole("listbox", { name: "Search results" });
    const options = within(listbox).getAllByRole("option");
    expect(options.map((o) => o.textContent)).toEqual(["Brussels, Belgium", "Bruges, Belgium"]);
    expect(options[0]).toHaveAttribute("aria-selected", "true");
    expect(options[1]).toHaveAttribute("aria-selected", "false");
    expect(input()).toHaveAttribute("aria-expanded", "true");
    expect(input()).toHaveAttribute("aria-controls", listbox.id);
    expect(input()).toHaveAttribute("aria-activedescendant", options[0].id);
    expect(screen.getByRole("button", { name: "Clear search" })).toBeInTheDocument();
  });

  it("shows 'No places found' when nothing matches (Batch 4)", async () => {
    render(<SearchBar />);
    await typeAndSettle("zzz", collection());
    expect(screen.getByText("No places found")).toBeInTheDocument();
    expect(input()).toHaveAttribute("aria-expanded", "true");
    expect(input()).not.toHaveAttribute("aria-activedescendant");
    expect(apiMock.autocomplete).toHaveBeenCalledWith("zzz", expect.any(AbortSignal));
  });


  it("shows an alert when the lookup fails", async () => {
    apiMock.autocomplete.mockRejectedValueOnce(new Error("down"));
    render(<SearchBar />);
    type("bru");
    advance(300);
    await flush();
    expect(screen.getByRole("alert")).toHaveTextContent("Search failed. Try again.");
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("ignores an older response that resolves after a newer one (sequence guard)", async () => {
    const slow = deferred<AutocompleteFeatureCollection>();
    const fast = deferred<AutocompleteFeatureCollection>();
    apiMock.autocomplete.mockReturnValueOnce(slow.promise).mockReturnValueOnce(fast.promise);
    render(<SearchBar />);
    type("bru");
    advance(300);
    type("brug");
    advance(300);
    expect(apiMock.autocomplete).toHaveBeenCalledTimes(2);
    fast.resolve(collection(BRUGES));
    await flush();
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["Bruges, Belgium"]);
    slow.resolve(collection(BRUSSELS, BRUGES));
    await flush();
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["Bruges, Belgium"]);
  });

  it("ignores a stale rejection after a newer success", async () => {
    const slow = deferred<AutocompleteFeatureCollection>();
    apiMock.autocomplete.mockReturnValueOnce(slow.promise).mockResolvedValueOnce(collection(BRUGES));
    render(<SearchBar />);
    type("bru");
    advance(300);
    type("brug");
    advance(300);
    await flush();
    slow.reject(new Error("late"));
    await flush();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getAllByRole("option")).toHaveLength(1);
  });

  it("aborts the in-flight lookup when the query changes (Batch 4)", async () => {
    apiMock.autocomplete.mockReturnValue(new Promise(() => {}));
    render(<SearchBar />);
    type("bru");
    advance(300);
    const first = apiMock.autocomplete.mock.calls[0][1] as AbortSignal;
    expect(first.aborted).toBe(false);
    type("brug");
    advance(300);
    expect(first.aborted).toBe(true);
    const second = apiMock.autocomplete.mock.calls[1][1] as AbortSignal;
    expect(second.aborted).toBe(false);
  });
});

describe("SearchBar keyboard navigation", () => {
  it("moves the active option with the arrows, clamped to the list", async () => {
    render(<SearchBar />);
    await typeAndSettle("bru", collection(BRUSSELS, BRUGES));
    const options = () => screen.getAllByRole("option");
    fireEvent.keyDown(input(), { key: "ArrowDown" });
    expect(options()[1]).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(input(), { key: "ArrowDown" });
    expect(options()[1]).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(input(), { key: "ArrowUp" });
    expect(options()[0]).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(input(), { key: "ArrowUp" });
    expect(options()[0]).toHaveAttribute("aria-selected", "true");
  });

  it("Enter flies to the active result at zoom 12, fills the input and collapses", async () => {
    render(<SearchBar />);
    await typeAndSettle("bru", collection(BRUSSELS, BRUGES));
    fireEvent.keyDown(input(), { key: "ArrowDown" });
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(mapContext.flyTo).toHaveBeenCalledWith({ lng: 3.22, lat: 51.21 }, 12);
    expect(input()).toHaveValue("Bruges, Belgium");
    expect(input()).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("does not look the chosen place up again: the list stays closed over the map", async () => {
    render(<SearchBar />);
    await typeAndSettle("bru", collection(BRUSSELS, BRUGES));
    fireEvent.keyDown(input(), { key: "Enter" });
    const calls = apiMock.autocomplete.mock.calls.length;
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    expect(apiMock.autocomplete).toHaveBeenCalledTimes(calls);
    expect(input()).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("No places found")).toBeNull();
    // Typing again searches again.
    await typeAndSettle("brug", collection(BRUGES));
    expect(screen.getByRole("listbox")).toBeInTheDocument();
  });

  it("Escape collapses the list and ArrowDown re-opens it", async () => {
    render(<SearchBar />);
    await typeAndSettle("bru", collection(BRUSSELS));
    fireEvent.keyDown(input(), { key: "Escape" });
    expect(input()).toHaveAttribute("aria-expanded", "false");
    fireEvent.keyDown(input(), { key: "ArrowDown" });
    expect(input()).toHaveAttribute("aria-expanded", "true");
  });

  it("Enter with nothing open does nothing", () => {
    render(<SearchBar />);
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(mapContext.flyTo).not.toHaveBeenCalled();
  });

  it("Enter after Escape does not choose the hidden result", async () => {
    render(<SearchBar />);
    await typeAndSettle("bru", collection(BRUSSELS));
    fireEvent.keyDown(input(), { key: "Escape" });
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(mapContext.flyTo).not.toHaveBeenCalled();
  });
});

describe("SearchBar mouse interaction", () => {
  it("hovering activates an option and clicking chooses it", async () => {
    render(<SearchBar />);
    await typeAndSettle("bru", collection(BRUSSELS, BRUGES));
    const buttons = screen.getAllByRole("option").map((o) => within(o).getByRole("button"));
    fireEvent.mouseEnter(buttons[1]);
    expect(screen.getAllByRole("option")[1]).toHaveAttribute("aria-selected", "true");
    fireEvent.click(buttons[1]);
    expect(mapContext.flyTo).toHaveBeenCalledWith({ lng: 3.22, lat: 51.21 }, 12);
    expect(input()).toHaveValue("Bruges, Belgium");
  });

  it("the clear button empties the query, drops results and refocuses the input", async () => {
    render(<SearchBar />);
    await typeAndSettle("bru", collection(BRUSSELS));
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect(input()).toHaveValue("");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(document.activeElement).toBe(input());
  });

  it("blur collapses the list after 150 ms and focus re-opens it while results exist", async () => {
    render(<SearchBar />);
    await typeAndSettle("bru", collection(BRUSSELS));
    fireEvent.blur(input());
    expect(input()).toHaveAttribute("aria-expanded", "true");
    advance(150);
    expect(input()).toHaveAttribute("aria-expanded", "false");
    fireEvent.focus(input());
    expect(input()).toHaveAttribute("aria-expanded", "true");
  });
});

describe("SearchBar pixel-coordinate jump", () => {
  it.each([
    "[1463, 854] · 214, 55",
    "1463, 854 · 214, 55",
    "1463 854 214 55",
    "tile [1463, 854] pixel 214, 55",
    "  [1463,854]•214,55 ",
  ])("recognises %j as a coordinate and offers the jump without searching", async (text) => {
    render(<SearchBar />);
    type(text);
    advance(300);
    await flush();
    expect(apiMock.autocomplete).not.toHaveBeenCalled();
    const jump = screen.getByRole("button", { name: "Go to pixel [1463, 854] · 214, 55" });
    expect(input()).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(jump);
    expect(mapContext.flyTo).toHaveBeenCalledWith(tilePixelToLngLat(1463, 854, 214, 55), 14);
    expect(input()).toHaveAttribute("aria-expanded", "false");
  });

  it("Enter jumps to the coordinates too", async () => {
    render(<SearchBar />);
    type("[10, 20] · 30, 40");
    advance(300);
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(mapContext.flyTo).toHaveBeenCalledWith(tilePixelToLngLat(10, 20, 30, 40), 14);
  });

  it.each(["1463, 854, 214, 55", "[2048, 0] · 0, 0", "[0, 0] · 1000, 0", "[1, 2] · 3"])(
    "treats %j as a place query (not a coordinate)",
    (text) => {
      apiMock.autocomplete.mockReturnValue(new Promise(() => {}));
      render(<SearchBar />);
      type(text);
      advance(300);
      expect(apiMock.autocomplete).toHaveBeenCalledWith(text.trim(), expect.any(AbortSignal));
    },
  );
});

describe("SearchBar random location", () => {
  it("flies to a random painted pixel at zoom 13 and disables the button meanwhile", async () => {
    const pending = deferred<RandomTileResponse>();
    apiMock.getRandomTile.mockReturnValueOnce(pending.promise);
    const { container } = render(<SearchBar />);
    const button = screen.getByRole("button", { name: "Go to a random painted pixel" });
    fireEvent.click(button);
    expect(apiMock.getRandomTile).toHaveBeenCalledWith("s0");
    expect(button).toBeDisabled();
    expect(container.querySelector(".animate-spin")).not.toBeNull();
    pending.resolve({ tile: { x: 1024, y: 1000 }, pixel: { x: 5, y: 6 } });
    await flush();
    expect(mapContext.flyTo).toHaveBeenCalledWith(tilePixelToLngLat(1024, 1000, 5, 6), 13);
    expect(button).toBeEnabled();
  });

  it("toasts and re-enables the button when the random lookup fails", async () => {
    apiMock.getRandomTile.mockRejectedValueOnce(new Error("nope"));
    render(<SearchBar />);
    const button = screen.getByRole("button", { name: "Go to a random painted pixel" });
    fireEvent.click(button);
    await flush();
    expect(toastMock.error).toHaveBeenCalledWith("Couldn't find a random location. Try again.");
    expect(button).toBeEnabled();
    expect(mapContext.flyTo).not.toHaveBeenCalled();
  });
});
