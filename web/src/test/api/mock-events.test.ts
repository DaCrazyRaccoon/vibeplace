/**
 * The mock's event types, played from start to payout the way the server
 * plays them (backend src/services/game-event.ts): mosaic milestones and
 * final pool, tile build steps, colour clash rule and prizes, treasure spots.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { createMockClient, resetMockDB } from "@/api/mock";
import type { OpenplaceApi } from "@/api/interface";
import { globalPixelToLngLat } from "@/game/coords";
import { ApiError, type ClashPlay, type MosaicPlay, type StopsPlay, type TreasurePlay } from "@/api/types";

let api: OpenplaceApi;

beforeEach(() => {
  resetMockDB();
  api = createMockClient();
});

async function signIn(username: string) {
  await api.logout();
  await api.login({ username, password: "any-password" });
}

const future = () => new Date(Date.now() + 86_400_000).toISOString();

/** A tile grid with `colorId` at each [x, y]. */
function grid(pixels: Array<[number, number]>, colorId = 5): Uint8Array {
  const data = new Uint8Array(1_000_000);
  for (const [x, y] of pixels) data[y * 1000 + x] = colorId;
  return data;
}

async function paint(tileX: number, tileY: number, pixels: Array<[number, number]>, colorId = 5) {
  return api.paint("s0", tileX, tileY, { colors: pixels.map(() => colorId), coords: pixels.flat() });
}

async function refusal(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(ApiError);
    return (error as ApiError).message;
  }
  throw new Error("expected a refusal");
}

const activeEvent = async () => (await api.getActiveGameEvents()).events[0];
const myDroplets = async () => (await api.getMyGameEvents()).events[0]?.droplets ?? 0;
const base = { title: "Event", endsAt: future(), lowerCooldown: false };

describe("community mosaic", () => {
  it("pays a milestone once to players holding enough correct pixels, then splits the final pool", async () => {
    await signIn("admin");
    await api.uploadGameEventTarget("up-1", 0, 300, 300, grid([[0, 0], [1, 0], [2, 0], [3, 0]]));
    const { id } = await api.createGameEvent({
      ...base,
      type: "mosaic",
      uploadId: "up-1",
      rewardDroplets: 1000,
      config: { milestones: [{ percent: 50, droplets: 100 }], minPixels: 2 },
    });
    let event = await activeEvent();
    expect(event.type).toBe("mosaic");
    expect(event.tiles).toEqual([{ x: 300, y: 300 }]);
    expect(event.activeTiles).toEqual([{ x: 300, y: 300 }]);
    expect((event.play as MosaicPlay).total).toBe(4);
    // The location is the middle of the picture (pixels 0 to 3 of the tile's first row), not of the tile.
    const [listed] = (await api.getAdminGameEvents()).events;
    const corner = globalPixelToLngLat(300_002, 300_000.5);
    expect(listed.locationLng).toBeCloseTo(corner.lng, 6);
    expect(listed.locationLat).toBeCloseTo(corner.lat, 6);

    await signIn("demo");
    await paint(300, 300, [[0, 0], [1, 0]]);
    event = await activeEvent();
    expect(event.play).toMatchObject({ percent: 50, correct: 2, milestones: [{ percent: 50, droplets: 100, reached: true }] });
    expect(await myDroplets()).toBe(100);
    // A wrong colour is no progress, and the milestone is not paid twice.
    await paint(300, 300, [[2, 0]], 9);
    expect(((await activeEvent()).play as MosaicPlay).correct).toBe(2);
    expect(await myDroplets()).toBe(100);

    await signIn("admin");
    await api.endGameEvent(id);
    const [ended] = (await api.getAdminGameEvents()).events;
    expect(ended.payouts?.participants).toEqual([
      expect.objectContaining({ name: "Demo Painter", pixels: 2, droplets: 1100 }),
    ]);
  });

  it("refuses a mosaic without an uploaded template", async () => {
    await signIn("admin");
    const message = await refusal(
      api.createGameEvent({ ...base, type: "mosaic", rewardDroplets: 0, config: { milestones: [], minPixels: 1 } }),
    );
    expect(message).toMatch(/template/i);
  });
});

