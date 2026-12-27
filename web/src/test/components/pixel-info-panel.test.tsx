import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { formatDateTime } from "@/lib/format-time";
import { PixelInfoPanel } from "@/components/map/PixelInfoPanel";
import { useMapUi } from "@/components/map/map-ui-store";
import { useTemplates } from "@/templates/store";
import { apiMock, deferred, resetApiMock } from "./helpers/api-mock";
import { installClipboard } from "./helpers/dom";
import { makePainter, makePixelInfo, makeRegion, makeSelection, makeUser } from "./helpers/fixtures";
import { mobileState, resetToastMock, toastMock } from "./helpers/ui-mocks";
import { resetStores, signIn } from "./helpers/stores";
import type { PixelInfo } from "@/api/types";

vi.mock("@/api", async () => (await import("./helpers/api-mock")).apiModule());
vi.mock("sonner", async () => (await import("./helpers/ui-mocks")).sonnerModule());
vi.mock("@/hooks/use-mobile", async () => (await import("./helpers/ui-mocks")).useMobileModule());

const SELECTION = makeSelection(1463, 854, 214, 55);

function openPanel(selection = SELECTION) {
  useMapUi.setState({ selection, pixelInfoOpen: true });
}

let writeText: ReturnType<typeof installClipboard>;

beforeEach(() => {
  resetStores();
  resetApiMock();
  resetToastMock();
  mobileState.value = false;
  writeText = installClipboard();
});

