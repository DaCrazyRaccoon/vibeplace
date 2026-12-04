/** pages/admin/events/TypedEventForms.tsx: turning a draft into the request. */
import { describe, expect, it } from "vitest";
import type { TemplateTile } from "@/game/event-template";
import { buildTypedEvent, emptyDrafts, parsePixelInput, type TemplateDraft } from "@/pages/admin/events/TypedEventForms";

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

  it("tour: each stop keeps its own template, name, code and pool", () => {
    const drafts = emptyDrafts();
    drafts.tour.stops = [
      { title: " Paris ", code: "ABC123XYZ0", reward: "100", template: template(tile(5, 5)) },
      { title: "", code: "", reward: "", template: template(tile(9, 9), tile(10, 9)) },
    ];
    const built = buildTypedEvent("tour", drafts, []);
    if (!built.ok) throw new Error(built.problem);
    expect(built.request).toEqual({
      config: {
        stops: [
          { title: "Paris", templateCode: "ABC123XYZ0", reward: 100 },
          { title: null, templateCode: null, reward: 0 },
        ],
        completePercent: 95,
      },
    });
    expect(built.uploads.map((u) => u.stop)).toEqual([0, 1, 1]);
    drafts.tour.stops[0].code = "no!";
    expect(buildTypedEvent("tour", drafts, [])).toEqual({ ok: false, problem: "admin.events.problem.code" });
  });

  it("clash: needs tiles, two colours and a prize", () => {
    const drafts = emptyDrafts();
    const tiles = [{ x: 1, y: 2 }];
    expect(buildTypedEvent("clash", drafts, [])).toEqual({ ok: false, problem: "admin.events.problem.tiles" });
    drafts.clash.colors = [5];
    expect(buildTypedEvent("clash", drafts, tiles)).toEqual({ ok: false, problem: "admin.events.problem.teams" });
    drafts.clash.colors = [5, 9];
    expect(buildTypedEvent("clash", drafts, tiles)).toEqual({ ok: false, problem: "admin.events.problem.reward" });
    drafts.clash.prize = "400";
    expect(buildTypedEvent("clash", drafts, tiles)).toEqual({
      ok: true,
      request: { tiles, config: { teams: [{ colorId: 5 }, { colorId: 9 }], prize: 400, participation: 0, minPixels: 25 } },
      uploads: [],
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
