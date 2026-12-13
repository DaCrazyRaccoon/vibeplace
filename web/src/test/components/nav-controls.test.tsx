import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { NavControls } from "@/components/map/NavControls";
import { useMapUi } from "@/components/map/map-ui-store";
import { useTemplates } from "@/templates/store";
import { mapContext, resetMapContext } from "./helpers/map-mock";
import { installLocalStorage } from "./helpers/dom";

installLocalStorage();
import { resetToastMock, toastMock } from "./helpers/ui-mocks";
import { resetStores, signIn } from "./helpers/stores";
import { makeUser } from "./helpers/fixtures";
import { api } from "@/api";
import { useAuthStore } from "@/stores/auth";
import { markChatSeen, resetChatUnread } from "@/components/map/alliance-chat-unread";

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
    ).toEqual(["More", "Fly to my location", "Measure an area", "Templates", "Image editor"]);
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

  const labels = () => [...document.querySelectorAll("button, a")].map((b) => b.getAttribute("aria-label"));

  it("a guest gets the default buttons and no chooser", () => {
    renderNav();
    openMore();
    expect(screen.queryByRole("button", { name: "Choose buttons" })).toBeNull();
    expect(labels()).toEqual([
      "Leaderboards", "Alliance", "Archive", "About & help",
      "More", "Fly to my location", "Measure an area", "Templates", "Image editor",
    ]);
  });

  it("shows the buttons the account keeps in view and hides the rest behind More", () => {
    signIn(makeUser({ railButtons: ["alliance", "leaderboard", "templates", "gone-in-this-build"] }));
    renderNav();
    expect(labels()).toEqual(["More", "Leaderboards", "Alliance", "Templates"]);
    openMore();
    expect(labels()).toEqual([
      "Choose buttons", "Archive", "About & help", "Fly to my location", "Measure an area", "Image editor",
      "More", "Leaderboards", "Alliance", "Templates",
    ]);
  });

  it("the chooser saves each switch on the account and the rail follows", async () => {
    signIn(makeUser());
    const save = vi.spyOn(api, "setRailButtons").mockResolvedValue({ success: true, railButtons: [] });
    renderNav();
    openMore();
    fireEvent.click(screen.getByRole("button", { name: "Choose buttons" }));
    const dialog = screen.getByRole("dialog", { name: "Buttons on the map" });
    expect(within(dialog).getByRole("switch", { name: "Measure an area" })).toBeChecked();
    expect(within(dialog).getByRole("switch", { name: "Alliance" })).not.toBeChecked();
    expect(within(dialog).getByRole("button", { name: "Reset" })).toBeDisabled();

    fireEvent.click(within(dialog).getByRole("switch", { name: "Alliance" }));
    expect(save).toHaveBeenLastCalledWith(["alliance", "locate", "measure", "templates", "editor"]);
    fireEvent.click(within(dialog).getByRole("switch", { name: "Measure an area" }));
    expect(save).toHaveBeenLastCalledWith(["alliance", "locate", "templates", "editor"]);
    expect(useAuthStore.getState().user?.railButtons).toEqual(["alliance", "locate", "templates", "editor"]);

    fireEvent.click(within(dialog).getByRole("button", { name: "Reset" }));
    expect(save).toHaveBeenLastCalledWith(null);
    expect(useAuthStore.getState().user?.railButtons).toBeNull();
    save.mockRestore();
  });

  it("goes back and says so when the save fails", async () => {
    signIn(makeUser({ railButtons: ["help"] }));
    const save = vi.spyOn(api, "setRailButtons").mockRejectedValue(new Error("offline"));
    renderNav();
    openMore();
    fireEvent.click(screen.getByRole("button", { name: "Choose buttons" }));
    fireEvent.click(screen.getByRole("switch", { name: "Alliance" }));
    expect(useAuthStore.getState().user?.railButtons).toEqual(["alliance", "help"]);
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("Could not save your buttons. Try again."));
    expect(useAuthStore.getState().user?.railButtons).toEqual(["help"]);
    save.mockRestore();
  });

  it("with every button in view More only holds the chooser", () => {
    signIn(makeUser({ railButtons: ["leaderboard", "alliance", "archive", "help", "locate", "measure", "templates", "editor"] }));
    renderNav();
    openMore();
    expect(labels().slice(0, 2)).toEqual(["Choose buttons", "More"]);
  });
});

