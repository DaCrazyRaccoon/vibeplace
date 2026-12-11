/**
 * src/components/paint/PaintControls.tsx — render tests with "@/map" mocked
 * (paint-queue passthrough, no MapLibre). Fake timers drive the charge HUD;
 * promise chains are flushed by hand (RTL's waitFor would spin on the faked
 * clock).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";

vi.mock("@/api", async () => {
  const types = await vi.importActual<typeof import("@/api/types")>("@/api/types");
  return { ...types, API_MODE: "real", api: { paint: vi.fn(), getMe: vi.fn(), verifyHuman: vi.fn(), getAntibotConfig: vi.fn() } };
});

vi.mock("@/map", async () => {
  const queue = await vi.importActual<typeof import("@/map/paint-queue")>("@/map/paint-queue");
  const constants = await vi.importActual<typeof import("@/map/constants")>("@/map/constants");
  return { ...queue, ...constants, useMap: vi.fn() };
});

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), dismiss: vi.fn() } }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: vi.fn(() => false) }));

import { toast } from "sonner";
import { api, ApiError } from "@/api";
import { resetAntibotForTests, type TurnstileApi } from "@/lib/antibot";
import type { MeProfile } from "@/api/types";
import { useIsMobile } from "@/hooks/use-mobile";
import { usePaintQueue } from "@/map/paint-queue";
import { useMapUi } from "@/components/map/map-ui-store";
import { useAuthStore } from "@/stores/auth";
import { useTemplates } from "@/templates/store";
import { encodeFlagsBitmap } from "@/game/flags";
import { PaintControls } from "@/components/paint/PaintControls";
import { makeUser, region, resetPaintStores } from "./helpers";

const isMobile = vi.mocked(useIsMobile);
const toastMock = vi.mocked(toast);

function renderControls() {
  return render(
    <MemoryRouter>
      <PaintControls />
    </MemoryRouter>,
  );
}

/** Fire the 0 ms charge tick. */
function tick() {
  act(() => {
    vi.advanceTimersByTime(0);
  });
}

async function flushPromises() {
  await act(async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  });
}

function signIn(overrides: Partial<MeProfile> = {}) {
  useAuthStore.setState({
    user: makeUser({ charges: { count: 2.5, max: 10, cooldownMs: 30_000, boost: null }, ...overrides }),
    status: "authenticated",
  });
}

function queuePixels(count: number, colorIndex = 7) {
  usePaintQueue
    .getState()
    .enqueueMany(Array.from({ length: count }, (_, i) => ({ globalX: 5000 + i, globalY: 5000, colorIndex })));
}

/** Inject a controllable commit into the store (the component reads it from there). */
function stubCommit(impl: () => Promise<{ painted: number }>) {
  const commit = vi.fn(impl);
  usePaintQueue.setState({ commit });
  return commit;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-09-04T12:00:00Z"));
  resetPaintStores();
  isMobile.mockReturnValue(false);
  toastMock.success.mockClear();
  toastMock.error.mockClear();
  toastMock.info.mockClear();
  toastMock.dismiss.mockClear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("signed out", () => {
  it("shows only the sign-in call to action", () => {
    renderControls();
    expect(screen.getByText("Sign in to paint on the canvas.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/login");
    expect(screen.queryByRole("group", { name: "Paint controls" })).not.toBeInTheDocument();
  });
});

describe("charges HUD", () => {
  it("shows count/max and the countdown at the first render (no ellipsis that the numbers push aside)", () => {
    signIn();
    renderControls();
    expect(screen.queryByText("…")).toBeNull();
    expect(screen.getByText("2/10")).toBeInTheDocument();
    tick();
    expect(screen.getByText("2/10")).toBeInTheDocument();
    // The time until all 10 are back (7.5 charges at 30 s); the next charge is the tip.
    expect(screen.getByText("Full in 4 min")).toHaveAttribute("title", "Next charge in 0:15");
  });

  it("shows the droplets beside the charges, short above 99,999", () => {
    signIn({ droplets: 12_345 });
    const view = renderControls();
    const droplets = screen.getByTitle(`${(12_345).toLocaleString()} droplets`);
    expect(droplets).toHaveTextContent((12_345).toLocaleString());
    expect(droplets).toHaveAttribute("data-openplace-droplets", "12345");
    view.unmount();
    signIn({ droplets: 1 });
    const one = renderControls();
    expect(screen.getByTitle("1 droplet")).toHaveTextContent("1");
    one.unmount();
    signIn({ droplets: 1_234_567 });
    renderControls();
    const many = screen.getByTitle(`${(1_234_567).toLocaleString()} droplets`);
    expect(many.textContent).toBe(new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 }).format(1_234_567));
  });

  it("exposes the machine-readable hooks and accessible label", () => {
    signIn();
    renderControls();
    tick();
    const hud = screen.getByTitle("Paint charges: 2 of 10");
    expect(hud).toHaveAttribute("aria-label", "Paint charges: 2 of 10");
    expect(hud).toHaveAttribute("data-openplace-charges", "2");
    expect(hud).toHaveAttribute("data-openplace-charges-max", "10");
  });

  it("hides the countdown when charges are full", () => {
    signIn({ charges: { count: 10, max: 10, cooldownMs: 30_000, boost: null } });
    renderControls();
    tick();
    expect(screen.getByText("10/10")).toBeInTheDocument();
    expect(screen.queryByText(/Full in/)).not.toBeInTheDocument();
  });
});

