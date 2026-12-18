/**
 * The mock adapter follows the rules of the alliance additions contract:
 * treasury, goals and missions, avatar and banner, paid headquarters steps.
 * Seeded: the Owls (admin leads, demo is a member) have 12,500 droplets in
 * the treasury, an avatar, a headquarters in Berlin that is not public, and
 * today's mission reached. The Foxes (pixelpro leads) show theirs on the map.
 * With 124,000 pixels the Owls are level 3: they pay 10% less (group A).
 */
import { beforeEach, describe, expect, it } from "vitest";
import { createMockClient, resetMockDB } from "@/api/mock";
import type { OpenplaceApi } from "@/api/interface";
import { ApiError } from "@/api/types";
import { lngLatToTilePixel } from "@/game/coords";

const PNG_1X1 =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mN4K6PyHwAFVAItNqYmzQAAAABJRU5ErkJggg==";

/** A PNG header that claims the given size (the mock reads only the header). */
function pngHeader(width: number, height: number): string {
  const bytes = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52];
  for (const value of [width, height]) bytes.push((value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255);
  bytes.push(8, 6, 0, 0, 0, 0, 0, 0, 0);
  return `data:image/png;base64,${btoa(String.fromCharCode(...bytes))}`;
}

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

describe("mock: alliance treasury", () => {
  it("moves a gift from my droplets to the treasury and logs it first", async () => {
    await signIn("demo");
    const before = await api.getMe();
    const result = await api.donateToAllianceTreasury(400);
    expect(result).toEqual({ success: true, treasury: 12_900, droplets: before.droplets - 400 });
    expect((await api.getMe()).droplets).toBe(before.droplets - 400);
    expect((await api.getMyAlliance()).treasury).toBe(12_900);
    const { entries } = await api.getAllianceTreasury();
    expect(entries[0]).toMatchObject({ userId: before.id, kind: "donate", amount: 400 });
    expect(entries).toHaveLength(4);
  });

  it.each([0, -5, 1.5, Number.NaN])("answers 400 to a gift of %s", async (amount) => {
    await signIn("demo");
    expect((await failure(api.donateToAllianceTreasury(amount))).status).toBe(400);
  });

  it("answers 403 to more than I have, and to a player in no alliance", async () => {
    await signIn("demo");
    const me = await api.getMe();
    expect((await failure(api.donateToAllianceTreasury(me.droplets + 1))).status).toBe(403);
    expect((await api.getMyAlliance()).treasury).toBe(12_500);
    await signIn("newbie");
    expect((await failure(api.donateToAllianceTreasury(1))).status).toBe(403);
    expect((await failure(api.getAllianceTreasury())).status).toBe(403);
  });

  it("keeps the 50 newest entries", async () => {
    await signIn("demo");
    for (let i = 0; i < 52; i++) await api.donateToAllianceTreasury(1);
    const { entries } = await api.getAllianceTreasury();
    expect(entries).toHaveLength(50);
    expect(new Set(entries.map((entry) => entry.id)).size).toBe(50);
  });
});

