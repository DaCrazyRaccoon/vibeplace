/** components/map/EventChip.tsx: the chip and panel of a running typed event. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router";
import { toast } from "sonner";
import { EventChips } from "@/components/map/EventChip";
import { useEventGhost } from "@/map/event-ghost";
import { useAuthStore } from "@/stores/auth";
import type { ActiveGameEvent } from "@/api/types";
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

function renderChips(events: ActiveGameEvent[], mine: Array<{ id: number; team: number | null; teamColorId: number | null; droplets: number }> = []) {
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
  resetApiMock();
  resetStores();
  vi.clearAllMocks();
  useEventGhost.setState({ shown: true });
});

describe("EventChips", () => {
  it("shows nothing for classic events and none at all", async () => {
    const view = renderChips([classic]);
    await waitFor(() => expect(apiMock.getActiveGameEvents).toHaveBeenCalled());
    expect(view.queryByRole("button")).toBeNull();
    expect(apiMock.getMyGameEvents).not.toHaveBeenCalled();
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
    expect(useEventGhost.getState().shown).toBe(false);
    await user.click(within(panel).getByRole("button", { name: "Open location" }));
    expect(screen.getByTestId("where")).toHaveTextContent("/?lat=10&lng=20&zoom=12");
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
});
