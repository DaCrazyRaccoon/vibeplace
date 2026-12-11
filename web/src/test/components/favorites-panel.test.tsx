import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { FavoritesPanel } from "@/components/map/FavoritesPanel";
import { useMapUi } from "@/components/map/map-ui-store";
import { apiMock, deferred, resetApiMock } from "./helpers/api-mock";
import { mapContext, resetMapContext } from "./helpers/map-mock";
import { mobileState, resetToastMock, toastMock } from "./helpers/ui-mocks";
import { makeUser } from "./helpers/fixtures";
import { resetStores, signIn } from "./helpers/stores";
import type { SuccessResponse } from "@/api/types";

vi.mock("@/api", async () => (await import("./helpers/api-mock")).apiModule());
vi.mock("@/map", async () => (await import("./helpers/map-mock")).mapModule());
vi.mock("sonner", async () => (await import("./helpers/ui-mocks")).sonnerModule());
vi.mock("@/hooks/use-mobile", async () => (await import("./helpers/ui-mocks")).useMobileModule());

const FAVS = [
  { id: 1, name: "Home", latitude: 50.85, longitude: 4.35 },
  { id: 2, name: "", latitude: -33.8688, longitude: 151.2093 },
];

function openWithUser(overrides: Parameters<typeof makeUser>[0] = {}) {
  const user = makeUser({ favoriteLocations: FAVS, maxFavoriteLocations: 12, ...overrides });
  const refresh = signIn(user);
  useMapUi.setState({ favoritesOpen: true });
  return { user, refresh };
}

beforeEach(() => {
  resetStores();
  resetApiMock();
  resetMapContext();
  resetToastMock();
  mobileState.value = false;
  apiMock.getActiveGameEvents.mockResolvedValue({ events: [] });
});

const EVENT = {
  id: 7,
  title: "Mona Lisa",
  message: null,
  tiles: [],
  locationLat: 48.86,
  locationLng: 2.34,
  templateCode: null,
  rewardDroplets: 0,
  lowerCooldown: false,
  startsAt: "2026-12-01T00:00:00.000Z",
  endsAt: "2026-12-09T00:00:00.000Z",
};
const STOPS = { stop: 1, stops: 5, stopTitle: null, stopReward: 0, percent: 0, correct: 0, total: 10, completePercent: 95, doneTiles: [] };

describe("FavoritesPanel running events", () => {
  it("pins each running event above the favourites, with its tile count and no rename or delete", async () => {
    apiMock.getActiveGameEvents.mockResolvedValue({
      events: [
        { ...EVENT, type: "tilebuild", play: STOPS },
        { ...EVENT, id: 8, title: "Classic night" },
        { ...EVENT, id: 9, title: "Hunt", type: "treasure" },
      ],
    });
    openWithUser();
    render(<FavoritesPanel />);
    const list = await screen.findByRole("list", { name: "Running events" });
    const rows = within(list).getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(within(rows[0]).getByRole("button", { name: "Fly to Mona Lisa" })).toHaveTextContent("Mona Lisa2/5");
    expect(within(rows[1]).getByRole("button", { name: "Fly to Classic night" })).toHaveTextContent("Classic nightEvent");
    expect(within(list).getAllByRole("button")).toHaveLength(2);
    // The saved rows are untouched below it.
    expect(within(screen.getByRole("list", { name: "Favourite locations" })).getAllByRole("listitem")).toHaveLength(2);
    expect(list.compareDocumentPosition(screen.getByRole("list", { name: "Favourite locations" }))).toBe(Node.DOCUMENT_POSITION_FOLLOWING);

    await userEvent.click(within(rows[0]).getByRole("button"));
    expect(mapContext.flyTo).toHaveBeenCalledWith({ lng: 2.34, lat: 48.86 }, 12);
    expect(useMapUi.getState().favoritesOpen).toBe(false);
  });

  it("shows an event without the empty state when nothing is saved, and no list when no event runs", async () => {
    apiMock.getActiveGameEvents.mockResolvedValue({ events: [EVENT] });
    openWithUser({ favoriteLocations: [] });
    const view = render(<FavoritesPanel />);
    await screen.findByRole("list", { name: "Running events" });
    expect(screen.queryByText("No favourites yet")).toBeNull();
    view.unmount();
    apiMock.getActiveGameEvents.mockRejectedValue(new Error("net"));
    render(<FavoritesPanel />);
    expect(await screen.findByText("No favourites yet")).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "Running events" })).toBeNull();
  });
});

