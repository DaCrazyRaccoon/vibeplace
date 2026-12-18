/**
 * The mock of the events extra (api/mock-events-extra.ts), played the way the
 * server plays it (backend src/routes/event-extra.ts): past events, the
 * leaderboard of a running event, the template polls and the recap notice.
 * Seeded accounts: 1 admin, 2 demo, 3 moderator, 4 griefer (banned), 8 botfarm1.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { createMockClient, resetMockDB } from "@/api/mock";
import type { OpenplaceApi } from "@/api/interface";
import { ApiError } from "@/api/types";
import { parseNotificationBody } from "@/lib/notification-body";

let api: OpenplaceApi;

beforeEach(() => {
  resetMockDB();
  api = createMockClient();
});

async function signIn(username: string) {
  await api.logout();
  await api.login({ username, password: "any-password" });
}

async function refusal(promise: Promise<unknown>): Promise<ApiError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(ApiError);
    return error as ApiError;
  }
  throw new Error("expected a refusal");
}

const future = (ms = 86_400_000) => new Date(Date.now() + ms).toISOString();

/** The smallest PNG header the mock reads: signature, IHDR length and name, width, height. */
function png(width = 8, height = 8): Blob {
  const bytes = new Uint8Array(33);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(bytes.buffer).setUint32(16, width);
  new DataView(bytes.buffer).setUint32(20, height);
  return new Blob([bytes], { type: "image/png" });
}

async function startClassic(title = "Paint day") {
  await signIn("admin");
  const { id } = await api.createGameEvent({ title, tiles: [{ x: 300, y: 300 }], endsAt: future(), rewardDroplets: 1000, lowerCooldown: false });
  return id;
}

const paint = (pixels: Array<[number, number]>) => api.paint("s0", 300, 300, { colors: pixels.map(() => 5), coords: pixels.flat() });

