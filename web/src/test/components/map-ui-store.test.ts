import { beforeEach, describe, expect, it } from "vitest";
import { isSuspended, useMapUi } from "@/components/map/map-ui-store";
import { makeRegion, makeSelection, makeUser } from "./helpers/fixtures";

const state = () => useMapUi.getState();

beforeEach(() => {
  useMapUi.setState(useMapUi.getInitialState(), true);
});

describe("map-ui-store initial state", () => {
  it("starts with every panel closed, inspect mode and no selection", () => {
    const s = state();
    expect(s.paintMode).toBe(false);
    expect(s.belowPaintZoom).toBe(false);
    expect(s.selection).toBeNull();
    expect(s.pixelInfoOpen).toBe(false);
    expect(s.paletteOpen).toBe(false);
    expect(s.favoritesOpen).toBe(false);
    expect(s.notificationsOpen).toBe(false);
    expect(s.leaderboardOpen).toBe(false);
    expect(s.aboutOpen).toBe(false);
    expect(s.measureActive).toBe(false);
    expect(s.measureA).toBeNull();
    expect(s.measureB).toBeNull();
    expect(s.reportTarget).toBeNull();
    expect(s.centerRegion).toBeNull();
    expect(s.regionLines).toBe(false);
    expect(s.pixelsDimmed).toBe(false);
    expect(s.colorPickerActive).toBe(false);
    expect(s.suspendedPrompt).toBe(false);
  });
});

describe("suspension prompt (B-58)", () => {
  it("opens and closes through setSuspendedPrompt", () => {
    state().setSuspendedPrompt(true);
    expect(state().suspendedPrompt).toBe(true);
    state().setSuspendedPrompt(false);
    expect(state().suspendedPrompt).toBe(false);
  });

  it("isSuspended: banned or timed out right now", () => {
    expect(isSuspended(null)).toBe(false);
    expect(isSuspended(undefined)).toBe(false);
    expect(isSuspended(makeUser())).toBe(false);
    expect(isSuspended(makeUser({ banned: true }))).toBe(true);
    expect(isSuspended(makeUser({ timeoutUntil: new Date(Date.now() + 60_000).toISOString() }))).toBe(true);
    expect(isSuspended(makeUser({ timeoutUntil: new Date(Date.now() - 60_000).toISOString() }))).toBe(false);
  });
});

describe("paint mode", () => {
  it("setPaintMode(true) enables painting and disarms the eyedropper", () => {
    useMapUi.setState({ colorPickerActive: true });
    state().setPaintMode(true);
    expect(state().paintMode).toBe(true);
    expect(state().colorPickerActive).toBe(false);
  });

  it("setPaintMode(false) also disarms the eyedropper", () => {
    useMapUi.setState({ paintMode: true, colorPickerActive: true });
    state().setPaintMode(false);
    expect(state().paintMode).toBe(false);
    expect(state().colorPickerActive).toBe(false);
  });

  it("togglePaintMode flips the flag and disarms the eyedropper each time", () => {
    useMapUi.setState({ colorPickerActive: true });
    state().togglePaintMode();
    expect(state().paintMode).toBe(true);
    expect(state().colorPickerActive).toBe(false);
    useMapUi.setState({ colorPickerActive: true });
    state().togglePaintMode();
    expect(state().paintMode).toBe(false);
    expect(state().colorPickerActive).toBe(false);
  });

  it("setPaintMode does not touch measure state", () => {
    useMapUi.setState({ measureActive: true, measureA: { globalX: 1, globalY: 2 } });
    state().setPaintMode(true);
    expect(state().measureActive).toBe(true);
    expect(state().measureA).toEqual({ globalX: 1, globalY: 2 });
  });
});

describe("overlay toggles", () => {
  it("toggleRegionLines flips regionLines", () => {
    state().toggleRegionLines();
    expect(state().regionLines).toBe(true);
    state().toggleRegionLines();
    expect(state().regionLines).toBe(false);
  });

  it("togglePixelsDimmed flips pixelsDimmed", () => {
    state().togglePixelsDimmed();
    expect(state().pixelsDimmed).toBe(true);
    state().togglePixelsDimmed();
    expect(state().pixelsDimmed).toBe(false);
  });

  it("setBelowPaintZoom stores the paint-zoom gate (Batch 4, P19)", () => {
    state().setBelowPaintZoom(true);
    expect(state().belowPaintZoom).toBe(true);
    state().setBelowPaintZoom(false);
    expect(state().belowPaintZoom).toBe(false);
  });
});

describe("eyedropper (colour picker)", () => {
  it("arming pauses paint and measure modes and clears measure corners", () => {
    useMapUi.setState({
      paintMode: true,
      measureActive: true,
      measureA: { globalX: 1, globalY: 1 },
      measureB: { globalX: 2, globalY: 2 },
    });
    state().setColorPickerActive(true);
    const s = state();
    expect(s.colorPickerActive).toBe(true);
    expect(s.paintMode).toBe(false);
    expect(s.measureActive).toBe(false);
    expect(s.measureA).toBeNull();
    expect(s.measureB).toBeNull();
  });

  it("disarming only clears the picker flag (paint mode is NOT restored)", () => {
    useMapUi.setState({ paintMode: true, colorPickerActive: true });
    state().setColorPickerActive(false);
    expect(state().colorPickerActive).toBe(false);
    expect(state().paintMode).toBe(true);
  });
});

