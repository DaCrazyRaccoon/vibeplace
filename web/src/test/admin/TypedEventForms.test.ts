/** pages/admin/events/TypedEventForms.tsx: turning a draft into the request. */
import { describe, expect, it } from "vitest";
import type { TemplateTile } from "@/game/event-template";
import { buildTypedEvent, emptyDrafts, parsePixelInput, type TemplateDraft, withShareCodes } from "@/pages/admin/events/TypedEventForms";

const tile = (tileX: number, tileY: number): TemplateTile => ({ tileX, tileY, grid: new Uint8Array(1), total: 1 });
const template = (...tiles: TemplateTile[]): TemplateDraft => ({ files: [], position: "", usePaid: false, tiles, problem: null });

describe("parsePixelInput", () => {
  it("reads a pixel copy, a tile phrase, a map link and lat, lng", () => {
    expect(parsePixelInput("[1463, 854] · 214, 55")).toEqual({ tileX: 1463, tileY: 854, x: 214, y: 55 });
    expect(parsePixelInput("tile 3,4 pixel 5,6")).toEqual({ tileX: 3, tileY: 4, x: 5, y: 6 });
    expect(parsePixelInput("https://example.org/?lat=0&lng=0")).toMatchObject({ tileX: 1024, tileY: 1024 });
    expect(parsePixelInput("48.85, 2.35")).toMatchObject({ tileX: 1037, tileY: 704 });
  });
  it("refuses what is no place", () => {
    for (const text of ["", "hello", "[9999, 1] · 1, 1", "[1, 1] · 1000, 1", "95, 2"]) expect(parsePixelInput(text)).toBeNull();
  });
});