describe("queue summary", () => {
  it("shows the queued pixel count", () => {
    signIn({ charges: { count: 10, max: 10, cooldownMs: 30_000, boost: null } });
    queuePixels(3);
    renderControls();
    const counter = screen.getByTitle("3 queued");
    expect(counter).toHaveAttribute("aria-live", "polite");
    expect(within(counter).getByText("3")).toBeInTheDocument();
  });

  it("shows the flag-bonus badge only when the rounded-up cost is below the count (10 px → 9⚡)", () => {
    signIn({
      charges: { count: 10, max: 10, cooldownMs: 30_000, boost: null },
      flagsBitmap: encodeFlagsBitmap([5]),
    });
    useMapUi.setState({ centerRegion: region(5) });
    queuePixels(10);
    renderControls();
    expect(screen.getByText("· 9⚡ (flag −10%)")).toHaveAttribute(
      "title",
      "Flag bonus: pixels here cost 0.9 charges",
    );
  });

  it("hides the flag-bonus badge when the rounded-up cost equals the count (2 px × 0.9 → 2)", () => {
    signIn({
      charges: { count: 10, max: 10, cooldownMs: 30_000, boost: null },
      flagsBitmap: encodeFlagsBitmap([5]),
    });
    useMapUi.setState({ centerRegion: region(5) });
    queuePixels(2);
    renderControls();
    expect(screen.queryByText(/flag −10%/)).not.toBeInTheDocument();
  });
});

