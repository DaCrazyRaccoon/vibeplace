import { beforeAll, describe, expect, it } from "vitest";
import { agent } from "../helpers/app.js";
import { createUser, ensureRegion, ensureSystemUsers, prisma, resetDb } from "../helpers/db.js";
import { UserRole } from "../../src/types/index.js";
import { clearTables, utcMidnight } from "./helpers.js";
import { createPainter, getUser, nextTile, paint } from "../paint/helpers.js";

/*
 * The leaderboard service keeps a process-wide memory cache (60 s) and a
 * background update queue that rewrites LeaderboardView rows AFTER a request
 * answered with an empty board. Tests that read a view-backed key therefore
 * run before any test that can queue an update for that key, and the
 * "empty board" cases are the last describe of this file.
 */

beforeAll(async () => {
	await resetDb();
	await ensureSystemUsers();
	await ensureRegion();
});

let regionCounter = 0;

async function createRegion(input: { cityId: number; countryId: number; name?: string; population?: number }) {
	regionCounter += 1;
	return prisma.region.create({
		data: {
			cityId: input.cityId,
			name: input.name ?? `Region${input.cityId}`,
			number: regionCounter,
			countryId: input.countryId,
			latitude: 10 + regionCounter * 0.01,
			longitude: 20 + regionCounter * 0.01,
			population: input.population ?? 100
		}
	});
}

async function stats(input: {
	userId: number;
	cityId: number;
	countryId: number;
	allianceId?: number | null;
	pixels: number;
	lastPaintedAt?: Date;
	timePeriod?: Date;
}) {
	// A stats row's lastPaintedAt lies in its timePeriod day, as the paint path
	// writes them (audit P-14: the boards filter on timePeriod; the
	// 2026-09-18 production copy has no row that breaks this rule).
	const lastPaintedAt = input.lastPaintedAt ?? new Date();
	return prisma.userRegionStats.create({
		data: {
			userId: input.userId,
			regionCityId: input.cityId,
			regionCountryId: input.countryId,
			allianceId: input.allianceId ?? 0,
			timePeriod: input.timePeriod ?? new Date(Date.UTC(lastPaintedAt.getUTCFullYear(), lastPaintedAt.getUTCMonth(), lastPaintedAt.getUTCDate())),
			pixelsPainted: input.pixels,
			lastPaintedAt
		}
	});
}

async function daily(input: {
	userId: number;
	cityId: number;
	countryId: number;
	allianceId?: number | null;
	pixels: number;
	date: Date;
}) {
	// Since Batch 6 (D15) the time-mode region boards read the day-bucketed
	// UserRegionStats rows; the daily rollup table is frozen.
	return prisma.userRegionStats.create({
		data: {
			userId: input.userId,
			regionCityId: input.cityId,
			regionCountryId: input.countryId,
			allianceId: input.allianceId ?? 0,
			timePeriod: input.date,
			lastPaintedAt: input.date,
			pixelsPainted: input.pixels
		}
	});
}

async function view(type: string, mode: string, rows: { entityId: number; pixelsPainted: number }[]) {
	await prisma.leaderboardView.createMany({
		data: rows.map((row, index) => ({ type, mode, entityId: row.entityId, rank: index + 1, pixelsPainted: row.pixelsPainted }))
	});
}

describe("mode and parameter validation", () => {
	it("answers 400 Invalid mode for an unknown mode on every global board", async () => {
		const a = await agent();
		for (const path of ["/leaderboard/player/yesterday", "/leaderboard/alliance/x", "/leaderboard/country/ALL", "/leaderboard/region/x/1", "/leaderboard/region/alliances/1/x"]) {
			const res = await a.get(path);
			expect(res.status).toBe(400);
			expect(res.body).toEqual({ error: "Invalid mode", status: 400 });
		}
	});

	it("answers 400 Invalid params for the region players board with a bad mode or city", async () => {
		const a = await agent();
		for (const path of ["/leaderboard/region/players/1/x", "/leaderboard/region/players/abc/today"]) {
			const res = await a.get(path);
			expect(res.status).toBe(400);
			expect(res.body).toEqual({ error: "Invalid params", status: 400 });
		}
	});

	it("answers 400 Invalid params for the region alliances board with a non-numeric city", async () => {
		const res = await (await agent()).get("/leaderboard/region/alliances/abc/today");
		expect(res.status).toBe(400);
		expect(res.body).toEqual({ error: "Invalid params", status: 400 });
	});

	it("needs no session", async () => {
		const res = await (await agent()).get("/leaderboard/player/all-time");
		expect(res.status).toBe(200);
	});
});