describe("buildTypedEvent", () => {
  it("mosaic: needs a template, skips empty milestone rows, refuses a repeated percent", () => {
    const drafts = emptyDrafts();
    expect(buildTypedEvent("mosaic", drafts, [])).toEqual({ ok: false, problem: "admin.events.template.missing" });
    drafts.mosaic.template = template(tile(1, 1));
    drafts.mosaic.milestones = [
      { percent: "25", droplets: "100" },
      { percent: "50", droplets: "" },
    ];
    drafts.mosaic.minPixels = "10";
    expect(buildTypedEvent("mosaic", drafts, [])).toEqual({
      ok: true,
      request: { config: { milestones: [{ percent: 25, droplets: 100 }], minPixels: 10 } },
      uploads: [{ stop: 0, tile: drafts.mosaic.template.tiles![0] }],
      shares: [{ tiles: drafts.mosaic.template.tiles, label: null, stops: null }],
    });
    drafts.mosaic.milestones = [
      { percent: "25", droplets: "100" },
      { percent: "25", droplets: "5" },
    ];
    expect(buildTypedEvent("mosaic", drafts, [])).toEqual({ ok: false, problem: "admin.events.problem.milestoneTwice" });
    drafts.mosaic.milestones = [{ percent: "", droplets: "5" }];
    expect(buildTypedEvent("mosaic", drafts, [])).toEqual({ ok: false, problem: "admin.events.problem.milestone" });
    // A row with a percent and no amount is no milestone.
    drafts.mosaic.milestones = [{ percent: "25", droplets: "" }];
    expect(buildTypedEvent("mosaic", drafts, [])).toMatchObject({ ok: true, request: { config: { milestones: [] } } });
    drafts.mosaic.template = { ...template(), problem: "admin.events.template.badPosition" };
    expect(buildTypedEvent("mosaic", drafts, [])).toEqual({ ok: false, problem: "admin.events.template.badPosition" });
  });

  it("tile build: one stop per tile in the chosen order, the same pool each", () => {
    const drafts = emptyDrafts();
    drafts.tilebuild.template = template(tile(0, 0), tile(1, 0), tile(0, 1), tile(1, 1));
    drafts.tilebuild.reward = "500";
    drafts.tilebuild.order = "columns";
    drafts.tilebuild.completePercent = "90";
    const built = buildTypedEvent("tilebuild", drafts, []);
    if (!built.ok) throw new Error(built.problem);
    expect(built.request).toEqual({ config: { stops: [{ reward: 500 }, { reward: 500 }, { reward: 500 }, { reward: 500 }], completePercent: 90 } });
    expect(built.uploads.map((u) => [u.stop, u.tile.tileX, u.tile.tileY])).toEqual([
      [0, 0, 0],
      [1, 0, 1],
      [2, 1, 0],
      [3, 1, 1],
    ]);
    drafts.tilebuild.completePercent = "0";
    expect(buildTypedEvent("tilebuild", drafts, [])).toEqual({ ok: false, problem: "admin.events.problem.completePercent" });
  });

  it("tour: each stop keeps its own template, name and pool, and gets its own share code", () => {
    const drafts = emptyDrafts();
    drafts.tour.stops = [
      { title: " Paris ", reward: "100", template: template(tile(5, 5)) },
      { title: "", reward: "", template: template(tile(9, 9), tile(10, 9)) },
    ];
    const built = buildTypedEvent("tour", drafts, []);
    if (!built.ok) throw new Error(built.problem);
    expect(built.request).toEqual({
      config: {
        stops: [
          { title: "Paris", reward: 100 },
          { title: null, reward: 0 },
        ],
        completePercent: 95,
      },
    });
    expect(built.uploads.map((u) => u.stop)).toEqual([0, 1, 1]);
    expect(built.shares.map((s) => [s.label, s.stops, s.tiles.length])).toEqual([
      ["Paris", [0], 1],
      ["2", [1], 2],
    ]);
    expect(withShareCodes(built.request, built.shares, ["AAAAAAAAAA", null])).toEqual({
      config: {
        stops: [
          { title: "Paris", reward: 100, templateCode: "AAAAAAAAAA" },
          { title: null, reward: 0 },
        ],
        completePercent: 95,
      },
    });
  });

  it("share codes: one for a mosaic on the event, one per tile of a tile build", () => {
    const drafts = emptyDrafts();
    drafts.mosaic.template = template(tile(5, 5), tile(6, 5));
    const mosaic = buildTypedEvent("mosaic", drafts, []);
    if (!mosaic.ok) throw new Error(mosaic.problem);
    expect(mosaic.shares).toEqual([{ tiles: drafts.mosaic.template.tiles, label: null, stops: null }]);
    expect(withShareCodes(mosaic.request, mosaic.shares, ["AAAAAAAAAA"])).toEqual({ ...mosaic.request, templateCode: "AAAAAAAAAA" });
    expect(withShareCodes(mosaic.request, mosaic.shares, [null])).toEqual(mosaic.request);

    drafts.tilebuild.template = template(tile(1, 1), tile(2, 1));
    drafts.tilebuild.reward = "50";
    const build = buildTypedEvent("tilebuild", drafts, []);
    if (!build.ok) throw new Error(build.problem);
    expect(build.shares.map((s) => [s.label, s.stops, s.tiles.map((t) => t.tileX)])).toEqual([
      ["1", [0], [1]],
      ["2", [1], [2]],
    ]);
    expect(withShareCodes(build.request, build.shares, ["BBBBBBBBBB", "CCCCCCCCCC"])).toEqual({
      config: {
        stops: [
          { reward: 50, templateCode: "BBBBBBBBBB" },
          { reward: 50, templateCode: "CCCCCCCCCC" },
        ],
        completePercent: 95,
      },
    });
    expect(buildTypedEvent("clash", drafts, [])).not.toHaveProperty("shares");
  });

  it("clash: needs tiles, two teams and a prize; sends the picked palettes", () => {
    const drafts = emptyDrafts();
    const tiles = [{ x: 1, y: 2 }];
    expect(buildTypedEvent("clash", drafts, [])).toEqual({ ok: false, problem: "admin.events.problem.tiles" });
    drafts.clash.presets = ["blue"];
    expect(buildTypedEvent("clash", drafts, tiles)).toEqual({ ok: false, problem: "admin.events.problem.teams" });
    drafts.clash.presets = ["blue", "red"];
    expect(buildTypedEvent("clash", drafts, tiles)).toEqual({ ok: false, problem: "admin.events.problem.reward" });
    drafts.clash.prize = "400";
    expect(buildTypedEvent("clash", drafts, tiles)).toEqual({
      ok: true,
      request: { tiles, config: {
          // In the order of the preset list, with the colours for a reader of the request.
          teams: [
            { preset: "red", colorId: 7, colors: [6, 7, 33] },
            { preset: "blue", colorId: 19, colors: [18, 19, 20] },
          ],
          prize: 400,
          participation: 0,
          minPixels: 25,
        },
      },
      uploads: [],
      shares: [],
    });
  });

  it("treasure: checks the radius and winners of each spot", () => {
    const drafts = emptyDrafts();
    drafts.treasure.spots = [{ position: "[1, 2] · 3, 4", radius: "51", clue: "x", winners: "3", droplets: "5" }];
    expect(buildTypedEvent("treasure", drafts, [])).toEqual({ ok: false, problem: "admin.events.problem.radius" });
    drafts.treasure.spots[0].radius = "";
    drafts.treasure.spots[0].winners = "0";
    expect(buildTypedEvent("treasure", drafts, [])).toEqual({ ok: false, problem: "admin.events.problem.winners" });
    drafts.treasure.spots[0].winners = "2";
    expect(buildTypedEvent("treasure", drafts, [])).toEqual({
      ok: true,
      request: { config: { spots: [{ tileX: 1, tileY: 2, x: 3, y: 4, radius: 0, clue: "x", winners: 2, droplets: 5 }] } },
      uploads: [],
      shares: [],
    });
  });
});