describe("tile build", () => {
  it("opens the next tile when the open one is complete and pays its pool", async () => {
    await signIn("admin");
    await api.uploadGameEventTarget("up-2", 0, 400, 400, grid([[0, 0], [1, 0]]));
    await api.uploadGameEventTarget("up-2", 1, 401, 400, grid([[0, 0], [1, 0]]));
    const { id } = await api.createGameEvent({
      ...base,
      type: "tilebuild",
      uploadId: "up-2",
      rewardDroplets: 300,
      config: { stops: [{ reward: 200, templateCode: "ABC123XYZ0" }, { reward: 50, templateCode: "ABC123XYZ0" }], completePercent: 100 },
    });
    const notices = async () => (await api.getNotificationPage()).notifications.filter((n) => n.eventId === id);
    expect(await notices()).toEqual([expect.objectContaining({ title: "Event started: Event", templateCode: "ABC123XYZ0" })]);
    expect((await notices())[0].message).toContain("<strong>Open now</strong> Tile 1 of 2");
    let event = await activeEvent();
    expect(event.activeTiles).toEqual([{ x: 400, y: 400 }]);
    expect(event.play).toMatchObject({ stop: 0, stops: 2, stopReward: 200, completePercent: 100 });
    // The template of a tile that is not open yet stays hidden.
    expect(await api.getGameEventTemplateImage(id, 1, 401, 400)).toBeNull();

    await signIn("demo");
    await paint(401, 400, [[0, 0]]);
    expect(((await activeEvent()).play as StopsPlay).stop).toBe(0);
    await paint(400, 400, [[0, 0], [1, 0]]);
    event = await activeEvent();
    expect(event.play).toMatchObject({ stop: 1, stopReward: 50, doneTiles: [{ x: 400, y: 400 }] });
    expect(event.activeTiles).toEqual([{ x: 401, y: 400 }]);
    expect(await myDroplets()).toBe(200);
    // One notice for the whole build: it now names the open tile.
    const moved = await notices();
    expect(moved).toHaveLength(1);
    expect(moved[0].message).toContain("<strong>Open now</strong> Tile 2 of 2");
    expect(moved[0].message).not.toContain("Tile 1 of 2");
    expect(moved[0].read).toBe(false);

    // Ended before the last tile is done: no completion bonus.
    await signIn("admin");
    await api.endGameEvent(id);
    expect(await notices()).toEqual([]);
    const [ended] = (await api.getAdminGameEvents()).events;
    expect(ended.payouts?.participants).toEqual([expect.objectContaining({ name: "Demo Painter", droplets: 200 })]);
  });

  it("pays the completion bonus when every tile is done", async () => {
    await signIn("admin");
    await api.uploadGameEventTarget("up-3", 0, 410, 410, grid([[0, 0]]));
    await api.createGameEvent({
      ...base,
      type: "tilebuild",
      uploadId: "up-3",
      rewardDroplets: 300,
      config: { stops: [{ reward: 20 }], completePercent: 100 },
    });
    await signIn("demo");
    await paint(410, 410, [[0, 0]]);
    // The last tile ends the event at once.
    expect(await activeEvent()).toBeUndefined();
    await signIn("admin");
    const [ended] = (await api.getAdminGameEvents()).events;
    expect(ended.payouts?.participants).toEqual([expect.objectContaining({ name: "Demo Painter", droplets: 320 })]);
  });
});