describe("the painter's Discord", () => {
  const open = async (discord: string | null, discordUserId: string | null) => {
    apiMock.getPixelInfo.mockResolvedValue(makePixelInfo({ paintedBy: makePainter({ discord, discordUserId }) }));
    openPanel();
    render(<PixelInfoPanel />);
    await screen.findByText(/^Painted/);
  };

  it("shows and copies the linked account", async () => {
    await open("sam", "123");
    fireEvent.click(screen.getByRole("button", { name: "Copy Discord name: sam" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("sam"));
  });

  it("shows nothing for a name that was only typed", async () => {
    await open("sam", null);
    expect(screen.queryByText("sam")).toBeNull();
  });
});

describe("PixelInfoPanel shell", () => {
  it("renders nothing on desktop while closed", () => {
    render(<PixelInfoPanel />);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(apiMock.getPixelInfo).not.toHaveBeenCalled();
  });

  it("renders a labelled dialog with the coordinates row and fetches the pixel", () => {
    apiMock.getPixelInfo.mockReturnValue(new Promise(() => {}));
    openPanel();
    render(<PixelInfoPanel />);
    const dialog = screen.getByRole("dialog", { name: "Pixel" });
    expect(within(dialog).getByRole("heading", { name: "Pixel" })).toBeInTheDocument();
    expect(within(dialog).getByLabelText("Copy coordinates: Tile [1463, 854] · Pixel 214, 55")).toHaveTextContent(
      "[1463, 854] · 214, 55",
    );
    expect(apiMock.getPixelInfo).toHaveBeenCalledWith("s0", 1463, 854, 214, 55);
    expect(screen.getByLabelText("Loading pixel info…")).toBeInTheDocument();
    // Non-modal side panel: map shortcuts keep working inside it (B-60).
    expect(dialog).toHaveAttribute("data-map-panel");
  });

  it("sits in the corner, and beside the templates panel while that one is open", () => {
    apiMock.getPixelInfo.mockReturnValue(new Promise(() => {}));
    openPanel();
    render(<PixelInfoPanel />);
    const dialog = screen.getByRole("dialog", { name: "Pixel" });
    expect(dialog).toHaveClass("right-3");
    act(() => useTemplates.getState().setPanelOpen(true));
    // Moved left by the width of the templates panel: the two never overlap.
    expect(dialog).not.toHaveClass("right-3");
    expect(dialog.className).toMatch(/(^| )right-\[[\d.]+rem\]( |$)/);
    act(() => useTemplates.getState().setPanelOpen(false));
    expect(dialog).toHaveClass("right-3");
  });

  it("closes from the single close button in the header", async () => {
    const user = userEvent.setup();
    apiMock.getPixelInfo.mockResolvedValue(makePixelInfo());
    openPanel();
    render(<PixelInfoPanel />);
    await user.click(screen.getByRole("button", { name: "Close pixel info" }));
    expect(useMapUi.getState().pixelInfoOpen).toBe(false);
    expect(useMapUi.getState().selection).toBe(SELECTION);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("uses a bottom sheet on mobile and closes it with Escape", async () => {
    const user = userEvent.setup();
    mobileState.value = true;
    apiMock.getPixelInfo.mockResolvedValue(makePixelInfo());
    openPanel();
    render(<PixelInfoPanel />);
    const dialog = await screen.findByRole("dialog", { name: "Pixel" });
    expect(dialog).toHaveClass("bottom-0");
    expect(within(dialog).getAllByRole("button", { name: /^Close/ })).toHaveLength(1);
    await user.keyboard("{Escape}");
    expect(useMapUi.getState().pixelInfoOpen).toBe(false);
  });

  it("renders nothing inside the body when open without a selection", () => {
    useMapUi.setState({ pixelInfoOpen: true, selection: null });
    render(<PixelInfoPanel />);
    const dialog = screen.getByRole("dialog", { name: "Pixel" });
    expect(within(dialog).queryByRole("button", { name: /^Copy coordinates/ })).toBeNull();
    expect(apiMock.getPixelInfo).not.toHaveBeenCalled();
  });
});

describe("PixelInfoPanel coordinates copy", () => {
  // fireEvent here: userEvent.setup() swaps in its own clipboard stub.
  it("copies the displayed text and toasts", async () => {
    apiMock.getPixelInfo.mockResolvedValue(makePixelInfo());
    openPanel();
    render(<PixelInfoPanel />);
    fireEvent.click(screen.getByRole("button", { name: /^Copy coordinates/ }));
    expect(writeText).toHaveBeenCalledWith("[1463, 854] · 214, 55");
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("Coordinates copied"));
  });

  it("says so when the clipboard write fails", async () => {
    writeText.mockRejectedValueOnce(new Error("denied"));
    apiMock.getPixelInfo.mockResolvedValue(makePixelInfo());
    openPanel();
    render(<PixelInfoPanel />);
    fireEvent.click(screen.getByRole("button", { name: /^Copy coordinates/ }));
    await act(async () => {});
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(toastMock.success).not.toHaveBeenCalled();
    expect(toastMock.error).toHaveBeenCalledWith("Couldn't copy. Select it and copy manually.");
  });

});

describe("PixelInfoPanel loading and error", () => {
  it("shows the error state and retries", async () => {
    const user = userEvent.setup();
    apiMock.getPixelInfo.mockRejectedValueOnce(new Error("boom")).mockResolvedValueOnce(makePixelInfo());
    openPanel();
    render(<PixelInfoPanel />);
    expect(await screen.findByText("Couldn't load pixel info.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(apiMock.getPixelInfo).toHaveBeenCalledTimes(2);
    expect(await screen.findByText("Brussels · Belgium")).toBeInTheDocument();
  });

  it("re-fetches when the inspected pixel changes", async () => {
    apiMock.getPixelInfo.mockResolvedValue(makePixelInfo());
    openPanel();
    render(<PixelInfoPanel />);
    await screen.findByText("Brussels · Belgium");
    act(() => useMapUi.getState().selectPixel(makeSelection(1, 2, 3, 4)));
    expect(apiMock.getPixelInfo).toHaveBeenLastCalledWith("s0", 1, 2, 3, 4);
    expect(apiMock.getPixelInfo).toHaveBeenCalledTimes(2);
    expect(screen.getByLabelText("Copy coordinates: Tile [1, 2] · Pixel 3, 4")).toBeInTheDocument();
    expect(await screen.findByText("Brussels · Belgium")).toBeInTheDocument();
  });

  it("ignores a slower earlier response once a newer pixel was selected (Batch 4, F3-8)", async () => {
    const first = deferred<PixelInfo>();
    const second = deferred<PixelInfo>();
    apiMock.getPixelInfo.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    openPanel();
    render(<PixelInfoPanel />);
    act(() => useMapUi.getState().selectPixel(makeSelection(1, 2, 3, 4)));
    await act(async () => {
      second.resolve(makePixelInfo({ paintedBy: makePainter({ name: "Newer Painter" }) }));
    });
    expect(await screen.findByText("Newer Painter")).toBeInTheDocument();
    await act(async () => {
      first.resolve(makePixelInfo({ paintedBy: makePainter({ name: "Older Painter" }) }));
    });
    // The stale answer is ignored (Batch 4, F3-8).
    expect(screen.getByText("Newer Painter")).toBeInTheDocument();
    expect(screen.queryByText("Older Painter")).toBeNull();
  });

});

describe("PixelInfoPanel region and painter", () => {
  it("shows region · country with the flag", async () => {
    apiMock.getPixelInfo.mockResolvedValue(makePixelInfo());
    openPanel();
    render(<PixelInfoPanel />);
    expect(await screen.findByText("Brussels · Belgium")).toBeInTheDocument();
    expect(screen.getAllByRole("img", { name: "Belgium" })[0]).toHaveAttribute("src", "/flags/BE.svg");
  });

  it("opens the leaderboard of the region when the region is pressed", async () => {
    const info = makePixelInfo();
    apiMock.getPixelInfo.mockResolvedValue(info);
    openPanel();
    render(<PixelInfoPanel />);
    fireEvent.click(await screen.findByRole("button", { name: /Brussels · Belgium/ }));
    expect(useMapUi.getState().leaderboardOpen).toBe(true);
    expect(useMapUi.getState().leaderboardRegion).toEqual({ id: info.region.id, name: "Brussels", flagId: info.region.flagId });
  });

  it("omits the country when it is unknown", async () => {
    apiMock.getPixelInfo.mockResolvedValue(makePixelInfo({ region: makeRegion({ countryId: 999, flagId: 999 }) }));
    openPanel();
    render(<PixelInfoPanel />);
    expect(await screen.findByText("Brussels")).toBeInTheDocument();
  });

  it("renders the painter with alliance, equipped flag, verified badge and paint time", async () => {
    const paintedAt = new Date(Date.now() - 3 * 3600 * 1000).toISOString();
    apiMock.getPixelInfo.mockResolvedValue(
      makePixelInfo({ paintedBy: makePainter({ name: "Painter Pat", verified: true, equippedFlag: 235, paintedAt }) }),
    );
    openPanel();
    render(<PixelInfoPanel />);
    expect(await screen.findByText("Painter Pat")).toBeInTheDocument();
    expect(screen.getByText("Verified")).toBeInTheDocument();
    expect(screen.getByText("Alliance: Blue Crew")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "United States" })).toBeInTheDocument();
    const exact = formatDateTime(new Date(paintedAt));
    const time = screen.getByText(exact);
    expect(time.tagName.toLowerCase()).toBe("time");
    expect(time).toHaveAttribute("datetime", paintedAt);
    expect(time.parentElement).toHaveTextContent(`Painted 3 hours ago · ${exact}`);
    expect(time.parentElement).toHaveAttribute("title", `Exact time: ${exact}`);
    expect(screen.getByText("PA")).toBeInTheDocument();
  });

  it("hides optional painter details when absent and falls back to '?' initials", async () => {
    apiMock.getPixelInfo.mockResolvedValue(
      makePixelInfo({
        paintedBy: { id: 5, name: undefined, allianceName: undefined, equippedFlag: 0, paintedAt: undefined },
      }),
    );
    openPanel();
    render(<PixelInfoPanel />);
    expect(await screen.findByText("?")).toBeInTheDocument();
    expect(screen.queryByText(/Alliance:/)).toBeNull();
    expect(screen.queryByText(/^Painted /)).toBeNull();
    expect(screen.queryByText("Verified")).toBeNull();
  });

  it("shows the unpainted state and disables reporting", async () => {
    signIn(makeUser());
    apiMock.getPixelInfo.mockResolvedValue(makePixelInfo({ paintedBy: { id: 0 } }));
    openPanel();
    render(<PixelInfoPanel />);
    expect(await screen.findByRole("status")).toHaveTextContent("Nothing painted here yet");
    expect(screen.getByText("This pixel is blank. Be the first to paint it.")).toBeInTheDocument();
    const report = screen.getByRole("button", { name: "Report" });
    expect(report).toBeDisabled();
    expect(report).toHaveAttribute("title", "Only painted pixels can be reported.");
  });

  it("shows the suspended-painter state with the paint time and disables reporting", async () => {
    signIn(makeUser());
    const paintedAt = new Date(Date.now() - 60_000).toISOString();
    apiMock.getPixelInfo.mockResolvedValue(makePixelInfo({ paintedBy: { id: -1, paintedAt } }));
    openPanel();
    render(<PixelInfoPanel />);
    expect(await screen.findByText("Banned")).toBeInTheDocument();
    expect(screen.getByText(formatDateTime(new Date(paintedAt)))).toBeInTheDocument();
    const report = screen.getByRole("button", { name: "Report" });
    expect(report).toBeDisabled();
    expect(report).not.toHaveAttribute("title");
  });

  it("shows a staff-restored pixel as painted by Admin, with no profile link and no report", async () => {
    signIn(makeUser());
    const paintedAt = new Date(Date.now() - 60_000).toISOString();
    apiMock.getPixelInfo.mockResolvedValue(makePixelInfo({ paintedBy: { id: -2, name: "Admin", paintedAt } }));
    openPanel();
    render(<PixelInfoPanel />);
    expect(await screen.findByText("Admin")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Admin/ })).toBeNull();
    expect(screen.getByText(formatDateTime(new Date(paintedAt)))).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Report" })).toBeDisabled();
  });
});

describe("PixelInfoPanel actions", () => {
  it("hides the favourite button and disables report while signed out", async () => {
    apiMock.getPixelInfo.mockResolvedValue(makePixelInfo());
    openPanel();
    render(<PixelInfoPanel />);
    await screen.findByText("Painter Pat");
    expect(screen.queryByRole("button", { name: /Favourite/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Report" })).toBeDisabled();
  });

  it("opens the report flow with the painter's id and name", async () => {
    const user = userEvent.setup();
    signIn(makeUser());
    apiMock.getPixelInfo.mockResolvedValue(makePixelInfo());
    openPanel();
    render(<PixelInfoPanel />);
    await screen.findByText("Painter Pat");
    const report = screen.getByRole("button", { name: "Report" });
    expect(report).toBeEnabled();
    await user.click(report);
    expect(useMapUi.getState().reportTarget).toEqual({
      selection: SELECTION,
      painterId: 9,
      painterName: "Painter Pat",
    });
  });

  it("adds the pixel to favourites named after the region, toasts and refreshes", async () => {
    const user = userEvent.setup();
    const refresh = signIn(makeUser());
    apiMock.getPixelInfo.mockResolvedValue(makePixelInfo());
    apiMock.addFavoriteLocation.mockResolvedValue({ id: 3, success: true });
    openPanel();
    render(<PixelInfoPanel />);
    await screen.findByText("Painter Pat");
    const fav = screen.getByRole("button", { name: "Favourite" });
    expect(fav).toHaveAttribute("aria-pressed", "false");
    await user.click(fav);
    expect(apiMock.addFavoriteLocation).toHaveBeenCalledWith({
      latitude: SELECTION.lngLat.lat,
      longitude: SELECTION.lngLat.lng,
      name: "Brussels",
    });
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("Location saved to favourites."));
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Favourite" })).toBeEnabled();
  });

  it("removes an existing favourite matched within 1e-4 degrees", async () => {
    const user = userEvent.setup();
    const refresh = signIn(
      makeUser({
        favoriteLocations: [
          { id: 8, name: "Here", latitude: SELECTION.lngLat.lat + 0.00005, longitude: SELECTION.lngLat.lng - 0.00005 },
        ],
      }),
    );
    apiMock.getPixelInfo.mockResolvedValue(makePixelInfo());
    apiMock.deleteFavoriteLocation.mockResolvedValue({ success: true });
    openPanel();
    render(<PixelInfoPanel />);
    await screen.findByText("Painter Pat");
    const fav = screen.getByRole("button", { name: "Unfavourite" });
    expect(fav).toHaveAttribute("aria-pressed", "true");
    await user.click(fav);
    expect(apiMock.deleteFavoriteLocation).toHaveBeenCalledWith(8);
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("Favourite removed"));
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("does not match a favourite that is farther than 1e-4 degrees", async () => {
    signIn(
      makeUser({
        favoriteLocations: [{ id: 8, name: "Near", latitude: SELECTION.lngLat.lat + 0.001, longitude: SELECTION.lngLat.lng }],
      }),
    );
    apiMock.getPixelInfo.mockResolvedValue(makePixelInfo());
    openPanel();
    render(<PixelInfoPanel />);
    await screen.findByText("Painter Pat");
    expect(screen.getByRole("button", { name: "Favourite" })).toBeInTheDocument();
  });

  it("toasts the cap error when the favourite call fails", async () => {
    const user = userEvent.setup();
    const refresh = signIn(makeUser({ maxFavoriteLocations: 11 }));
    apiMock.getPixelInfo.mockResolvedValue(makePixelInfo());
    apiMock.addFavoriteLocation.mockRejectedValue(new Error("full"));
    openPanel();
    render(<PixelInfoPanel />);
    await screen.findByText("Painter Pat");
    await user.click(screen.getByRole("button", { name: "Favourite" }));
    // LOCK-IN T-7: every failure (here a network error) is shown as the cap message "max 11"; the fix keeps it for the cap error only.
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("Couldn't update favourites (max 11)."));
    expect(refresh).not.toHaveBeenCalled();
  });

  it("uses an empty favourite name when the region is missing from the response", async () => {
    const user = userEvent.setup();
    signIn(makeUser());
    apiMock.getPixelInfo.mockResolvedValue({ region: undefined as unknown as PixelInfo["region"], paintedBy: makePainter() });
    openPanel();
    render(<PixelInfoPanel />);
    await act(async () => {});
    // Without a region the body renders neither painter nor actions.
    expect(screen.queryByRole("button", { name: "Favourite" })).toBeNull();
    expect(screen.queryByText("Painter Pat")).toBeNull();
    // Re-check with a region present but empty name → name "".
    apiMock.getPixelInfo.mockResolvedValue(makePixelInfo({ region: makeRegion({ name: "" }) }));
    apiMock.addFavoriteLocation.mockResolvedValue({ id: 1, success: true });
    act(() => useMapUi.getState().selectPixel(makeSelection(1, 1, 1, 1)));
    await screen.findByText("Painter Pat");
    await user.click(screen.getByRole("button", { name: "Favourite" }));
    expect(apiMock.addFavoriteLocation.mock.calls[0][0].name).toBe("");
  });
});
