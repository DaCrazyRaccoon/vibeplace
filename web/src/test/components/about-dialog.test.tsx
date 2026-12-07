import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { AboutDialog } from "@/components/map/AboutDialog";
import { useMapUi } from "@/components/map/map-ui-store";
import { installLocalStorage, storageMethods } from "./helpers/dom";
import { resetStores } from "./helpers/stores";

installLocalStorage();

const SEEN_KEY = "openplace:about:seen";

beforeEach(() => {
  resetStores();
  window.localStorage.clear();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

const advance = (ms: number) => act(() => vi.advanceTimersByTime(ms));

describe("AboutDialog first visit", () => {
  it("auto-opens 800 ms after mount when the seen flag is missing", () => {
    render(<AboutDialog />);
    expect(useMapUi.getState().aboutOpen).toBe(false);
    expect(screen.queryByRole("dialog")).toBeNull();
    advance(799);
    expect(useMapUi.getState().aboutOpen).toBe(false);
    advance(1);
    expect(useMapUi.getState().aboutOpen).toBe(true);
    expect(screen.getByRole("dialog", { name: "Welcome to openplace" })).toBeInTheDocument();
  });

  it("does not auto-open when the flag is set", () => {
    window.localStorage.setItem(SEEN_KEY, "1");
    render(<AboutDialog />);
    advance(5000);
    expect(useMapUi.getState().aboutOpen).toBe(false);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("cancels the pending auto-open on unmount", () => {
    const view = render(<AboutDialog />);
    advance(300);
    view.unmount();
    advance(2000);
    expect(useMapUi.getState().aboutOpen).toBe(false);
  });

  it("stays closed when localStorage throws on read", () => {
    const getItem = vi.spyOn(storageMethods(), "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    try {
      render(<AboutDialog />);
      advance(2000);
      expect(useMapUi.getState().aboutOpen).toBe(false);
      expect(getItem).toHaveBeenCalled();
    } finally {
      getItem.mockRestore();
    }
  });
});

describe("AboutDialog content and closing", () => {
  it("renders the onboarding sections, credits and the rules link", () => {
    window.localStorage.setItem(SEEN_KEY, "1");
    useMapUi.setState({ aboutOpen: true });
    render(<AboutDialog />);
    const dialog = screen.getByRole("dialog", { name: "Welcome to openplace" });
    expect(dialog).toHaveTextContent("A massive real-time pixel-art canvas layered over the world map.");
    for (const heading of [
      "Paint the world",
      "Keyboard & mouse",
      "Inspect pixels",
      "Level up",
      "Templates",
      "Community rules",
      "Credits & licences",
    ]) {
      expect(screen.getByRole("heading", { name: heading })).toBeInTheDocument();
    }
    const rules = screen.getByRole("link", { name: "Reread the rules" });
    expect(rules).toHaveAttribute("href", "/login/rules");
    expect(rules).toHaveAttribute("target", "_blank");
    expect(screen.getByRole("link", { name: "OpenStreetMap contributors" })).toHaveAttribute(
      "href",
      "https://www.openstreetmap.org/copyright",
    );
    expect(dialog).toHaveTextContent("Satellite imagery © Google");
    // The templates section describes the built-in Templates panel.
    expect(dialog).toHaveTextContent(
      "The Templates button beside the map pins an image on the map as a guide. Each template shows how much is left and which colours it needs. Easy paint fills only its pixels of your colour. Share one with a code or a link. Signed in, your templates follow your account.",
    );
  });

  it("'Start painting' closes the dialog and stores the seen flag", () => {
    useMapUi.setState({ aboutOpen: true });
    render(<AboutDialog />);
    fireEvent.click(screen.getByRole("button", { name: "Start painting" }));
    expect(useMapUi.getState().aboutOpen).toBe(false);
    expect(window.localStorage.getItem(SEEN_KEY)).toBe("1");
  });

  it("dismissing with Escape also stores the seen flag", () => {
    useMapUi.setState({ aboutOpen: true });
    render(<AboutDialog />);
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(useMapUi.getState().aboutOpen).toBe(false);
    expect(window.localStorage.getItem(SEEN_KEY)).toBe("1");
  });

  it("re-opening from the store works after the flag is set", () => {
    window.localStorage.setItem(SEEN_KEY, "1");
    render(<AboutDialog />);
    expect(screen.queryByRole("dialog")).toBeNull();
    act(() => useMapUi.getState().setAboutOpen(true));
    expect(screen.getByRole("dialog", { name: "Welcome to openplace" })).toBeInTheDocument();
  });

  it("survives a localStorage write failure on close", () => {
    const setItem = vi.spyOn(storageMethods(), "setItem").mockImplementation(() => {
      throw new Error("quota");
    });
    try {
      useMapUi.setState({ aboutOpen: true });
      render(<AboutDialog />);
      fireEvent.click(screen.getByRole("button", { name: "Start painting" }));
      expect(useMapUi.getState().aboutOpen).toBe(false);
      expect(setItem).toHaveBeenCalled();
    } finally {
      setItem.mockRestore();
    }
  });
});
