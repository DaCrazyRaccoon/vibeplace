import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { NavControls } from "@/components/map/NavControls";
import { useMapUi } from "@/components/map/map-ui-store";
import { useTemplates } from "@/templates/store";
import { mapContext, resetMapContext } from "./helpers/map-mock";
import { installLocalStorage } from "./helpers/dom";

installLocalStorage();
import { resetToastMock, toastMock } from "./helpers/ui-mocks";
import { resetStores } from "./helpers/stores";

vi.mock("@/map", async () => (await import("./helpers/map-mock")).mapModule());
vi.mock("sonner", async () => (await import("./helpers/ui-mocks")).sonnerModule());

type PositionCallback = (pos: { coords: { latitude: number; longitude: number } }) => void;
type ErrorCallback = () => void;

function installGeolocation() {
  const getCurrentPosition = vi.fn<(ok: PositionCallback, err: ErrorCallback, opts: unknown) => void>();
  Object.defineProperty(navigator, "geolocation", { configurable: true, value: { getCurrentPosition } });
  return getCurrentPosition;
}

/** The lesser buttons (leaderboards, alliance, archive, help) wait behind More. */
const openMore = () => fireEvent.click(screen.getByRole("button", { name: "More" }));

/** NavControls holds a router link (Archive). */
function renderNav(path = "/") {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <NavControls />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  window.localStorage.clear();
  resetStores();
  resetMapContext();
  resetToastMock();
});

afterEach(() => {
  delete (navigator as unknown as { geolocation?: unknown }).geolocation;
});

describe("NavControls locate", () => {
  it("shows an error toast when geolocation is unavailable", () => {
    renderNav();
    fireEvent.click(screen.getByRole("button", { name: "Fly to my location" }));
    expect(toastMock.error).toHaveBeenCalledWith("Location unavailable. Check browser permission and retry.");
    expect(mapContext.flyTo).not.toHaveBeenCalled();
  });

  it("flies to the reported position at zoom 13 and toggles the busy label meanwhile", () => {
    const getCurrentPosition = installGeolocation();
    renderNav();
    const button = screen.getByRole("button", { name: "Fly to my location" });
    fireEvent.click(button);
    expect(getCurrentPosition).toHaveBeenCalledTimes(1);
    expect(getCurrentPosition.mock.calls[0][2]).toEqual({ timeout: 10_000, maximumAge: 60_000 });
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleName("Locating…");
    act(() => getCurrentPosition.mock.calls[0][0]({ coords: { latitude: 50.85, longitude: 4.35 } }));
    expect(mapContext.flyTo).toHaveBeenCalledWith({ lng: 4.35, lat: 50.85 }, 13);
    expect(button).toBeEnabled();
    expect(button).toHaveAccessibleName("Fly to my location");
    expect(toastMock.error).not.toHaveBeenCalled();
  });

  it("re-enables the button and toasts when the position lookup fails", () => {
    const getCurrentPosition = installGeolocation();
    renderNav();
    fireEvent.click(screen.getByRole("button", { name: "Fly to my location" }));
    act(() => getCurrentPosition.mock.calls[0][1]());
    expect(toastMock.error).toHaveBeenCalledWith("Location unavailable. Check browser permission and retry.");
    expect(screen.getByRole("button", { name: "Fly to my location" })).toBeEnabled();
    expect(mapContext.flyTo).not.toHaveBeenCalled();
  });
});

describe("NavControls measure toggle", () => {
  it("reflects and toggles the measure tool", () => {
    renderNav();
    const button = screen.getByRole("button", { name: "Measure an area" });
    expect(button).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(button);
    expect(useMapUi.getState().measureActive).toBe(true);
    const active = screen.getByRole("button", { name: "Exit measure tool" });
    expect(active).toHaveAttribute("aria-pressed", "true");
    expect(active).toHaveAttribute("title", "Exit measure tool");
    fireEvent.click(active);
    expect(useMapUi.getState().measureActive).toBe(false);
  });

  it("entering measure mode leaves paint mode (store rule)", () => {
    useMapUi.setState({ paintMode: true });
    renderNav();
    fireEvent.click(screen.getByRole("button", { name: "Measure an area" }));
    expect(useMapUi.getState().paintMode).toBe(false);
  });
});