describe("colour clash", () => {
  it("lets a member paint only the team colour in the area and pays winners at the end", async () => {
    await signIn("admin");
    const { id } = await api.createGameEvent({
      ...base,
      type: "clash",
      tiles: [{ x: 500, y: 500 }],
      rewardDroplets: 0,
      config: { teams: [{ colorId: 5 }, { colorId: 9 }], prize: 400, participation: 40, minPixels: 1 },
    });
    await signIn("demo");
    expect(await refusal(paint(500, 500, [[0, 0]]))).toBe("Join the colour clash to paint in its area.");
    const joined = await api.joinGameEvent(id);
    expect([5, 9]).toContain(joined.teamColorId);
    expect((await api.getMyGameEvents()).events).toEqual([
      { id, team: joined.team, teamColorId: joined.teamColorId, teamColors: [joined.teamColorId], teamName: `Team ${joined.team + 1}`, droplets: 0 },
    ]);
    const other = joined.teamColorId === 5 ? 9 : 5;
    expect(await refusal(paint(500, 500, [[0, 0]], other))).toBe(
      "Only your team colours can be painted in the colour clash area.",
    );
    await paint(500, 500, [[0, 0], [1, 0]], joined.teamColorId);
    // Outside the area the rule does not apply.
    await paint(501, 500, [[0, 0]], other);
    const play = (await activeEvent()).play as ClashPlay;
    expect(play.teams[joined.team]).toMatchObject({ colorId: joined.teamColorId, score: 2, size: 1 });

    await signIn("admin");
    await api.endGameEvent(id);
    const [ended] = (await api.getAdminGameEvents()).events;
    expect(ended.payouts?.participants).toEqual([expect.objectContaining({ name: "Demo Painter", pixels: 2, droplets: 400 })]);
  });

  it("team palettes: any of the three colours paints, scores and qualifies; other colours are refused", async () => {
    await signIn("admin");
    const { id } = await api.createGameEvent({
      ...base,
      type: "clash",
      tiles: [{ x: 500, y: 500 }],
      rewardDroplets: 0,
      config: { teams: [{ preset: "red", colorId: 7 }, { preset: "indigo", colorId: 21 }], prize: 400, participation: 40, minPixels: 3 },
    });
    const teams = ((await activeEvent()).play as ClashPlay).teams;
    expect(teams.map((team) => [team.name, team.colorId, team.colors])).toEqual([
      ["Red", 7, [6, 7, 33]],
      ["Indigo", 21, [21, 22, 46]],
    ]);
    await signIn("demo");
    const joined = await api.joinGameEvent(id);
    const mine = joined.team === 0 ? [6, 7, 33] : [21, 22, 46];
    const other = joined.team === 0 ? [21, 22, 46] : [6, 7, 33];
    expect(joined).toEqual({ success: true, team: joined.team, teamColorId: mine[joined.team === 0 ? 1 : 0], teamColors: mine, teamName: joined.team === 0 ? "Red" : "Indigo" });
    expect((await api.getMyGameEvents()).events[0]).toMatchObject({ teamColors: mine, teamName: joined.teamName });
    // One pixel of each colour, the paid one included (owned or not).
    await api.paint("s0", 500, 500, { colors: mine, coords: [0, 0, 1, 0, 2, 0] });
    for (const colorId of other) {
      expect(await refusal(paint(500, 500, [[5, 5]], colorId))).toBe("Only your team colours can be painted in the colour clash area.");
    }
    expect(await refusal(api.paint("s0", 500, 500, { colors: [mine[0], 5], coords: [6, 6, 7, 6] }))).toBe(
      "Only your team colours can be painted in the colour clash area.",
    );
    expect(((await activeEvent()).play as ClashPlay).teams[joined.team]).toMatchObject({ score: 3, size: 1 });
    await signIn("admin");
    await api.endGameEvent(id);
    const [ended] = (await api.getAdminGameEvents()).events;
    // Three pixels in three colours reach the minimum of 3 together.
    expect(ended.payouts?.participants).toEqual([expect.objectContaining({ name: "Demo Painter", pixels: 3, droplets: 400 })]);
  });

  it("team palettes: no colour in two teams, unknown palettes refused", async () => {
    await signIn("admin");
    const create = (teams: Array<Record<string, unknown>>) =>
      refusal(
        api.createGameEvent({
          ...base,
          type: "clash",
          tiles: [{ x: 1, y: 1 }],
          rewardDroplets: 0,
          config: { teams: teams as never, prize: 1, participation: 0, minPixels: 1 },
        }),
      );
    expect(await create([{ preset: "red" }, { preset: "red" }])).toBe("Two teams have the same colour");
    expect(await create([{ preset: "red" }, { colorId: 33 }])).toBe("Two teams have the same colour");
    expect(await create([{ preset: "red" }, { preset: "mauve" }])).toBe("A team palette is not known");
    expect(await create([{ colors: [1, 2, 3, 4] }, { colorId: 9 }])).toBe("A team has between 1 and 3 colours");
  });

  it("refuses fewer than two teams", async () => {
    await signIn("admin");
    const message = await refusal(
      api.createGameEvent({
        ...base,
        type: "clash",
        tiles: [{ x: 1, y: 1 }],
        rewardDroplets: 0,
        config: { teams: [{ colorId: 5 }], prize: 1, participation: 0, minPixels: 1 },
      }),
    );
    expect(message).toBe("Pick between 2 and 8 team colours");
  });
});

describe("treasure hunt", () => {
  it("keeps a spot's place secret until found and pays the first finders", async () => {
    await signIn("admin");
    const { id } = await api.createGameEvent({
      ...base,
      type: "treasure",
      rewardDroplets: 0,
      config: { spots: [{ tileX: 600, tileY: 600, x: 10, y: 10, radius: 1, clue: "Under the bridge", winners: 1, droplets: 250 }] },
    });
    // Admins never win a spot.
    await paint(600, 600, [[10, 10]]);
    await signIn("demo");
    const event = await activeEvent();
    expect(event.tiles).toEqual([]);
    expect((event.play as TreasurePlay).spots).toEqual([
      { clue: "Under the bridge", winners: 1, droplets: 250, found: false, winnerNames: [], location: null },
    ]);
    await paint(600, 600, [[50, 50]]);
    expect(await myDroplets()).toBe(0);
    await paint(600, 600, [[11, 10]]);
    // Every spot found: the hunt ends at once.
    expect(await activeEvent()).toBeUndefined();
    await signIn("admin");
    expect(await refusal(api.endGameEvent(id))).toBe("This event has already ended");
    const [ended] = (await api.getAdminGameEvents()).events;
    expect(ended.payouts?.participants).toEqual([expect.objectContaining({ name: "Demo Painter", droplets: 250 })]);
  });
});

