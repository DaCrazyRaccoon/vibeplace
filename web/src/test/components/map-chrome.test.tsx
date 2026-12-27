import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import MapChrome from "@/components/map/MapChrome";
import { useMapUi } from "@/components/map/map-ui-store";
import { useAuthStore } from "@/stores/auth";
import { useTemplates, type Placement } from "@/templates/store";
import { useHeatmap } from "@/map/heatmap";
import { resetApiMock } from "./helpers/api-mock";
import { installPointerPolyfills } from "./helpers/dom";
import { makeSelection, makeUser } from "./helpers/fixtures";
import { createFakeMap, resetMapContext, type FakeMap } from "./helpers/map-mock";
import { mobileState, resetToastMock, toastMock } from "./helpers/ui-mocks";
import { resetStores, signIn } from "./helpers/stores";
import type { PixelSelection } from "@/map/PixelSelectionLayer";

vi.mock("@/api", async () => (await import("./helpers/api-mock")).apiModule());
vi.mock("sonner", async () => (await import("./helpers/ui-mocks")).sonnerModule());
vi.mock("@/hooks/use-mobile", async () => (await import("./helpers/ui-mocks")).useMobileModule());

/* Every child is stubbed: this file covers only what MapChrome itself owns
   (layout slots, selection wiring, zoom tracking, Escape precedence, the
   bottom row while a template is placed and the suspension gate). The
   template components have their own tests in src/test/templates. */
type SelectionLayerProps = { enabled?: boolean; onSelect?: (selection: PixelSelection | null) => void };
const probes = vi.hoisted(() => ({
  selectionLayerProps: [] as Array<{ enabled?: boolean; onSelect?: (selection: unknown) => void }>,
  paintClick: vi.fn(),
  navClick: vi.fn(),
}));

vi.mock("@/map", async () => {
  const { mapModule } = await import("./helpers/map-mock");
  const Nothing = () => null;
  return {
    ...mapModule(),
    MapView: Nothing,
    PaintLayer: Nothing,
    RegionLinesLayer: Nothing,
    PaintAreaLayer: Nothing,
    EventOutlineLayer: Nothing,
    BlindOverlayLayer: Nothing,
    RegionModeToggle: () => <span data-testid="region-mode-toggle" />,
    PixelDimToggle: () => <span data-testid="pixel-dim-toggle" />,
    TileGridToggle: () => <span data-testid="tile-grid-toggle" />,
    TileGridLayer: () => null,
    PixelSelectionLayer: (props: { enabled?: boolean; onSelect?: (selection: unknown) => void }) => {
      probes.selectionLayerProps.push(props);
      return null;
    },
  };
});
vi.mock("@/map/MapModeToggle", () => ({ MapModeToggle: () => <span data-testid="map-mode-toggle" /> }));
vi.mock("@/components/paint/PaintControls", () => ({
  PaintControls: () => (
    <button type="button" onClick={probes.paintClick}>
      paint control
    </button>
  ),
}));
vi.mock("@/components/paint/PaintInputLayer", () => ({ PaintInputLayer: () => null }));
vi.mock("@/components/paint/BrushOutline", () => ({ BrushOutline: () => null }));
vi.mock("@/components/paint/ColorPickerLayer", () => ({ ColorPickerLayer: () => null }));
vi.mock("@/components/Layout", () => ({ BrandMark: () => <span data-testid="brand" /> }));
vi.mock("@/components/map/SearchBar", () => ({ SearchBar: () => <div data-testid="search-bar" /> }));
vi.mock("@/components/map/EventChip", () => ({ EventChips: () => null }));
vi.mock("@/components/map/RegionReadout", () => ({ RegionReadout: () => <div data-testid="region-readout" /> }));
vi.mock("@/components/map/AccountMenu", () => ({ AccountMenu: () => <div data-testid="account-menu" /> }));
vi.mock("@/components/map/NavControls", () => ({
  NavControls: () => (
    <button type="button" onClick={probes.navClick}>
      nav control
    </button>
  ),
}));
vi.mock("@/components/map/PixelInfoPanel", () => ({ PixelInfoPanel: () => null }));
vi.mock("@/components/map/ReportDialog", () => ({ ReportDialog: () => null }));
vi.mock("@/components/map/FavoritesPanel", () => ({ FavoritesPanel: () => null }));
vi.mock("@/components/map/FavoritesMarkers", () => ({ FavoritesMarkers: () => null }));
vi.mock("@/components/map/NotificationsPanel", () => ({ NotificationsPanel: () => null }));
vi.mock("@/components/map/LeaderboardDialog", () => ({ LeaderboardDialog: () => null }));
vi.mock("@/components/map/AboutDialog", () => ({ AboutDialog: () => null }));
vi.mock("@/components/map/AllianceDialog", () => ({ AllianceDialog: () => null }));
vi.mock("@/components/map/MeasureTool", () => ({ MeasureTool: () => null }));
vi.mock("@/components/map/HeatmapPanel", () => ({ HeatmapPanel: () => null }));
vi.mock("@/map/HeatmapLayer", () => ({ HeatmapLayer: () => null }));
vi.mock("@/components/map/KeyboardPan", () => ({ KeyboardPan: () => null }));
vi.mock("@/templates/TemplateLayer", () => ({ TemplateLayer: () => null }));
vi.mock("@/templates/TemplatePlacement", () => ({ TemplatePlacement: () => <div data-testid="template-placement" /> }));
vi.mock("@/templates/TemplatesPanel", () => ({ TemplatesPanel: () => <div data-testid="templates-panel" /> }));
vi.mock("@/templates/TemplateDialogs", () => ({
  TemplateImportDialog: () => <div data-testid="template-import" />,
  TemplateShareDialog: () => <div data-testid="template-share" />,
}));