describe("NavControls alliance rewards", () => {
  const member = () => signIn(makeUser({ id: 2, allianceId: 4, railButtons: ["alliance"] }));
  const goal = (done: boolean, claimed: boolean) => ({ key: `g${done}${claimed}`, kind: "pixels" as const, goal: 10, progress: done ? 10 : 3, reward: 5, done, claimed });
  const progressSays = (achievements: ReturnType<typeof goal>[]) => vi.spyOn(api, "getAllianceProgress").mockResolvedValue({ achievements, missions: [] });

  beforeEach(() => {
    resetChatUnread();
    vi.spyOn(api, "getMyAlliance").mockResolvedValue({ id: 4, chatLatestId: 0 } as Awaited<ReturnType<typeof api.getMyAlliance>>);
  });
  afterEach(() => vi.restoreAllMocks());

  it("counts the rewards that wait and opens the dialog on the goals", async () => {
    progressSays([goal(true, false), goal(true, false), goal(true, true), goal(false, false)]);
    member();
    renderNav();
    const button = await screen.findByRole("button", { name: "Alliance, rewards to claim" });
    expect(within(button).getByTestId("rail-alliance-rewards")).toHaveTextContent("2");
    fireEvent.click(button);
    expect(useMapUi.getState()).toMatchObject({ allianceOpen: true, allianceSection: "overview" });
  });

  it("has no badge when nothing waits, and asks nothing without an alliance", async () => {
    const read = progressSays([goal(true, true), goal(false, false)]);
    member();
    renderNav();
    await waitFor(() => expect(read).toHaveBeenCalled());
    await act(async () => {});
    expect(screen.queryByTestId("rail-alliance-rewards")).toBeNull();
    expect(screen.getByRole("button", { name: "Alliance" })).toBeInTheDocument();
  });
});

describe("NavControls alliance chat", () => {
  const ALLIANCE_ID = 4;
  const member = () => signIn(makeUser({ id: 2, allianceId: ALLIANCE_ID, railButtons: ["alliance"] }));
  const serverSays = (chatLatestId: number) =>
    vi.spyOn(api, "getMyAlliance").mockResolvedValue({ id: ALLIANCE_ID, chatLatestId } as Awaited<ReturnType<typeof api.getMyAlliance>>);

  beforeEach(() => resetChatUnread());
  afterEach(() => vi.restoreAllMocks());

  it("shows a dot for unread messages and opens the dialog on the chat", async () => {
    serverSays(7);
    member();
    renderNav();
    const button = await screen.findByRole("button", { name: "Alliance, new messages" });
    expect(within(button).getByTestId("rail-chat-unread")).toBeInTheDocument();
    fireEvent.click(button);
    expect(useMapUi.getState()).toMatchObject({ allianceOpen: true, allianceSection: "chat" });
  });

  it("has no dot once the newest message was shown, and opens on the first section", async () => {
    window.localStorage.setItem(`alliance-chat-seen:${ALLIANCE_ID}`, "7");
    const read = serverSays(7);
    member();
    renderNav();
    await waitFor(() => expect(read).toHaveBeenCalled());
    await act(async () => {});
    const button = screen.getByRole("button", { name: "Alliance" });
    expect(screen.queryByTestId("rail-chat-unread")).toBeNull();
    fireEvent.click(button);
    expect(useMapUi.getState()).toMatchObject({ allianceOpen: true, allianceSection: null });
  });

  it("the dot goes out when the chat shows the message", async () => {
    serverSays(7);
    member();
    renderNav();
    await screen.findByRole("button", { name: "Alliance, new messages" });
    act(() => markChatSeen(ALLIANCE_ID, 7));
    expect(screen.getByRole("button", { name: "Alliance" })).toBeInTheDocument();
  });

  it("More carries the dot while it hides the alliance button", async () => {
    serverSays(7);
    signIn(makeUser({ id: 2, allianceId: ALLIANCE_ID, railButtons: ["templates"] }));
    renderNav();
    const more = await screen.findByRole("button", { name: "More, new alliance messages" });
    fireEvent.click(more);
    expect(screen.getByRole("button", { name: "More" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Alliance, new messages" })).toBeInTheDocument();
  });

  it("asks nothing for a player in no alliance", () => {
    const read = serverSays(7);
    signIn(makeUser({ id: 2, allianceId: null }));
    renderNav();
    expect(read).not.toHaveBeenCalled();
  });
});