describe("event notices", () => {
  it("names its event so the notice stays while the event runs", async () => {
    await signIn("admin");
    const { id } = await api.createGameEvent({
      ...base,
      type: "treasure",
      rewardDroplets: 0,
      config: { spots: [{ tileX: 1, tileY: 1, x: 1, y: 1, radius: 0, clue: "Here", winners: 1, droplets: 1 }] },
    });
    await signIn("demo");
    const [notice] = (await api.getNotificationPage()).notifications;
    expect(notice).toMatchObject({ title: "Event started: Event", eventId: id });
    // A treasure hunt gives no place away.
    expect(notice.location ?? null).toBeNull();
  });
});

describe("editing a running event", () => {
  it("changes texts and amounts, keeps a paid stop's pool, and refuses what the type lacks", async () => {
    await signIn("admin");
    const uploadId = crypto.randomUUID();
    await api.uploadGameEventTarget(uploadId, 0, 700, 700, grid([[0, 0]]));
    await api.uploadGameEventTarget(uploadId, 1, 701, 700, grid([[0, 0]]));
    const { id } = await api.createGameEvent({
      ...base,
      type: "tilebuild",
      rewardDroplets: 0,
      uploadId,
      config: { stops: [{ reward: 100 }, { reward: 100 }], completePercent: 100 },
    });
    await api.editGameEvent(id, { title: " Renamed ", message: "Hello", rewardDroplets: 60, stopRewards: [40, 70] });
    let event = (await api.getAdminGameEvents()).events.find((e) => e.id === id)!;
    expect(event).toMatchObject({ title: "Renamed", message: "Hello", rewardDroplets: 60 });
    expect((event.config as { stops: Array<{ reward: number }> }).stops.map((s) => s.reward)).toEqual([40, 70]);
    expect(await refusal(api.editGameEvent(id, { stopRewards: [1] }))).toBe("Give one pool per stop");
    expect(await refusal(api.editGameEvent(id, { templateCode: "ABC123XYZ0" }))).toBe("This event type has no template share code");
    expect(await refusal(api.editGameEvent(id, { prize: 5 }))).toBe("This event type has no team prizes");
    expect(await refusal(api.editGameEvent(id, { endsAt: new Date(Date.now() - 1000).toISOString() }))).toBe(
      "The end date must be in the future",
    );

    // Tile 1 completes: its pool is fixed from then on.
    await paint(700, 700, [[0, 0]]);
    await api.getActiveGameEvents();
    expect(await refusal(api.editGameEvent(id, { stopRewards: [999, 70] }))).toBe(
      "A completed stop is already paid; its pool cannot change",
    );
    await api.editGameEvent(id, { stopRewards: [40, 500] });
    event = (await api.getAdminGameEvents()).events.find((e) => e.id === id)!;
    expect((event.config as { stops: Array<{ reward: number }> }).stops[1].reward).toBe(500);

    await api.endGameEvent(id);
    expect(await refusal(api.editGameEvent(id, { title: "Late" }))).toBe("This event has already ended");
    expect(await refusal(api.editGameEvent(999, { title: "x" }))).toBe("Event not found");
  });
});

describe("ending without rewards", () => {
  it("pays nobody and marks the payout record", async () => {
    await signIn("admin");
    const { id } = await api.createGameEvent({ ...base, tiles: [{ x: 710, y: 700 }], rewardDroplets: 500 });
    await signIn("demo");
    await paint(710, 700, [[0, 0]]);
    const before = (await api.getMe()).droplets;
    await signIn("admin");
    await api.endGameEvent(id, { rewards: false });
    const event = (await api.getAdminGameEvents()).events.find((e) => e.id === id)!;
    expect(event.endedAt).not.toBeNull();
    expect(event.payouts).toEqual({ totalPixels: 0, participants: [], noRewards: true });
    await signIn("demo");
    expect((await api.getMe()).droplets).toBe(before);
    await signIn("admin");
    expect(await refusal(api.endGameEvent(id, { rewards: false }))).toBe("This event has already ended");
  });
});
