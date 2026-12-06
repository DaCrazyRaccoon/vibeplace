/**
 * src/components/paint/PalettePanel.tsx — the 64-colour picker: free grid
 * (31 + transparent), paid grid gated by extraColorsBitmap, eyedropper arm
 * button and the store hand-off for locked colours.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";

vi.mock("@/api", async () => {
  const types = await vi.importActual<typeof import("@/api/types")>("@/api/types");
  return { ...types, API_MODE: "real", api: { paint: vi.fn(), getMe: vi.fn() } };
});

vi.mock("@/map", async () => {
  const queue = await vi.importActual<typeof import("@/map/paint-queue")>("@/map/paint-queue");
  const constants = await vi.importActual<typeof import("@/map/constants")>("@/map/constants");
  return { ...queue, ...constants, useMap: vi.fn() };
});

// Pass-through spy: every ColorSwatch render calls getColor(index) once (audit P-52h test).
vi.mock("@/game/palette", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/game/palette")>();
  return { ...actual, getColor: vi.fn(actual.getColor) };
});

const navigateMock = vi.hoisted(() => vi.fn());
vi.mock("react-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-router")>();
  return { ...actual, useNavigate: () => navigateMock };
});

import { usePaintQueue } from "@/map/paint-queue";
import { useMapUi } from "@/components/map/map-ui-store";
import { useAuthStore } from "@/stores/auth";
import { useClashTeam } from "@/stores/clash-team";
import { PalettePanel } from "@/components/paint/PalettePanel";
import { FREE_INDICES, PAID_INDICES, PALETTE, getColor } from "@/game/palette";
import { makeUser, resetPaintStores } from "./helpers";

function signIn(extraColorsBitmap = 0) {
  useAuthStore.setState({ user: makeUser({ extraColorsBitmap }), status: "authenticated" });
}

beforeEach(() => {
  resetPaintStores();
  navigateMock.mockClear();
});

describe("layout", () => {
  it("every swatch has a name tip with the colour id, and the panel names the selected colour", () => {
    signIn();
    usePaintQueue.getState().setSelectedColor(15);
    render(<PalettePanel />);
    const teal = screen.getByRole("button", { name: "Dark Teal" });
    expect(teal).toHaveTextContent("Dark Teal · 15");
    expect(teal).toHaveAttribute("aria-description", "Colour 15");
    expect(screen.getByTestId("selected-colour")).toHaveTextContent("Selected" + "Dark Teal · 15");
  });

  it("renders the group with the userscript hook and both colour sections", () => {
    signIn();
    render(<PalettePanel />);
    const group = screen.getByRole("group", { name: "Colour palette" });
    expect(group).toHaveAttribute("data-openplace-palette");
    expect(screen.getByRole("region", { name: "Free colours" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Paid colours" })).toBeInTheDocument();
  });

  it("shows 31 free swatches + the transparent swatch, and 32 paid swatches", () => {
    signIn();
    render(<PalettePanel />);
    const free = within(screen.getByRole("region", { name: "Free colours" })).getAllByRole("button");
    const paid = within(screen.getByRole("region", { name: "Paid colours" })).getAllByRole("button");
    expect(FREE_INDICES).toHaveLength(31);
    expect(PAID_INDICES).toHaveLength(32);
    expect(free).toHaveLength(32);
    expect(paid).toHaveLength(32);
    expect(free[free.length - 1]).toHaveAccessibleName("Transparent (E)");
    expect(screen.getAllByRole("button")).toHaveLength(65);
  });

  it("paints each swatch with its palette hex", () => {
    signIn();
    render(<PalettePanel />);
    expect(screen.getByRole("button", { name: "Blue" })).toHaveStyle({ backgroundColor: PALETTE[19].hex });
    expect(screen.getByRole("button", { name: "Black" })).toHaveStyle({ backgroundColor: "#000000" });
  });
});

describe("selecting colours", () => {
  it("marks the current colour pressed (Red by default)", () => {
    signIn();
    render(<PalettePanel />);
    expect(screen.getByRole("button", { name: "Red" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Blue" })).toHaveAttribute("aria-pressed", "false");
  });

  it("clicking a free colour selects it, turns the eraser off and reports the pick", () => {
    signIn();
    usePaintQueue.getState().toggleEraser();
    const onPicked = vi.fn();
    render(<PalettePanel onPicked={onPicked} />);
    fireEvent.click(screen.getByRole("button", { name: "Blue" }));
    expect(usePaintQueue.getState()).toMatchObject({ selectedColor: 19, eraser: false });
    expect(onPicked).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Blue" })).toHaveAttribute("aria-pressed", "true");
  });

  it("the transparent swatch selects the eraser", () => {
    signIn();
    const onPicked = vi.fn();
    render(<PalettePanel onPicked={onPicked} />);
    const swatch = screen.getByRole("button", { name: "Transparent (E)" });
    expect(swatch).toHaveTextContent("Transparent · 0");
    fireEvent.click(swatch);
    expect(usePaintQueue.getState()).toMatchObject({ selectedColor: 0, eraser: true });
    expect(swatch).toHaveAttribute("aria-pressed", "true");
    expect(onPicked).toHaveBeenCalledTimes(1);
  });

  it("uses a dark check on light swatches and a light check on dark ones", () => {
    signIn();
    render(<PalettePanel />);
    fireEvent.click(screen.getByRole("button", { name: "White" }));
    expect(screen.getByRole("button", { name: "White" }).querySelector("svg")).toHaveClass("text-black");
    fireEvent.click(screen.getByRole("button", { name: "Black" }));
    expect(screen.getByRole("button", { name: "Black" }).querySelector("svg")).toHaveClass("text-white");
  });

  it("works without an onPicked callback", () => {
    signIn();
    render(<PalettePanel />);
    expect(() => fireEvent.click(screen.getByRole("button", { name: "Green" }))).not.toThrow();
    expect(usePaintQueue.getState().selectedColor).toBe(13);
  });
});

describe("store subscriptions (audit P-52h)", () => {
  it("a colour change re-renders the two swatches that flip, not all 63 (every swatch used to subscribe)", () => {
    signIn();
    render(<PalettePanel />);
    const red = screen.getByRole("button", { name: PALETTE[7].name });
    const blue = screen.getByRole("button", { name: PALETTE[19].name });
    const swatchRenders = vi.mocked(getColor);
    swatchRenders.mockClear();
    act(() => usePaintQueue.getState().setSelectedColor(19));
    expect(swatchRenders.mock.calls.map(([index]) => index).sort((a, b) => a - b)).toEqual([7, 19]);
    expect(red).toHaveAttribute("aria-pressed", "false");
    expect(blue).toHaveAttribute("aria-pressed", "true");
  });

  it("a queue change (a paint stroke) re-renders no swatch", () => {
    signIn();
    render(<PalettePanel />);
    const swatchRenders = vi.mocked(getColor);
    swatchRenders.mockClear();
    act(() => {
      usePaintQueue.getState().enqueue({ globalX: 1, globalY: 1, colorIndex: 7 });
    });
    expect(swatchRenders).not.toHaveBeenCalled();
  });

  it("a new profile object with the same colour bitmap keeps the locks", () => {
    signIn(1);
    render(<PalettePanel />);
    act(() => useAuthStore.setState({ user: makeUser({ extraColorsBitmap: 1, droplets: 5 }) }));
    expect(screen.getByRole("button", { name: PALETTE[32].name })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: `${PALETTE[33].name} (locked, unlock in store)` })).toBeInTheDocument();
  });
});

describe("paid colours", () => {
  it("locks every paid colour when the bitmap is empty and routes clicks to the store", () => {
    signIn(0);
    const onPicked = vi.fn();
    render(<PalettePanel onPicked={onPicked} />);
    const locked = screen.getByRole("button", { name: "Medium Gray (locked, unlock in store)" });
    expect(locked).toHaveTextContent("Medium Gray · 32 · locked");
    expect(locked).toHaveClass("cursor-not-allowed");
    expect(locked.querySelector("svg.lucide-lock")).not.toBeNull();
    fireEvent.click(locked);
    expect(navigateMock).toHaveBeenCalledWith("/store?tab=colours");
    expect(usePaintQueue.getState().selectedColor).toBe(7);
    expect(onPicked).not.toHaveBeenCalled();
  });

  it("unlocks a paid colour whose bit is set (bit colorId − 32)", () => {
    signIn(1); // bit 0 → colour 32
    render(<PalettePanel />);
    const unlocked = screen.getByRole("button", { name: "Medium Gray" });
    expect(unlocked.querySelector("svg.lucide-lock")).toBeNull();
    fireEvent.click(unlocked);
    expect(usePaintQueue.getState().selectedColor).toBe(32);
    expect(navigateMock).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Dark Red (locked, unlock in store)" })).toBeInTheDocument();
  });

  it("treats every paid colour as locked while signed out", () => {
    render(<PalettePanel />);
    const paid = within(screen.getByRole("region", { name: "Paid colours" })).getAllByRole("button");
    expect(paid.every((b) => b.getAttribute("aria-label")?.endsWith("(locked, unlock in store)"))).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Blue" }));
    expect(usePaintQueue.getState().selectedColor).toBe(19);
  });
});

describe("colour clash team colours", () => {
  it("shows no team section outside a clash team", () => {
    signIn();
    render(<PalettePanel />);
    expect(screen.queryByRole("region", { name: "Team colours" })).toBeNull();
  });

  it("puts the team's three colours first; a paid one is usable without owning it", () => {
    signIn(0);
    useClashTeam.getState().setTeam({ eventId: 3, name: "Red", colors: [6, 7, 33] });
    const onPicked = vi.fn();
    render(<PalettePanel onPicked={onPicked} />);
    const sections = screen.getAllByRole("region").map((section) => section.getAttribute("aria-label"));
    expect(sections).toEqual(["Team colours", "Free colours", "Paid colours"]);
    const team = within(screen.getByRole("region", { name: "Team colours" })).getAllByRole("button");
    expect(team.map((button) => button.getAttribute("aria-label"))).toEqual([PALETTE[6].name, PALETTE[7].name, PALETTE[33].name]);
    fireEvent.click(team[2]);
    expect(usePaintQueue.getState().selectedColor).toBe(33);
    expect(onPicked).toHaveBeenCalledTimes(1);
    // The same colour in the paid grid is open too; the other paid colours stay locked.
    const paid = within(screen.getByRole("region", { name: "Paid colours" }));
    expect(paid.getByRole("button", { name: PALETTE[33].name })).toHaveAttribute("aria-pressed", "true");
    expect(paid.getByRole("button", { name: `${PALETTE[34].name} (locked, unlock in store)` })).toBeInTheDocument();
  });

  it("drops the section when the clash is over", () => {
    signIn();
    useClashTeam.getState().setTeam({ eventId: 3, name: "Red", colors: [6, 7, 33] });
    render(<PalettePanel />);
    act(() => useClashTeam.getState().setTeam(null));
    expect(screen.queryByRole("region", { name: "Team colours" })).toBeNull();
  });
});

describe("eyedropper", () => {
  it("arms the picker, closes the palette and pauses paint mode", () => {
    signIn();
    useMapUi.setState({ paletteOpen: true, paintMode: true });
    const onPicked = vi.fn();
    render(<PalettePanel onPicked={onPicked} />);
    const button = screen.getByRole("button", { name: /Pick colour from canvas/ });
    expect(within(button).getByText("I")).toBeInTheDocument();
    fireEvent.click(button);
    expect(useMapUi.getState()).toMatchObject({ colorPickerActive: true, paletteOpen: false, paintMode: false });
    expect(onPicked).toHaveBeenCalledTimes(1);
  });
});