describe("GET /leaderboard/player/:mode", () => {
	it("all-time: users with pixels > 0, staff included, ordered desc, with optional fields only when set", async () => {
		await clearTables(["User"]);
		await ensureSystemUsers();
		const alliance = await prisma.alliance.create({ data: { name: "LbAll", pixelsPainted: 0 } });
		const top = await createUser({ pixelsPainted: 300 });
		await prisma.user.update({
			where: { id: top.id },
			data: { nickname: "Topper", allianceId: alliance.id, equippedFlag: 3, discord: "top#1", picture: "data:top" }
		});
		const mid = await createUser({ pixelsPainted: 200 });
		await createUser({ pixelsPainted: 0 });
		const mod = await createUser({ pixelsPainted: 900, role: UserRole.Moderator });
		const admin = await createUser({ pixelsPainted: 950, role: UserRole.Admin });

		const res = await (await agent()).get("/leaderboard/player/all-time");
		expect(res.status).toBe(200);
		expect(res.body).toEqual([
			{ id: admin.id, name: admin.name, pixelsPainted: 950 },
			{ id: mod.id, name: mod.name, pixelsPainted: 900 },
			{ id: top.id, name: "Topper", picture: "data:top", allianceId: alliance.id, allianceName: "LbAll", equippedFlag: 3, discord: "top#1", pixelsPainted: 300 },
			{ id: mid.id, name: mid.name, pixelsPainted: 200 }
		]);
	});

	it("today: reads LeaderboardView rows in rank order, enriches users, keeps staff and drops missing users", async () => {
		const a = await createUser({ pixelsPainted: 1 });
		const b = await createUser({ pixelsPainted: 1 });
		const mod = await createUser({ role: UserRole.Moderator });
		await view("player", "today", [
			{ entityId: b.id, pixelsPainted: 50 },
			{ entityId: mod.id, pixelsPainted: 40 },
			{ entityId: 424_242, pixelsPainted: 30 },
			{ entityId: a.id, pixelsPainted: 20 }
		]);
		const res = await (await agent()).get("/leaderboard/player/today");
		expect(res.status).toBe(200);
		expect(res.body).toEqual([
			{ id: b.id, name: b.name, pixelsPainted: 50 },
			{ id: mod.id, name: mod.name, pixelsPainted: 40 },
			{ id: a.id, name: a.name, pixelsPainted: 20 }
		]);
	});
});

describe("GET /leaderboard/alliance/:mode", () => {
	it("all-time: alliances with pixels > 0 ordered desc as {id, name, pixelsPainted}", async () => {
		await clearTables(["Alliance"]);
		const big = await prisma.alliance.create({ data: { name: "BigAl", pixelsPainted: 500 } });
		const small = await prisma.alliance.create({ data: { name: "SmallAl", pixelsPainted: 5 } });
		await prisma.alliance.create({ data: { name: "ZeroAl", pixelsPainted: 0 } });
		const res = await (await agent()).get("/leaderboard/alliance/all-time");
		expect(res.status).toBe(200);
		expect(res.body).toEqual([
			{ id: big.id, name: "BigAl", pixelsPainted: 500 },
			{ id: small.id, name: "SmallAl", pixelsPainted: 5 }
		]);
	});

	it("month: uses the view's pixel counts (not the alliance total) and drops unknown alliances", async () => {
		const alliance = await prisma.alliance.create({ data: { name: "MonthAl", pixelsPainted: 999 } });
		await view("alliance", "month", [{ entityId: alliance.id, pixelsPainted: 12 }, { entityId: 777_777, pixelsPainted: 11 }]);
		const res = await (await agent()).get("/leaderboard/alliance/month");
		expect(res.body).toEqual([{ id: alliance.id, name: "MonthAl", pixelsPainted: 12 }]);
	});
});