describe("mock: alliance goals", () => {
  it("computes progress from the world: pixels, members, active members and the periods", async () => {
    await signIn("demo");
    const { achievements, missions } = await api.getAllianceProgress();
    const byKey = Object.fromEntries(achievements.map((row) => [row.key, row]));
    expect(byKey["pixels-100k"]).toMatchObject({ progress: 100_000, done: true, claimed: true, reward: 1000 });
    expect(byKey["pixels-1m"]).toMatchObject({ progress: 124_000, done: false, claimed: false });
    expect(byKey["members-10"]).toMatchObject({ progress: 2, done: false });
    expect(byKey["active-5"]).toMatchObject({ progress: 2, done: false });
    const [daily, weekly] = missions;
    expect(daily).toMatchObject({ key: "daily-2k", progress: 2000, done: true, claimed: false, myPixels: 180, minPixels: 50, reward: 500 });
    expect(weekly).toMatchObject({ key: "weekly-20k", done: false, minPixels: 300, reward: 3000 });
    expect(weekly.progress).toBeGreaterThanOrEqual(2080);
    expect(new Date(daily.endsAt).getTime()).toBeGreaterThan(Date.now());
    expect(new Date(daily.endsAt).toISOString()).toMatch(/T00:00:00\.000Z$/);
    // A week ends on a Monday at 00:00 UTC.
    expect(new Date(weekly.endsAt).getUTCDay()).toBe(1);
  });

  it("pays a reached mission once per period", async () => {
    await signIn("demo");
    const before = (await api.getMe()).droplets;
    expect(await api.claimAllianceReward("daily-2k")).toEqual({ success: true, reward: 500, droplets: before + 500 });
    expect((await api.getAllianceProgress()).missions[0].claimed).toBe(true);
    expect((await failure(api.claimAllianceReward("daily-2k"))).status).toBe(409);
    expect((await api.getMe()).droplets).toBe(before + 500);
  });

  it("answers 400 to an unknown key and to a goal that is not reached, 409 to a claimed achievement", async () => {
    await signIn("demo");
    expect((await failure(api.claimAllianceReward("nope"))).status).toBe(400);
    expect((await failure(api.claimAllianceReward("weekly-20k"))).status).toBe(400);
    expect((await failure(api.claimAllianceReward("pixels-1m"))).status).toBe(400);
    expect((await failure(api.claimAllianceReward("pixels-100k"))).status).toBe(409);
  });

  it("pays an achievement once per player, whatever alliance they are in later", async () => {
    await signIn("admin");
    const before = (await api.getMe()).droplets;
    expect((await api.claimAllianceReward("pixels-100k")).droplets).toBe(before + 1000);
    expect((await failure(api.claimAllianceReward("pixels-100k"))).status).toBe(409);
  });

  it("answers 403 when my share of a mission is too small", async () => {
    // The moderator joins the Owls today and has painted nothing.
    await signIn("admin");
    const [invite] = await api.getAllianceInvites();
    await signIn("moderator");
    await api.joinAlliance(invite!);
    const daily = (await api.getAllianceProgress()).missions[0];
    expect(daily).toMatchObject({ done: true, myPixels: 0 });
    const error = await failure(api.claimAllianceReward("daily-2k"));
    expect(error.status).toBe(403);
  });

  it("answers 403 to a claim in the first 24 hours of membership", async () => {
    await signIn("admin");
    const [invite] = await api.getAllianceInvites();
    await signIn("moderator");
    await api.joinAlliance(invite!);
    const error = await failure(api.claimAllianceReward("pixels-100k"));
    expect(error.status).toBe(403);
    expect(error.message).toMatch(/24 hours/);
  });
});

describe("mock: alliance avatar and banner", () => {
  it("lets only the leader upload, and charges the treasury every time", async () => {
    await signIn("demo");
    expect((await failure(api.setAllianceImage("avatar", PNG_1X1))).status).toBe(403);
    await signIn("admin");
    const first = await api.setAllianceImage("avatar", PNG_1X1);
    expect(first).toMatchObject({ success: true, treasury: 8_000 });
    expect((await api.getMyAlliance()).avatarHash).toBe(first.hash);
    expect(api.allianceImageUrl(first.hash)).toBe(PNG_1X1);
    expect((await api.setAllianceImage("avatar", PNG_1X1)).treasury).toBe(3_500);
    const low = await failure(api.setAllianceImage("avatar", PNG_1X1));
    expect(low.status).toBe(403);
    expect(low.message).toMatch(/4500 droplets/);
    expect((await api.getAllianceTreasury()).entries.slice(0, 2).map((e) => [e.kind, e.amount])).toEqual([
      ["avatar", -4500],
      ["avatar", -4500],
    ]);
  });

  it("answers 403 to a banner the treasury cannot pay after an avatar", async () => {
    await signIn("admin");
    await api.setAllianceImage("avatar", PNG_1X1);
    expect((await failure(api.setAllianceImage("banner", PNG_1X1))).status).toBe(403);
    expect((await api.getMyAlliance()).bannerHash).toBeNull();
  });

  it("answers 400 to a bad image without charging", async () => {
    await signIn("admin");
    for (const image of [
      "not an image",
      "data:image/gif;base64,R0lGODlhAQABAAAAACw=",
      pngHeader(257, 10),
      `data:image/jpeg;base64,${"A".repeat(410_000)}`,
    ]) {
      expect((await failure(api.setAllianceImage("avatar", image))).status).toBe(400);
    }
    expect((await failure(api.setAllianceImage("banner", pngHeader(960, 321)))).status).toBe(400);
    expect((await api.setAllianceImage("banner", pngHeader(960, 320))).treasury).toBe(3_500);
  });

  it("lets the leader remove an image for free, and an admin delete one with a log line", async () => {
    await signIn("demo");
    expect((await failure(api.removeAllianceImage("avatar"))).status).toBe(403);
    await signIn("admin");
    expect((await api.getMyAlliance()).avatarHash).toBe("seedowlsavatar");
    expect((await api.getAdminAllianceFull(1)).avatarHash).toBe("seedowlsavatar");
    expect(await api.removeAllianceImage("avatar")).toEqual({ success: true });
    expect(await api.getMyAlliance()).toMatchObject({ avatarHash: null, treasury: 12_500 });

    await api.setAllianceImage("avatar", PNG_1X1);
    expect(await api.deleteAllianceImage(1, "avatar")).toEqual({ success: true });
    expect(await api.getMyAlliance()).toMatchObject({ avatarHash: null, treasury: 8_000 });
    expect((await failure(api.deleteAllianceImage(999, "avatar"))).status).toBe(404);
    await signIn("demo");
    expect((await failure(api.deleteAllianceImage(1, "banner"))).status).toBe(403);
  });
});

