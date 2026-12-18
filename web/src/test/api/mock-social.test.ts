/**
 * The mock adapter follows the Group D rules: public profiles, friends,
 * showcase, the daily streak, the wrap-up audience and the own reports.
 * Seeded (demo data set): demo (2) is friends with Pixel Pro (6, online),
 * Art Fan (7) and the owner (11), has a request from Newbie (10) and one
 * sent to the moderator (3), a 5 day streak (the alliance seed paints today)
 * and one artwork. The moderator has not painted today.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { createMockClient, resetMockDB } from "@/api/mock";
import type { OpenplaceApi } from "@/api/interface";
import { ApiError, type PublicProfile } from "@/api/types";
import { latestWrappedYear } from "@/lib/wrapped";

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

async function shown(userId: number): Promise<PublicProfile> {
  const profile = await api.getUserProfile(userId);
  if (profile.suspended) throw new Error("expected a shown profile");
  return profile;
}

describe("mock: public profile", () => {
  it("is readable signed out and hides progress and the friend state", async () => {
    await api.logout();
    const profile = await shown(2);
    expect(profile.name).toBe("Demo Painter");
    expect(profile.own).toBeUndefined();
    expect(profile.friend).toBeUndefined();
    expect(profile.achievements).toHaveLength(12);
    for (const item of profile.achievements) expect(item.progress).toBeUndefined();
    expect(profile.memberSince).toMatch(/^\d{4}-\d{2}$/);
    expect(profile.showcase.map((e) => e.title)).toEqual(["Berlin corner"]);
  });

  it("marks the own profile and adds the progress", async () => {
    await signIn("demo");
    const profile = await shown(2);
    expect(profile.own).toBe(true);
    expect(profile.friend).toBeUndefined();
    for (const item of profile.achievements) expect(typeof item.progress).toBe("number");
  });

  it("tells a signed-in visitor the friend state", async () => {
    await signIn("demo");
    expect((await shown(6)).friend).toBe("friends");
    expect((await shown(10)).friend).toBe("incoming");
    expect((await shown(3)).friend).toBe("outgoing");
    expect((await shown(8)).friend).toBe("none");
  });

  it("shows a banned account as its name alone and answers 404 to an unknown id", async () => {
    expect(await api.getUserProfile(4)).toEqual({ id: 4, name: expect.any(String), suspended: true });
    expect((await failure(api.getUserProfile(99_999))).status).toBe(404);
    expect((await failure(api.getUserProfile(0))).status).toBe(404);
  });
});

describe("mock: friends", () => {
  it("lists friends online first, then the two request lists", async () => {
    await signIn("demo");
    const view = await api.getFriends();
    expect(view.friends.map((f) => f.id)).toEqual([6, 7, 11]);
    expect(view.friends[0]!.online).toBe(true);
    expect(view.incoming.map((r) => r.id)).toEqual([10]);
    expect(view.outgoing.map((r) => r.id)).toEqual([3]);
    expect(view.limits).toEqual({ friends: 200, outgoing: 50 });
  });

  it("request, accept and remove move the pair through the states and notify", async () => {
    await signIn("demo");
    expect(await api.requestFriend(8)).toEqual({ success: true, state: "outgoing" });
    expect((await failure(api.requestFriend(8))).status).toBe(409);
    await signIn("botfarm1");
    expect((await api.getNotifications()).some((n) => n.title === "Friend request")).toBe(true);
    expect(await api.acceptFriend(2)).toEqual({ success: true, state: "friends" });
    expect((await api.getFriends()).friends.map((f) => f.id)).toEqual([2]);
    expect(await api.removeFriend(2)).toEqual({ success: true, state: "none" });
    expect((await failure(api.removeFriend(2))).status).toBe(404);
  });

  it("a request to someone who already asked makes the two friends", async () => {
    await signIn("demo");
    expect(await api.requestFriend(10)).toEqual({ success: true, state: "friends" });
  });

  it("decline drops the request; the own request is cancelled with remove", async () => {
    await signIn("demo");
    expect(await api.declineFriend(10)).toEqual({ success: true, state: "none" });
    expect((await failure(api.declineFriend(10))).status).toBe(404);
    expect(await api.removeFriend(3)).toEqual({ success: true, state: "none" });
    const view = await api.getFriends();
    expect(view.incoming).toEqual([]);
    expect(view.outgoing).toEqual([]);
  });

  it("refuses oneself, unknown and banned players, and bad ids", async () => {
    await signIn("demo");
    expect((await failure(api.requestFriend(2))).status).toBe(400);
    expect((await failure(api.requestFriend(99_999))).status).toBe(404);
    expect((await failure(api.requestFriend(4))).status).toBe(403);
    expect((await failure(api.requestFriend(1.5))).status).toBe(400);
    await api.logout();
    expect((await failure(api.getFriends())).status).toBe(401);
  });

  it("a suspended account cannot send requests", async () => {
    await signIn("timeout");
    expect((await failure(api.requestFriend(2))).status).toBe(403);
  });

  it("the privacy switches hide the online dot and close the requests", async () => {
    await signIn("pixelpro");
    expect((await api.getMe()).social).toEqual({ showOnline: true, allowFriendRequests: true });
    expect(await api.setSocialSettings({ showOnline: false, allowFriendRequests: false })).toEqual({
      success: true,
      social: { showOnline: false, allowFriendRequests: false },
    });
    expect((await failure(api.setSocialSettings({}))).status).toBe(400);
    await signIn("demo");
    expect((await api.getFriends()).friends.find((f) => f.id === 6)!.online).toBe(false);
    await signIn("botfarm1");
    expect((await shown(6)).acceptsFriendRequests).toBe(false);
    expect((await failure(api.requestFriend(6))).status).toBe(403);
  });
});

describe("mock: showcase", () => {
  const AREA = { title: "  Tower  ", x: 1_000_100, y: 600_000, w: 32, h: 64 };

  it("sets, replaces and removes a slot of the own profile", async () => {
    await signIn("demo");
    const { entry } = await api.setShowcase(1, AREA);
    expect(entry).toMatchObject({ slot: 1, title: "Tower", x: 1_000_100, y: 600_000, w: 32, h: 64 });
    expect((await shown(2)).showcase.map((e) => e.slot)).toEqual([0, 1]);
    await api.setShowcase(1, { ...AREA, title: "Second" });
    expect((await shown(2)).showcase.map((e) => e.title)).toEqual(["Berlin corner", "Second"]);
    expect(await api.removeShowcase(1)).toEqual({ success: true });
    expect((await shown(2)).showcase.map((e) => e.slot)).toEqual([0]);
  });

  it.each([
    ["slot 3", 3, AREA],
    ["an empty title", 0, { ...AREA, title: "  " }],
    ["a title of 41 characters", 0, { ...AREA, title: "x".repeat(41) }],
    ["a side of 15", 0, { ...AREA, w: 15 }],
    ["a side of 513", 0, { ...AREA, h: 513 }],
    ["a fraction", 0, { ...AREA, x: 1.5 }],
    ["an area outside the canvas", 0, { ...AREA, x: 2_048_000 }],
  ])("answers 400 to %s", async (_name, slot, req) => {
    await signIn("demo");
    expect((await failure(api.setShowcase(slot, req))).status).toBe(400);
  });

  it("needs a sign-in and refuses a suspended account", async () => {
    await api.logout();
    expect((await failure(api.setShowcase(0, AREA))).status).toBe(401);
    await signIn("timeout");
    expect((await failure(api.setShowcase(0, AREA))).status).toBe(403);
  });

  it("builds a picture of a taken slot and nothing for an empty one", () => {
    expect(api.showcaseImageUrl(2, 0, 1)).toMatch(/^data:image\/svg\+xml,/);
    expect(api.showcaseImageUrl(2, 2, 1)).toBe("");
  });
});

describe("mock: daily streak", () => {
  it("GET /me carries the streak", async () => {
    await signIn("demo");
    const { streak } = await api.getMe();
    expect(streak).toMatchObject({ current: 5, best: 5, paintedToday: true, claimedToday: false, nextReward: 250 });
    expect(streak!.rewards).toEqual([50, 100, 150, 200, 250, 300, 350]);
    expect(new Date(streak!.resetsAt).getTime()).toBeGreaterThan(Date.now());
  });

  it("refuses the claim before the first pixel of the day", async () => {
    await signIn("moderator");
    expect((await api.getMe()).streak).toMatchObject({ current: 0, paintedToday: false, nextReward: 50 });
    expect((await failure(api.claimStreak())).status).toBe(400);
  });

  it("pays the reward of the streak day once", async () => {
    await signIn("owner");
    const before = await api.getMe();
    expect(before.streak).toMatchObject({ current: 3, paintedToday: true, claimedToday: false, nextReward: 150 });
    const result = await api.claimStreak();
    expect(result).toMatchObject({ success: true, reward: 150, droplets: before.droplets + 150 });
    expect(result.streak).toMatchObject({ claimedToday: true, nextReward: 200 });
    expect((await api.getMe()).droplets).toBe(before.droplets + 150);
    expect((await failure(api.claimStreak())).status).toBe(409);
  });
});

describe("mock: wrap-up", () => {
  it("is for the owner alone", async () => {
    await signIn("demo");
    expect((await failure(api.getWrapped())).status).toBe(404);
    await signIn("admin");
    expect((await failure(api.getWrapped())).status).toBe(404);
  });

  it("gives the owner the year with twelve months that add up", async () => {
    await signIn("owner");
    const year = latestWrappedYear();
    const data = await api.getWrapped();
    expect(data.year).toBe(year);
    expect(data.months).toHaveLength(12);
    expect(data.months.reduce((a, b) => a + b, 0)).toBe(data.pixels);
    expect(data.pixels).toBeGreaterThan(0);
    // The calendar: one entry per painted day, in order, adding up to the year.
    expect(data.days.reduce((a, b) => a + b.pixels, 0)).toBe(data.pixels);
    expect(data.days).toHaveLength(data.activeDays);
    expect(data.days.every((day) => day.pixels > 0 && day.date.startsWith(`${year}-`))).toBe(true);
    expect(data.days.map((day) => day.date)).toEqual([...new Set(data.days.map((day) => day.date))].sort());
    expect(data.bestDay!.pixels).toBe(Math.max(...data.days.map((day) => day.pixels)));
    expect(data.rankedPlayers).toBeGreaterThanOrEqual(data.rank!);
    expect(data.topRegions[0]).toMatchObject({ latitude: expect.any(Number), longitude: expect.any(Number) });
    expect((await failure(api.getWrapped(2024))).status).toBe(400);
    expect((await failure(api.getWrapped(year + 1))).status).toBe(400);
  });
});

describe("mock: my reports", () => {
  it("lists the own reports newest first with a status", async () => {
    await signIn("demo");
    const image = new Blob(["x"], { type: "image/png" });
    await api.reportUser({ reportedUserId: 8, latitude: 1, longitude: 2, zoom: 12, reason: "bot", notes: "Paints a line every second.", image });
    const list = await api.getMyReports();
    expect(list.page).toBe(1);
    expect(list.pageSize).toBe(20);
    expect(list.total).toBe(list.reports.length);
    expect(list.reports[0]).toMatchObject({ reportedUserId: 8, reason: "bot", status: "review" });
    expect(Object.keys(list.reports[0]!).sort()).toEqual(["createdAt", "id", "reason", "reportedName", "reportedUserId", "status"]);
    expect((await api.getMyReports(2)).reports).toEqual([]);
    expect((await failure(api.getMyReports(0))).status).toBe(400);
  });

  it("needs a sign-in", async () => {
    await api.logout();
    expect((await failure(api.getMyReports())).status).toBe(401);
  });
});
