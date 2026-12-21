/** components/map/EventChip.tsx: the chip and panel of a running typed event. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router";
import { toast } from "sonner";
import { EventChips } from "@/components/map/EventChip";
import { useEventGhost } from "@/map/event-ghost";
import { useEventChipHidden } from "@/map/event-chip-hidden";
import { useHillUnit } from "@/map/hill-unit";
import { usePaintQueue } from "@/map/paint-queue";
import { useAuthStore } from "@/stores/auth";
import type { ActiveGameEvent, MyGameEvent } from "@/api/types";
import { PALETTE } from "@/game/palette";
import { useClashTeam } from "@/stores/clash-team";
import { useTemplates } from "@/templates/store";
import { apiMock, resetApiMock } from "./helpers/api-mock";
import { resetStores } from "./helpers/stores";

vi.mock("@/api", async () => (await import("./helpers/api-mock")).apiModule());
vi.mock("sonner", async () => (await import("./helpers/ui-mocks")).sonnerModule());

const base = {
  message: null,
  tiles: [{ x: 300, y: 300 }],
  locationLat: 10,
  locationLng: 20,
  templateCode: null,
  rewardDroplets: 0,
  lowerCooldown: false,
  startsAt: "2026-12-01T00:00:00.000Z",
  endsAt: "2026-12-24T00:00:00.000Z",
};

const mosaic: ActiveGameEvent = {
  ...base,
  id: 1,
  title: "Big picture",
  type: "mosaic",
  activeTiles: [{ x: 300, y: 300 }],
  play: {
    stop: 0,
    percent: 42.5,
    correct: 425,
    total: 1000,
    minPixels: 10,
    milestones: [
      { percent: 25, droplets: 100, reached: true },
      { percent: 50, droplets: 500, reached: false },
    ],
  },
};

const build: ActiveGameEvent = {
  ...base,
  id: 2,
  title: "Herobrine",
  type: "tilebuild",
  activeTiles: [{ x: 301, y: 300 }],
  play: { stop: 1, stops: 16, stopTitle: null, stopReward: 2000, percent: 12, correct: 12, total: 100, completePercent: 95, doneTiles: [{ x: 300, y: 300 }] },
};

const clash: ActiveGameEvent = {
  ...base,
  id: 3,
  title: "Red v Blue",
  type: "clash",
  activeTiles: [],
  play: { teams: [{ colorId: 5, score: 40, size: 3 }, { colorId: 9, score: 12, size: 2 }], prize: 400, participation: 40, minPixels: 25 },
};

const hunt: ActiveGameEvent = {
  ...base,
  id: 4,
  title: "Hunt",
  type: "treasure",
  tiles: [],
  activeTiles: [],
  play: {
    spots: [
      { clue: "Under the bridge", winners: 3, droplets: 250, found: true, winnerNames: ["Ann", "Bo"], location: { lat: 1.5, lng: 2.5 } },
      { clue: "Where the sun sets", winners: 1, droplets: 900, found: false, winnerNames: [], location: null },
    ],
  },
};

const classic: ActiveGameEvent = { ...base, id: 9, title: "Old style" };

function Where() {
  const location = useLocation();
  return <output data-testid="where">{location.pathname + location.search}</output>;
}

function renderChips(events: ActiveGameEvent[], mine: MyGameEvent[] = []) {
  apiMock.getActiveGameEvents.mockResolvedValue({ events });
  apiMock.getMyGameEvents.mockResolvedValue({ events: mine });
  return render(
    <MemoryRouter>
      <EventChips />
      <Where />
    </MemoryRouter>,
  );
}

const signIn = () => useAuthStore.setState({ user: { id: 2, name: "demo" } as never });

beforeEach(() => {
  useHillUnit.setState({ unit: "points" });
  resetApiMock();
  resetStores();
  vi.clearAllMocks();
  useEventGhost.setState({ hidden: [] });
  useEventChipHidden.setState({ hidden: [] });
  // Every panel carries the event's leaderboard (its own tests: event-extras.test.tsx).
  apiMock.getEventLeaderboard.mockResolvedValue({ id: 0, type: "classic", updatedAt: "2026-12-09T00:00:00.000Z", totalPixels: 0, participants: 0, counts: "pixels", players: [], me: null });
});

describe("EventChips", () => {
  it("shows nothing without an event", async () => {
    const view = renderChips([]);
    await waitFor(() => expect(apiMock.getActiveGameEvents).toHaveBeenCalled());
    expect(view.queryByRole("button")).toBeNull();
    expect(apiMock.getMyGameEvents).not.toHaveBeenCalled();
  });

  it("classic: a chip whose panel holds the leaderboard and the way to the past events", async () => {
    const user = userEvent.setup();
    signIn();
    apiMock.getEventLeaderboard.mockResolvedValue({
      id: 9,
      type: "classic",
      updatedAt: "2026-12-09T00:00:00.000Z",
      totalPixels: 30,
      participants: 2,
      counts: "pixels",
      players: [{ rank: 1, userId: 7, name: "Ann", pixels: 20 }, { rank: 2, userId: 2, name: "demo", pixels: 10 }],
      me: { rank: 2, userId: 2, name: "demo", pixels: 10 },
    });
    renderChips([classic]);
    await user.click(await screen.findByRole("button", { name: "Event: Old style" }));
    const panel = await screen.findByRole("dialog");
    expect(panel).toHaveTextContent("Classic. Ends");
    // A classic event keeps nothing per player.
    expect(apiMock.getMyGameEvents).not.toHaveBeenCalled();
    expect(apiMock.getEventLeaderboard).toHaveBeenCalledWith(9);
    const board = within(panel).getByRole("region", { name: "Leaderboard" });
    expect(await within(board).findByRole("link", { name: "Ann" })).toHaveAttribute("href", "/u/7");
    expect(within(board).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["1Ann20", "2demo10"]);
    expect(within(panel).getByRole("link", { name: "Past events" })).toHaveAttribute("href", "/events");
    expect(within(panel).getByRole("button", { name: "Open location" })).toBeInTheDocument();
  });

  it("puts the template poll chip in the same row", async () => {
    apiMock.getEventPolls.mockResolvedValue({
      polls: [{ id: 1, title: "Next", createdAt: "", closesAt: "2099-01-01T00:00:00.000Z", closedAt: null, open: true, winnerOptionId: null, totalVotes: null, myVote: null, options: [] }],
      voteBlock: null,
      rules: { minAccountAgeHours: 24, minPixels: 100 },
    });
    renderChips([mosaic]);
    const chip = await screen.findByRole("button", { name: "Event: Big picture" });
    const poll = await screen.findByRole("button", { name: "Vote for the next mosaic" });
    expect(poll.parentElement).toBe(chip.parentElement);
  });

  it("puts the progress on each chip", async () => {
    renderChips([mosaic, build, hunt, clash]);
    expect(await screen.findByRole("button", { name: "Event: Big picture" })).toHaveTextContent("42.5%");
    expect(screen.getByRole("button", { name: "Event: Herobrine" })).toHaveTextContent("2/16");
    expect(screen.getByRole("button", { name: "Event: Hunt" })).toHaveTextContent("1/2");
    expect(screen.getByRole("button", { name: "Event: Red v Blue" })).toHaveTextContent(/^Red v Blue$/);
  });

  it("mosaic: progress bar, milestones, earnings and the template switch", async () => {
    const user = userEvent.setup();
    signIn();
    renderChips([mosaic], [{ id: 1, team: null, teamColorId: null, droplets: 100 }]);
    await user.click(await screen.findByRole("button", { name: "Event: Big picture" }));
    const panel = await screen.findByRole("dialog");
    expect(within(panel).getByRole("progressbar")).toHaveAttribute("aria-valuenow", "42.5");
    expect(panel).toHaveTextContent(`42.5% done, 425 of ${(1000).toLocaleString()} pixels`);
    expect(panel).toHaveTextContent("25% reached: 100 droplets each");
    expect(panel).toHaveTextContent("At 50%: 500 droplets each");
    expect(panel).toHaveTextContent("Correct pixels needed for a reward: 10.");
    expect(await within(panel).findByText("You earned 100 droplets so far.")).toBeInTheDocument();
    const toggle = within(panel).getByRole("checkbox", { name: "Show template on the map" });
    expect(toggle).toBeChecked();
    await user.click(toggle);
    // Only this event: another running event keeps its template.
    expect(useEventGhost.getState().hidden).toEqual([mosaic.id]);
    await user.click(toggle);
    expect(useEventGhost.getState().hidden).toEqual([]);
    await user.click(toggle);
    await user.click(within(panel).getByRole("button", { name: "Open location" }));
    expect(screen.getByTestId("where")).toHaveTextContent("/?lat=10&lng=20&zoom=12");
  });

  it("imports the template of what is open now: the open tile's code, or the event's", async () => {
    const user = userEvent.setup();
    const open = { ...build, templateCode: "TILE000002" };
    renderChips([open, { ...mosaic, templateCode: "MOSAIC0001" }, clash]);
    await user.click(await screen.findByRole("button", { name: "Event: Herobrine" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Import template" }));
    // The import dialog (rendered by the map chrome) opens on the code.
    expect(useTemplates.getState().importCode).toBe("TILE000002");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await user.click(screen.getByRole("button", { name: "Event: Big picture" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Import template" }));
    expect(useTemplates.getState().importCode).toBe("MOSAIC0001");
    // No code, no button.
    await user.click(screen.getByRole("button", { name: "Event: Red v Blue" }));
    expect(within(await screen.findByRole("dialog")).queryByRole("button", { name: "Import template" })).toBeNull();
  });

  it("tile build: names the open tile and the rule", async () => {
    const user = userEvent.setup();
    renderChips([build]);
    await user.click(await screen.findByRole("button", { name: "Event: Herobrine" }));
    const panel = await screen.findByRole("dialog");
    expect(panel).toHaveTextContent("Tile 2 of 16");
    expect(panel).toHaveTextContent(`The next one opens at 95%. Pool: ${(2000).toLocaleString()} droplets, shared by correct pixels.`);
    expect(apiMock.getMyGameEvents).not.toHaveBeenCalled();
  });

  it("clash: a signed-out player is asked to sign in; a player joins a team", async () => {
    const user = userEvent.setup();
    const view = renderChips([clash]);
    await user.click(await screen.findByRole("button", { name: "Event: Red v Blue" }));
    expect(await screen.findByText("Sign in to join a team.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Join (team is picked for you)" })).toBeNull();
    view.unmount();

    signIn();
    apiMock.joinGameEvent.mockResolvedValue({ success: true, team: 1, teamColorId: 9 });
    renderChips([clash], []);
    await user.click(await screen.findByRole("button", { name: "Event: Red v Blue" }));
    apiMock.getMyGameEvents.mockResolvedValue({ events: [{ id: 3, team: 1, teamColorId: 9, droplets: 0 }] });
    await user.click(await screen.findByRole("button", { name: "Join (team is picked for you)" }));
    expect(apiMock.joinGameEvent).toHaveBeenCalledWith(3);
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith(expect.stringMatching(/^You joined team /)));
    expect(await screen.findByText(/\(your team\)$/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Join (team is picked for you)" })).toBeNull();
    expect(screen.getByRole("dialog")).toHaveTextContent("40 px, team of 3");
  });

  it("clash with palettes: every team shows its three colours and name; a member sees their colours and the palette gets them", async () => {
    const user = userEvent.setup();
    signIn();
    const palettes: ActiveGameEvent = {
      ...clash,
      play: {
        teams: [
          { colorId: 7, colors: [6, 7, 33], name: "Red", score: 40, size: 3 },
          { colorId: 21, colors: [21, 22, 46], name: "Indigo", score: 12, size: 2 },
        ],
        prize: 400,
        participation: 40,
        minPixels: 25,
      },
    };
    renderChips([palettes], [{ id: 3, team: 1, teamColorId: 21, teamColors: [21, 22, 46], teamName: "Indigo", droplets: 0 }]);
    await user.click(await screen.findByRole("button", { name: "Event: Red v Blue" }));
    const panel = await screen.findByRole("dialog");
    expect(await within(panel).findByText("Indigo (your team)")).toBeInTheDocument();
    expect(within(panel).getByText("Red")).toBeInTheDocument();
    // Team rows: three swatches each, named for a pointer and a screen reader.
    for (const name of ["Deep Red", "Red", "Dark Red", "Indigo", "Light Indigo", "Dark Indigo"]) {
      expect(within(panel).getAllByRole("img", { name }).length).toBeGreaterThan(0);
    }
    const own = within(panel).getByText("Your colours").parentElement!;
    expect(within(own).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["Indigo", "Light Indigo", "Dark Indigo"]);
    expect(panel).toHaveTextContent("Inside the area you can only paint your team colours.");
    expect(within(panel).queryByRole("button", { name: "Join (team is picked for you)" })).toBeNull();
    await waitFor(() => expect(useClashTeam.getState().team).toEqual({ eventId: 3, name: "Indigo", colors: [21, 22, 46] }));
  });

  it("clash: a player without a team has no colours list, and the palette gets no team", async () => {
    const user = userEvent.setup();
    signIn();
    useClashTeam.getState().setTeam({ eventId: 3, name: "Old", colors: [1] });
    renderChips([clash], [{ id: 3, team: null, teamColorId: null, droplets: 0 }]);
    await user.click(await screen.findByRole("button", { name: "Event: Red v Blue" }));
    await screen.findByRole("button", { name: "Join (team is picked for you)" });
    expect(screen.queryByText("Your colours")).toBeNull();
    await waitFor(() => expect(useClashTeam.getState().team).toBeNull());
  });

  it("clash from an older server (one colour, no palette fields): the colour name is the team name", async () => {
    const user = userEvent.setup();
    signIn();
    renderChips([clash], [{ id: 3, team: 0, teamColorId: 5, droplets: 0 }]);
    await user.click(await screen.findByRole("button", { name: "Event: Red v Blue" }));
    expect(await screen.findByText(`${PALETTE[5].name} (your team)`)).toBeInTheDocument();
    await waitFor(() => expect(useClashTeam.getState().team).toEqual({ eventId: 3, name: PALETTE[5].name, colors: [5] }));
  });

  it("treasure: shows clues, finders, and the place of a found spot only", async () => {
    const user = userEvent.setup();
    renderChips([hunt]);
    await user.click(await screen.findByRole("button", { name: "Event: Hunt" }));
    const panel = await screen.findByRole("dialog");
    expect(panel).toHaveTextContent("Under the bridge");
    expect(panel).toHaveTextContent("Found by Ann, Bo");
    expect(panel).toHaveTextContent("First 1 to find it: 900 droplets each");
    const places = within(panel).getAllByRole("button", { name: "Open location" });
    expect(places).toHaveLength(1);
    await user.click(places[0]);
    expect(screen.getByTestId("where")).toHaveTextContent("/?lat=1.5&lng=2.5&zoom=12");
  });

  it("hill: names the leader and shows each player's points and share", async () => {
    const user = userEvent.setup();
    const hill: ActiveGameEvent = {
      ...base,
      id: 8,
      title: "Hilltop",
      type: "hill",
      activeTiles: [{ x: 300, y: 300 }],
      play: {
        tile: { tileX: 300, tileY: 300 },
        top: [
          { userId: 1, name: "Ann", points: 1_234_567, standing: 1_480 },
          { userId: 2, name: "Bo", points: 411_523, standing: 37 },
        ],
        players: 2,
        points: 1_646_090,
        pixels: 12,
        prize: 400,
      },
    };
    renderChips([hill]);
    const chip = await screen.findByRole("button", { name: "Event: Hilltop" });
    expect(chip).toHaveTextContent("Ann · 1.2M pts");
    await user.click(chip);
    const panel = await screen.findByRole("dialog");
    expect(panel).toHaveTextContent("Ann leads");
    expect(panel).toHaveTextContent("1.2M pts · 74%");
    expect(panel).toHaveTextContent("411.5K pts · 25%");
    expect(within(panel).getByTitle("1,234,567 points")).toBeInTheDocument();
    expect(panel).toHaveTextContent("400 droplets are shared by points");
    expect(panel).toHaveTextContent("Painting over other players is allowed in this event's area");
    // Pixels shows how many of each leader's pixels stand on the tile, and the choice is kept.
    await user.click(within(panel).getByRole("radio", { name: "Pixels" }));
    expect(panel).toHaveTextContent("1,480 px");
    expect(panel).toHaveTextContent("37 px");
    expect(panel).not.toHaveTextContent("1.2M pts");
    expect(useHillUnit.getState().unit).toBe("pixels");
  });

  it("lists a colour-limited event's colours, and a click picks one", async () => {
    const user = userEvent.setup();
    renderChips([{ ...base, id: 12, title: "Two tones", paintColors: [5, 7] }]);
    await user.click(await screen.findByRole("button", { name: "Event: Two tones" }));
    const panel = await screen.findByRole("dialog");
    expect(panel).toHaveTextContent("Only these colours can be painted here, owned or not");
    await user.click(within(panel).getByRole("button", { name: "Paint with Red" }));
    expect(usePaintQueue.getState().selectedColor).toBe(7);
    expect(within(panel).getByRole("button", { name: "Paint with Red" })).toHaveAttribute("aria-pressed", "true");
  });

  it("hides a chip from the bar, and its notification switch brings it back", async () => {
    const user = userEvent.setup();
    renderChips([{ ...base, id: 9, title: "Hilltop" }]);
    await user.click(await screen.findByRole("button", { name: "Event: Hilltop" }));
    await user.click(await screen.findByRole("button", { name: "Hide from the event bar" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Event: Hilltop" })).toBeNull());
    expect(useEventChipHidden.getState().hidden).toContain(9);
    act(() => useEventChipHidden.getState().setShown(9, true));
    expect(await screen.findByRole("button", { name: "Event: Hilltop" })).toBeInTheDocument();
  });
});