describe("mock: alliance headquarters", () => {
  it("charges a move, and nothing for the first headquarters", async () => {
    await signIn("admin");
    expect(await api.updateAllianceHeadquarters(48.85, 2.35)).toEqual({ success: true, treasury: 8_000 });
    expect((await api.getAllianceTreasury()).entries[0]).toMatchObject({ kind: "hq-move", amount: -4500 });
    await api.updateAllianceHeadquarters(48.86, 2.35);
    const error = await failure(api.updateAllianceHeadquarters(48.87, 2.35));
    expect(error.status).toBe(403);
    expect(error.message).toBe("The treasury needs 4500 droplets to move the headquarters");
    expect((await api.getMyAlliance()).hq).toEqual({ latitude: 48.86, longitude: 2.35 });

    await signIn("newbie");
    await api.createAlliance("Hatchlings");
    expect(await api.updateAllianceHeadquarters(1, 2)).toEqual({ success: true, treasury: 0 });
  });

  it("shows a headquarters on the map once, for the leader, when there is one", async () => {
    expect((await api.getAllianceHqs()).map((row) => row.name)).toEqual(["Foxes"]);
    await signIn("demo");
    expect((await failure(api.showAllianceHeadquarters())).status).toBe(403);
    await signIn("admin");
    expect(await api.showAllianceHeadquarters()).toEqual({ success: true, treasury: 3_500 });
    expect((await api.getMyAlliance()).hqPublic).toBe(true);
    expect((await failure(api.showAllianceHeadquarters())).status).toBe(409);
    expect(await api.getAllianceHqs()).toContainEqual({ id: 1, name: "Owls", latitude: 52.52, longitude: 13.405, avatarHash: "seedowlsavatar" });

    await signIn("newbie");
    await api.createAlliance("Hatchlings");
    expect((await failure(api.showAllianceHeadquarters())).status).toBe(400);
  });

  it("answers 403 when the treasury cannot pay for the marker", async () => {
    await signIn("admin");
    await api.updateAllianceHeadquarters(48.85, 2.35);
    const error = await failure(api.showAllianceHeadquarters());
    expect(error.status).toBe(403);
    expect((await api.getMyAlliance()).hqPublic).toBe(false);
  });

  it("pays one droplet per 20 pixels painted near the headquarters and keeps the remainder", async () => {
    await signIn("admin");
    const hq = lngLatToTilePixel(13.405, 52.52);
    const x = Math.min(hq.x, 960);
    const y = Math.min(hq.y, 990);
    const paintRow = async (row: number, length: number) => {
      const coords: number[] = [];
      for (let i = 0; i < length; i++) coords.push(x + i, y + row);
      await api.paint("s0", hq.tileX, hq.tileY, { colors: Array.from({ length }, () => 5), coords });
    };
    const start = (await api.getMe()).droplets;
    await paintRow(0, 30);
    // 30 droplets for the pixels, 1 for the first 20 near the headquarters.
    const afterFirst = (await api.getMe()).droplets;
    expect(afterFirst - start).toBe(31);
    await paintRow(1, 10);
    // The 10 kept pixels and 10 new ones make the second droplet.
    expect((await api.getMe()).droplets - afterFirst).toBe(11);
    // Erasing does not count.
    const beforeErase = (await api.getMe()).droplets;
    await api.paint("s0", hq.tileX, hq.tileY, { colors: Array.from({ length: 20 }, () => 0), coords: Array.from({ length: 40 }, (_, i) => (i % 2 === 0 ? x + i / 2 : y)) });
    expect((await api.getMe()).droplets).toBe(beforeErase);
  });
});