describe("poolsTotal", () => {
  it("adds up the pools of a tour or tile build, and is null for other types", async () => {
    const { poolsTotal } = await import("@/pages/admin/events/TypedEventForms");
    const drafts = emptyDrafts();
    drafts.tour.stops[0].reward = "100";
    drafts.tour.stops[1].reward = "250";
    expect(poolsTotal("tour", drafts)).toBe(350);
    drafts.tilebuild.template = template(tile(1, 1), tile(2, 1), tile(3, 1));
    drafts.tilebuild.reward = "1000";
    expect(poolsTotal("tilebuild", drafts)).toBe(3000);
    expect(poolsTotal("mosaic", drafts)).toBeNull();
    expect(poolsTotal("classic", drafts)).toBeNull();
  });
});

describe("uploadWithRetry", () => {
  it("tries again while the server is away, then gives up; other errors fail at once", async () => {
    const { uploadWithRetry } = await import("@/pages/admin/events/TypedEventForms");
    const { ApiError } = await import("@/api");
    let calls = 0;
    await uploadWithRetry(async () => {
      if (++calls < 3) throw calls === 1 ? new ApiError(502, "Bad gateway") : new TypeError("Failed to fetch");
    }, [0, 0]);
    expect(calls).toBe(3);
    calls = 0;
    await expect(uploadWithRetry(async () => { calls++; throw new ApiError(503, "away"); }, [0])).rejects.toMatchObject({ status: 503 });
    expect(calls).toBe(2);
    calls = 0;
    await expect(uploadWithRetry(async () => { calls++; throw new ApiError(413, "too large"); }, [0, 0])).rejects.toMatchObject({ status: 413 });
    expect(calls).toBe(1);
  });
});

describe("evenPercents", () => {
  it("spreads the milestones evenly and always ends at 100", async () => {
    const { evenPercents } = await import("@/pages/admin/events/TypedEventForms");
    expect(evenPercents(5)).toEqual([20, 40, 60, 80, 100]);
    expect(evenPercents(3)).toEqual([33, 67, 100]);
    expect(evenPercents(1)).toEqual([100]);
    expect(evenPercents(0)).toEqual([]);
  });
});

describe("share code position", () => {
  it("writes a world pixel the way the position field reads it", async () => {
    const { positionText } = await import("@/pages/admin/events/share-import");
    const { parsePixelInput } = await import("@/pages/admin/events/TypedEventForms");
    expect(positionText(1463214, 854055)).toBe("[1463, 854] · 214, 55");
    expect(parsePixelInput(positionText(1463214, 854055))).toEqual({ tileX: 1463, tileY: 854, x: 214, y: 55 });
  });
});