describe("FavoritesPanel rendering", () => {
  it("renders nothing while closed", () => {
    signIn(makeUser({ favoriteLocations: FAVS }));
    render(<FavoritesPanel />);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows the title, the count against the server cap and one row per favourite", () => {
    openWithUser();
    render(<FavoritesPanel />);
    const dialog = screen.getByRole("dialog", { name: "Favourite locations" });
    expect(dialog).toHaveTextContent("2/12 saved");
    const list = within(dialog).getByRole("list", { name: "Favourite locations" });
    const rows = within(list).getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(within(rows[0]).getByRole("button", { name: "Fly to Home" })).toHaveTextContent("50.850, 4.350");
    expect(within(rows[1]).getByRole("button", { name: "Fly to Saved location" })).toHaveTextContent(
      "Saved location",
    );
    expect(within(rows[1]).getByRole("button", { name: "Fly to Saved location" })).toHaveTextContent(
      "-33.869, 151.209",
    );
  });

  it("shows the empty state and the default cap of 10 without a user", () => {
    signIn(null);
    useMapUi.setState({ favoritesOpen: true });
    render(<FavoritesPanel />);
    expect(screen.getByRole("dialog")).toHaveTextContent("0/10 saved");
    expect(screen.getByText("No favourites yet")).toBeInTheDocument();
    expect(screen.getByText("Select a pixel on the map and tap the star to save it here.")).toBeInTheDocument();
  });

  it("slides in from the right on desktop and from the bottom on mobile", () => {
    openWithUser();
    const desktop = render(<FavoritesPanel />);
    expect(screen.getByRole("dialog")).toHaveClass("right-0");
    desktop.unmount();
    mobileState.value = true;
    render(<FavoritesPanel />);
    expect(screen.getByRole("dialog")).toHaveClass("bottom-0");
  });

  it("closes through the store when dismissed with Escape", async () => {
    const user = userEvent.setup();
    openWithUser();
    render(<FavoritesPanel />);
    await user.keyboard("{Escape}");
    expect(useMapUi.getState().favoritesOpen).toBe(false);
  });
});

describe("FavoritesPanel fly-to", () => {
  it("flies to the saved spot at zoom 13 and closes the panel", async () => {
    const user = userEvent.setup();
    openWithUser();
    render(<FavoritesPanel />);
    await user.click(screen.getByRole("button", { name: "Fly to Home" }));
    expect(mapContext.flyTo).toHaveBeenCalledWith({ lng: 4.35, lat: 50.85 }, 13);
    expect(useMapUi.getState().favoritesOpen).toBe(false);
  });
});

describe("FavoritesPanel delete", () => {
  it("deletes through the api, toasts and refreshes /me; the row is busy meanwhile", async () => {
    const user = userEvent.setup();
    const { refresh } = openWithUser();
    const pending = deferred<SuccessResponse>();
    apiMock.deleteFavoriteLocation.mockReturnValueOnce(pending.promise);
    render(<FavoritesPanel />);
    await user.click(screen.getByRole("button", { name: "Delete favourite Home" }));
    expect(apiMock.deleteFavoriteLocation).toHaveBeenCalledWith(1);
    expect(screen.getByRole("button", { name: "Delete favourite Home" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Rename favourite Home" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Delete favourite Saved location" })).toBeEnabled();
    pending.resolve({ success: true });
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("Favourite removed."));
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Delete favourite Home" })).toBeEnabled();
  });

  it("shows the (favourites) error toast when deletion fails and does not refresh", async () => {
    const user = userEvent.setup();
    const { refresh } = openWithUser();
    apiMock.deleteFavoriteLocation.mockRejectedValueOnce(new Error("no"));
    render(<FavoritesPanel />);
    await user.click(screen.getByRole("button", { name: "Delete favourite Home" }));
    // LOCK-IN T-7: a failed delete shows the "Couldn't load favourites." copy; the fix shows a delete-specific error.
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("Couldn't load favourites."));
    expect(refresh).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Delete favourite Home" })).toBeEnabled();
  });
});

