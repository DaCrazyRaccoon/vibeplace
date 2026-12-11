/** FavoritesPanel folders: groups with counts, new folder, rename, delete and "Move to". */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { FAVORITE_FOLDERS_COLLAPSED_KEY, FavoritesPanel } from "@/components/map/FavoritesPanel";
import { useMapUi } from "@/components/map/map-ui-store";
import { ApiError } from "@/api/types";
import { apiMock, resetApiMock } from "./helpers/api-mock";
import { resetMapContext } from "./helpers/map-mock";
import { mobileState, resetToastMock, toastMock } from "./helpers/ui-mocks";
import { installLocalStorage } from "./helpers/dom";
import { makeUser } from "./helpers/fixtures";
import { resetStores, signIn } from "./helpers/stores";

vi.mock("@/api", async () => (await import("./helpers/api-mock")).apiModule());
vi.mock("@/map", async () => (await import("./helpers/map-mock")).mapModule());
vi.mock("sonner", async () => (await import("./helpers/ui-mocks")).sonnerModule());
vi.mock("@/hooks/use-mobile", async () => (await import("./helpers/ui-mocks")).useMobileModule());

const FOLDERS = [
  { id: 5, name: "Cities", position: 0 },
  { id: 6, name: "Builds", position: 1 },
];
const FAVS = [
  { id: 1, name: "Home", latitude: 50.85, longitude: 4.35, folderId: null },
  { id: 2, name: "Paris", latitude: 48.85, longitude: 2.35, folderId: 5 },
  { id: 3, name: "Rome", latitude: 41.9, longitude: 12.5, folderId: 5 },
  // Its folder is gone: listed with the loose ones.
  { id: 4, name: "Lost", latitude: 1, longitude: 2, folderId: 99 },
];

function open(overrides: Parameters<typeof makeUser>[0] = {}) {
  const refresh = signIn(makeUser({ favoriteLocations: FAVS, favoriteFolders: FOLDERS, maxFavoriteFolders: 20, ...overrides }));
  useMapUi.setState({ favoritesOpen: true });
  render(<FavoritesPanel />);
  return refresh;
}

beforeEach(() => {
  installLocalStorage();
  resetStores();
  resetApiMock();
  resetMapContext();
  resetToastMock();
  mobileState.value = false;
  apiMock.getActiveGameEvents.mockResolvedValue({ events: [] });
});