describe("past events", () => {
  it("lists the seeded events newest first, in pages", async () => {
    const first = await api.getEventHistory(undefined, 2);
    expect(first.events.map((event) => event.title)).toEqual(["Winter mosaic", "Red against blue"]);
    expect(first.nextBefore).toBe(first.events[1].endedAt);
    const second = await api.getEventHistory(first.nextBefore!, 2);
    expect(second.events.map((event) => event.title)).toEqual(["Paint the park"]);
    expect(second.nextBefore).toBeNull();
    const mosaic = first.events[0];
    expect(mosaic).toMatchObject({ type: "mosaic", hasImage: true, hasTimelapse: false, timelapseUrl: null, participants: 4 });
    expect(mosaic.imageUrl).toMatch(/^data:image\//);
    expect(mosaic.winners.map((row) => [row.rank, row.name, row.pixels])).toEqual([
      [1, "Site Admin", 2600],
      [2, "Demo Painter", 1900],
      [3, expect.any(String), 1100],
    ]);
    expect((await refusal(api.getEventHistory(undefined, 0))).status).toBe(400);
  });

  it("gives one event with its leaderboard and the reader's own row", async () => {
    const signedOut = await api.getEventHistoryDetail(9003);
    expect(signedOut.me).toBeNull();
    expect(signedOut.leaderboard).toHaveLength(4);
    expect(signedOut.location).toEqual({ lat: 52.52, lng: 13.405, zoom: 12 });
    await signIn("demo");
    const detail = await api.getEventHistoryDetail(9003);
    expect(detail.me).toMatchObject({ rank: 2, userId: 2, pixels: 1900, droplets: 15_300 });
    expect(detail.result).toEqual({ kind: "mosaic", percent: 96.4, correct: 6200, total: 6432 });
    const clash = await api.getEventHistoryDetail(9002);
    expect(clash.result).toMatchObject({ kind: "clash", teams: [{ name: "Red", winner: true }, { name: "Blue", winner: false }] });
    expect((await refusal(api.getEventHistoryDetail(1))).status).toBe(404);
  });

  it("adds an event the mock ended, with a recap notice that links to its page", async () => {
    await signIn("admin");
    const target = new Uint8Array(1_000_000);
    for (let x = 0; x < 8; x++) target[x] = 5;
    await api.uploadGameEventTarget("up-x", 0, 300, 300, target);
    const { id } = await api.createGameEvent({
      title: "Paint day",
      endsAt: future(),
      lowerCooldown: false,
      type: "mosaic",
      uploadId: "up-x",
      rewardDroplets: 1000,
      config: { milestones: [{ percent: 100, droplets: 100 }], minPixels: 1 },
    });
    await paint([[7, 0]]);
    await signIn("demo");
    await paint([[0, 0], [1, 0], [2, 0]]);
    await signIn("admin");
    await api.endGameEvent(id);
    const page = await api.getEventHistory();
    expect(page.events[0]).toMatchObject({ id, title: "Paint day", type: "mosaic", totalPixels: 4, participants: 2, result: { kind: "mosaic", percent: 50, correct: 4, total: 8 } });
    expect(page.events[0].winners.map((row) => [row.rank, row.userId, row.pixels])).toEqual([[1, 2, 3], [2, 1, 1]]);
    expect(page.events[0].hasImage).toBe(true);

    await signIn("demo");
    const notice = (await api.getNotificationPage()).notifications.find((n) => n.title === "Event ended: Paint day" && !n.isSystem)!;
    const parts = parseNotificationBody(notice.message);
    expect(parts[0]).toMatchObject({ kind: "text" });
    expect(parts[1]).toEqual({
      kind: "fields",
      fields: [
        { label: "Rank", value: "1 of 2", rows: [] },
        { label: "Pixels", value: "3", rows: [] },
        { label: "Share", value: "75% of the event", rows: [] },
        { label: "Droplets", value: (750).toLocaleString(), rows: [] },
      ],
    });
    expect(parts[2]).toEqual({ kind: "link", to: "event", path: `/events/${id}` });
  });

  it("lets only an admin delete an ended event", async () => {
    const id = await startClassic();
    expect((await refusal(api.deleteGameEvent(id))).message).toBe("End the event before deleting it");
    await api.endGameEvent(id);
    await signIn("demo");
    expect((await refusal(api.deleteGameEvent(id))).status).toBe(403);
    await signIn("admin");
    await api.deleteGameEvent(id);
    await api.deleteGameEvent(9001);
    expect((await api.getEventHistory()).events.map((event) => event.id)).toEqual([9003, 9002]);
    expect((await refusal(api.deleteGameEvent(9001))).status).toBe(404);
    expect((await api.getAdminGameEvents()).events.some((event) => event.id === id)).toBe(false);
  });

  it("shows nothing in the empty dataset's history of its own", async () => {
    const page = await api.getEventHistory(undefined, 30);
    expect(page.events).toHaveLength(3);
  });
});

describe("leaderboard of a running event", () => {
  it("ranks the painters, shares a rank on a tie, and carries the reader's own row", async () => {
    const id = await startClassic();
    await paint([[9, 9], [9, 8]]);
    await signIn("demo");
    await paint([[0, 0], [1, 0], [2, 0]]);
    await signIn("moderator");
    await paint([[4, 4], [4, 5]]);
    const board = await api.getEventLeaderboard(id);
    expect(board).toMatchObject({ id, type: "classic", counts: "pixels", totalPixels: 7, participants: 3 });
    expect(board.players.map((row) => [row.rank, row.userId, row.pixels])).toEqual([[1, 2, 3], [2, 1, 2], [2, 3, 2]]);
    expect(board.me).toMatchObject({ rank: 2, userId: 3, pixels: 2 });
    await api.logout();
    expect((await api.getEventLeaderboard(id)).me).toBeNull();
  });

  it("answers 404 once the event ended", async () => {
    const id = await startClassic();
    await api.endGameEvent(id);
    expect((await refusal(api.getEventLeaderboard(id))).status).toBe(404);
  });
});

describe("template polls", () => {
  it("shows the counts only after the vote, and lets the vote move", async () => {
    await signIn("demo");
    let [poll] = (await api.getEventPolls()).polls;
    expect(poll).toMatchObject({ title: "Next mosaic", open: true, myVote: null, totalVotes: null });
    expect(poll.options.map((option) => option.title)).toEqual(["Fox", "Pine tree", "Heart"]);
    await api.voteEventPoll(poll.id, 2);
    [poll] = (await api.getEventPolls()).polls;
    expect(poll.myVote).toBe(2);
    expect(poll.totalVotes).toBe(4);
    expect(poll.options.map((option) => option.votes)).toEqual([2, 1, 1]);
    await api.voteEventPoll(poll.id, 3);
    [poll] = (await api.getEventPolls()).polls;
    expect(poll.totalVotes).toBe(4);
    expect(poll.options.map((option) => [option.votes, option.percent])).toEqual([[2, 50], [0, 0], [2, 50]]);
    expect((await refusal(api.voteEventPoll(poll.id, 99))).status).toBe(400);
    expect((await refusal(api.voteEventPoll(77, 1))).status).toBe(404);
  });

  it("refuses visitors, accounts with few pixels and suspended ones", async () => {
    expect((await refusal(api.voteEventPoll(1, 1))).status).toBe(401);
    expect((await api.getEventPolls()).voteBlock).toBeNull();

    await api.register({ username: "freshfox9", password: "long-password-1", email: "freshfox9@x.test", rulesAccepted: true, ageConfirmed: true });
    await signIn("freshfox9");
    expect((await api.getEventPolls()).voteBlock).toBe("pixels");
    expect((await refusal(api.voteEventPoll(1, 1))).message).toBe("Paint 100 pixels to vote");

    await signIn("griefer");
    expect((await api.getEventPolls()).voteBlock).toBe("suspended");
    expect((await refusal(api.voteEventPoll(1, 1))).status).toBe(403);
  });

  it("admin: uploads pictures, starts a poll, closes it and tells everyone the winner", async () => {
    await signIn("demo");
    expect((await refusal(api.uploadEventPollImage(png()))).status).toBe(403);
    await signIn("admin");
    expect((await refusal(api.uploadEventPollImage(new Blob(["nope"], { type: "image/png" })))).message).toBe("The picture must be a PNG");
    const a = await api.uploadEventPollImage(png(16, 8));
    const b = await api.uploadEventPollImage(png());
    expect(a).toMatchObject({ success: true, width: 16, height: 8 });
    expect((await refusal(api.createEventPoll({ title: "One", closesAt: future(), options: [{ title: "A", imageId: a.imageId }] }))).message).toBe("A poll has 2 to 6 options");
    expect((await refusal(api.createEventPoll({ title: "Past", closesAt: future(-1000), options: [{ title: "A", imageId: a.imageId }, { title: "B", imageId: b.imageId }] }))).message).toBe(
      "The closing time must be in the future",
    );
    const { id } = await api.createEventPoll({ title: " Spring ", closesAt: future(), options: [{ title: "A", imageId: a.imageId }, { title: "B", imageId: b.imageId }] });
    // A picture belongs to one poll.
    expect((await refusal(api.createEventPoll({ title: "Again", closesAt: future(), options: [{ title: "A", imageId: a.imageId }, { title: "B", imageId: b.imageId }] }))).status).toBe(400);

    const created = (await api.getAdminEventPolls()).polls.find((poll) => poll.id === id)!;
    expect(created).toMatchObject({ title: "Spring", open: true, totalVotes: 0 });
    const [first, second] = created.options;
    await api.voteEventPoll(id, second.id);
    await signIn("demo");
    await api.voteEventPoll(id, second.id);
    await signIn("moderator");
    await api.voteEventPoll(id, first.id);

    await signIn("admin");
    await api.closeEventPoll(id);
    expect((await refusal(api.closeEventPoll(id))).message).toBe("This poll is already closed");
    const closed = (await api.getAdminEventPolls()).polls.find((poll) => poll.id === id)!;
    expect(closed).toMatchObject({ open: false, winnerOptionId: second.id, totalVotes: 3 });
    expect((await refusal(api.voteEventPoll(id, first.id))).status).toBe(409);

    await signIn("demo");
    const listed = (await api.getEventPolls()).polls.find((poll) => poll.id === id)!;
    expect(listed.options.map((option) => option.votes)).toEqual([1, 2]);
    const notice = (await api.getNotificationPage()).notifications.find((n) => n.title === "Vote closed: Spring")!;
    expect(notice.isSystem).toBe(true);
    expect(parseNotificationBody(notice.message)[1]).toEqual({
      kind: "fields",
      fields: [
        { label: "Winner", value: "B", rows: [] },
        { label: "Votes", value: "2 of 3 (66.7%)", rows: [] },
      ],
    });
  });

  it("admin: deletes a poll with its votes", async () => {
    await signIn("admin");
    await api.deleteEventPoll(1);
    expect((await api.getAdminEventPolls()).polls).toEqual([]);
    expect((await api.getEventPolls()).polls).toEqual([]);
    expect((await refusal(api.deleteEventPoll(1))).status).toBe(404);
  });
});
