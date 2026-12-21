/** components/events: the leaderboard of a running event and the template poll chip with its dialog. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { toast } from "sonner";
import { EventLeaderboard } from "@/components/events/EventLeaderboard";
import { EventPolls } from "@/components/events/EventPolls";
import { timeLeftText } from "@/components/events/event-text";
import { translate } from "@/i18n";
import { ApiError, type EventLeaderboard as Board, type EventPoll, type EventPollList } from "@/api/types";
import { useAuthStore } from "@/stores/auth";
import { useHillUnit } from "@/map/hill-unit";
import { apiMock, deferred, resetApiMock } from "./helpers/api-mock";
import { resetStores } from "./helpers/stores";

vi.mock("@/api", async () => (await import("./helpers/api-mock")).apiModule());
vi.mock("sonner", async () => (await import("./helpers/ui-mocks")).sonnerModule());

const signIn = () => useAuthStore.setState({ user: { id: 2, name: "demo" } as never });

function board(count: number, me: Board["me"] = null): Board {
  return {
    id: 5,
    type: "mosaic",
    updatedAt: "2026-12-09T10:00:00.000Z",
    totalPixels: 999,
    participants: count,
    counts: "correct",
    players: Array.from({ length: count }, (_, index) => ({ rank: index + 1, userId: 100 + index, name: `Player ${index + 1}`, pixels: 500 - index })),
    me,
  };
}

beforeEach(() => {
  resetApiMock();
  resetStores();
  vi.clearAllMocks();
});

describe("EventLeaderboard", () => {
  const show = () =>
    render(
      <MemoryRouter>
        <EventLeaderboard eventId={5} />
      </MemoryRouter>,
    );

  it("King of the hill follows the panel's choice: points or the pixels standing on the tile", async () => {
    useHillUnit.setState({ unit: "points" });
    apiMock.getEventLeaderboard.mockResolvedValue({
      ...board(0),
      type: "hill",
      counts: "points",
      players: [
        { rank: 1, userId: 100, name: "Ann", pixels: 11_369_326_871, standing: 1_480 },
        { rank: 2, userId: 101, name: "Bo", pixels: 9_261_218_946, standing: 37 },
      ],
    });
    show();
    expect(await screen.findByText("11,369,326,871")).toBeInTheDocument();
    expect(screen.getByText("Points")).toBeInTheDocument();
    act(() => useHillUnit.getState().setUnit("pixels"));
    expect(screen.getByText("Pixels on the tile")).toBeInTheDocument();
    expect(screen.getByText("1,480")).toBeInTheDocument();
    expect(screen.getByText("37")).toBeInTheDocument();
    expect(screen.queryByText("11,369,326,871")).toBeNull();
  });

  it("holds its place with skeleton rows, then lists the first ten", async () => {
    const answer = deferred<Board>();
    apiMock.getEventLeaderboard.mockReturnValue(answer.promise);
    const view = show();
    expect(screen.getByRole("heading", { name: "Leaderboard" })).toBeInTheDocument();
    expect(view.container.querySelectorAll("[data-slot=skeleton]").length).toBe(9);
    answer.resolve(board(12));
    expect(await screen.findByText("Player 1")).toBeInTheDocument();
    expect(apiMock.getEventLeaderboard).toHaveBeenCalledWith(5);
    expect(screen.getByText("Correct pixels")).toBeInTheDocument();
    expect(screen.getAllByRole("listitem")).toHaveLength(10);
    expect(screen.queryByText("Player 11")).toBeNull();
    expect(screen.getByRole("link", { name: "Player 3" })).toHaveAttribute("href", "/u/102");
  });

  it("shows the rest on request", async () => {
    const user = userEvent.setup();
    apiMock.getEventLeaderboard.mockResolvedValue(board(12));
    show();
    await user.click(await screen.findByRole("button", { name: "Show all 12" }));
    expect(screen.getAllByRole("listitem")).toHaveLength(12);
    expect(screen.queryByRole("button", { name: /Show all/ })).toBeNull();
  });

  it("pins the player's own row when it is not among those shown", async () => {
    apiMock.getEventLeaderboard.mockResolvedValue(board(12, { rank: 73, userId: 2, name: "demo", pixels: 4 }));
    show();
    const own = await screen.findByRole("list", { name: "Your rank" });
    expect(within(own).getByRole("listitem")).toHaveTextContent(/^73demo4$/);
  });

  it("marks the own row in place when it is in the list", async () => {
    apiMock.getEventLeaderboard.mockResolvedValue(board(3, { rank: 2, userId: 101, name: "Player 2", pixels: 499 }));
    show();
    await screen.findByText("Player 2");
    expect(screen.queryByRole("list", { name: "Your rank" })).toBeNull();
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
  });

  it("says when nobody painted yet", async () => {
    apiMock.getEventLeaderboard.mockResolvedValue(board(0));
    show();
    expect(await screen.findByText("No pixels yet")).toBeInTheDocument();
  });

  it("offers a retry after a failure", async () => {
    const user = userEvent.setup();
    apiMock.getEventLeaderboard.mockRejectedValueOnce(new Error("down")).mockResolvedValue(board(1));
    show();
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't load the leaderboard.");
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Player 1")).toBeInTheDocument();
  });
});

const openPoll: EventPoll = {
  id: 1,
  title: "Next mosaic",
  createdAt: "2026-12-08T00:00:00.000Z",
  closesAt: new Date(Date.now() + 2 * 86_400_000 + 60_000).toISOString(),
  closedAt: null,
  open: true,
  winnerOptionId: null,
  totalVotes: null,
  myVote: null,
  options: [
    { id: 11, title: "Fox", imageUrl: "/event/polls/1/options/11/image.png", width: 64, height: 64, votes: null, percent: null },
    { id: 12, title: "Pine tree", imageUrl: "/event/polls/1/options/12/image.png", width: 64, height: 64, votes: null, percent: null },
  ],
};

const voted: EventPoll = {
  ...openPoll,
  totalVotes: 4,
  myVote: 12,
  options: [
    { ...openPoll.options[0], votes: 3, percent: 75 },
    { ...openPoll.options[1], votes: 1, percent: 25 },
  ],
};

const closed: EventPoll = { ...voted, open: false, closedAt: "2026-12-09T08:00:00.000Z", winnerOptionId: 11, myVote: null };

const listOf = (polls: EventPoll[], voteBlock: EventPollList["voteBlock"] = null): EventPollList => ({
  polls,
  voteBlock,
  rules: { minAccountAgeHours: 24, minPixels: 100 },
});

describe("EventPolls", () => {
  const show = () =>
    render(
      <MemoryRouter>
        <EventPolls chipClassName="chip" />
      </MemoryRouter>,
    );

  it("shows nothing without a poll", async () => {
    apiMock.getEventPolls.mockResolvedValue(listOf([]));
    const view = show();
    await waitFor(() => expect(apiMock.getEventPolls).toHaveBeenCalled());
    expect(view.queryByRole("button")).toBeNull();
  });

  it("opens the options with their pictures, the closing time and a vote button each", async () => {
    const user = userEvent.setup();
    signIn();
    apiMock.getEventPolls.mockResolvedValue(listOf([openPoll]));
    show();
    await user.click(await screen.findByRole("button", { name: "Vote for the next mosaic" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("heading", { name: "Next mosaic" })).toBeInTheDocument();
    expect(dialog).toHaveTextContent("2 days left");
    expect(dialog).toHaveTextContent(new Date(openPoll.closesAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }));
    expect(within(dialog).getByRole("img", { name: "Fox" })).toHaveAttribute("src", openPoll.options[0].imageUrl);
    expect(within(dialog).getByRole("button", { name: "Vote for Fox" })).toBeEnabled();
    expect(within(dialog).getByRole("button", { name: "Vote for Pine tree" })).toBeEnabled();
    // No counts before the vote.
    expect(dialog).not.toHaveTextContent(/\d+ votes?,/);
  });

  it("votes, confirms and then shows the counts with the own vote marked", async () => {
    const user = userEvent.setup();
    signIn();
    apiMock.getEventPolls.mockResolvedValue(listOf([openPoll]));
    apiMock.voteEventPoll.mockImplementation(async () => {
      apiMock.getEventPolls.mockResolvedValue(listOf([voted]));
      return { success: true };
    });
    show();
    await user.click(await screen.findByRole("button", { name: "Vote for the next mosaic" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Vote for Pine tree" }));
    expect(apiMock.voteEventPoll).toHaveBeenCalledWith(1, 12);
    expect(toast.success).toHaveBeenCalledWith("Voted for Pine tree");
    expect(await within(dialog).findByText("Your vote")).toBeInTheDocument();
    expect(dialog).toHaveTextContent("3 votes, 75%");
    expect(dialog).toHaveTextContent("1 vote, 25%");
    // The vote can move: the other option keeps its button.
    expect(within(dialog).getByRole("button", { name: "Vote for Fox" })).toBeEnabled();
    expect(within(dialog).queryByRole("button", { name: "Vote for Pine tree" })).toBeNull();
    expect(dialog).toHaveTextContent("You can move your vote until the poll closes.");
  });

  it("shows the server's refusal", async () => {
    const user = userEvent.setup();
    signIn();
    apiMock.getEventPolls.mockResolvedValue(listOf([openPoll]));
    apiMock.voteEventPoll.mockRejectedValue(new ApiError(409, "This poll is closed", { error: "This poll is closed" }));
    show();
    await user.click(await screen.findByRole("button", { name: "Vote for the next mosaic" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Vote for Fox" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("This poll is closed"));
  });

  it.each([
    ["new", "Accounts younger than 24 hours cannot vote."],
    ["pixels", "Paint 100 pixels to vote."],
    ["suspended", "Suspended accounts cannot vote."],
  ] as const)("says why a %s account cannot vote and offers no vote button", async (block, text) => {
    const user = userEvent.setup();
    signIn();
    apiMock.getEventPolls.mockResolvedValue(listOf([openPoll], block));
    show();
    await user.click(await screen.findByRole("button", { name: "Vote for the next mosaic" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("note")).toHaveTextContent(text);
    expect(within(dialog).queryByRole("button", { name: /Vote for/ })).toBeNull();
  });

  it("asks a visitor to sign in", async () => {
    const user = userEvent.setup();
    apiMock.getEventPolls.mockResolvedValue(listOf([openPoll]));
    show();
    await user.click(await screen.findByRole("button", { name: "Vote for the next mosaic" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/login");
    expect(within(dialog).queryByRole("button", { name: /Vote for/ })).toBeNull();
  });

  it("shows the result of a closed poll to everyone", async () => {
    const user = userEvent.setup();
    apiMock.getEventPolls.mockResolvedValue(listOf([closed]));
    show();
    await user.click(await screen.findByRole("button", { name: "Mosaic vote results" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Winner")).toBeInTheDocument();
    expect(dialog).toHaveTextContent("3 votes, 75%");
    expect(within(dialog).queryByRole("button", { name: /Vote for/ })).toBeNull();
  });
});

describe("timeLeftText", () => {
  const at = Date.parse("2026-12-09T12:00:00.000Z");
  const left = (ms: number) => timeLeftText(translate, new Date(at + ms).toISOString(), at);

  it("uses the largest unit that fits", () => {
    expect(left(3 * 86_400_000 + 5)).toBe("3 days left");
    expect(left(86_400_000)).toBe("1 day left");
    expect(left(5 * 3_600_000)).toBe("5 hours left");
    expect(left(3_600_000)).toBe("1 hour left");
    expect(left(90_000)).toBe("2 minutes left");
    expect(left(10)).toBe("1 minute left");
  });
});