installPointerPolyfills();

const SUSPENDED_BODY =
  "You can't use this while your account is suspended. If you believe this is a mistake, you can appeal directly on the website.";

function renderChrome() {
  return render(
    <MemoryRouter initialEntries={["/"]}>
      <MapChrome />
    </MemoryRouter>,
  );
}

const latestSelectionLayer = () => probes.selectionLayerProps.at(-1)! as SelectionLayerProps;

/** Escape on the body (or `target`); reports whether a later window listener still ran. */
function pressEscape(target: Element = document.body) {
  const others = vi.fn();
  window.addEventListener("keydown", others);
  act(() => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  });
  window.removeEventListener("keydown", others);
  return { reachedOthers: others.mock.calls.length > 0 };
}

let map: FakeMap;

beforeEach(() => {
  resetStores();
  resetApiMock();
  resetToastMock();
  mobileState.value = false;
  probes.selectionLayerProps.length = 0;
  probes.paintClick.mockReset();
  probes.navClick.mockReset();
  map = createFakeMap({ zoom: 7.5 });
  resetMapContext(map);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("MapChrome layout slots", () => {
  it("shows the sign-in link and every top-row control while signed out", () => {
    renderChrome();
    expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/login");
    expect(screen.queryByTestId("account-menu")).toBeNull();
    for (const id of ["brand", "search-bar", "region-readout"]) {
      expect(screen.getByTestId(id)).toBeInTheDocument();
    }
    // The map toggles wait behind one button in the search row.
    expect(screen.queryByTestId("map-mode-toggle")).toBeNull();
    const mapView = screen.getByRole("button", { name: "Map view" });
    expect(screen.getByTestId("search-bar").parentElement!.contains(mapView)).toBe(true);
    fireEvent.click(mapView);
    for (const id of ["map-mode-toggle", "region-mode-toggle", "pixel-dim-toggle", "tile-grid-toggle"]) {
      expect(screen.getAllByTestId(id)).toHaveLength(1);
    }
    expect(screen.getByRole("button", { name: "paint control" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "nav control" })).toBeInTheDocument();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("on phones one button under the account button opens the map toggles, once each", () => {
    mobileState.value = true;
    signIn(makeUser());
    renderChrome();
    const account = screen.getByTestId("account-menu");
    // Closed: the toggles cover nothing of the map.
    expect(screen.queryByTestId("map-mode-toggle")).toBeNull();
    const open = screen.getByRole("button", { name: "Map view" });
    // Same right-hand column as the account menu, not the search row.
    expect(account.parentElement!.parentElement!.contains(open)).toBe(true);
    fireEvent.click(open);
    for (const id of ["map-mode-toggle", "region-mode-toggle", "pixel-dim-toggle", "tile-grid-toggle"]) {
      expect(screen.getAllByTestId(id)).toHaveLength(1);
      expect(screen.getByTestId("search-bar").parentElement!.contains(screen.getByTestId(id))).toBe(false);
    }
    expect(screen.getByRole("button", { name: "Activity heatmap" })).toBeInTheDocument();
  });

  it("swaps the sign-in link for the account menu once signed in", () => {
    signIn(makeUser());
    renderChrome();
    expect(screen.getByTestId("account-menu")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Sign in" })).toBeNull();
  });
});

describe("MapChrome and /me refreshes (audit P-52b)", () => {
  it("does not re-render the whole chrome for a new profile object with the same standing", () => {
    signIn(makeUser());
    renderChrome();
    const renders = probes.selectionLayerProps.length;
    // What a /me poll or a paint commit does: a new object, other counters.
    act(() => useAuthStore.setState({ user: { ...useAuthStore.getState().user!, droplets: 999, pixelsPainted: 5 } }));
    expect(probes.selectionLayerProps.length).toBe(renders);
    // A standing change still reaches the chrome (the suspension gate).
    act(() => useAuthStore.setState({ user: { ...useAuthStore.getState().user!, banned: true } }));
    expect(probes.selectionLayerProps.length).toBeGreaterThan(renders);
  });

  it("re-renders on sign-in and sign-out (sign-in link versus account menu)", () => {
    renderChrome();
    const renders = probes.selectionLayerProps.length;
    act(() => useAuthStore.setState({ user: makeUser(), status: "authenticated" }));
    expect(probes.selectionLayerProps.length).toBeGreaterThan(renders);
    expect(screen.getByTestId("account-menu")).toBeInTheDocument();
  });
});

describe("MapChrome pixel-selection wiring", () => {
  it("enables the selection layer only in inspect mode", () => {
    renderChrome();
    expect(latestSelectionLayer().enabled).toBe(true);
    act(() => useMapUi.getState().setPaintMode(true));
    expect(latestSelectionLayer().enabled).toBe(false);
    act(() => useMapUi.getState().setPaintMode(false));
    expect(latestSelectionLayer().enabled).toBe(true);
    act(() => useMapUi.getState().setMeasureActive(true));
    expect(latestSelectionLayer().enabled).toBe(false);
    act(() => useMapUi.getState().setMeasureActive(false));
    act(() => useMapUi.getState().setColorPickerActive(true));
    expect(latestSelectionLayer().enabled).toBe(false);
    act(() => useMapUi.getState().setColorPickerActive(false));
    expect(latestSelectionLayer().enabled).toBe(true);
  });

  it("routes selections into the store (open) and null (clear)", () => {
    renderChrome();
    const selection = makeSelection(1, 2, 3, 4);
    act(() => latestSelectionLayer().onSelect!(selection));
    expect(useMapUi.getState().selection).toBe(selection);
    expect(useMapUi.getState().pixelInfoOpen).toBe(true);
    act(() => latestSelectionLayer().onSelect!(null));
    expect(useMapUi.getState().selection).toBeNull();
    expect(useMapUi.getState().pixelInfoOpen).toBe(false);
  });
});

describe("MapChrome zoom tracker", () => {
  it("stores the paint-zoom gate on mount, updates it only when the side changes, and unhooks on unmount (Batch 4, P19)", () => {
    const view = renderChrome();
    expect(useMapUi.getState().belowPaintZoom).toBe(true); // 7.5 < NATIVE_ZOOM
    const setSpy = vi.spyOn(useMapUi.getState(), "setBelowPaintZoom");
    map.getZoom.mockReturnValue(8.5);
    act(() => map.emit("zoom"));
    expect(useMapUi.getState().belowPaintZoom).toBe(true);
    expect(setSpy).not.toHaveBeenCalled();
    map.getZoom.mockReturnValue(11.25);
    act(() => map.emit("zoom"));
    expect(useMapUi.getState().belowPaintZoom).toBe(false);
    const handler = map.listeners("zoom")[0];
    expect(handler).toBeDefined();
    view.unmount();
    expect(map.off).toHaveBeenCalledWith("zoom", handler);
    expect(map.listeners("zoom")).toHaveLength(0);
  });

  it("leaves the stored gate alone without a map", () => {
    resetMapContext(null);
    useMapUi.setState({ belowPaintZoom: true });
    renderChrome();
    expect(useMapUi.getState().belowPaintZoom).toBe(true);
  });

});

const PLACING: Placement = { id: "t1", gx: 10, gy: 20, w: 4, h: 4, opacity: 0.7, aspectLock: true, isNew: false };

describe("MapChrome templates", () => {
  it("mounts the templates panel, the placement box and both template dialogs", () => {
    renderChrome();
    for (const id of ["templates-panel", "template-placement", "template-import", "template-share"]) {
      expect(screen.getByTestId(id)).toBeInTheDocument();
    }
  });

  it("hides the paint and nav clusters while a template is placed, and shows them again after", () => {
    renderChrome();
    const row = screen.getByRole("button", { name: "paint control" }).parentElement!.parentElement!;
    expect(row).toContainElement(screen.getByRole("button", { name: "nav control" }));
    expect(row).not.toHaveClass("hidden");
    expect(row).toHaveClass("flex");
    act(() => useTemplates.setState({ placing: PLACING }));
    expect(row).toHaveClass("hidden");
    expect(row).not.toHaveClass("flex");
    // Hidden, not unmounted: the paint tools keep their state.
    expect(row).toContainElement(screen.getByRole("button", { name: "paint control", hidden: true }));
    act(() => useTemplates.setState({ placing: null }));
    expect(row).not.toHaveClass("hidden");
  });

  it("Escape closes the desktop templates panel and stops other listeners", () => {
    renderChrome();
    act(() => useTemplates.getState().setPanelOpen(true));
    const { reachedOthers } = pressEscape();
    expect(useTemplates.getState().panelOpen).toBe(false);
    expect(reachedOthers).toBe(false);
  });

  it("Escape closes the templates panel last: after the measure tool and the pixel panel", () => {
    renderChrome();
    act(() => {
      useTemplates.getState().setPanelOpen(true);
      useMapUi.setState({ measureActive: true, pixelInfoOpen: true, selection: makeSelection() });
    });
    pressEscape();
    expect(useMapUi.getState().measureActive).toBe(false);
    expect(useMapUi.getState().pixelInfoOpen).toBe(true);
    expect(useTemplates.getState().panelOpen).toBe(true);
    pressEscape();
    expect(useMapUi.getState().pixelInfoOpen).toBe(false);
    expect(useTemplates.getState().panelOpen).toBe(true);
    pressEscape();
    expect(useTemplates.getState().panelOpen).toBe(false);
  });

  it("Escape switches the heatmap off after the templates panel and stops other listeners", () => {
    renderChrome();
    act(() => {
      useHeatmap.getState().setOn(true);
      useTemplates.getState().setPanelOpen(true);
    });
    pressEscape();
    expect(useTemplates.getState().panelOpen).toBe(false);
    expect(useHeatmap.getState().on).toBe(true);
    const { reachedOthers } = pressEscape();
    expect(useHeatmap.getState().on).toBe(false);
    expect(reachedOthers).toBe(false);
    // Nothing left to close: the key goes on to the paint tool.
    expect(pressEscape().reachedOthers).toBe(true);
  });

  it.each<[string, Partial<ReturnType<typeof useTemplates.getState>>]>([
    ["the import dialog is open", { importCode: "" }],
    ["the import dialog is open on a code", { importCode: "ABCDEFGHIJ" }],
    ["the share dialog is open", { sharingId: "t1" }],
    ["a template is being placed", { placing: PLACING }],
  ])("Escape defers while %s", (_label, patch) => {
    renderChrome();
    act(() => {
      useTemplates.setState({ ...patch, panelOpen: true });
      useMapUi.setState({ measureActive: true, pixelInfoOpen: true, selection: makeSelection() });
    });
    const { reachedOthers } = pressEscape();
    expect(useTemplates.getState().panelOpen).toBe(true);
    expect(useMapUi.getState().measureActive).toBe(true);
    expect(useMapUi.getState().pixelInfoOpen).toBe(true);
    expect(reachedOthers).toBe(true);
  });

  it("Escape defers to the bottom sheet on phones while the templates panel is open", () => {
    mobileState.value = true;
    renderChrome();
    act(() => {
      useTemplates.getState().setPanelOpen(true);
      useMapUi.getState().setMeasureActive(true);
    });
    const { reachedOthers } = pressEscape();
    expect(useTemplates.getState().panelOpen).toBe(true);
    expect(useMapUi.getState().measureActive).toBe(true);
    expect(reachedOthers).toBe(true);
  });

  it("Escape inside the desktop templates panel (a non-modal map panel) still closes it", () => {
    renderChrome();
    act(() => useTemplates.getState().setPanelOpen(true));
    // The real panel is mocked out here; this stands in for its markup.
    const panel = document.createElement("div");
    panel.setAttribute("role", "dialog");
    panel.setAttribute("data-map-panel", "");
    const button = document.createElement("button");
    panel.appendChild(button);
    document.body.appendChild(panel);
    const { reachedOthers } = pressEscape(button);
    panel.remove();
    expect(useTemplates.getState().panelOpen).toBe(false);
    expect(reachedOthers).toBe(false);
  });

  it("Escape in a text field of the templates panel leaves the panel open", () => {
    renderChrome();
    act(() => useTemplates.getState().setPanelOpen(true));
    const panel = document.createElement("div");
    panel.setAttribute("role", "dialog");
    panel.setAttribute("data-map-panel", "");
    const input = document.createElement("input");
    panel.appendChild(input);
    document.body.appendChild(panel);
    pressEscape(input);
    panel.remove();
    expect(useTemplates.getState().panelOpen).toBe(true);
  });
});

describe("MapChrome Escape precedence", () => {
  it("exits the measure tool first and stops other listeners", () => {
    renderChrome();
    act(() => useMapUi.setState({ measureActive: true, pixelInfoOpen: true, selection: makeSelection() }));
    const { reachedOthers } = pressEscape();
    expect(useMapUi.getState().measureActive).toBe(false);
    // Measure wins this press; the pixel panel is still open.
    expect(useMapUi.getState().pixelInfoOpen).toBe(true);
    expect(reachedOthers).toBe(false);
  });

  it("closes the pixel panel next (keeping the selection) and stops other listeners", () => {
    renderChrome();
    act(() => useMapUi.getState().selectPixel(makeSelection()));
    const { reachedOthers } = pressEscape();
    expect(useMapUi.getState().pixelInfoOpen).toBe(false);
    expect(useMapUi.getState().selection).not.toBeNull();
    expect(reachedOthers).toBe(false);
  });

  it("falls through to the paint layer when nothing chrome-owned is open", () => {
    renderChrome();
    const { reachedOthers } = pressEscape();
    expect(reachedOthers).toBe(true);
  });

  it.each<[string, Partial<ReturnType<typeof useMapUi.getState>>]>([
    ["favoritesOpen", { favoritesOpen: true }],
    ["notificationsOpen", { notificationsOpen: true }],
    ["leaderboardOpen", { leaderboardOpen: true }],
    ["allianceOpen", { allianceOpen: true }],
    ["aboutOpen", { aboutOpen: true }],
    ["paletteOpen", { paletteOpen: true }],
    ["reportTarget", { reportTarget: { selection: makeSelection(), painterId: 1 } }],
  ])("defers to the Radix layer while %s", (_label, patch) => {
    renderChrome();
    act(() => useMapUi.setState({ ...patch, measureActive: true, pixelInfoOpen: true, selection: makeSelection() }));
    const { reachedOthers } = pressEscape();
    expect(useMapUi.getState().measureActive).toBe(true);
    expect(useMapUi.getState().pixelInfoOpen).toBe(true);
    expect(reachedOthers).toBe(true);
  });

  it("defers to the bottom sheet on mobile while the pixel panel is open", () => {
    mobileState.value = true;
    renderChrome();
    act(() => useMapUi.setState({ measureActive: true, pixelInfoOpen: true, selection: makeSelection() }));
    const { reachedOthers } = pressEscape();
    expect(useMapUi.getState().measureActive).toBe(true);
    expect(useMapUi.getState().pixelInfoOpen).toBe(true);
    expect(reachedOthers).toBe(true);
  });

  it("still exits the measure tool on mobile when the pixel panel is closed", () => {
    mobileState.value = true;
    renderChrome();
    act(() => useMapUi.getState().setMeasureActive(true));
    const { reachedOthers } = pressEscape();
    expect(useMapUi.getState().measureActive).toBe(false);
    expect(reachedOthers).toBe(false);
  });

  it("B-60: Escape in the search box closes neither the measure tool nor the pixel panel", () => {
    renderChrome();
    act(() => useMapUi.setState({ measureActive: true, pixelInfoOpen: true, selection: makeSelection() }));
    const input = document.createElement("input");
    document.body.appendChild(input);
    const { reachedOthers } = pressEscape(input);
    input.remove();
    expect(useMapUi.getState().measureActive).toBe(true);
    expect(useMapUi.getState().pixelInfoOpen).toBe(true);
    expect(reachedOthers).toBe(true);
  });

  it("B-60: Escape inside a dialog (e.g. the staff delete confirm) leaves the measure tool open", () => {
    renderChrome();
    act(() => useMapUi.getState().setMeasureActive(true));
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "alertdialog");
    const button = document.createElement("button");
    dialog.appendChild(button);
    document.body.appendChild(dialog);
    pressEscape(button);
    dialog.remove();
    expect(useMapUi.getState().measureActive).toBe(true);
  });

  it("B-60: Escape inside the desktop pixel panel (a non-modal map panel) still closes it", () => {
    renderChrome();
    act(() => useMapUi.getState().selectPixel(makeSelection()));
    // The real panel is mocked out here; this stands in for its markup.
    const panel = document.createElement("div");
    panel.setAttribute("role", "dialog");
    panel.setAttribute("data-map-panel", "");
    const button = document.createElement("button");
    panel.appendChild(button);
    document.body.appendChild(panel);
    const { reachedOthers } = pressEscape(button);
    panel.remove();
    expect(useMapUi.getState().pixelInfoOpen).toBe(false);
    expect(reachedOthers).toBe(false);
  });

  it("B-60: a held Escape (auto-repeat) does nothing more", () => {
    renderChrome();
    act(() => useMapUi.setState({ measureActive: true, pixelInfoOpen: true, selection: makeSelection() }));
    act(() => {
      document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", repeat: true, bubbles: true }));
    });
    expect(useMapUi.getState().measureActive).toBe(true);
  });

  it("ignores other keys", () => {
    renderChrome();
    act(() => useMapUi.getState().setMeasureActive(true));
    act(() => {
      document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(useMapUi.getState().measureActive).toBe(true);
  });

  it("removes the listener on unmount", () => {
    const view = renderChrome();
    act(() => useMapUi.getState().setMeasureActive(true));
    view.unmount();
    const { reachedOthers } = pressEscape();
    expect(useMapUi.getState().measureActive).toBe(true);
    expect(reachedOthers).toBe(true);
  });
});

describe("MapChrome suspension gate", () => {
  it("lets game controls through for players in good standing", async () => {
    const user = userEvent.setup();
    signIn(makeUser());
    renderChrome();
    await user.click(screen.getByRole("button", { name: "paint control" }));
    await user.click(screen.getByRole("button", { name: "nav control" }));
    expect(probes.paintClick).toHaveBeenCalledTimes(1);
    expect(probes.navClick).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("intercepts clicks in both clusters for banned players and shows the appeal prompt", async () => {
    const user = userEvent.setup();
    signIn(makeUser({ banned: true }));
    renderChrome();
    expect(screen.queryByRole("alertdialog")).toBeNull();

    await user.click(screen.getByRole("button", { name: "paint control" }));
    expect(probes.paintClick).not.toHaveBeenCalled();
    const dialog = await screen.findByRole("alertdialog", { name: "Your account is suspended" });
    expect(dialog).toHaveTextContent(SUSPENDED_BODY);
    expect(within(dialog).getByRole("link", { name: "Appeal your suspension" })).toHaveAttribute("href", "/appeal");

    await user.click(within(dialog).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());

    await user.click(screen.getByRole("button", { name: "nav control" }));
    expect(probes.navClick).not.toHaveBeenCalled();
    expect(await screen.findByRole("alertdialog")).toBeInTheDocument();
  });

  it("B-58: shows the appeal prompt the Space/E hotkeys ask for, and closes it when the map page unmounts", async () => {
    signIn(makeUser({ banned: true }));
    const view = renderChrome();
    act(() => useMapUi.getState().setSuspendedPrompt(true));
    expect(await screen.findByRole("alertdialog", { name: "Your account is suspended" })).toBeInTheDocument();
    view.unmount();
    expect(useMapUi.getState().suspendedPrompt).toBe(false);
  });

  it("treats an active timeout as a suspension and an expired one as clear", async () => {
    const user = userEvent.setup();
    signIn(makeUser({ timeoutUntil: new Date(Date.now() + 60_000).toISOString() }));
    const view = renderChrome();
    await user.click(screen.getByRole("button", { name: "paint control" }));
    expect(probes.paintClick).not.toHaveBeenCalled();
    expect(await screen.findByRole("alertdialog")).toBeInTheDocument();
    view.unmount();

    signIn(makeUser({ timeoutUntil: new Date(Date.now() - 60_000).toISOString() }));
    renderChrome();
    await user.click(screen.getByRole("button", { name: "paint control" }));
    expect(probes.paintClick).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
});

describe("MapChrome suspension transitions", () => {
  it("opens the prompt when a suspension lands mid-session and toasts when it lifts", async () => {
    signIn(makeUser());
    renderChrome();
    expect(screen.queryByRole("alertdialog")).toBeNull();

    act(() => useAuthStore.getState().patchUser({ banned: true }));
    expect(await screen.findByRole("alertdialog", { name: "Your account is suspended" })).toBeInTheDocument();
    expect(toastMock.success).not.toHaveBeenCalled();

    act(() => useAuthStore.getState().patchUser({ banned: false }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(toastMock.success).toHaveBeenCalledWith("Your suspension has been lifted. Welcome back.");
  });

  it("does not prompt on first render for an already suspended player, nor on a same-standing refresh", async () => {
    signIn(makeUser({ banned: true }));
    renderChrome();
    await act(async () => {});
    expect(screen.queryByRole("alertdialog")).toBeNull();
    act(() => useAuthStore.getState().patchUser({ droplets: 1 }));
    await act(async () => {});
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(toastMock.success).not.toHaveBeenCalled();
  });

  it("does not prompt when signing in while suspended (the previous standing resets on sign-out)", async () => {
    signIn(makeUser());
    renderChrome();
    act(() => useAuthStore.setState({ user: null, status: "unauthenticated" }));
    act(() => {
      signIn(makeUser({ banned: true }));
    });
    await act(async () => {});
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(toastMock.success).not.toHaveBeenCalled();
  });
});
