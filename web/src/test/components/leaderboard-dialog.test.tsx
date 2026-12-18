import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { LeaderboardDialog } from "@/components/map/LeaderboardDialog";
import { useMapUi } from "@/components/map/map-ui-store";
import { apiMock, deferred, resetApiMock } from "./helpers/api-mock";
import { installPointerPolyfills } from "./helpers/dom";
import { makeLeaderboardEntry } from "./helpers/fixtures";
import { mapContext, resetMapContext } from "./helpers/map-mock";
import { resetStores } from "./helpers/stores";
import type { LeaderboardEntry } from "@/api/types";

vi.mock("@/api", async () => (await import("./helpers/api-mock")).apiModule());
vi.mock("@/map", async () => (await import("./helpers/map-mock")).mapModule());

installPointerPolyfills();

const PLAYERS: LeaderboardEntry[] = [
  makeLeaderboardEntry({ id: 1, name: "Top Player", pixelsPainted: 1500, allianceName: "Blue Crew", equippedFlag: 21, lastLatitude: 50.85, lastLongitude: 4.35 }),
  makeLeaderboardEntry({ id: 2, name: "Runner Up", pixelsPainted: 900 }),
];

function openDialog() {
  useMapUi.setState({ leaderboardOpen: true });
  return render(<LeaderboardDialog />);
}

const rows = () => within(screen.getByRole("list")).getAllByRole("listitem");

/**
 * The country filter lists all 251 countries; role queries over an open Radix
 * Select that size take seconds in jsdom, so the option is picked by text.
 */
async function pickCountry(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(screen.getByRole("combobox", { name: "Filter by country" }));
  const option = (await screen.findAllByText(name)).find((el) => el.closest('[role="option"]'));
  if (!option) throw new Error(`country option "${name}" not found`);
  await user.click(option);
}

beforeEach(() => {
  resetStores();
  resetApiMock();
  resetMapContext();
  apiMock.getPlayerLeaderboard.mockResolvedValue(PLAYERS);
  apiMock.getCountryLeaderboard.mockResolvedValue([]);
  apiMock.getRegionLeaderboard.mockResolvedValue([]);
  apiMock.getAllianceLeaderboardTop.mockResolvedValue([]);
});

describe("LeaderboardDialog shell", () => {
  it("renders nothing while closed", () => {
    render(<LeaderboardDialog />);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(apiMock.getPlayerLeaderboard).not.toHaveBeenCalled();
  });

  it("opens on the player tab for all time and shows skeletons while loading", async () => {
    apiMock.getPlayerLeaderboard.mockReturnValueOnce(new Promise(() => {}));
    openDialog();
    expect(screen.getByRole("dialog", { name: "Leaderboards" })).toBeInTheDocument();
    expect(apiMock.getPlayerLeaderboard).toHaveBeenCalledWith("all-time");
    expect(screen.getByLabelText("Loading leaderboard…")).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Players" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual(["Countries", "Regions", "Players", "Alliances"]);
    expect(screen.getByRole("radio", { name: "All time" })).toHaveAttribute("aria-checked", "true");
    expect(screen.queryByRole("combobox", { name: "Filter by country" })).toBeNull();
  });

  it("closes through the store on Escape", async () => {
    const user = userEvent.setup();
    openDialog();
    await screen.findByText("Top Player");
    await user.keyboard("{Escape}");
    expect(useMapUi.getState().leaderboardOpen).toBe(false);
  });
});