describe("FavoritesPanel rename", () => {
  it("opens an inline input prefilled with the current name and focused", async () => {
    const user = userEvent.setup();
    openWithUser();
    render(<FavoritesPanel />);
    await user.click(screen.getByRole("button", { name: "Rename favourite Home" }));
    const input = screen.getByRole("textbox", { name: "Rename favourite Home" });
    expect(input).toHaveValue("Home");
    expect(input).toHaveFocus();
    expect(input).toHaveAttribute("maxlength", "64");
    expect(input).toHaveAttribute("placeholder", "Name this location");
    expect(screen.queryByRole("button", { name: "Fly to Home" })).toBeNull();
  });

  it("Enter commits the trimmed name once, toasts and refreshes", async () => {
    const user = userEvent.setup();
    const { refresh } = openWithUser();
    apiMock.renameFavoriteLocation.mockResolvedValueOnce({ success: true });
    render(<FavoritesPanel />);
    await user.click(screen.getByRole("button", { name: "Rename favourite Home" }));
    const input = screen.getByRole("textbox", { name: "Rename favourite Home" });
    await user.clear(input);
    await user.type(input, "  Office  {Enter}");
    expect(apiMock.renameFavoriteLocation).toHaveBeenCalledTimes(1);
    expect(apiMock.renameFavoriteLocation).toHaveBeenCalledWith(1, "Office");
    expect(screen.queryByRole("textbox")).toBeNull();
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("Favourite renamed."));
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("skips the api call when the name is unchanged", async () => {
    const user = userEvent.setup();
    openWithUser();
    render(<FavoritesPanel />);
    await user.click(screen.getByRole("button", { name: "Rename favourite Home" }));
    await user.keyboard("{Enter}");
    expect(apiMock.renameFavoriteLocation).not.toHaveBeenCalled();
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("Escape cancels the edit without calling the api", async () => {
    const user = userEvent.setup();
    openWithUser();
    render(<FavoritesPanel />);
    await user.click(screen.getByRole("button", { name: "Rename favourite Home" }));
    await user.type(screen.getByRole("textbox"), "X");
    await user.keyboard("{Escape}");
    expect(apiMock.renameFavoriteLocation).not.toHaveBeenCalled();
    expect(screen.queryByRole("textbox")).toBeNull();
    // Only the edit is dropped: the panel stays open until the next Escape.
    expect(useMapUi.getState().favoritesOpen).toBe(true);
    expect(screen.getByRole("button", { name: "Rename favourite Home" })).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(useMapUi.getState().favoritesOpen).toBe(false);
  });

  it("blur commits the edit", async () => {
    const user = userEvent.setup();
    openWithUser();
    apiMock.renameFavoriteLocation.mockResolvedValueOnce({ success: true });
    render(<FavoritesPanel />);
    await user.click(screen.getByRole("button", { name: "Rename favourite Home" }));
    await user.type(screen.getByRole("textbox"), "2");
    await user.tab();
    expect(apiMock.renameFavoriteLocation).toHaveBeenCalledWith(1, "Home2");
  });

  it("the check button commits the edit (mousedown is swallowed so blur does not race)", async () => {
    const user = userEvent.setup();
    openWithUser();
    apiMock.renameFavoriteLocation.mockResolvedValueOnce({ success: true });
    render(<FavoritesPanel />);
    await user.click(screen.getByRole("button", { name: "Rename favourite Home" }));
    await user.type(screen.getByRole("textbox"), "!");
    await user.click(screen.getByRole("button", { name: "Rename favourite Home" }));
    expect(apiMock.renameFavoriteLocation).toHaveBeenCalledTimes(1);
    expect(apiMock.renameFavoriteLocation).toHaveBeenCalledWith(1, "Home!");
  });

  it("uses the fallback name in the aria-label of unnamed favourites and commits an empty rename", async () => {
    const user = userEvent.setup();
    openWithUser();
    apiMock.renameFavoriteLocation.mockResolvedValueOnce({ success: true });
    render(<FavoritesPanel />);
    await user.click(screen.getByRole("button", { name: "Rename favourite Saved location" }));
    const input = screen.getByRole("textbox", { name: "Rename favourite Saved location" });
    expect(input).toHaveValue("");
    await user.type(input, "Beach{Enter}");
    expect(apiMock.renameFavoriteLocation).toHaveBeenCalledWith(2, "Beach");
  });

  it("toasts the error when the rename fails", async () => {
    const user = userEvent.setup();
    const { refresh } = openWithUser();
    apiMock.renameFavoriteLocation.mockRejectedValueOnce(new Error("no"));
    render(<FavoritesPanel />);
    await user.click(screen.getByRole("button", { name: "Rename favourite Home" }));
    await user.type(screen.getByRole("textbox"), "x{Enter}");
    // LOCK-IN T-7: a failed rename shows the "Couldn't load favourites." copy; the fix shows a rename-specific error.
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("Couldn't load favourites."));
    expect(refresh).not.toHaveBeenCalled();
  });
});
