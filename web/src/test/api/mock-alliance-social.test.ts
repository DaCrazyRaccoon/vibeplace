/**
 * The mock adapter follows the alliance social contract (group A): chat,
 * activity, contributions, levels, join requests, invite limits, the public
 * page and the alliance template placement.
 * Seeded: the Owls (id 1; admin leads, demo is a member; 124,000 pixels, so
 * level 3) have three chat messages and one join request (newbie). The
 * Foxes (id 2) show their headquarters on the map.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { createMockClient, resetMockDB } from "@/api/mock";
import type { OpenplaceApi } from "@/api/interface";
import { ApiError } from "@/api/types";
import { allianceLevel, discountedCost, levelDiscount, levelProgress } from "@/game/alliance";

let api: OpenplaceApi;

beforeEach(() => {
  resetMockDB();
  api = createMockClient();
});

async function signIn(username: string) {
  await api.logout();
  await api.login({ username, password: "any-password" });
}

async function failure(promise: Promise<unknown>): Promise<ApiError> {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(ApiError);
  return error as ApiError;
}

describe("alliance levels", () => {
  it("come from the lifetime pixels and only lower the treasury prices", () => {
    expect([0, 9_999, 10_000, 124_000, 25_000_000, 99_000_000].map(allianceLevel)).toEqual([1, 1, 2, 3, 10, 10]);
    expect([1, 2, 5, 9, 10].map(levelDiscount)).toEqual([0, 5, 20, 40, 40]);
    expect(discountedCost(5000, 3)).toBe(4500);
    expect(discountedCost(5000, 1)).toBe(5000);
    expect(levelProgress(100_000, 50_000, 150_000)).toBe(0.5);
    expect(levelProgress(30_000_000, 25_000_000, null)).toBe(1);
  });

  it("are part of the alliance view, with the discounted and the base prices", async () => {
    await signIn("demo");
    const alliance = await api.getMyAlliance();
    expect(alliance).toMatchObject({ level: 3, levelStart: 50_000, nextLevelAt: 150_000, discountPercent: 10, acceptRequests: true });
    expect(alliance.costs.avatar).toBe(4500);
    expect(alliance.baseCosts?.avatar).toBe(5000);
    expect(alliance.levels).toHaveLength(10);
    expect(alliance.requests).toBeUndefined();
    await signIn("admin");
    expect((await api.getMyAlliance()).requests).toBe(1);
  });
});

describe("mock: alliance chat", () => {
  it("is for members: read, post, delete own; a leader deletes any", async () => {
    await signIn("newbie");
    expect((await failure(api.getAllianceChat())).status).toBe(403);
    await signIn("demo");
    const page = await api.getAllianceChat();
    expect(page.canModerate).toBe(false);
    expect(page.messages.map((m) => m.id)).toEqual([...page.messages.map((m) => m.id)].sort((a, b) => a - b));
    const { message } = await api.postAllianceChat("  hello owls  ");
    expect(message).toMatchObject({ body: "hello owls", name: "Demo Painter" });
    expect((await api.getMyAlliance()).chatLatestId).toBe(message.id);
    const leaders = page.messages.find((m) => m.userId !== message.userId)!;
    expect((await failure(api.deleteAllianceChatMessage(leaders.id))).status).toBe(403);
    expect(await api.deleteAllianceChatMessage(message.id)).toEqual({ success: true });
    await signIn("admin");
    expect((await api.getAllianceChat()).canModerate).toBe(true);
    const mine = (await api.postAllianceChat("x")).message;
    await signIn("demo");
    expect((await failure(api.deleteAllianceChatMessage(mine.id))).status).toBe(403);
    await signIn("admin");
    const demos = (await api.getAllianceChat()).messages.find((m) => m.userId !== mine.userId)!;
    expect(await api.deleteAllianceChatMessage(demos.id)).toEqual({ success: true });
    expect((await failure(api.deleteAllianceChatMessage(demos.id))).status).toBe(404);
  });

  it("reports a message of someone else once: a ticket about its author that keeps the text", async () => {
    await signIn("demo");
    const page = await api.getAllianceChat();
    const own = (await api.postAllianceChat("mine")).message;
    const theirs = page.messages.find((m) => m.userId !== own.userId)!;
    expect((await failure(api.reportAllianceChatMessage(own.id, { reason: "other" }))).message).toBe("You cannot report your own message");
    expect((await failure(api.reportAllianceChatMessage(999_999, { reason: "other" }))).status).toBe(404);
    expect((await failure(api.reportAllianceChatMessage(theirs.id, { reason: "ip-list" }))).status).toBe(400);
    expect((await failure(api.reportAllianceChatMessage(theirs.id, { reason: "other", notes: "n".repeat(501) }))).status).toBe(400);
    expect(await api.reportAllianceChatMessage(theirs.id, { reason: "hate-speech", notes: "  not\n okay " })).toEqual({ success: true });
    // Marked for the reporter, refused a second time.
    expect((await api.getAllianceChat()).messages.find((m) => m.id === theirs.id)?.reported).toBe(true);
    expect((await failure(api.reportAllianceChatMessage(theirs.id, { reason: "other" }))).message).toBe("You already reported this message");
    // Another message of the same player: the limit of one open report per player.
    const second = page.messages.find((m) => m.userId === theirs.userId && m.id !== theirs.id);
    if (second) expect((await failure(api.reportAllianceChatMessage(second.id, { reason: "other" }))).message).toBe("You already have an open report about this player");
    // Listed under my reports.
    const mine = await api.getMyReports();
    expect(mine.reports[0]).toMatchObject({ reportedUserId: theirs.userId, reason: "hate-speech", status: "review" });

    // The author does not see it, and deletes the message; staff still read it in the report.
    await signIn("admin");
    expect((await api.getAllianceChat()).messages.find((m) => m.id === theirs.id)?.reported).toBeUndefined();
    await api.deleteAllianceChatMessage(theirs.id);
    const queue = await api.getModeratorTickets();
    const report = queue.tickets.flatMap((ticket) => ticket.reports).find((entry) => entry.chat);
    expect(report?.chat).toEqual({ messageId: theirs.id, allianceId: 1, allianceName: expect.any(String), body: theirs.body, notes: "not okay" });
    const browse = await api.browseTickets();
    expect(browse.tickets.find((ticket) => ticket.chat)?.chat?.messageId).toBe(theirs.id);
    // A pixel report never reads as one, whatever its notes say.
    expect(queue.tickets.flatMap((ticket) => ticket.reports).filter((entry) => entry.chat)).toHaveLength(1);
  });

  it("refuses empty and too long text, and pages 50 at a time", async () => {
    await signIn("demo");
    expect((await failure(api.postAllianceChat("   "))).status).toBe(400);
    expect((await failure(api.postAllianceChat("a".repeat(301)))).status).toBe(400);
    for (let i = 0; i < 55; i++) await api.postAllianceChat(`m${i}`);
    const newest = await api.getAllianceChat();
    expect(newest.messages).toHaveLength(50);
    expect(newest.hasMore).toBe(true);
    expect(newest.messages.at(-1)!.body).toBe("m54");
    const earlier = await api.getAllianceChat(newest.messages[0]!.id);
    expect(earlier.hasMore).toBe(false);
    expect(earlier.messages.every((m) => m.id < newest.messages[0]!.id)).toBe(true);
  });

  it("refuses a suspended account", async () => {
    await signIn("griefer");
    await api.createAlliance("Gr").catch(() => {});
    const error = await api.postAllianceChat("hi").then(
      () => null,
      (e: unknown) => e as ApiError,
    );
    expect(error?.status).toBe(403);
  });
});

describe("mock: activity and contributions", () => {
  it("lists what happened, newest first, with the leader who acted", async () => {
    await signIn("admin");
    const [invite] = await api.getAllianceInvites();
    await signIn("moderator");
    await api.joinAlliance(invite!);
    const me = await api.getMe();
    await signIn("admin");
    await api.giveAllianceAdmin(me.id);
    const { entries, hasMore } = await api.getAllianceActivity();
    expect(hasMore).toBe(false);
    expect(entries.map((e) => e.id)).toEqual([...entries.map((e) => e.id)].sort((a, b) => b - a));
    expect(entries[0]).toMatchObject({ kind: "promoted", userId: me.id, byName: "Site Admin" });
    expect(entries[1]).toMatchObject({ kind: "join", userId: me.id });
    expect(entries.some((e) => e.kind === "level" && e.data.level === 3)).toBe(true);
    expect((await api.getAllianceActivity(entries.at(-1)!.id)).entries).toEqual([]);
  });

  it("gives per member the pixels of the week and the droplets given, sorted either way", async () => {
    await signIn("demo");
    await api.donateToAllianceTreasury(40);
    const week = await api.getAllianceContributions("week");
    expect(week.sort).toBe("week");
    expect(week.members).toHaveLength(2);
    for (const member of week.members) {
      expect(Object.keys(member).filter((key) => key !== "picture").sort()).toEqual(["donated", "joinedAt", "name", "role", "userId", "weekPixels"]);
    }
    expect(week.members[0]!.weekPixels).toBeGreaterThanOrEqual(week.members[1]!.weekPixels);
    const donated = await api.getAllianceContributions("donated");
    expect(donated.members[0]!.donated).toBeGreaterThanOrEqual(donated.members[1]!.donated);
    expect(donated.members.find((m) => m.name === "Demo Painter")!.donated).toBeGreaterThanOrEqual(40);
  });
});

describe("mock: invite link", () => {
  it("keeps one link; a new one stops the old; uses and limits count", async () => {
    await signIn("demo");
    expect((await failure(api.getAllianceInvite())).status).toBe(403);
    await signIn("admin");
    const first = await api.getAllianceInvite();
    expect(first).toMatchObject({ expiresAt: null, maxUses: null, uses: 0 });
    expect((await failure(api.updateAllianceInvite({ expiresInDays: 3 as never, maxUses: null }))).status).toBe(400);
    const limited = await api.updateAllianceInvite({ expiresInDays: 7, maxUses: 1 });
    expect(limited.code).toBe(first.code);
    expect(limited.maxUses).toBe(1);
    expect(Date.parse(limited.expiresAt!)).toBeGreaterThan(Date.now() + 6 * 86_400_000);

    await signIn("moderator");
    await api.joinAlliance(first.code);
    await signIn("newbie");
    const used = await failure(api.joinAlliance(first.code));
    expect(used.status).toBe(410);
    expect(used.message).toBe("This invite link has no uses left");

    await signIn("admin");
    expect((await api.getAllianceInvite()).uses).toBe(1);
    const next = await api.regenerateAllianceInvite({ expiresInDays: null, maxUses: null });
    expect(next.code).not.toBe(first.code);
    expect(next).toMatchObject({ expiresAt: null, maxUses: null, uses: 0 });
    await signIn("newbie");
    expect((await failure(api.joinAlliance(first.code))).status).toBe(404);
    expect(await api.joinAlliance(next.code)).toBeTruthy();
  });
});

describe("mock: join requests", () => {
  it("lets a player without an alliance ask, see and withdraw the request", async () => {
    await signIn("moderator");
    expect((await api.getMyAllianceJoinRequests()).requests).toEqual([]);
    expect(await api.requestToJoinAlliance(2, " hi ")).toEqual({ success: true });
    expect((await failure(api.requestToJoinAlliance(2))).status).toBe(409);
    expect((await failure(api.requestToJoinAlliance(999))).status).toBe(404);
    const mine = await api.getMyAllianceJoinRequests();
    expect(mine.max).toBe(3);
    expect(mine.requests).toMatchObject([{ allianceId: 2, name: "Foxes", message: "hi" }]);
    expect(await api.withdrawAllianceJoinRequest(2)).toEqual({ success: true });
    expect((await failure(api.withdrawAllianceJoinRequest(2))).status).toBe(404);
    await signIn("demo");
    expect((await failure(api.requestToJoinAlliance(2))).status).toBe(409);
  });

  it("lets a leader approve or decline, and turn requests off", async () => {
    await signIn("demo");
    expect((await failure(api.getAllianceJoinRequests())).status).toBe(403);
    await signIn("admin");
    const view = await api.getAllianceJoinRequests();
    expect(view.acceptRequests).toBe(true);
    expect(view.requests).toHaveLength(1);
    const asking = view.requests[0]!;
    expect(asking).toMatchObject({ name: expect.any(String), message: "I paint every evening. Can I join?" });
    expect(await api.approveAllianceJoinRequest(asking.userId)).toEqual({ success: true });
    expect((await api.getAllianceJoinRequests()).requests).toEqual([]);
    expect((await api.getAllianceActivity()).entries[0]).toMatchObject({ kind: "request-approved", userId: asking.userId, byName: "Site Admin" });
    expect((await failure(api.approveAllianceJoinRequest(asking.userId))).status).toBe(404);

    expect(await api.setAllianceAcceptRequests(false)).toEqual({ success: true, acceptRequests: false });
    expect((await api.getPublicAlliance(1)).acceptRequests).toBe(false);
    await signIn("moderator");
    expect((await failure(api.requestToJoinAlliance(1))).status).toBe(403);
    await signIn("newbie");
    expect((await api.getMe()).allianceId).toBe(1);
  });

  it("declines without a join, and refuses a removed player", async () => {
    await signIn("admin");
    const asking = (await api.getAllianceJoinRequests()).requests[0]!;
    expect(await api.declineAllianceJoinRequest(asking.userId)).toEqual({ success: true });
    expect((await failure(api.declineAllianceJoinRequest(asking.userId))).status).toBe(404);
    const demo = (await api.getAllianceMembers(0)).data.find((m) => m.name === "Demo Painter")!;
    await api.banAllianceMember(demo.id);
    await signIn("demo");
    expect((await failure(api.requestToJoinAlliance(1))).status).toBe(403);
  });
});

describe("mock: public page and template placement", () => {
  it("shows an alliance to everyone, the headquarters only when it is public", async () => {
    await api.logout();
    const owls = await api.getPublicAlliance(1);
    expect(owls).toMatchObject({ id: 1, name: "Owls", level: 3, members: 2, hq: null, acceptRequests: true });
    expect(owls.topMembers.length).toBe(2);
    expect(owls.topMembers[0]!.pixelsPainted).toBeGreaterThanOrEqual(owls.topMembers[1]!.pixelsPainted);
    const foxes = await api.getPublicAlliance(2);
    expect(foxes.hq).toEqual({ latitude: expect.any(Number), longitude: expect.any(Number) });
    expect(new Set([owls.rank, foxes.rank])).toEqual(new Set([1, 2]));
    expect((await failure(api.getPublicAlliance(999))).status).toBe(404);
  });

  it("tells a member where the template goes and remembers that they hid it", async () => {
    await signIn("newbie");
    expect((await failure(api.getAllianceTemplatePlacement())).status).toBe(403);
    await signIn("demo");
    const placement = await api.getAllianceTemplatePlacement();
    expect(placement.hidden).toBe(false);
    if (placement.template) expect(Object.keys(placement.template)).not.toContain("setBy");
    expect(await api.setAllianceTemplateHidden(true)).toEqual({ success: true, hidden: true });
    expect((await api.getAllianceTemplatePlacement()).hidden).toBe(true);
    await signIn("admin");
    expect((await api.getAllianceTemplatePlacement()).hidden).toBe(false);
  });
});
