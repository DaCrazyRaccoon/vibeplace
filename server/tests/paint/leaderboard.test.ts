import { afterAll, beforeAll, describe, expect, it, vi, type MockInstance } from "vitest";
import { createUser, ensureRegion, ensureSystemUsers, prisma, resetDb } from "../helpers/db.js";
import { UserRole } from "../../src/types/index.js";
import { leaderboardService } from "../../src/services/leaderboard.js";
import { ensureTileRow, utcMidnight } from "./helpers.js";

const DAY = 86_400_000;

type Drain = MockInstance<() => Promise<void>>;

/**
 * warmupGlobalLeaderboards resolves before its background drains finish (the
 * queue is worked by several concurrent processUpdateQueue calls). The spy
 * captures every drain promise so the test can await real work instead of
 * sleeping.
 */
async function settle(drain: Drain): Promise<void> {
	let seen = 0;
	for (let round = 0; round < 40; round++) {
		const fresh = drain.mock.results.slice(seen);
		seen = drain.mock.results.length;
		if (fresh.length > 0) {
			await Promise.all(fresh.map(r => r.value));
			continue;
		}
		if (leaderboardService.getStats().queueSize === 0) return;
		await (leaderboardService as unknown as { processUpdateQueue(): Promise<void> }).processUpdateQueue();
	}
	throw new Error("leaderboard queue did not settle");
}