describe("FavoritesPanel folders", () => {
  it("lists loose favourites first, then each folder with its count and rows", async () => {
    open();
    const loose = within(screen.getByRole("list", { name: "Favourite locations" }));
    expect(loose.getByRole("button", { name: "Fly to Home" })).toBeInTheDocument();
    expect(loose.getByRole("button", { name: "Fly to Lost" })).toBeInTheDocument();
    const cities = screen.getByRole("region", { name: "Cities" });
    expect(within(cities).getByRole("button", { name: /^Cities/, expanded: true })).toHaveTextContent("2");
    expect(within(cities).getByRole("button", { name: "Fly to Paris" })).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "Builds" })).getByText("Empty")).toBeInTheDocument();
    await waitFor(() => expect(apiMock.getActiveGameEvents).toHaveBeenCalled());
  });

  it("a folder header closes and opens its rows, and the device remembers", async () => {
    const user = userEvent.setup();
    open();
    const cities = within(screen.getByRole("region", { name: "Cities" }));
    await user.click(cities.getByRole("button", { name: /^Cities/, expanded: true }));
    expect(cities.queryByRole("button", { name: "Fly to Paris" })).toBeNull();
    expect(JSON.parse(window.localStorage.getItem(FAVORITE_FOLDERS_COLLAPSED_KEY)!)).toEqual([5]);
    await user.click(cities.getByRole("button", { name: /^Cities/, expanded: false }));
    expect(cities.getByRole("button", { name: "Fly to Paris" })).toBeInTheDocument();
  });

  it("New folder creates one with the trimmed name and reads the account again", async () => {
    const user = userEvent.setup();
    const refresh = open();
    apiMock.createFavoriteFolder.mockResolvedValue({ success: true, folder: { id: 7, name: "Art", position: 2 } });
    await user.click(screen.getByRole("button", { name: "New folder" }));
    await user.type(screen.getByRole("textbox", { name: "Folder name" }), "  Art {Enter}");
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(apiMock.createFavoriteFolder).toHaveBeenCalledWith("Art");
    expect(await screen.findByRole("button", { name: "New folder" })).toBeInTheDocument();
  });

  it("says the limit when the account has every folder it may have", async () => {
    const user = userEvent.setup();
    open();
    apiMock.createFavoriteFolder.mockRejectedValue(new ApiError(403, "Maximum favorite folders reached", { error: "Maximum favorite folders reached", status: 403 }));
    await user.click(screen.getByRole("button", { name: "New folder" }));
    await user.type(screen.getByRole("textbox", { name: "Folder name" }), "Art{Enter}");
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("You can have up to 20 folders."));
  });

  it("New folder is off at the limit", async () => {
    open({ maxFavoriteFolders: 2 });
    expect(screen.getByRole("button", { name: "New folder" })).toBeDisabled();
    await waitFor(() => expect(apiMock.getActiveGameEvents).toHaveBeenCalled());
  });

  it("the folder menu renames and deletes", async () => {
    const user = userEvent.setup();
    const refresh = open();
    apiMock.renameFavoriteFolder.mockResolvedValue({ success: true });
    apiMock.deleteFavoriteFolder.mockResolvedValue({ success: true });
    await user.click(screen.getByRole("button", { name: "Folder Cities" }));
    await user.click(await screen.findByRole("menuitem", { name: "Rename" }));
    const field = await screen.findByRole("textbox", { name: "Folder name" });
    await user.clear(field);
    await user.type(field, "Capitals{Enter}");
    await waitFor(() => expect(apiMock.renameFavoriteFolder).toHaveBeenCalledWith(5, "Capitals"));
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));

    await user.click(await screen.findByRole("button", { name: "Folder Builds" }));
    await user.click(await screen.findByRole("menuitem", { name: "Delete folder" }));
    // Nothing is deleted before the question is answered.
    const confirm = await screen.findByRole("alertdialog", { name: "Delete folder Builds?" });
    expect(within(confirm).getByText("Its favourites are kept.")).toBeInTheDocument();
    expect(apiMock.deleteFavoriteFolder).not.toHaveBeenCalled();
    await user.click(within(confirm).getByRole("button", { name: "Delete folder" }));
    await waitFor(() => expect(apiMock.deleteFavoriteFolder).toHaveBeenCalledWith(6));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("Folder deleted."));
  });

  it("Cancel in the delete question keeps the folder", async () => {
    const user = userEvent.setup();
    open();
    await user.click(screen.getByRole("button", { name: "Folder Builds" }));
    await user.click(await screen.findByRole("menuitem", { name: "Delete folder" }));
    const confirm = await screen.findByRole("alertdialog");
    await user.click(within(confirm).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(apiMock.deleteFavoriteFolder).not.toHaveBeenCalled();
  });

  it("Move up and Move down send the new order, and are off at the ends", async () => {
    const user = userEvent.setup();
    const refresh = open();
    apiMock.reorderFavoriteFolders.mockResolvedValue({ success: true });
    await user.click(screen.getByRole("button", { name: "Folder Cities" }));
    expect(await screen.findByRole("menuitem", { name: "Move up" })).toHaveAttribute("aria-disabled", "true");
    await user.click(screen.getByRole("menuitem", { name: "Move down" }));
    await waitFor(() => expect(apiMock.reorderFavoriteFolders).toHaveBeenCalledWith([6, 5]));
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));

    await user.click(await screen.findByRole("button", { name: "Folder Builds" }));
    expect(await screen.findByRole("menuitem", { name: "Move down" })).toHaveAttribute("aria-disabled", "true");
    await user.click(screen.getByRole("menuitem", { name: "Move up" }));
    await waitFor(() => expect(apiMock.reorderFavoriteFolders).toHaveBeenLastCalledWith([6, 5]));
  });

  it("Escape in a folder name field drops the edit and keeps the panel open", async () => {
    const user = userEvent.setup();
    open();
    await user.click(screen.getByRole("button", { name: "New folder" }));
    await user.type(screen.getByRole("textbox", { name: "Folder name" }), "Art");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(useMapUi.getState().favoritesOpen).toBe(true);

    await user.click(screen.getByRole("button", { name: "Folder Cities" }));
    await user.click(await screen.findByRole("menuitem", { name: "Rename" }));
    await user.type(await screen.findByRole("textbox", { name: "Folder name" }), "X");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(apiMock.renameFavoriteFolder).not.toHaveBeenCalled();
    expect(useMapUi.getState().favoritesOpen).toBe(true);
  });

  it("Move to files a favourite in a folder and takes it out again", async () => {
    const user = userEvent.setup();
    const refresh = open();
    apiMock.moveFavoriteLocation.mockResolvedValue({ success: true });
    await user.click(screen.getByRole("button", { name: "Move Home" }));
    expect((await screen.findAllByRole("menuitemradio")).map((item) => item.textContent)).toEqual(["No folder", "Cities", "Builds"]);
    expect(screen.getByRole("menuitemradio", { name: "No folder" })).toHaveAttribute("aria-checked", "true");
    await user.click(screen.getByRole("menuitemradio", { name: "Builds" }));
    await waitFor(() => expect(apiMock.moveFavoriteLocation).toHaveBeenCalledWith(1, 6));
    await waitFor(() => expect(refresh).toHaveBeenCalled());

    await user.click(await screen.findByRole("button", { name: "Move Paris" }));
    await user.click(await screen.findByRole("menuitemradio", { name: "No folder" }));
    await waitFor(() => expect(apiMock.moveFavoriteLocation).toHaveBeenLastCalledWith(2, null));
  });

  it("without folders there is no Move button", async () => {
    open({ favoriteFolders: [] });
    expect(screen.queryByRole("button", { name: "Move Home" })).toBeNull();
    expect(screen.getByRole("button", { name: "Fly to Paris" })).toBeInTheDocument();
    await waitFor(() => expect(apiMock.getActiveGameEvents).toHaveBeenCalled());
  });
});
