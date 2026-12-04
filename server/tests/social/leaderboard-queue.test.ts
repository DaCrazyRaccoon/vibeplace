import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { agent } from "../helpers/app.js";
import { ensureRegion, ensureSystemUsers, resetDb } from "../helpers/db.js";
import { leaderboardService, REBUILD_KEYS, type LeaderboardMode, type LeaderboardType } from "../../src/services/leaderboard.js";

/**
 * The background rebuild queue of services/leaderboard.ts (audit X-15). The
 * drain is stubbed, so nothing is rebuilt and each test reads exactly what a
 * request put in the queue.
 */

interface QueueInternals {
	processUpdateQueue(): Promise<void>;
	updateQueue: Set<string>;
}
const internals = leaderboardService as unknown as QueueInternals;

const TYPES: LeaderboardType[] = ["player", "alliance", "country", "region"];
const MODES: LeaderboardMode[] = ["today", "week", "month", "all-time"];

beforeAll(async () => {
	await resetDb();
	await ensureSystemUsers();
	await ensureRegion();
	vi.spyOn(internals, "processUpdateQueue")
		.mockResolvedValue(undefined);
});

afterAll(() => {
	vi.restoreAllMocks();
});

beforeEach(() => {
	internals.updateQueue.clear();
});

describe("leaderboard rebuild queue (Batch 2, X-15)", () => {
	it("accepts exactly the 16 global type/mode keys", () => {
		expect([...REBUILD_KEYS].sort()).toEqual(TYPES.flatMap(type => MODES.map(mode => `${type}:${mode}:all`))
			.sort());
	});

	it("an empty per-country region board queues nothing, whatever the id in the URL", async () => {
		for (const country of [5, 77, 123_456]) {
			const res = await (await agent()).get(`/leaderboard/region/today/${country}`);
			expect(res.status).toBe(200);
			expect(res.body).toEqual([]);
		}
		expect(leaderboardService.getStats().queueSize).toBe(0);
	});

	it("empty region players and region alliances boards of random ids queue nothing", async () => {
		for (const path of ["/leaderboard/region/players/424242/week", "/leaderboard/region/alliances/515151/month"]) {
			expect((await (await agent()).get(path)).status).toBe(200);
		}
		expect(leaderboardService.getStats().queueSize).toBe(0);
	});

	it("an empty global board queues its own key once", async () => {
		for (let i = 0; i < 3; i++) {
			expect((await (await agent()).get("/leaderboard/country/week")).status).toBe(200);
		}
		expect([...internals.updateQueue]).toEqual(["country:week:all"]);
	});

	it("invalidateLeaderboard: per-entity and unknown keys queue nothing and are not counted", async () => {
		const before = leaderboardService.getStats().queued;
		await leaderboardService.invalidateLeaderboard("regionPlayers", "today", 10);
		await leaderboardService.invalidateLeaderboard("regionAlliances", "week", 11);
		await leaderboardService.invalidateLeaderboard("region", "week", 7);
		await leaderboardService.invalidateLeaderboard("bogus" as LeaderboardType, "today");
		await leaderboardService.invalidateLeaderboard("player", "yearly" as LeaderboardMode);
		expect(leaderboardService.getStats()).toMatchObject({ queued: before, queueSize: 0 });
	});

	it("the queue never holds more than the 16 global boards", async () => {
		for (let round = 0; round < 3; round++) {
			for (const type of TYPES) {
				for (const mode of MODES) {
					await leaderboardService.invalidateLeaderboard(type, mode);
				}
			}
		}
		expect(leaderboardService.getStats().queueSize).toBe(16);
		expect(new Set(internals.updateQueue)).toEqual(REBUILD_KEYS);
	});
});