describe("services/leaderboard on a tiny dataset", () => {
	// The service reads "today" from the clock (audit T-22). The clock is
	// pinned to noon UTC of the day the file starts and keeps running from
	// there, so a run across midnight cannot move the day between the seed
	// below and the board queries.
	const real = new Date();
	const now = new Date(Date.UTC(real.getUTCFullYear(), real.getUTCMonth(), real.getUTCDate(), 12));
	const today = utcMidnight(now);
	const longAgo = new Date(now.getTime() - 60 * DAY);
	const joinedAt = new Date(now.getTime() - 10 * DAY);
	const beforeJoin = new Date(now.getTime() - 20 * DAY);

	let alice: { id: number; name: string };
	let bob: { id: number; name: string };
	let carol: { id: number; name: string };
	let dave: { id: number; name: string };
	let admin: { id: number; name: string };
	let alpha: { id: number };
	let beta: { id: number };
	let regionA: { id: number };
	let regionB: { id: number };
	let regionC: { id: number };
	let regionD: { id: number };
	let drain: Drain;

	const regionEntry = (region: { id: number }, name: string, cityId: number, number: number, countryId: number, pixelsPainted: number) => ({
		id: region.id, name, pixelsPainted, cityId, number, countryId, lastLatitude: cityId, lastLongitude: cityId
	});

	beforeAll(async () => {
		vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
		vi.setSystemTime(now);
		await resetDb();
		await ensureSystemUsers();
		await ensureRegion();

		alpha = await prisma.alliance.create({ data: { name: "Alpha", pixelsPainted: 150 } });
		beta = await prisma.alliance.create({ data: { name: "Beta", pixelsPainted: 30 } });
		await prisma.alliance.create({ data: { name: "Gamma", pixelsPainted: 0 } });

		alice = await createUser({ name: "lb_alice", pixelsPainted: 100 });
		bob = await createUser({ name: "lb_bob", pixelsPainted: 50 });
		carol = await createUser({ name: "lb_carol", pixelsPainted: 70 });
		dave = await createUser({ name: "lb_dave", pixelsPainted: 30 });
		// Staff rank like anyone else; this admin has no stats rows, so it shows on the all-time player board only.
		admin = await createUser({ name: "lb_admin", role: UserRole.Admin, pixelsPainted: 999 });
		await createUser({ name: "lb_zero", pixelsPainted: 0 });
		await prisma.user.update({ where: { id: alice.id }, data: { allianceId: alpha.id, allianceJoinedAt: joinedAt } });
		await prisma.user.update({ where: { id: bob.id }, data: { allianceId: alpha.id, allianceJoinedAt: joinedAt } });
		await prisma.user.update({ where: { id: dave.id }, data: { allianceId: beta.id, allianceJoinedAt: null } });

		regionA = await prisma.region.create({ data: { cityId: 10, name: "Alpha City", number: 1, countryId: 100, latitude: 10, longitude: 10, population: 10 } });
		regionB = await prisma.region.create({ data: { cityId: 20, name: "Beta Town", number: 2, countryId: 100, latitude: 20, longitude: 20, population: 20 } });
		regionC = await prisma.region.create({ data: { cityId: 30, name: "Gamma Ville", number: 3, countryId: 200, latitude: 30, longitude: 30, population: 30 } });
		regionD = await prisma.region.create({ data: { cityId: 200, name: "Delta Port", number: 4, countryId: 300, latitude: 200, longitude: 200, population: 5 } });

		await prisma.userRegionStats.createMany({
			data: [
				{ userId: alice.id, regionCityId: 10, regionCountryId: 100, allianceId: alpha.id, timePeriod: today, pixelsPainted: 60, lastPaintedAt: now },
				{ userId: alice.id, regionCityId: 20, regionCountryId: 100, allianceId: alpha.id, timePeriod: utcMidnight(longAgo), pixelsPainted: 40, lastPaintedAt: longAgo },
				{ userId: bob.id, regionCityId: 10, regionCountryId: 100, allianceId: alpha.id, timePeriod: today, pixelsPainted: 50, lastPaintedAt: now },
				{ userId: carol.id, regionCityId: 30, regionCountryId: 200, allianceId: 0, timePeriod: today, pixelsPainted: 70, lastPaintedAt: now },
				{ userId: carol.id, regionCityId: 200, regionCountryId: 300, allianceId: 0, timePeriod: today, pixelsPainted: 5, lastPaintedAt: now }
			]
		});

		await ensureTileRow(1024, 1024);
		await prisma.pixel.createMany({
			data: [
				{ season: 0, tileX: 1024, tileY: 1024, x: 0, y: 0, colorId: 1, paintedBy: alice.id, paintedAt: now },
				{ season: 0, tileX: 1024, tileY: 1024, x: 1, y: 0, colorId: 1, paintedBy: alice.id, paintedAt: now },
				{ season: 0, tileX: 1024, tileY: 1024, x: 2, y: 0, colorId: 1, paintedBy: alice.id, paintedAt: now },
				{ season: 0, tileX: 1024, tileY: 1024, x: 3, y: 0, colorId: 1, paintedBy: alice.id, paintedAt: beforeJoin },
				{ season: 0, tileX: 1024, tileY: 1024, x: 4, y: 0, colorId: 1, paintedBy: alice.id, paintedAt: beforeJoin },
				{ season: 0, tileX: 1024, tileY: 1024, x: 5, y: 0, colorId: 1, paintedBy: bob.id, paintedAt: now },
				{ season: 0, tileX: 1024, tileY: 1024, x: 6, y: 0, colorId: 1, paintedBy: dave.id, paintedAt: now }
			]
		});

		drain = vi.spyOn(leaderboardService as unknown as { processUpdateQueue(): Promise<void> }, "processUpdateQueue");
		await leaderboardService.warmupGlobalLeaderboards();
		await settle(drain);
	}, 120_000);

	afterAll(() => {
		vi.restoreAllMocks();
		vi.useRealTimers();
	});

	describe("warmupGlobalLeaderboards", () => {
		it("processes the 16 global type/mode boards and caches each of them", () => {
			expect(leaderboardService.getStats()).toEqual({ queued: 0, processed: 16, queueSize: 0, cacheSize: 16 });
		});

		it("writes LeaderboardView rows for every board except player all-time", async () => {
			const rows = await prisma.leaderboardView.groupBy({ by: ["type", "mode"], _count: { _all: true } });
			const counts = Object.fromEntries(rows.map(r => [`${r.type}:${r.mode}`, r._count._all]));
			expect(counts).toEqual({
				"player:today": 3, "player:week": 3, "player:month": 3,
				"alliance:today": 1, "alliance:week": 1, "alliance:month": 1, "alliance:all-time": 2,
				"country:today": 3, "country:week": 3, "country:month": 3, "country:all-time": 3,
				"region:today": 3, "region:week": 3, "region:month": 3, "region:all-time": 4
			});
		});

		it("ranks view rows from 1 by pixelsPainted", async () => {
			const rows = await prisma.leaderboardView.findMany({ where: { type: "player", mode: "today" }, orderBy: { rank: "asc" } });
			expect(rows.map(r => [r.rank, r.entityId, r.pixelsPainted])).toEqual([[1, carol.id, 75], [2, alice.id, 60], [3, bob.id, 50]]);
		});
	});

	describe("initializeAllLeaderboards", () => {
		it("rebuilds the 14 view-backed boards with the same rows (delete + createMany since Batch 6, so ids may change) without touching the queue counters", async () => {
			await settle(drain);
			const before = leaderboardService.getStats();
			const snapshot = async () => (await prisma.leaderboardView.findMany({ orderBy: [{ type: "asc" }, { mode: "asc" }, { rank: "asc" }] }))
				.map(r => [r.type, r.mode, r.entityId, r.rank, r.pixelsPainted]);
			const rowsBefore = await snapshot();
			await leaderboardService.initializeAllLeaderboards();
			expect(await snapshot()).toEqual(rowsBefore);
			expect(leaderboardService.getStats()).toEqual({ ...before, cacheSize: 16 });
		});
	});

	describe("getLeaderboard player", () => {
		it("all-time reads User.pixelsPainted with staff included, alliance fields when present", async () => {
			expect(await leaderboardService.getLeaderboard("player", "all-time")).toEqual([
				{ id: admin.id, name: "lb_admin", pixelsPainted: 999, topPainter: true },
				{ id: alice.id, name: "lb_alice", allianceId: alpha.id, allianceName: "Alpha", pixelsPainted: 100 },
				{ id: carol.id, name: "lb_carol", pixelsPainted: 70 },
				{ id: bob.id, name: "lb_bob", allianceId: alpha.id, allianceName: "Alpha", pixelsPainted: 50 },
				{ id: dave.id, name: "lb_dave", allianceId: beta.id, allianceName: "Beta", pixelsPainted: 30 }
			]);
		});

		it("honours the limit", async () => {
			const entries = await leaderboardService.getLeaderboard("player", "all-time", undefined, 2);
			expect(entries.map(e => e.id)).toEqual([admin.id, alice.id]);
		});

		it("honours the limit on the view-backed boards too", async () => {
			expect((await leaderboardService.getLeaderboard("player", "today", undefined, 1)).map(e => e.id)).toEqual([carol.id]);
			expect((await leaderboardService.getLeaderboard("alliance", "all-time", undefined, 1)).map(e => e.id)).toEqual([alpha.id]);
		});

		it("today/week/month come from the view built on the UserRegionStats day buckets (timePeriod)", async () => {
			const expected = [
				{ id: carol.id, name: "lb_carol", pixelsPainted: 75 },
				{ id: alice.id, name: "lb_alice", allianceId: alpha.id, allianceName: "Alpha", pixelsPainted: 60 },
				{ id: bob.id, name: "lb_bob", allianceId: alpha.id, allianceName: "Alpha", pixelsPainted: 50 }
			];
			expect(await leaderboardService.getLeaderboard("player", "today")).toEqual(expected);
			expect(await leaderboardService.getLeaderboard("player", "week")).toEqual(expected);
			expect(await leaderboardService.getLeaderboard("player", "month")).toEqual(expected);
		});
	});

	describe("getLeaderboard alliance", () => {
		it("all-time reads Alliance.pixelsPainted directly", async () => {
			expect(await leaderboardService.getLeaderboard("alliance", "all-time")).toEqual([
				{ id: alpha.id, name: "Alpha", pixelsPainted: 150 },
				{ id: beta.id, name: "Beta", pixelsPainted: 30 }
			]);
		});

		it("time modes sum the day-bucketed stats rows of the period per alliance (Batch 9, D6)", async () => {
			// alice 60 + bob 50 today, both stamped with Alpha; the 60-day-old row is outside every window.
			const expected = [{ id: alpha.id, name: "Alpha", pixelsPainted: 110 }];
			expect(await leaderboardService.getLeaderboard("alliance", "today")).toEqual(expected);
			expect(await leaderboardService.getLeaderboard("alliance", "week")).toEqual(expected);
			expect(await leaderboardService.getLeaderboard("alliance", "month")).toEqual(expected);
		});
	});

	describe("getLeaderboard country", () => {
		it("sums UserRegionStats per country", async () => {
			expect(await leaderboardService.getLeaderboard("country", "all-time")).toEqual([
				{ id: 100, pixelsPainted: 150 },
				{ id: 200, pixelsPainted: 70 },
				{ id: 300, pixelsPainted: 5 }
			]);
			expect(await leaderboardService.getLeaderboard("country", "today")).toEqual([
				{ id: 100, pixelsPainted: 110 },
				{ id: 200, pixelsPainted: 70 },
				{ id: 300, pixelsPainted: 5 }
			]);
		});
	});

	describe("getLeaderboard country (time windows)", () => {
		it("week and month use the same timePeriod window shape as today", async () => {
			const expected = [{ id: 100, pixelsPainted: 110 }, { id: 200, pixelsPainted: 70 }, { id: 300, pixelsPainted: 5 }];
			expect(await leaderboardService.getLeaderboard("country", "week")).toEqual(expected);
			expect(await leaderboardService.getLeaderboard("country", "month")).toEqual(expected);
		});
	});

	describe("getLeaderboard region", () => {
		it("sums UserRegionStats per city and enriches with the Region row", async () => {
			expect(await leaderboardService.getLeaderboard("region", "all-time")).toEqual([
				regionEntry(regionA, "Alpha City", 10, 1, 100, 110),
				regionEntry(regionC, "Gamma Ville", 30, 3, 200, 70),
				regionEntry(regionB, "Beta Town", 20, 2, 100, 40),
				regionEntry(regionD, "Delta Port", 200, 4, 300, 5)
			]);
			expect(await leaderboardService.getLeaderboard("region", "today")).toEqual([
				regionEntry(regionA, "Alpha City", 10, 1, 100, 110),
				regionEntry(regionC, "Gamma Ville", 30, 3, 200, 70),
				regionEntry(regionD, "Delta Port", 200, 4, 300, 5)
			]);
		});

		it("week and month match today's window", async () => {
			const expected = [
				regionEntry(regionA, "Alpha City", 10, 1, 100, 110),
				regionEntry(regionC, "Gamma Ville", 30, 3, 200, 70),
				regionEntry(regionD, "Delta Port", 200, 4, 300, 5)
			];
			expect(await leaderboardService.getLeaderboard("region", "week")).toEqual(expected);
			expect(await leaderboardService.getLeaderboard("region", "month")).toEqual(expected);
		});

		it("filters by country through the stats fallback when no view row carries that entity id", async () => {
			expect(await leaderboardService.getLeaderboard("region", "all-time", 100)).toEqual([
				regionEntry(regionA, "Alpha City", 10, 1, 100, 110),
				regionEntry(regionB, "Beta Town", 20, 2, 100, 40)
			]);
			expect(await leaderboardService.getLeaderboard("region", "today", 100)).toEqual([
				regionEntry(regionA, "Alpha City", 10, 1, 100, 110)
			]);
			expect(await leaderboardService.getLeaderboard("region", "all-time", 300)).toEqual([
				regionEntry(regionD, "Delta Port", 200, 4, 300, 5)
			]);
		});

		it("returns the regions of the requested country, not the city whose id equals it (Batch 3, BUG-22)", async () => {
			// Country 200 contains Gamma Ville; the view row for city 200 (Delta Port, country 300) no longer wins.
			const rows = await leaderboardService.getLeaderboard("region", "all-time", 200);
			expect(rows.map(r => r.name)).toEqual(["Gamma Ville"]);
			expect(rows[0]).toMatchObject({ id: regionC.id, cityId: 30, countryId: 200 });
		});

	});

	describe("getLeaderboard regionPlayers / regionAlliances (real-time)", () => {
		it("lists players of a city from UserRegionStats with alliance fields always present", async () => {
			expect(await leaderboardService.getLeaderboard("regionPlayers", "all-time", 10)).toEqual([
				{ id: alice.id, name: "lb_alice", pixelsPainted: 60, allianceId: alpha.id, allianceName: "Alpha" },
				{ id: bob.id, name: "lb_bob", pixelsPainted: 50, allianceId: alpha.id, allianceName: "Alpha" }
			]);
			expect(await leaderboardService.getLeaderboard("regionPlayers", "all-time", 30)).toEqual([
				{ id: carol.id, name: "lb_carol", pixelsPainted: 70, allianceId: 0, allianceName: "" }
			]);
		});

		it("uses the day-bucketed UserRegionStats rows for today/week/month (Batch 6, D15)", async () => {
			const expected = [
				{ id: alice.id, name: "lb_alice", pixelsPainted: 60, allianceId: alpha.id, allianceName: "Alpha" },
				{ id: bob.id, name: "lb_bob", pixelsPainted: 50, allianceId: alpha.id, allianceName: "Alpha" }
			];
			expect(await leaderboardService.getLeaderboard("regionPlayers", "today", 10)).toEqual(expected);
			expect(await leaderboardService.getLeaderboard("regionPlayers", "week", 10)).toEqual(expected);
			expect(await leaderboardService.getLeaderboard("regionPlayers", "month", 10)).toEqual(expected);
		});

		it("honours the limit for regionPlayers", async () => {
			const entries = await leaderboardService.getLeaderboard("regionPlayers", "all-time", 10, 1);
			expect(entries.map(e => e.id)).toEqual([alice.id]);
		});

		it("lists alliances of a city with an empty picture", async () => {
			const expected = [{ id: alpha.id, name: "Alpha", pixelsPainted: 110, allianceId: alpha.id, allianceName: "Alpha", picture: "" }];
			expect(await leaderboardService.getLeaderboard("regionAlliances", "all-time", 10)).toEqual(expected);
			expect(await leaderboardService.getLeaderboard("regionAlliances", "today", 10)).toEqual(expected);
		});

		it("answers an empty list for a city without stats, without an entity id, or without alliance members", async () => {
			expect(await leaderboardService.getLeaderboard("regionPlayers", "all-time", 999)).toEqual([]);
			expect(await leaderboardService.getLeaderboard("regionPlayers", "all-time")).toEqual([]);
			expect(await leaderboardService.getLeaderboard("regionAlliances", "all-time", 30)).toEqual([]);
			expect(await leaderboardService.getLeaderboard("region", "all-time", 999)).toEqual([]);
			await settle(drain);
		});
	});

	describe("invalidateLeaderboard and getStats", () => {
		it("queues and counts only global boards; a per-entity key queues nothing (Batch 2, X-15)", async () => {
			await settle(drain);
			const before = leaderboardService.getStats();

			// Up to Batch 2 each of these queued a key (and a global rebuild).
			await leaderboardService.invalidateLeaderboard("regionPlayers", "today", 10);
			await leaderboardService.invalidateLeaderboard("region", undefined, 100);
			const perEntity = leaderboardService.getStats();
			expect(perEntity.queued).toBe(before.queued);
			expect(perEntity.queueSize).toBe(before.queueSize);

			await leaderboardService.invalidateLeaderboard("region");
			await settle(drain);
			const after = leaderboardService.getStats();
			expect(after.queued).toBe(before.queued + 1);
			expect(after.queueSize).toBe(0);
			expect(after.processed).toBe(before.processed + 1);
		});
	});
});