describe("GET /leaderboard/country/:mode", () => {
	it("returns the view rows as {id: countryId, pixelsPainted} without enrichment", async () => {
		await view("country", "week", [{ entityId: 33, pixelsPainted: 70 }, { entityId: 44, pixelsPainted: 60 }]);
		const res = await (await agent()).get("/leaderboard/country/week");
		expect(res.status).toBe(200);
		expect(res.body).toEqual([{ id: 33, pixelsPainted: 70 }, { id: 44, pixelsPainted: 60 }]);
	});

	it("all-time also comes from the view (no direct query for countries)", async () => {
		await view("country", "all-time", [{ entityId: 55, pixelsPainted: 1 }]);
		const res = await (await agent()).get("/leaderboard/country/all-time");
		expect(res.body).toEqual([{ id: 55, pixelsPainted: 1 }]);
	});
});

describe("GET /leaderboard/region/:mode/:country", () => {
	it("aggregates UserRegionStats per city for the country when the view is empty (all-time)", async () => {
		const u1 = await createUser();
		const u2 = await createUser();
		const r1 = await createRegion({ cityId: 5001, countryId: 501, name: "CityOne" });
		const r2 = await createRegion({ cityId: 5002, countryId: 501, name: "CityTwo" });
		await createRegion({ cityId: 5003, countryId: 502, name: "Elsewhere" });
		await stats({ userId: u1.id, cityId: 5001, countryId: 501, pixels: 10 });
		await stats({ userId: u2.id, cityId: 5001, countryId: 501, pixels: 15 });
		await stats({ userId: u1.id, cityId: 5002, countryId: 501, pixels: 40 });
		await stats({ userId: u1.id, cityId: 5003, countryId: 502, pixels: 99 });

		const res = await (await agent()).get("/leaderboard/region/all-time/501");
		expect(res.status).toBe(200);
		expect(res.body).toEqual([
			{ id: r2.id, name: "CityTwo", pixelsPainted: 40, cityId: 5002, number: r2.number, countryId: 501, lastLatitude: r2.latitude, lastLongitude: r2.longitude },
			{ id: r1.id, name: "CityOne", pixelsPainted: 25, cityId: 5001, number: r1.number, countryId: 501, lastLatitude: r1.latitude, lastLongitude: r1.longitude }
		]);
	});

	it("caches the aggregated board in memory for the (mode, country) key", async () => {
		const u = await createUser();
		const r = await createRegion({ cityId: 5101, countryId: 511 });
		await stats({ userId: u.id, cityId: 5101, countryId: 511, pixels: 3 });
		const a = await agent();
		const first = await a.get("/leaderboard/region/all-time/511");
		expect(first.body.map((e: { id: number; pixelsPainted: number }) => [e.id, e.pixelsPainted])).toEqual([[r.id, 3]]);
		await stats({ userId: (await createUser()).id, cityId: 5101, countryId: 511, pixels: 100 });
		const second = await a.get("/leaderboard/region/all-time/511");
		expect(second.body.map((e: { id: number; pixelsPainted: number }) => [e.id, e.pixelsPainted])).toEqual([[r.id, 3]]);
	});

	it("time modes keep only stats whose day bucket (timePeriod) is inside the window", async () => {
		const u = await createUser();
		const fresh = await createRegion({ cityId: 5201, countryId: 521 });
		await createRegion({ cityId: 5202, countryId: 521 });
		await stats({ userId: u.id, cityId: 5201, countryId: 521, pixels: 8, lastPaintedAt: utcMidnight(0, 60_000) });
		await stats({ userId: u.id, cityId: 5202, countryId: 521, pixels: 80, lastPaintedAt: utcMidnight(0, -60_000) });
		const res = await (await agent()).get("/leaderboard/region/today/521");
		expect(res.body.map((e: { id: number; pixelsPainted: number }) => [e.id, e.pixelsPainted])).toEqual([[fresh.id, 8]]);
	});

	it("skips cities that have no Region row", async () => {
		const u = await createUser();
		await stats({ userId: u.id, cityId: 5301, countryId: 531, pixels: 9 });
		const res = await (await agent()).get("/leaderboard/region/all-time/531");
		expect(res.body).toEqual([]);
	});

	it("clamps ?limit to 1..50 and falls back to 50 when not numeric", async () => {
		const u = await createUser();
		const r1 = await createRegion({ cityId: 5401, countryId: 541 });
		const r2 = await createRegion({ cityId: 5402, countryId: 541 });
		await stats({ userId: u.id, cityId: 5401, countryId: 541, pixels: 20 });
		await stats({ userId: u.id, cityId: 5402, countryId: 541, pixels: 10 });
		const a = await agent();
		// The first answer is cached; the cache is sliced by the later limits.
		const abc = await a.get("/leaderboard/region/all-time/541?limit=abc");
		expect(abc.body.map((e: { id: number }) => e.id)).toEqual([r1.id, r2.id]);
		const one = await a.get("/leaderboard/region/all-time/541?limit=1");
		expect(one.body.map((e: { id: number }) => e.id)).toEqual([r1.id]);
		const zero = await a.get("/leaderboard/region/all-time/541?limit=0");
		expect(zero.body.map((e: { id: number }) => e.id)).toEqual([r1.id]);
		const huge = await a.get("/leaderboard/region/all-time/541?limit=999");
		expect(huge.body).toHaveLength(2);
	});

	it("answers a country's board by country, never by a city id that equals the country id (Batch 3, BUG-22)", async () => {
		// City 561 belongs to country 8561: it answers for that country and not
		// for a country whose id happens to be 561.
		const u = await createUser();
		const r = await createRegion({ cityId: 561, countryId: 8_561, name: "Collision" });
		await stats({ userId: u.id, cityId: 561, countryId: 8_561, pixels: 4 });
		expect((await (await agent()).get("/leaderboard/region/week/561")).body).toEqual([]);
		const res = await (await agent()).get("/leaderboard/region/week/8561");
		expect(res.body).toEqual([
			{ id: r.id, name: "Collision", pixelsPainted: 4, cityId: 561, number: r.number, countryId: 8_561, lastLatitude: r.latitude, lastLongitude: r.longitude }
		]);
	});

	it("lists every city of the country, not only those in the global top-50 view (Batch 4, B-11)", async () => {
		const u = await createUser();
		const big = await createRegion({ cityId: 5701, countryId: 571, name: "BigCity" });
		const small = await createRegion({ cityId: 5702, countryId: 571, name: "SmallCity" });
		await stats({ userId: u.id, cityId: 5701, countryId: 571, pixels: 90 });
		await stats({ userId: u.id, cityId: 5702, countryId: 571, pixels: 5 });
		// Only the big city made the global view (the top 50 cities worldwide).
		await view("region", "week", [{ entityId: 5701, pixelsPainted: 90 }]);
		const res = await (await agent()).get("/leaderboard/region/week/571");
		expect(res.body.map((e: { id: number; pixelsPainted: number }) => [e.id, e.pixelsPainted])).toEqual([[big.id, 90], [small.id, 5]]);
	});

	it("a country of 0 is the client's \"every region\" value; a word or a negative id answers 400 (Batch 9)", async () => {
		const r = await createRegion({ cityId: 5601, countryId: 561_000, name: "Anywhere" });
		await view("region", "today", [{ entityId: 5601, pixelsPainted: 6 }]);
		const a = await agent();
		const all = await a.get("/leaderboard/region/today/0");
		expect(all.status).toBe(200);
		expect(all.body).toEqual([
			{ id: r.id, name: "Anywhere", pixelsPainted: 6, cityId: 5601, number: r.number, countryId: 561_000, lastLatitude: r.latitude, lastLongitude: r.longitude }
		]);
		for (const country of ["-3", "nope"]) {
			const res = await a.get(`/leaderboard/region/today/${country}`);
			expect(res.status, country).toBe(400);
			expect(res.body).toEqual({ error: "Invalid country", status: 400 });
		}
	});

	it("a country of 0 answers [] when no view row exists for the mode; a word answers 400", async () => {
		const a = await agent();
		expect((await a.get("/leaderboard/region/month/0")).body).toEqual([]);
		expect((await a.get("/leaderboard/region/month/abc")).status).toBe(400);
	});
});