describe("pixel selection", () => {
  it("selectPixel opens the info panel with the selection", () => {
    const selection = makeSelection(1, 2, 3, 4);
    state().selectPixel(selection);
    expect(state().selection).toBe(selection);
    expect(state().pixelInfoOpen).toBe(true);
  });

  it("selectPixel(null) clears the selection and closes the panel", () => {
    state().selectPixel(makeSelection());
    state().selectPixel(null);
    expect(state().selection).toBeNull();
    expect(state().pixelInfoOpen).toBe(false);
  });

  it("closePixelInfo hides the panel but keeps the selection", () => {
    const selection = makeSelection();
    state().selectPixel(selection);
    state().closePixelInfo();
    expect(state().pixelInfoOpen).toBe(false);
    expect(state().selection).toBe(selection);
  });
});

describe("panel setters", () => {
  it.each([
    ["setPaletteOpen", "paletteOpen"],
    ["setFavoritesOpen", "favoritesOpen"],
    ["setNotificationsOpen", "notificationsOpen"],
    ["setLeaderboardOpen", "leaderboardOpen"],
    ["setAboutOpen", "aboutOpen"],
  ] as const)("%s writes %s", (setter, key) => {
    state()[setter](true);
    expect(state()[key]).toBe(true);
    state()[setter](false);
    expect(state()[key]).toBe(false);
  });

  it("opening one panel does not close the others", () => {
    state().setFavoritesOpen(true);
    state().setNotificationsOpen(true);
    expect(state().favoritesOpen).toBe(true);
    expect(state().notificationsOpen).toBe(true);
  });
});

describe("measure tool", () => {
  it("entering measure mode clears corners and leaves paint mode", () => {
    useMapUi.setState({
      paintMode: true,
      measureA: { globalX: 5, globalY: 5 },
      measureB: { globalX: 6, globalY: 6 },
    });
    state().setMeasureActive(true);
    const s = state();
    expect(s.measureActive).toBe(true);
    expect(s.measureA).toBeNull();
    expect(s.measureB).toBeNull();
    expect(s.paintMode).toBe(false);
  });

  it("leaving measure mode clears corners and does not touch paint mode", () => {
    useMapUi.setState({
      measureActive: true,
      paintMode: true,
      measureA: { globalX: 5, globalY: 5 },
    });
    state().setMeasureActive(false);
    const s = state();
    expect(s.measureActive).toBe(false);
    expect(s.measureA).toBeNull();
    expect(s.measureB).toBeNull();
    expect(s.paintMode).toBe(true);
  });

  it("entering measure mode does not disarm the eyedropper", () => {
    useMapUi.setState({ colorPickerActive: true });
    state().setMeasureActive(true);
    expect(state().colorPickerActive).toBe(true);
  });

  it("placeMeasureCorner sets A, then B, then restarts at A", () => {
    const a = { globalX: 10, globalY: 20 };
    const b = { globalX: 30, globalY: 40 };
    const c = { globalX: 50, globalY: 60 };
    state().placeMeasureCorner(a);
    expect(state().measureA).toBe(a);
    expect(state().measureB).toBeNull();
    state().placeMeasureCorner(b);
    expect(state().measureA).toBe(a);
    expect(state().measureB).toBe(b);
    state().placeMeasureCorner(c);
    expect(state().measureA).toBe(c);
    expect(state().measureB).toBeNull();
  });

  it("placeMeasureCorner with only B set (A null) restarts at A", () => {
    useMapUi.setState({ measureA: null, measureB: { globalX: 1, globalY: 1 } });
    const p = { globalX: 2, globalY: 2 };
    state().placeMeasureCorner(p);
    expect(state().measureA).toBe(p);
    expect(state().measureB).toBeNull();
  });

  it("clearMeasure drops both corners but keeps the tool active", () => {
    useMapUi.setState({
      measureActive: true,
      measureA: { globalX: 1, globalY: 1 },
      measureB: { globalX: 2, globalY: 2 },
    });
    state().clearMeasure();
    expect(state().measureA).toBeNull();
    expect(state().measureB).toBeNull();
    expect(state().measureActive).toBe(true);
  });
});

describe("report target and centre region", () => {
  it("setReportTarget stores and clears the target", () => {
    const target = { selection: makeSelection(), painterId: 9, painterName: "Pat" };
    state().setReportTarget(target);
    expect(state().reportTarget).toBe(target);
    state().setReportTarget(null);
    expect(state().reportTarget).toBeNull();
  });

  it("setCenterRegion stores and clears the region", () => {
    const region = makeRegion();
    state().setCenterRegion(region);
    expect(state().centerRegion).toBe(region);
    state().setCenterRegion(null);
    expect(state().centerRegion).toBeNull();
  });
});
