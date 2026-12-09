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
import { FREE_INDICES, PAID_INDICES, PALETTE, applyPalette, getColor } from "@/game/palette";
import { makeUser, resetPaintStores } from "./helpers";
import { builtInColors, paletteWith } from "../helpers/palette";

function signIn(extraColorsBitmap = 0) {
  useAuthStore.setState({ user: makeUser({ extraColorsBitmap }), status: "authenticated" });
}

beforeEach(() => {
  resetPaintStores();
  navigateMock.mockClear();
});

describe("layout", () => {
  it("shows one tip over the page for the swatch under the mouse, and none for a touch", () => {
    signIn();
    render(<PalettePanel />);
    const teal = screen.getByRole("button", { name: "Dark Teal" });
    const over = (pointerType: string) => {
      const event = new MouseEvent("pointerover", { bubbles: true });
      Object.defineProperty(event, "pointerType", { value: pointerType });
      fireEvent(teal, event);
    };
    over("touch");
    expect(screen.queryByTestId("swatch-tip")).toBeNull();
    over("mouse");
    const tip = screen.getByTestId("swatch-tip");
    expect(tip).toHaveTextContent("Dark Teal · 15");
    expect(tip.parentElement).toBe(document.body);
    // A scroll of the swatches puts it away.
    fireEvent.scroll(screen.getByTestId("palette-swatches"));
    expect(screen.queryByTestId("swatch-tip")).toBeNull();
  });

  it("every swatch has a name tip with the colour id, and the panel names the selected colour", () => {
    signIn();
    usePaintQueue.getState().setSelectedColor(15);
    render(<PalettePanel />);
    const teal = screen.getByRole("button", { name: "Dark Teal" });
    expect(teal).toHaveAttribute("data-tip", "Dark Teal · 15");
    expect(teal).toHaveAttribute("aria-description", "Colour 15");
    expect(screen.getByTestId("selected-colour")).toHaveTextContent("Selected" + "Dark Teal · 15");
  });

  it("renders the group with the userscript hook and both colour sections", () => {
    signIn();
    render(<PalettePanel />);
    const group = screen.getByRole("group", { name: "Colour palette" });
    expect(group).toHaveAttribute("data-openplace-palette");
    expect(screen.getByRole("region", { name: "Free colours" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Premium colours" })).toBeInTheDocument();
  });

  it("shows 31 free swatches + the transparent swatch, and 32 paid swatches", () => {
    signIn();
    render(<PalettePanel />);
    const free = within(screen.getByRole("region", { name: "Free colours" })).getAllByRole("button");
    const paid = within(screen.getByRole("region", { name: "Premium colours" })).getAllByRole("button");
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
    expect(swatch).toHaveAttribute("data-tip", "Transparent · 0");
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
    expect(screen.getByRole("button", { name: `${PALETTE[33].name} (locked, 2,000 droplets)` })).toBeInTheDocument();
  });
});

describe("paid colours", () => {
  it("locks every paid colour when the bitmap is empty and routes clicks to the store", () => {
    signIn(0);
    const onPicked = vi.fn();
    render(<PalettePanel onPicked={onPicked} />);
    const locked = screen.getByRole("button", { name: "Medium Gray (locked, 2,000 droplets)" });
    // The tip names the price; the click works, so the cursor does not say "not allowed".
    expect(locked).toHaveAttribute("data-tip", "Medium Gray · 2,000 droplets");
    expect(locked).not.toHaveClass("cursor-not-allowed");
    expect(locked.querySelector("svg.lucide-lock")).not.toBeNull();
    fireEvent.click(locked);
    expect(navigateMock).toHaveBeenCalledWith("/store?tab=colours&colour=32");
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
    expect(screen.getByRole("button", { name: /^Dark Red \(locked, / })).toBeInTheDocument();
  });

  it("treats every paid colour as locked while signed out", () => {
    render(<PalettePanel />);
    const paid = within(screen.getByRole("region", { name: "Premium colours" })).getAllByRole("button");
    expect(paid.every((b) => b.getAttribute("aria-label")?.endsWith(" droplets)"))).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Blue" }));
    expect(usePaintQueue.getState().selectedColor).toBe(19);
  });
});

describe("custom colours (the owner's palette)", () => {
  const MINT = { name: "Mint", hex: "#AAFFCC" };
  const ROSE = { name: "Rose", hex: "#FF0077", paid: true, price: 750 };

  it("a custom free colour is the last colour of the free grid, before the eraser, and can be picked", () => {
    applyPalette(paletteWith([MINT]));
    signIn();
    const onPicked = vi.fn();
    render(<PalettePanel onPicked={onPicked} />);
    const free = within(screen.getByRole("region", { name: "Free colours" })).getAllByRole("button");
    expect(free).toHaveLength(33);
    expect(free[31]).toHaveAccessibleName("Mint");
    expect(free[32]).toHaveAccessibleName("Transparent (E)");
    expect(free[31]).toHaveStyle({ backgroundColor: "#AAFFCC" });
    expect(free[31]).toHaveAttribute("data-tip", "Mint · 64");
    fireEvent.click(free[31]);
    expect(usePaintQueue.getState()).toMatchObject({ selectedColor: 64, eraser: false });
    expect(onPicked).toHaveBeenCalledTimes(1);
    expect(free[31]).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("selected-colour")).toHaveTextContent("Mint · 64");
    expect(within(screen.getByRole("region", { name: "Premium colours" })).getAllByRole("button")).toHaveLength(32);
  });

  it("a custom premium colour is locked in the paid grid, also with a full bitmap, and routes to the store", () => {
    applyPalette(paletteWith([ROSE]));
    signIn(-1);
    render(<PalettePanel />);
    const paid = within(screen.getByRole("region", { name: "Premium colours" }));
    expect(paid.getAllByRole("button")).toHaveLength(33);
    const locked = paid.getByRole("button", { name: `Rose (locked, ${ROSE.price.toLocaleString()} droplets)` });
    expect(locked).toHaveAttribute("data-tip", `Rose · ${ROSE.price.toLocaleString()} droplets`);
    fireEvent.click(locked);
    expect(navigateMock).toHaveBeenCalledWith("/store?tab=colours&colour=64");
    expect(usePaintQueue.getState().selectedColor).toBe(7);
    expect(paid.getByRole("button", { name: "Medium Gray" })).toBeInTheDocument();
  });

  it("a custom premium colour in ownedColors of the account is open and can be picked", () => {
    applyPalette(paletteWith([ROSE]));
    useAuthStore.setState({ user: makeUser({ ownedColors: [64] }), status: "authenticated" });
    render(<PalettePanel />);
    const rose = screen.getByRole("button", { name: "Rose" });
    expect(rose.querySelector("svg.lucide-lock")).toBeNull();
    fireEvent.click(rose);
    expect(usePaintQueue.getState().selectedColor).toBe(64);
    expect(navigateMock).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /^Medium Gray \(locked, / })).toBeInTheDocument();
  });

  it("a purchase unlocks the swatch at once: ownedColors arrives while the panel is open", () => {
    applyPalette(paletteWith([ROSE]));
    signIn();
    render(<PalettePanel />);
    expect(screen.getByRole("button", { name: /^Rose \(locked, / })).toBeInTheDocument();
    act(() => useAuthStore.setState({ user: makeUser({ ownedColors: [64] }) }));
    expect(screen.getByRole("button", { name: "Rose" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Rose \(locked, / })).toBeNull();
  });

  it("signing out locks a custom premium colour again", () => {
    applyPalette(paletteWith([ROSE]));
    useAuthStore.setState({ user: makeUser({ ownedColors: [64] }), status: "authenticated" });
    render(<PalettePanel />);
    act(() => useAuthStore.setState({ user: null, status: "unauthenticated" }));
    expect(screen.getByRole("button", { name: /^Rose \(locked, / })).toBeInTheDocument();
  });

  it("a built-in free colour made premium moves to the paid grid and is locked, also with a full bitmap", () => {
    applyPalette(builtInColors({ 5: { paid: true, price: 300 } }));
    signIn(-1);
    render(<PalettePanel />);
    const free = within(screen.getByRole("region", { name: "Free colours" }));
    const paid = within(screen.getByRole("region", { name: "Premium colours" }));
    expect(free.queryByRole("button", { name: /^White/ })).toBeNull();
    expect(paid.getAllByRole("button")[0]).toHaveAccessibleName("White (locked, 300 droplets)");
  });

  it("a built-in premium colour made free moves to the free grid and needs no bitmap bit", () => {
    applyPalette(builtInColors({ 32: { paid: false, price: 0 } }));
    signIn(0);
    render(<PalettePanel />);
    const free = within(screen.getByRole("region", { name: "Free colours" }));
    fireEvent.click(free.getByRole("button", { name: "Medium Gray" }));
    expect(usePaintQueue.getState().selectedColor).toBe(32);
    expect(within(screen.getByRole("region", { name: "Premium colours" })).getAllByRole("button")).toHaveLength(31);
  });

  it("a retired colour has no swatch", () => {
    applyPalette(paletteWith([{ ...MINT, enabled: false }, { ...ROSE, enabled: false }]));
    signIn();
    render(<PalettePanel />);
    expect(screen.queryByRole("button", { name: /Mint/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Rose/ })).toBeNull();
    expect(screen.getAllByRole("button")).toHaveLength(65);
  });

  it("the paid section disappears when no colour is premium", () => {
    applyPalette(builtInColors(Object.fromEntries(PAID_INDICES.map((id) => [id, { paid: false, price: 0 }]))));
    signIn();
    render(<PalettePanel />);
    expect(screen.queryByRole("region", { name: "Premium colours" })).toBeNull();
    const free = within(screen.getByRole("region", { name: "Free colours" })).getAllByRole("button");
    expect(free).toHaveLength(64);
    expect(free[63]).toHaveAccessibleName("Transparent (E)");
  });

  it("follows a palette that changes while the panel is open: new swatches appear, the paid section comes and goes", () => {
    signIn();
    render(<PalettePanel />);
    expect(screen.queryByRole("button", { name: "Mint" })).toBeNull();
    act(() => {
      applyPalette(paletteWith([MINT, ROSE]));
    });
    expect(screen.getByRole("button", { name: "Mint" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Rose \(locked, / })).toBeInTheDocument();
    act(() => {
      applyPalette(builtInColors(Object.fromEntries(Array.from({ length: 32 }, (_, i) => [i + 32, { paid: false, price: 0 }]))));
    });
    expect(screen.queryByRole("region", { name: "Premium colours" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Mint" })).toBeNull();
    act(() => {
      applyPalette(builtInColors());
    });
    expect(within(screen.getByRole("region", { name: "Premium colours" })).getAllByRole("button")).toHaveLength(32);
  });

  it("a colour the owner retires while it is selected leaves the grid and the selection goes back to Red", () => {
    applyPalette(paletteWith([MINT]));
    signIn();
    usePaintQueue.getState().setSelectedColor(64);
    render(<PalettePanel />);
    expect(screen.getByRole("button", { name: "Mint" })).toHaveAttribute("aria-pressed", "true");
    act(() => {
      applyPalette(paletteWith([{ ...MINT, enabled: false }]));
    });
    expect(screen.queryByRole("button", { name: "Mint" })).toBeNull();
    expect(screen.getByRole("button", { name: "Red" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("selected-colour")).toHaveTextContent("Red · 7");
  });

  // Source bug (src/components/paint/PalettePanel.tsx:66 and :203): ColorSwatch
  // is memoised on its props (index, selected, locked, ...) and reads the
  // colour itself, so a palette change that keeps those props (a new name or
  // colour value for a colour that stays in its grid) leaves the old swatch.
  it("a swatch that stays in its grid shows the new name and colour value after the owner edits it", () => {
    applyPalette(paletteWith([MINT]));
    signIn();
    render(<PalettePanel />);
    act(() => {
      applyPalette(paletteWith([{ name: "Sea", hex: "#00AABB" }]));
    });
    expect(screen.queryByRole("button", { name: "Mint" })).toBeNull();
    expect(screen.getByRole("button", { name: "Sea" })).toHaveStyle({ backgroundColor: "#00AABB" });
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
    expect(sections).toEqual(["Team colours", "Free colours", "Premium colours"]);
    const team = within(screen.getByRole("region", { name: "Team colours" })).getAllByRole("button");
    expect(team.map((button) => button.getAttribute("aria-label"))).toEqual([PALETTE[6].name, PALETTE[7].name, PALETTE[33].name]);
    fireEvent.click(team[2]);
    expect(usePaintQueue.getState().selectedColor).toBe(33);
    expect(onPicked).toHaveBeenCalledTimes(1);
    // The same colour in the paid grid is open too; the other paid colours stay locked.
    const paid = within(screen.getByRole("region", { name: "Premium colours" }));
    expect(paid.getByRole("button", { name: PALETTE[33].name })).toHaveAttribute("aria-pressed", "true");
    expect(paid.getByRole("button", { name: `${PALETTE[34].name} (locked, 2,000 droplets)` })).toBeInTheDocument();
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