describe("GET /leaderboard/region/players/:city/:mode", () => {
	it("all-time: sums UserRegionStats per user for the city; staff included; zero rows dropped", async () => {
		const alliance = await prisma.alliance.create({ data: { name: "RpAl", pixelsPainted: 1 } });
		const u1 = await createUser();
		await prisma.user.update({ where: { id: u1.id }, data: { nickname: "Uno", allianceId: alliance.id, equippedFlag: 2, discord: "uno", picture: "data:u1" } });
		const u2 = await createUser();
		const mod = await createUser({ role: UserRole.Moderator });
		const zero = await createUser();
		await stats({ userId: u1.id, cityId: 6001, countryId: 601, pixels: 5 });
		await stats({ userId: u1.id, cityId: 6001, countryId: 601, pixels: 6, timePeriod: new Date("2026-09-02T00:00:00.000Z") });
		await stats({ userId: u2.id, cityId: 6001, countryId: 601, pixels: 30 });
		await stats({ userId: mod.id, cityId: 6001, countryId: 601, pixels: 300 });
		await stats({ userId: zero.id, cityId: 6001, countryId: 601, pixels: 0 });
		await stats({ userId: u2.id, cityId: 6002, countryId: 601, pixels: 999 });

		const res = await (await agent()).get("/leaderboard/region/players/6001/all-time");
		expect(res.status).toBe(200);
		expect(res.body).toEqual([
			{ id: mod.id, name: mod.name, pixelsPainted: 300, allianceId: 0, allianceName: "" },
			{ id: u2.id, name: u2.name, pixelsPainted: 30, allianceId: 0, allianceName: "" },
			{ id: u1.id, name: "Uno", pixelsPainted: 11, allianceId: alliance.id, allianceName: "RpAl", picture: "data:u1", equippedFlag: 2, discord: "uno" }
		]);
	});

	it("resolves :city as a Region id first and uses that region's cityId", async () => {
		const u = await createUser();
		const region = await createRegion({ cityId: 6101, countryId: 611 });
		await stats({ userId: u.id, cityId: 6101, countryId: 611, pixels: 7 });
		// No stats exist for cityId == region.id, so a hit proves the id → cityId hop.
		const res = await (await agent()).get(`/leaderboard/region/players/${region.id}/all-time`);
		expect(res.body.map((e: { id: number; pixelsPainted: number }) => [e.id, e.pixelsPainted])).toEqual([[u.id, 7]]);
	});

	it("today / week / month come from the day-bucketed stats rows filtered by timePeriod (Batch 6, D15)", async () => {
		const u = await createUser();
		await daily({ userId: u.id, cityId: 6201, countryId: 621, pixels: 2, date: utcMidnight(0) });
		await daily({ userId: u.id, cityId: 6201, countryId: 621, pixels: 3, date: utcMidnight(3) });
		await daily({ userId: u.id, cityId: 6201, countryId: 621, pixels: 4, date: utcMidnight(9) });
		const a = await agent();
		const rows = (body: { id: number; pixelsPainted: number }[]) => body.map(e => [e.id, e.pixelsPainted]);
		expect(rows((await a.get("/leaderboard/region/players/6201/today")).body)).toEqual([[u.id, 2]]);
		expect(rows((await a.get("/leaderboard/region/players/6201/week")).body)).toEqual([[u.id, 5]]);
	});
});