describe("LeaderboardDialog rows", () => {
  it("renders rank, flag, name with alliance, crown, pixel count and fly button", async () => {
    openDialog();
    await screen.findByText("Top Player");
    const [first, second] = rows();
    expect(within(first).getByLabelText("Rank 1")).toHaveTextContent("1");
    expect(within(first).getByRole("img", { name: "Belgium" })).toBeInTheDocument();
    expect(first).toHaveTextContent("[Blue Crew]");
    expect(first.querySelector("svg.lucide-crown")).not.toBeNull();
    expect(first).toHaveTextContent("1,500 px");
    expect(within(first).getByRole("button", { name: "Fly to Top Player" })).toBeInTheDocument();

    expect(within(second).getByLabelText("Rank 2")).toHaveTextContent("2");
    expect(second.querySelector("svg.lucide-crown")).toBeNull();
    expect(within(second).queryByRole("img")).toBeNull();
    expect(within(second).queryByRole("button")).toBeNull();
    expect(second).toHaveTextContent("900 px");
  });

  it("shows each player's badges; the first row keeps one crown", async () => {
    apiMock.getPlayerLeaderboard.mockResolvedValue([
      makeLeaderboardEntry({ id: 1, name: "Top Player", pixelsPainted: 12_000_000, milestone: 10_000_000, topPainter: true }),
      makeLeaderboardEntry({ id: 2, name: "Runner Up", pixelsPainted: 900 }),
      makeLeaderboardEntry({ id: 3, name: "Third", pixelsPainted: 20, milestone: 1_000, topPainter: true }),
    ]);
    openDialog();
    await screen.findByText("Top Player");
    const [first, second, third] = rows();
    expect(within(first).getByText("10M")).toBeInTheDocument();
    expect(first.querySelectorAll("svg.lucide-crown")).toHaveLength(1);
    expect(within(first).queryByText("Top painter")).toBeNull();
    expect(within(second).queryByText(/pixels painted/)).toBeNull();
    // A period board: the all-time number one can stand lower.
    expect(within(third).getByText("Top painter")).toBeInTheDocument();
    expect(within(third).getByText("1K")).toBeInTheDocument();
  });

  it("flies to the entry's last painted spot at zoom 12 and closes", async () => {
    const user = userEvent.setup();
    openDialog();
    await screen.findByText("Top Player");
    await user.click(screen.getByRole("button", { name: "Fly to Top Player" }));
    expect(mapContext.flyTo).toHaveBeenCalledWith({ lng: 4.35, lat: 50.85 }, 12);
    expect(useMapUi.getState().leaderboardOpen).toBe(false);
  });

  it("falls back to #id when the name is missing", async () => {
    apiMock.getPlayerLeaderboard.mockResolvedValue([makeLeaderboardEntry({ id: 77, name: undefined })]);
    openDialog();
    expect(await screen.findByText("#77")).toBeInTheDocument();
  });

  it("shows the empty state", async () => {
    apiMock.getPlayerLeaderboard.mockResolvedValue([]);
    openDialog();
    expect(await screen.findByText("No entries for this filter yet.")).toBeInTheDocument();
  });

  it("shows the error state and retries", async () => {
    const user = userEvent.setup();
    apiMock.getPlayerLeaderboard.mockRejectedValueOnce(new Error("down")).mockResolvedValueOnce(PLAYERS);
    openDialog();
    expect(await screen.findByText("Couldn't load the leaderboard.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Top Player")).toBeInTheDocument();
    expect(apiMock.getPlayerLeaderboard).toHaveBeenCalledTimes(2);
  });
});