describe("status hints", () => {
  it("asks the player to zoom in while below the native zoom", () => {
    signIn();
    useMapUi.setState({ belowPaintZoom: true });
    renderControls();
    expect(screen.getByRole("status")).toHaveTextContent("Zoom in to level 11+ to paint");
  });

  it("shows no zoom hint before the gate is known or at/above z11", () => {
    signIn();
    const { unmount } = renderControls();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    unmount();
    useMapUi.setState({ belowPaintZoom: false });
    renderControls();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("warns and disables submit when the queue costs more than the available charges", () => {
    signIn();
    usePaintQueue.setState({
      queue: Array.from({ length: 5 }, (_, i) => ({ globalX: i, globalY: 0, colorIndex: 7, cost: 1 })),
      queueCost: 5,
    });
    renderControls();
    tick();
    expect(screen.getByRole("alert")).toHaveTextContent("Not enough charges (5 needed)");
    const submit = screen.getByRole("button", { name: "Paint 5 px" });
    expect(submit).toBeDisabled();
    expect(submit).toHaveAttribute("title", "Not enough charges (5 needed)");
    expect(screen.getByTitle("5 queued")).toHaveClass("text-danger");
  });

  it("does not gate on charges before the clock has ticked", () => {
    signIn();
    usePaintQueue.setState({
      queue: [{ globalX: 1, globalY: 0, colorIndex: 7, cost: 1 }],
      queueCost: 1,
    });
    renderControls();
    expect(screen.getByRole("button", { name: "Paint 1 px" })).toBeEnabled();
  });
});

describe("tool buttons", () => {
  it("brush toggle reflects and toggles paint mode", () => {
    signIn();
    renderControls();
    const brush = screen.getByRole("button", { name: "Toggle paint mode" });
    expect(brush).toHaveAttribute("aria-pressed", "false");
    expect(brush).toHaveAttribute("title", "Inspect Mode (B)");
    fireEvent.click(brush);
    expect(useMapUi.getState().paintMode).toBe(true);
    expect(brush).toHaveAttribute("aria-pressed", "true");
    expect(brush).toHaveAttribute("title", "Painting Mode (B)");
  });

  describe("Easy paint (wand)", () => {
    const IMAGE = "data:image/png;base64,iVBORw0KGgo=";
    const addTemplate = (fields: { visible?: boolean; easyPaint?: boolean } = {}) =>
      useTemplates.getState().add({ name: "Castle", image: IMAGE, naturalW: 4, naturalH: 4, ...fields });
    const wand = () => screen.getByRole("button", { name: "Easy paint (T)" });

    it("without a template it stays off and says to add one first", () => {
      signIn();
      renderControls();
      expect(wand()).toHaveAttribute("aria-pressed", "false");
      expect(wand()).toHaveAttribute("title", "Easy paint (T)");
      fireEvent.click(wand());
      expect(toastMock.info).toHaveBeenCalledTimes(1);
      expect(toastMock.info).toHaveBeenCalledWith("Add a template first.", { id: "easy-paint" });
      expect(wand()).toHaveAttribute("aria-pressed", "false");
    });

    it("a hidden template does not count: there is nothing to turn it on for", () => {
      signIn();
      const hidden = addTemplate({ visible: false });
      renderControls();
      fireEvent.click(wand());
      expect(toastMock.info).toHaveBeenCalledWith("Add a template first.", { id: "easy-paint" });
      expect(useTemplates.getState().templates.find((t) => t.id === hidden.id)!.easyPaint).toBe(false);
      expect(wand()).toHaveAttribute("aria-pressed", "false");
    });

    it("turns Easy paint on for every shown template, then off, without a toast either way", () => {
      signIn();
      addTemplate();
      addTemplate();
      const hidden = addTemplate({ visible: false });
      renderControls();
      fireEvent.click(wand());
      const after = useTemplates.getState().templates;
      expect(after.filter((t) => t.visible).map((t) => t.easyPaint)).toEqual([true, true]);
      expect(after.find((t) => t.id === hidden.id)!.easyPaint).toBe(false);
      expect(wand()).toHaveAttribute("aria-pressed", "true");
      expect(wand()).toHaveAttribute("title", "Easy paint on");
      // The button shows the state: no toast, and an earlier "Add a template first." goes away.
      expect(toastMock.info).not.toHaveBeenCalled();
      expect(toastMock.dismiss).toHaveBeenCalledWith("easy-paint");

      toastMock.dismiss.mockClear();
      fireEvent.click(wand());
      expect(useTemplates.getState().templates.every((t) => !t.easyPaint)).toBe(true);
      expect(wand()).toHaveAttribute("aria-pressed", "false");
      expect(wand()).toHaveAttribute("title", "Easy paint (T)");
      expect(toastMock.info).not.toHaveBeenCalled();
      expect(toastMock.dismiss).toHaveBeenCalledWith("easy-paint");
    });

    it("shows as on when a template's own switch (Templates panel) turned it on", () => {
      signIn();
      const template = addTemplate();
      renderControls();
      expect(wand()).toHaveAttribute("aria-pressed", "false");
      act(() => useTemplates.getState().update(template.id, { easyPaint: true }));
      expect(wand()).toHaveAttribute("aria-pressed", "true");
      // Hiding the only template with Easy paint leaves nothing to select from.
      act(() => useTemplates.getState().update(template.id, { visible: false }));
      expect(wand()).toHaveAttribute("aria-pressed", "false");
    });

    describe("on a phone", () => {
      const palette = () => screen.getByRole("button", { name: "Colour palette" });
      const easySwitch = () => screen.getByRole("switch", { name: "Easy paint" });

      it("the row has no wand button: the palette sheet has a switch", () => {
        isMobile.mockReturnValue(true);
        signIn();
        addTemplate();
        renderControls();
        expect(screen.queryByRole("button", { name: "Easy paint (T)" })).toBeNull();
        expect(screen.queryByRole("switch", { name: "Easy paint" })).toBeNull();
        fireEvent.click(palette());
        expect(easySwitch()).toHaveAttribute("aria-checked", "false");

        fireEvent.click(easySwitch());
        expect(useTemplates.getState().templates.every((t) => t.easyPaint)).toBe(true);
        expect(easySwitch()).toHaveAttribute("aria-checked", "true");
        // The sheet stays open: only a colour pick closes it.
        expect(useMapUi.getState().paletteOpen).toBe(true);
        expect(toastMock.info).not.toHaveBeenCalled();

        fireEvent.click(screen.getByText("Easy paint"));
        expect(useTemplates.getState().templates.every((t) => !t.easyPaint)).toBe(true);
        expect(easySwitch()).toHaveAttribute("aria-checked", "false");
      });

      it("without a shown template the switch stays off and says to add one first", () => {
        isMobile.mockReturnValue(true);
        signIn();
        addTemplate({ visible: false });
        renderControls();
        fireEvent.click(palette());
        fireEvent.click(easySwitch());
        expect(toastMock.info).toHaveBeenCalledWith("Add a template first.", { id: "easy-paint" });
        expect(easySwitch()).toHaveAttribute("aria-checked", "false");
      });

      it("the palette button carries a mark while Easy paint is on", () => {
        isMobile.mockReturnValue(true);
        signIn();
        const template = addTemplate();
        renderControls();
        expect(screen.queryByTestId("easy-mark")).toBeNull();
        expect(palette()).not.toHaveAttribute("aria-description");
        act(() => useTemplates.getState().update(template.id, { easyPaint: true }));
        expect(within(palette()).getByTestId("easy-mark")).toBeInTheDocument();
        expect(palette()).toHaveAttribute("aria-description", "Easy paint on");
      });

      it("the T key still turns it on and off with the sheet closed", () => {
        isMobile.mockReturnValue(true);
        signIn();
        addTemplate();
        renderControls();
        fireEvent.keyDown(window, { key: "t" });
        expect(useTemplates.getState().templates[0].easyPaint).toBe(true);
        expect(screen.getByTestId("easy-mark")).toBeInTheDocument();
        fireEvent.keyDown(window, { key: "t" });
        expect(useTemplates.getState().templates[0].easyPaint).toBe(false);
      });
    });

    it("desktop keeps the wand button and has no mark on the palette button", () => {
      signIn();
      addTemplate({ easyPaint: true });
      renderControls();
      expect(wand()).toHaveAttribute("aria-pressed", "true");
      expect(screen.queryByTestId("easy-mark")).toBeNull();
      expect(screen.queryByRole("switch", { name: "Easy paint" })).toBeNull();
    });
  });

  it("eraser toggle turns the eraser on with paint mode", () => {
    signIn();
    renderControls();
    const eraser = screen.getByRole("button", { name: "Eraser (E)" });
    expect(eraser).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(eraser);
    expect(usePaintQueue.getState()).toMatchObject({ eraser: true, selectedColor: 0 });
    expect(useMapUi.getState().paintMode).toBe(true);
    expect(eraser).toHaveAttribute("aria-pressed", "true");
    expect(eraser).toHaveAttribute("title", "Eraser on");
  });

  it("line and shapes are locked below level 100: the one button is dimmed and says so; L says the line level", () => {
    signIn({ pixelsPainted: 0 });
    renderControls();
    const shapes = screen.getByRole("button", { name: "Shapes unlock at level 100" });
    expect(shapes).toHaveAttribute("aria-disabled", "true");
    expect(shapes).toHaveClass("opacity-50");
    fireEvent.click(shapes);
    expect(toastMock.info).toHaveBeenCalledWith("Shapes unlock at level 100", { id: "shape-locked" });
    expect(screen.queryByRole("button", { name: "Line" })).toBeNull();
    fireEvent.keyDown(window, { key: "l" });
    expect(toastMock.info).toHaveBeenCalledWith("Line tool unlocks at level 100");
    expect(usePaintQueue.getState().lineTool).toBe(false);
    expect(useMapUi.getState().paintMode).toBe(false);
  });

  it("line tool unlocks at level 100 (pixels-derived): picked from the Shapes button, which then shows it on", () => {
    signIn({ pixelsPainted: 1_000_000 });
    renderControls();
    const shapes = screen.getByRole("button", { name: "Shapes" });
    expect(shapes).toHaveAttribute("aria-disabled", "false");
    expect(shapes).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(shapes);
    fireEvent.click(screen.getByRole("button", { name: "Line" }));
    expect(usePaintQueue.getState().lineTool).toBe(true);
    expect(useMapUi.getState().paintMode).toBe(true);
    expect(shapes).toHaveAttribute("aria-pressed", "true");
    expect(shapes).toHaveAttribute("title", "Line tool on");
    fireEvent.keyDown(window, { key: "l" });
    expect(usePaintQueue.getState().lineTool).toBe(false);
    expect(shapes).toHaveAttribute("aria-pressed", "false");
  });

  it("one Shapes button on desktop and on a phone, no separate line, rectangle or circle button", () => {
    signIn({ pixelsPainted: 1_000_000 });
    const { unmount } = renderControls();
    const names = () => within(screen.getByRole("group", { name: "Paint controls" })).getAllByRole("button").map((b) => b.getAttribute("aria-label"));
    expect(names().filter((name) => name === "Shapes")).toHaveLength(1);
    expect(names().some((name) => /Line|Rectangle|Circle|Filled/.test(name ?? ""))).toBe(false);
    unmount();
    isMobile.mockReturnValue(true);
    renderControls();
    expect(names().filter((name) => name === "Shapes")).toHaveLength(1);
  });

  it("paint bucket is locked below level 500: dimmed, aria-disabled, toast on click", () => {
    signIn({ pixelsPainted: 200_000 });
    renderControls();
    const bucket = screen.getByRole("button", { name: "Paint bucket unlocks at level 500" });
    expect(bucket).toHaveAttribute("aria-disabled", "true");
    expect(bucket).toHaveClass("opacity-50");
    fireEvent.click(bucket);
    expect(toastMock.info).toHaveBeenCalledWith("Paint bucket unlocks at level 500");
    expect(usePaintQueue.getState().bucketTool).toBe(false);
  });

  it("paint bucket unlocks at level 500 and toggles the bucket", () => {
    signIn({ pixelsPainted: 1_000_000 });
    renderControls();
    const bucket = screen.getByRole("button", { name: "Paint bucket (G)" });
    expect(bucket).toHaveAttribute("aria-disabled", "false");
    fireEvent.click(bucket);
    expect(usePaintQueue.getState().bucketTool).toBe(true);
    expect(bucket).toHaveAttribute("aria-pressed", "true");
  });

  it("discard is disabled with an empty queue and clears the queue otherwise", () => {
    signIn({ charges: { count: 10, max: 10, cooldownMs: 30_000, boost: null } });
    const { unmount } = renderControls();
    expect(screen.getByRole("button", { name: "Discard queued pixels (Del)" })).toBeDisabled();
    unmount();
    queuePixels(2);
    renderControls();
    const discard = screen.getByRole("button", { name: "Discard queued pixels (Del)" });
    expect(discard).toBeEnabled();
    expect(discard).toHaveTextContent("Cancel");
    fireEvent.click(discard);
    expect(usePaintQueue.getState().queue).toEqual([]);
  });

  it("submit keeps room for the widest count, so the row and the palette above hold their width", () => {
    signIn({ charges: { count: 1500, max: 1500, cooldownMs: 30_000, boost: null } });
    queuePixels(2);
    renderControls();
    tick();
    const submit = screen.getByRole("button", { name: "Paint 2 px" });
    const sizer = within(submit).getByText("Paint 8888 px");
    expect(sizer).toHaveClass("invisible");
    expect(sizer).toHaveAttribute("aria-hidden", "true");
  });

  it("discard and submit are disabled while committing, and submit reads 'Painting…'", () => {
    signIn({ charges: { count: 10, max: 10, cooldownMs: 30_000, boost: null } });
    queuePixels(2);
    usePaintQueue.setState({ committing: true });
    renderControls();
    expect(screen.getByRole("button", { name: "Discard queued pixels (Del)" })).toBeDisabled();
    const submit = screen.getByRole("button", { name: "Paint 2 px" });
    expect(submit).toBeDisabled();
    expect(submit).toHaveTextContent("Painting…");
  });

  it("undo is disabled with nothing to take back, then takes back one step per click", () => {
    signIn({ charges: { count: 10, max: 10, cooldownMs: 30_000, boost: null } });
    renderControls();
    const undo = screen.getByRole("button", { name: "Undo (Ctrl+Z)" });
    expect(undo).toBeDisabled();
    act(() => {
      queuePixels(2);
      queuePixels(1, 19);
    });
    expect(undo).toBeEnabled();
    fireEvent.click(undo);
    expect(usePaintQueue.getState().queue.map((q) => q.colorIndex)).toEqual([7, 7]);
    fireEvent.click(undo);
    expect(usePaintQueue.getState().queue).toEqual([]);
    expect(undo).toBeDisabled();
  });

  it("undo brings back a queue that Cancel cleared", () => {
    signIn({ charges: { count: 10, max: 10, cooldownMs: 30_000, boost: null } });
    queuePixels(3);
    renderControls();
    fireEvent.click(screen.getByRole("button", { name: "Discard queued pixels (Del)" }));
    fireEvent.click(screen.getByRole("button", { name: "Undo (Ctrl+Z)" }));
    expect(usePaintQueue.getState().queue).toHaveLength(3);
  });

  it("undo is disabled while committing", () => {
    signIn({ charges: { count: 10, max: 10, cooldownMs: 30_000, boost: null } });
    queuePixels(2);
    usePaintQueue.setState({ committing: true });
    renderControls();
    expect(screen.getByRole("button", { name: "Undo (Ctrl+Z)" })).toBeDisabled();
  });

  it("desktop: undo is in the action row; phone: beside the counters", () => {
    signIn();
    const { unmount } = renderControls();
    const row = screen.getByRole("group", { name: "Paint controls" });
    expect(within(row).getByRole("button", { name: "Undo (Ctrl+Z)" })).toBeInTheDocument();
    unmount();
    isMobile.mockReturnValue(true);
    renderControls();
    const phoneRow = screen.getByRole("group", { name: "Paint controls" });
    expect(within(phoneRow).queryByRole("button", { name: "Undo (Ctrl+Z)" })).toBeNull();
    expect(screen.getAllByRole("button", { name: "Undo (Ctrl+Z)" })).toHaveLength(1);
  });

  it("brush size sits in the action row on desktop and beside the counters on a phone", () => {
    signIn();
    const { unmount } = renderControls();
    const row = screen.getByRole("group", { name: "Paint controls" });
    expect(within(row).getByRole("button", { name: "Brush size: 1×1 ([ and ])" })).toBeInTheDocument();
    unmount();
    isMobile.mockReturnValue(true);
    renderControls();
    const phoneRow = screen.getByRole("group", { name: "Paint controls" });
    expect(within(phoneRow).queryByRole("button", { name: "Brush size: 1×1 ([ and ])" })).toBeNull();
    expect(screen.getAllByRole("button", { name: "Brush size: 1×1 ([ and ])" })).toHaveLength(1);
  });

  it("the brush size button stays usable while the line tool is on", () => {
    signIn({ pixelsPainted: 200_000 });
    renderControls();
    fireEvent.keyDown(window, { key: "l" });
    expect(usePaintQueue.getState().lineTool).toBe(true);
    const button = screen.getByRole("button", { name: /^Brush size/ });
    expect(button).not.toHaveAttribute("aria-disabled");
  });

  it("a phone shows the same four values on two lines", () => {
    isMobile.mockReturnValue(true);
    signIn({ droplets: 321 });
    renderControls();
    tick();
    const time = screen.getByText("Full in 4 min");
    const droplets = screen.getByTitle("321 droplets");
    // Line 2 holds the droplets and the time; line 1 the charges and the queue.
    expect(droplets.parentElement).toBe(time.parentElement);
    const charges = screen.getByTitle("Paint charges: 2 of 10");
    expect(charges.parentElement).toBe(screen.getByTitle("0 queued").parentElement);
    expect(charges.parentElement).not.toBe(time.parentElement);
  });

  it("submit is disabled with an empty queue", () => {
    signIn();
    renderControls();
    expect(screen.getByRole("button", { name: "Paint 0 px" })).toBeDisabled();
  });
});

describe("palette button", () => {
  it("previews the selected colour and names it for screen readers", () => {
    signIn();
    usePaintQueue.setState({ selectedColor: 19 });
    renderControls();
    const button = screen.getByRole("button", { name: "Colour palette" });
    expect(button.querySelector("span[aria-hidden]")).toHaveStyle({ backgroundColor: "#4093E4" });
    expect(within(button).getByText("Blue")).toHaveClass("sr-only");
  });

  it("shows a checkerboard while the eraser is on", () => {
    signIn();
    usePaintQueue.getState().toggleEraser();
    renderControls();
    const swatch = screen.getByRole("button", { name: "Colour palette" }).querySelector("span[aria-hidden]");
    expect(swatch?.getAttribute("style")).toContain("repeating-conic-gradient");
  });

  it("desktop: the popover is store-controlled and clicking the button opens it", () => {
    signIn();
    renderControls();
    expect(screen.queryByText("Free colours")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Colour palette" }));
    expect(useMapUi.getState().paletteOpen).toBe(true);
    expect(screen.getByText("Free colours")).toBeInTheDocument();
    expect(screen.getByText("Premium colours")).toBeInTheDocument();
  });

  it("desktop: renders the panel when the store already says open", () => {
    signIn();
    useMapUi.setState({ paletteOpen: true });
    renderControls();
    expect(screen.getByText("Free colours")).toBeInTheDocument();
    // Non-modal popover: map shortcuts keep working inside it (B-60).
    expect(screen.getByRole("dialog")).toHaveAttribute("data-map-panel");
  });

  it("desktop: the palette opens with paint mode, survives map clicks and closes with it", () => {
    signIn();
    renderControls();
    expect(useMapUi.getState().paletteOpen).toBe(false);
    act(() => useMapUi.setState({ paintMode: true }));
    expect(useMapUi.getState().paletteOpen).toBe(true);
    fireEvent.pointerDown(document.body);
    expect(useMapUi.getState().paletteOpen).toBe(true);
    act(() => useMapUi.setState({ paintMode: false }));
    expect(useMapUi.getState().paletteOpen).toBe(false);
  });

  it("mobile: paint mode does not open the palette sheet", () => {
    isMobile.mockReturnValue(true);
    signIn();
    renderControls();
    act(() => useMapUi.setState({ paintMode: true }));
    expect(useMapUi.getState().paletteOpen).toBe(false);
  });

  it("mobile: icon-only actions and a bottom sheet that closes after a pick", () => {
    isMobile.mockReturnValue(true);
    signIn({ charges: { count: 10, max: 10, cooldownMs: 30_000, boost: null } });
    queuePixels(1);
    renderControls();
    expect(screen.getByRole("button", { name: "Discard queued pixels (Del)" })).not.toHaveTextContent("Cancel");
    expect(screen.getByRole("button", { name: "Paint 1 px" })).not.toHaveTextContent("Paint 1 px");

    fireEvent.click(screen.getByRole("button", { name: "Colour palette" }));
    expect(useMapUi.getState().paletteOpen).toBe(true);
    expect(screen.getByRole("heading", { name: "Colour palette" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Blue" }));
    expect(usePaintQueue.getState().selectedColor).toBe(19);
    expect(useMapUi.getState().paletteOpen).toBe(false);
  });
});

describe("submit", () => {
  it("calls commit and toasts the painted count", async () => {
    signIn({ charges: { count: 10, max: 10, cooldownMs: 30_000, boost: null } });
    queuePixels(3);
    const commit = stubCommit(async () => ({ painted: 3 }));
    renderControls();
    tick();
    fireEvent.click(screen.getByRole("button", { name: "Paint 3 px" }));
    await flushPromises();
    expect(commit).toHaveBeenCalledTimes(1);
    expect(toastMock.success).toHaveBeenCalledWith("Painted 3 px!");
  });

  it("stays silent when nothing was painted", async () => {
    signIn({ charges: { count: 10, max: 10, cooldownMs: 30_000, boost: null } });
    queuePixels(1);
    stubCommit(async () => ({ painted: 0 }));
    renderControls();
    fireEvent.click(screen.getByRole("button", { name: "Paint 1 px" }));
    await flushPromises();
    expect(toastMock.success).not.toHaveBeenCalled();
    expect(toastMock.error).not.toHaveBeenCalled();
  });

  it.each([
    [401, "Your session expired. Sign in again, then retry. Queued pixels are kept."],
    [403, "Not enough charges, or a premium colour isn't unlocked. The queue was kept."],
    [429, "Rate limited by the server. Wait a moment and retry. The queue was kept."],
    [500, "The server rejected the paint. Retry. Queued pixels are kept."],
    [0, "The server rejected the paint. Retry. Queued pixels are kept."],
  ])("maps ApiError %i to an actionable toast with a retry", async (status, description) => {
    signIn({ charges: { count: 10, max: 10, cooldownMs: 30_000, boost: null } });
    queuePixels(1);
    const commit = stubCommit(async () => {
      throw new ApiError(status, "nope");
    });
    renderControls();
    fireEvent.click(screen.getByRole("button", { name: "Paint 1 px" }));
    await flushPromises();
    expect(toastMock.error).toHaveBeenCalledTimes(1);
    const [title, options] = toastMock.error.mock.calls[0] as [string, { description: string; action: { label: string; onClick: () => void } }];
    expect(title).toBe("Paint failed. Your queue is safe");
    expect(options.description).toBe(description);
    expect(options.action.label).toBe("Retry");
    options.action.onClick();
    expect(commit).toHaveBeenCalledTimes(2);
  });

  it("maps a non-ApiError failure to the generic toast without a retry action", async () => {
    signIn({ charges: { count: 10, max: 10, cooldownMs: 30_000, boost: null } });
    queuePixels(1);
    stubCommit(async () => {
      throw new Error("boom");
    });
    renderControls();
    fireEvent.click(screen.getByRole("button", { name: "Paint 1 px" }));
    await flushPromises();
    expect(toastMock.error).toHaveBeenCalledWith("Paint failed. Your queue is safe", {
      description: "The server rejected the paint. Retry. Queued pixels are kept.",
    });
  });

  describe("anti-bot human check (428)", () => {
    let solve: ((token: string) => void) | null;
    beforeEach(() => {
      resetAntibotForTests();
      solve = null;
      window.turnstile = {
        render: vi.fn((_el: HTMLElement, options: { callback: (token: string) => void }) => {
          solve = options.callback;
          return "w1";
        }),
        reset: vi.fn(),
        remove: vi.fn(),
      } as unknown as TurnstileApi;
    });
    afterEach(() => {
      delete window.turnstile;
    });

    it("opens the check with the server's site key, then resends the queue once it passes", async () => {
      signIn({ charges: { count: 10, max: 10, cooldownMs: 30_000, boost: null } });
      queuePixels(1);
      const commit = stubCommit(async () => {
        throw new ApiError(428, "check", { error: "check", code: "challenge", siteKey: "site-1" });
      });
      vi.mocked(api.verifyHuman).mockResolvedValue({ ok: true, verifiedUntil: Date.now() + 1_800_000 });
      renderControls();
      fireEvent.click(screen.getByRole("button", { name: "Paint 1 px" }));
      await flushPromises();
      expect(toastMock.error).not.toHaveBeenCalled();
      const dialog = screen.getByRole("dialog", { name: "Quick human check" });
      expect(dialog).toHaveTextContent("Your queued pixels stay.");
      expect(window.turnstile!.render).toHaveBeenCalledWith(
        expect.any(HTMLElement),
        expect.objectContaining({ sitekey: "site-1", action: "paint" }),
      );
      commit.mockImplementation(async () => ({ painted: 1 }));
      act(() => solve!("human-token"));
      await flushPromises();
      expect(api.verifyHuman).toHaveBeenCalledWith("human-token");
      expect(commit).toHaveBeenCalledTimes(2);
      // One toast only: the paint's own confirmation (a second one covered the toolbar).
      expect(toastMock.success).toHaveBeenCalledTimes(1);
      expect(toastMock.success).toHaveBeenCalledWith("Painted 1 px!");
      expect(screen.queryByRole("dialog", { name: "Quick human check" })).not.toBeInTheDocument();
    });

    it("keeps the dialog and runs the check again when the server refuses the token", async () => {
      signIn({ charges: { count: 10, max: 10, cooldownMs: 30_000, boost: null } });
      queuePixels(1);
      const commit = stubCommit(async () => {
        throw new ApiError(428, "check", { error: "check", code: "challenge", siteKey: "site-1" });
      });
      vi.mocked(api.verifyHuman).mockRejectedValue(new ApiError(400, "The human check failed. Please try again.", { error: "x", code: "turnstile" }));
      renderControls();
      fireEvent.click(screen.getByRole("button", { name: "Paint 1 px" }));
      await flushPromises();
      act(() => solve!("bad-token"));
      await flushPromises();
      expect(toastMock.error).toHaveBeenCalledWith("The human check failed. Please try again.");
      expect(window.turnstile!.reset).toHaveBeenCalledWith("w1");
      expect(commit).toHaveBeenCalledTimes(1);
      const dialog = screen.getByRole("dialog", { name: "Quick human check" });
      // Cancel closes the check; the queue stays for a later try.
      fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
      expect(screen.queryByRole("dialog", { name: "Quick human check" })).not.toBeInTheDocument();
      expect(usePaintQueue.getState().queue).toHaveLength(1);
    });
  });

  it("opens the suspension dialog on 451 with the mapped reason and an appeal link", async () => {
    signIn({ charges: { count: 10, max: 10, cooldownMs: 30_000, boost: null } });
    queuePixels(1);
    stubCommit(async () => {
      throw new ApiError(451, "suspended", { err: "griefing", suspension: "timeout" });
    });
    renderControls();
    fireEvent.click(screen.getByRole("button", { name: "Paint 1 px" }));
    await flushPromises();
    expect(toastMock.error).not.toHaveBeenCalled();
    const dialog = screen.getByRole("alertdialog", { name: "Account suspended" });
    expect(dialog).toHaveTextContent("Your account is suspended (Griefing) and cannot paint right now.");
    expect(within(dialog).getByRole("link", { name: "Go to appeals" })).toHaveAttribute("href", "/appeal");
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("shows an unmapped 451 reason verbatim", async () => {
    signIn({ charges: { count: 10, max: 10, cooldownMs: 30_000, boost: null } });
    queuePixels(1);
    stubCommit(async () => {
      throw new ApiError(451, "suspended", { err: "weird-reason" });
    });
    renderControls();
    fireEvent.click(screen.getByRole("button", { name: "Paint 1 px" }));
    await flushPromises();
    expect(screen.getByRole("alertdialog")).toHaveTextContent("(weird-reason)");
  });

  it("falls back to 'Other' when the 451 carries no body", async () => {
    signIn({ charges: { count: 10, max: 10, cooldownMs: 30_000, boost: null } });
    queuePixels(1);
    stubCommit(async () => {
      throw new ApiError(451, "suspended", null);
    });
    renderControls();
    fireEvent.click(screen.getByRole("button", { name: "Paint 1 px" }));
    await flushPromises();
    expect(screen.getByRole("alertdialog")).toHaveTextContent("(Other)");
  });
});

describe("beforeunload guard", () => {
  it("blocks navigation while pixels are queued and releases when the queue empties", () => {
    signIn({ charges: { count: 10, max: 10, cooldownMs: 30_000, boost: null } });
    queuePixels(1);
    renderControls();
    const blocked = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(blocked);
    expect(blocked.defaultPrevented).toBe(true);

    act(() => {
      usePaintQueue.getState().clear();
    });
    const free = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(free);
    expect(free.defaultPrevented).toBe(false);
  });

  it("P-52n: registers the guard once per non-empty queue, not on every stroke segment", () => {
    signIn({ charges: { count: 10, max: 10, cooldownMs: 30_000, boost: null } });
    renderControls();
    const add = vi.spyOn(window, "addEventListener");
    const remove = vi.spyOn(window, "removeEventListener");
    const guards = (spy: typeof add) => spy.mock.calls.filter(([type]) => type === "beforeunload").length;
    for (let i = 0; i < 5; i++) {
      act(() => {
        usePaintQueue.getState().enqueue({ globalX: 10 + i, globalY: 10, colorIndex: 7 });
      });
    }
    expect(guards(add)).toBe(1);
    expect(guards(remove)).toBe(0);
    act(() => {
      usePaintQueue.getState().clear();
    });
    expect(guards(remove)).toBe(1);
    add.mockRestore();
    remove.mockRestore();
  });
});