describe("GET /leaderboard/region/alliances/:city/:mode", () => {
	it("all-time: sums UserRegionStats per alliance for the city; unknown alliances keep an empty name", async () => {
		const alliance = await prisma.alliance.create({ data: { name: "RaAl", pixelsPainted: 1 } });
		const u1 = await createUser();
		const u2 = await createUser();
		await stats({ userId: u1.id, cityId: 7001, countryId: 701, allianceId: alliance.id, pixels: 5 });
		await stats({ userId: u2.id, cityId: 7001, countryId: 701, allianceId: alliance.id, pixels: 6 });
		await stats({ userId: u2.id, cityId: 7001, countryId: 701, allianceId: 88_888, pixels: 50 });
		await stats({ userId: u1.id, cityId: 7001, countryId: 701, allianceId: 0, pixels: 500 });

		const res = await (await agent()).get("/leaderboard/region/alliances/7001/all-time");
		expect(res.status).toBe(200);
		expect(res.body).toEqual([
			{ id: 88_888, name: "", pixelsPainted: 50, allianceId: 88_888, allianceName: "", picture: "" },
			{ id: alliance.id, name: "RaAl", pixelsPainted: 11, allianceId: alliance.id, allianceName: "RaAl", picture: "" }
		]);
	});

	it("week: comes from the day-bucketed stats rows and resolves :city as a Region id first", async () => {
		const alliance = await prisma.alliance.create({ data: { name: "RaWeek", pixelsPainted: 1 } });
		const u = await createUser();
		const region = await createRegion({ cityId: 7101, countryId: 711 });
		await daily({ userId: u.id, cityId: 7101, countryId: 711, allianceId: alliance.id, pixels: 4, date: utcMidnight(2) });
		await daily({ userId: u.id, cityId: 7101, countryId: 711, allianceId: alliance.id, pixels: 9, date: utcMidnight(30) });
		const res = await (await agent()).get(`/leaderboard/region/alliances/${region.id}/week`);
		expect(res.body).toEqual([
			{ id: alliance.id, name: "RaWeek", pixelsPainted: 4, allianceId: alliance.id, allianceName: "RaWeek", picture: "" }
		]);
	});
});