describe("LeaderboardDialog tabs", () => {
  it("country tab resolves names and flags from the country table", async () => {
    const user = userEvent.setup();
    apiMock.getCountryLeaderboard.mockResolvedValue([
      makeLeaderboardEntry({ id: 235, name: undefined, pixelsPainted: 10, allianceName: "Ignored" }),
      makeLeaderboardEntry({ id: 999, pixelsPainted: 5 }),
    ]);
    openDialog();
    await screen.findByText("Top Player");
    await user.click(screen.getByRole("tab", { name: "Countries" }));
    expect(apiMock.getCountryLeaderboard).toHaveBeenCalledWith("all-time");
    expect(await screen.findByText("United States")).toBeInTheDocument();
    const [first, second] = rows();
    expect(within(first).getByRole("img", { name: "United States" })).toBeInTheDocument();
    expect(first).not.toHaveTextContent("[Ignored]");
    expect(second).toHaveTextContent("#999");
    expect(within(second).queryByRole("img")).toBeNull();
    expect(screen.queryByText("Top Player")).toBeNull();
  });

  it("region tab queries all countries with a 50 limit and exposes the country filter", async () => {
    const user = userEvent.setup();
    apiMock.getRegionLeaderboard.mockResolvedValue([
      makeLeaderboardEntry({ id: 5, name: "Brussels", countryId: 21, pixelsPainted: 3, lastLatitude: 1, lastLongitude: 2 }),
    ]);
    openDialog();
    await screen.findByText("Top Player");
    await user.click(screen.getByRole("tab", { name: "Regions" }));
    expect(apiMock.getRegionLeaderboard).toHaveBeenCalledWith("all-time", 0, 50);
    expect(await screen.findByText("Brussels")).toBeInTheDocument();
    expect(within(rows()[0]).getByRole("img", { name: "Belgium" })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Filter by country" })).toHaveTextContent("All countries");
    await pickCountry(user, "Belgium");
    await waitFor(() => expect(apiMock.getRegionLeaderboard).toHaveBeenLastCalledWith("all-time", 21, 50));
    expect(screen.getByRole("combobox", { name: "Filter by country" })).toHaveTextContent("Belgium");
  });

  it("alliance tab uses the alliance endpoint and the equipped flag", async () => {
    const user = userEvent.setup();
    apiMock.getAllianceLeaderboardTop.mockResolvedValue([
      makeLeaderboardEntry({ id: 9, name: "Blue Crew", equippedFlag: 235, pixelsPainted: 12000 }),
    ]);
    openDialog();
    await screen.findByText("Top Player");
    await user.click(screen.getByRole("tab", { name: "Alliances" }));
    expect(apiMock.getAllianceLeaderboardTop).toHaveBeenCalledWith("all-time");
    expect(await screen.findByText("Blue Crew")).toBeInTheDocument();
    expect(within(rows()[0]).getByRole("img", { name: "United States" })).toBeInTheDocument();
    expect(rows()[0]).toHaveTextContent("12,000 px");
    expect(screen.queryByRole("combobox", { name: "Filter by country" })).toBeNull();
  });

  it("remembers the country filter when returning to the region tab", async () => {
    const user = userEvent.setup();
    openDialog();
    await screen.findByText("Top Player");
    await user.click(screen.getByRole("tab", { name: "Regions" }));
    await pickCountry(user, "Belgium");
    await user.click(screen.getByRole("tab", { name: "Players" }));
    await user.click(screen.getByRole("tab", { name: "Regions" }));
    expect(apiMock.getRegionLeaderboard).toHaveBeenLastCalledWith("all-time", 21, 50);
  });
});

describe("LeaderboardDialog period", () => {
  it("re-queries the current tab when the period changes", async () => {
    const user = userEvent.setup();
    openDialog();
    await screen.findByText("Top Player");
    await user.click(screen.getByRole("radio", { name: "This week" }));
    expect(apiMock.getPlayerLeaderboard).toHaveBeenLastCalledWith("week");
    expect(screen.getByRole("radio", { name: "This week" })).toHaveAttribute("aria-checked", "true");
    await user.click(screen.getByRole("radio", { name: "Today" }));
    expect(apiMock.getPlayerLeaderboard).toHaveBeenLastCalledWith("today");
    await user.click(screen.getByRole("radio", { name: "This month" }));
    expect(apiMock.getPlayerLeaderboard).toHaveBeenLastCalledWith("month");
    expect(apiMock.getPlayerLeaderboard).toHaveBeenCalledTimes(4);
  });

  it("ignores a click on the already selected period (no deselection, no refetch)", async () => {
    const user = userEvent.setup();
    openDialog();
    await screen.findByText("Top Player");
    await user.click(screen.getByRole("radio", { name: "All time" }));
    expect(screen.getByRole("radio", { name: "All time" })).toHaveAttribute("aria-checked", "true");
    expect(apiMock.getPlayerLeaderboard).toHaveBeenCalledTimes(1);
  });

  it("ignores a slower earlier period response once a newer one arrived (Batch 4, BUG-40)", async () => {
    const user = userEvent.setup();
    const slow = deferred<LeaderboardEntry[]>();
    const fast = deferred<LeaderboardEntry[]>();
    apiMock.getPlayerLeaderboard.mockReset().mockReturnValueOnce(slow.promise).mockReturnValueOnce(fast.promise);
    openDialog();
    await user.click(screen.getByRole("radio", { name: "This week" }));
    expect(apiMock.getPlayerLeaderboard).toHaveBeenCalledTimes(2);
    await act(async () => fast.resolve([makeLeaderboardEntry({ id: 1, name: "Week Winner" })]));
    expect(await screen.findByText("Week Winner")).toBeInTheDocument();
    await act(async () => slow.resolve([makeLeaderboardEntry({ id: 2, name: "All-time Winner" })]));
    // The stale all-time answer is ignored (Batch 4, BUG-40/F3-R-1).
    expect(screen.getByText("Week Winner")).toBeInTheDocument();
    expect(screen.queryByText("All-time Winner")).toBeNull();
  });

});

describe("LeaderboardDialog regional ranking", () => {
  const REGION = makeLeaderboardEntry({ id: 77, cityId: 9001, name: "Vinhomes Royal City", countryId: 235, pixelsPainted: 5331 });
  const LOCALS: LeaderboardEntry[] = [makeLeaderboardEntry({ id: 5, name: "Local Hero", pixelsPainted: 4442 })];
  const CREWS: LeaderboardEntry[] = [makeLeaderboardEntry({ id: 9, name: "Duck Team", pixelsPainted: 5216 })];

  beforeEach(() => {
    apiMock.getRegionLeaderboard.mockResolvedValue([REGION]);
    apiMock.getRegionPlayersLeaderboard.mockResolvedValue(LOCALS);
    apiMock.getRegionAlliancesLeaderboard.mockResolvedValue(CREWS);
    apiMock.getRegionClaim.mockResolvedValue({ cityId: 77, holder: { id: 5, name: "Night Owls", since: "2026-12-01T00:00:00.000Z", share: 38 } });
  });

  it("a region's name opens its own players and alliances, in the chosen period, and Back returns", async () => {
    const user = userEvent.setup();
    openDialog();
    await user.click(screen.getByRole("tab", { name: "Regions" }));
    await user.click(await screen.findByRole("button", { name: "Vinhomes Royal City" }));
    // The region's own id goes to the server, which also takes a city id.
    await waitFor(() => expect(apiMock.getRegionPlayersLeaderboard).toHaveBeenCalledWith(77, "all-time"));
    expect(screen.getByRole("heading", { name: /Vinhomes Royal City/ })).toBeInTheDocument();
    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual(["Players", "Alliances"]);
    expect(await screen.findByText("Local Hero")).toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: "Filter by country" })).toBeNull();

    await user.click(screen.getByRole("tab", { name: "Alliances" }));
    expect(await screen.findByText("Duck Team")).toBeInTheDocument();
    expect(apiMock.getRegionAlliancesLeaderboard).toHaveBeenCalledWith(77, "all-time");
    await user.click(screen.getByRole("radio", { name: "Today" }));
    await waitFor(() => expect(apiMock.getRegionAlliancesLeaderboard).toHaveBeenCalledWith(77, "today"));

    await user.click(screen.getByRole("button", { name: "All leaderboards" }));
    expect(screen.getByRole("heading", { name: "Leaderboards" })).toBeInTheDocument();
    expect(screen.getAllByRole("tab")).toHaveLength(4);
  });

  it("opens straight on a region from the map, and the rail button shows the world boards again", async () => {
    act(() => useMapUi.getState().openRegionLeaderboard({ id: 77, name: "Vinhomes Royal City", flagId: 235 }));
    render(<LeaderboardDialog />);
    expect(await screen.findByText("Night Owls")).toBeInTheDocument();
    expect(screen.getByText(/38%/)).toBeInTheDocument();
    expect(await screen.findByText("Local Hero")).toBeInTheDocument();
    expect(apiMock.getPlayerLeaderboard).not.toHaveBeenCalled();
    act(() => useMapUi.getState().setLeaderboardOpen(false));
    act(() => useMapUi.getState().setLeaderboardOpen(true));
    expect(useMapUi.getState().leaderboardRegion).toBeNull();
    expect(await screen.findByText("Top Player")).toBeInTheDocument();
  });
});