describe("NavControls launchers", () => {
  it("toggles the templates panel and says whether it is open", () => {
    renderNav();
    const button = screen.getByRole("button", { name: "Templates" });
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(button).toHaveAttribute("aria-controls", "templates-panel");
    expect(button).not.toHaveAttribute("aria-pressed");
    expect(button).toHaveAttribute("title", "Templates");
    fireEvent.click(button);
    expect(useTemplates.getState().panelOpen).toBe(true);
    expect(button).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(button);
    expect(useTemplates.getState().panelOpen).toBe(false);
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(toastMock.error).not.toHaveBeenCalled();
  });

  it("follows the panel when it is opened or closed elsewhere", () => {
    renderNav();
    const button = screen.getByRole("button", { name: "Templates" });
    act(() => useTemplates.getState().setPanelOpen(true));
    expect(button).toHaveAttribute("aria-expanded", "true");
    act(() => useTemplates.getState().setPanelOpen(false));
    expect(button).toHaveAttribute("aria-expanded", "false");
  });

  it("opens the leaderboard dialog", () => {
    renderNav();
    openMore();
    fireEvent.click(screen.getByRole("button", { name: "Leaderboards" }));
    expect(useMapUi.getState().leaderboardOpen).toBe(true);
  });

  it("opens the alliance dialog", () => {
    renderNav();
    openMore();
    fireEvent.click(screen.getByRole("button", { name: "Alliance" }));
    expect(useMapUi.getState().allianceOpen).toBe(true);
  });

  it("opens the about dialog from the help button", () => {
    renderNav();
    openMore();
    const help = screen.getByRole("button", { name: "About & help" });
    expect(help).toHaveAttribute("title", "Help: how openplace works");
    fireEvent.click(help);
    expect(useMapUi.getState().aboutOpen).toBe(true);
  });

  it("the image editor button opens the editor empty", () => {
    renderNav();
    fireEvent.click(screen.getByRole("button", { name: "Image editor" }));
    expect(useTemplates.getState().editing).toMatchObject({ id: null, file: null });
    act(() => useTemplates.getState().closeEditor());
  });

  it("the lesser buttons wait behind More, which stays as the player left it", () => {
    const { unmount } = renderNav();
    expect(screen.queryByRole("button", { name: "Leaderboards" })).toBeNull();
    expect(
      [...document.querySelectorAll("button, a")].map((b) => b.getAttribute("aria-label")),
    ).toEqual(["About & help", "Fly to my location", "Measure an area", "Templates", "Image editor", "More"]);
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    expect(screen.getByRole("button", { name: "More" })).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("link", { name: "Archive" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "About & help" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Alliance" })).toBeInTheDocument();
    // A pick or a tap elsewhere leaves it open.
    fireEvent.click(screen.getByRole("button", { name: "Leaderboards" }));
    expect(useMapUi.getState().leaderboardOpen).toBe(true);
    fireEvent.pointerDown(document.body);
    expect(screen.getByRole("button", { name: "Leaderboards" })).toBeInTheDocument();
    // The next visit opens it the same way.
    unmount();
    renderNav();
    expect(screen.getByRole("button", { name: "Leaderboards" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    expect(screen.queryByRole("button", { name: "Leaderboards" })).toBeNull();
    expect(window.localStorage.getItem("openplace:nav:more")).toBe("0");
  });

  it("links to the archive at the place the player is looking at", () => {
    renderNav("/?lat=45.5&lng=-73.5&zoom=9");
    openMore();
    expect(screen.getByRole("link", { name: "Archive" })).toHaveAttribute("href", "/archive?lat=45.5&lng=-73.5&zoom=9");
  });
});