describe("empty boards (these queue background rebuilds, so they run last)", () => {
	it("answers [] for a time mode with no view rows", async () => {
		const res = await (await agent()).get("/leaderboard/player/week");
		expect(res.status).toBe(200);
		expect(res.body).toEqual([]);
	});

	it("answers [] for a region players / alliances board with no stats", async () => {
		const a = await agent();
		expect((await a.get("/leaderboard/region/players/9999/all-time")).body).toEqual([]);
		expect((await a.get("/leaderboard/region/players/9999/month")).body).toEqual([]);
		expect((await a.get("/leaderboard/region/alliances/9999/all-time")).body).toEqual([]);
		expect((await a.get("/leaderboard/region/alliances/9999/today")).body).toEqual([]);
	});

	it("answers [] for a region players board with city 0 (no entity id, so no real-time query)", async () => {
		const res = await (await agent()).get("/leaderboard/region/players/0/all-time");
		expect(res.status).toBe(200);
		expect(res.body).toEqual([]);
	});

	it("answers [] for a country with no stats and no view rows", async () => {
		const res = await (await agent()).get("/leaderboard/region/today/99_999");
		expect(res.body).toEqual([]);
	});
});

describe("moderation does not count on the boards", () => {
	it("an admin erasing another player's pixels gains no pixelsPainted and no UserRegionStats", async () => {
		const tile = nextTile();
		const victim = await createPainter({ currentCharges: 30, maxCharges: 30 });
		expect((await paint(victim.agent, tile, [5, 6, 7], [1, 1, 2, 2, 3, 3])).body)
			.toEqual({ painted: 3 });
		expect((await getUser(victim.user.id)).pixelsPainted)
			.toBe(3);

		const admin = await createPainter({ role: UserRole.Admin, currentCharges: 30, maxCharges: 30, pixelsPainted: 4 });
		const res = await paint(admin.agent, tile, [0, 0], [1, 1, 2, 2]);
		expect(res.status)
			.toBe(200);
		expect(res.body)
			.toEqual({ painted: 2 });

		expect((await prisma.pixel.findMany({ where: { tileX: tile.x, tileY: tile.y } })).map(p => [p.x, p.y, p.paintedBy]))
			.toEqual([[3, 3, victim.user.id]]);
		expect((await getUser(admin.user.id)).pixelsPainted)
			.toBe(4);
		expect(await prisma.userRegionStats.count({ where: { userId: admin.user.id } }))
			.toBe(0);
		// The erased pixels leave the victim's counters instead.
		expect((await getUser(victim.user.id)).pixelsPainted)
			.toBe(1);
		const victimStats = await prisma.userRegionStats.findMany({ where: { userId: victim.user.id } });
		expect(victimStats.map(s => s.pixelsPainted))
			.toEqual([1]);
	});
});
