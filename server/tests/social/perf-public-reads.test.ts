import { Prisma } from "@prisma/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { agent } from "../helpers/app.js";
import { createUser, ensureRegion, ensureSystemUsers, prisma, resetDb } from "../helpers/db.js";
import { AllianceService, clearAllianceBoardCache } from "../../src/services/alliance.js";
import { RegionService } from "../../src/services/region.js";
import { leaderboardService } from "../../src/services/leaderboard.js";
import { adjustLeaderboardStats } from "../../src/services/pixel-moderation.js";
import { emitToAll, BROADCAST_BURST_STREAMS, BROADCAST_SPREAD_MAX_MS } from "../../src/services/live.js";
import { AUTOCOMPLETE_CACHE_CONTROL, AUTOCOMPLETE_RATE_LIMIT_ATTEMPTS, clearAutocompleteCache } from "../../src/routes/autocomplete.js";
import { LEADERBOARD_CACHE_CONTROL } from "../../src/routes/leaderboard.js";
import { dayBucket, startOfUtcMonth, startOfUtcWeekWindow } from "../../src/utils/day-bucket.js";
import { liveProbe } from "../staff/helpers.js";
import { ensureTile, paintPixel } from "./helpers.js";

/*
 * Batches 5 and 6, public read paths (audit P-4, P-13, P-14, P-15, P-45,
 * P-48): same answers as before, fewer queries, and the approved limits.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

beforeAll(async () => {
	await resetDb();
	await ensureSystemUsers();
	await ensureRegion();
}, 60_000);

afterEach(() => {
	vi.restoreAllMocks();
	vi.useRealTimers();
});

describe("alliance member board: one grouped query and a 60 s cache (P-4)", () => {
	type Member = { id: number; name: string; nickname: string | null; picture: string | null; equippedFlag: number; showLastPixel: boolean; allianceJoinedAt: Date | null };

	/** The code before P-4: one count and one last-pixel read per member. */
	async function referenceBoard(allianceId: number, mode: string) {
		const now = new Date();
		const periodStart = mode === "today" ? dayBucket(now) : mode === "week" ? startOfUtcWeekWindow(now) : mode === "month" ? startOfUtcMonth(now) : undefined;
		const members: Member[] = await prisma.user.findMany({
			where: { allianceId },
			select: { id: true, name: true, nickname: true, picture: true, equippedFlag: true, showLastPixel: true, allianceJoinedAt: true }
		});
		const stats = await Promise.all(members.map(async (member) => {
			if (!member.allianceJoinedAt) return null;
			const gte = periodStart && periodStart > member.allianceJoinedAt ? periodStart : member.allianceJoinedAt;
			return { ...member, pixelsPainted: await prisma.pixel.count({ where: { paintedBy: member.id, paintedAt: { gte } } }) };
		}));
		const valid = stats.filter(m => m && m.pixelsPainted > 0).sort((a, b) => b!.pixelsPainted - a!.pixelsPainted)
			.slice(0, 50);
		const out = [];
		for (const m of valid) {
			const last = m!.showLastPixel
				? await prisma.pixel.findFirst({ where: { paintedBy: m!.id }, orderBy: [{ paintedAt: "desc" }, { id: "desc" }], select: { tileX: true, tileY: true, x: true, y: true } })
				: null;
			const coords = last ? RegionService.pixelsToCoordinates([last.tileX, last.tileY], [last.x, last.y]) : undefined;
			out.push({
				userId: m!.id,
				name: m!.nickname || m!.name || "Unknown",
				...(m!.picture && { picture: m!.picture }),
				equippedFlag: m!.equippedFlag,
				pixelsPainted: m!.pixelsPainted,
				lastLatitude: coords?.latitude,
				lastLongitude: coords?.longitude
			});
		}
		return out;
	}

	let alliance: { id: number };
	let viewer: Awaited<ReturnType<typeof createUser>>;
	let members: Awaited<ReturnType<typeof createUser>>[];
	const service = new AllianceService(prisma);

	beforeAll(async () => {
		alliance = await prisma.alliance.create({ data: { name: "P4 Board" } });
		const now = Date.now();
		members = [];
		for (let i = 0; i < 7; i++) members.push(await createUser({ name: `p4_member_${i}` }));
		viewer = members[0]!;
		const joined = [now - 40 * DAY_MS, now - 3 * DAY_MS, null, now - 10 * DAY_MS, now - 40 * DAY_MS, now - 1 * DAY_MS, now - 20 * DAY_MS];
		for (const [i, member] of members.entries()) {
			await prisma.user.update({
				where: { id: member.id },
				data: {
					allianceId: alliance.id,
					allianceJoinedAt: joined[i] === null ? null : new Date(joined[i]!),
					showLastPixel: i !== 4,
					...(i === 6 ? { nickname: "Nick Six", picture: "data:image/png;base64,AAAA" } : {})
				}
			});
		}
		await ensureTile(1400, 1400);
		// Pixels before and after each join date, in every window; members 3
		// and 6 tie on purpose (the old stable sort kept the member order).
		const paints: [number, number][] = [
			[0, 50 * DAY_MS], [0, 30 * DAY_MS], [0, 5 * DAY_MS], [0, 1000], [0, 2000],
			[1, 5 * DAY_MS], [1, 2 * DAY_MS], [1, 3000],
			[2, 1000], [2, 2000],
			[3, 6 * DAY_MS], [3, 4000],
			[4, 45 * DAY_MS], [4, 35 * DAY_MS], [4, 25 * DAY_MS], [4, 5000],
			[6, 6 * DAY_MS], [6, 6000]
		];
		for (const [i, ago] of paints) {
			await paintPixel(members[i]!.id, { tileX: 1400, tileY: 1400, paintedAt: new Date(now - ago) });
		}
	});

	it("gives the same board as one count per member, in every mode", async () => {
		for (const mode of ["today", "week", "month", "all-time"]) {
			clearAllianceBoardCache();
			const counts = vi.spyOn(prisma.pixel, "count");
			const board = await service.getLeaderboard(viewer.id, mode);
			expect(counts).not.toHaveBeenCalled();
			expect(board).toEqual(await referenceBoard(alliance.id, mode));
			vi.restoreAllMocks();
		}
	});

	it("serves a board from memory for 60 s per alliance and mode", async () => {
		clearAllianceBoardCache();
		const first = await service.getLeaderboard(viewer.id, "all-time");
		await paintPixel(members[5]!.id, { tileX: 1400, tileY: 1400 });
		const reads = vi.spyOn(prisma, "$queryRaw");
		expect(await service.getLeaderboard(members[1]!.id, "all-time")).toEqual(first);
		expect(reads).not.toHaveBeenCalled();
		const later = Date.now() + 61_000;
		vi.spyOn(Date, "now").mockReturnValue(later);
		const fresh = await service.getLeaderboard(viewer.id, "all-time");
		expect(fresh).toEqual(await referenceBoard(alliance.id, "all-time"));
		expect(fresh).not.toEqual(first);
	});

	it("uses at most 4 count statements and one last-pixel statement per board", async () => {
		clearAllianceBoardCache();
		const reads = vi.spyOn(prisma, "$queryRaw");
		await service.getLeaderboard(viewer.id, "all-time");
		// 6 members with a join date: 4 lanes of counts + the last pixels.
		expect(reads).toHaveBeenCalledTimes(5);
	});

	it("parallel requests for a cold board share one computation", async () => {
		clearAllianceBoardCache();
		const reads = vi.spyOn(prisma, "$queryRaw");
		const boards = await Promise.all([1, 2, 3, 4].map(() => service.getLeaderboard(viewer.id, "week")));
		expect(new Set(boards.map(b => JSON.stringify(b))).size).toBe(1);
		// One computation: 4 count statements and one last-pixel statement.
		expect(reads).toHaveBeenCalledTimes(5);
	});

	it("still refuses a player without an alliance", async () => {
		const loner = await createUser({ name: "p4_loner" });
		await expect(service.getLeaderboard(loner.id, "today")).rejects.toThrow("Forbidden");
	});
});

describe("region autocomplete (P-13, P-45, P-15)", () => {
	let n = 0;
	async function region(name: string, population = 10, countryId = 1) {
		n += 1;
		return prisma.region.create({ data: { cityId: 7000 + n, name, number: n, countryId, latitude: 10 + n * 0.01, longitude: 20 + n * 0.01, population } });
	}

	/** The search before P-45: FULLTEXT phrase + equality for exact names, then LIKE. */
	async function referenceSearch(query: string) {
		const lower = query.toLowerCase();
		const phrase = query.replaceAll(/["()*+-<>@~]/g, " ").trim();
		const exact = phrase.length < 3
			? []
			: await prisma.$queryRaw<{ id: number; name: string; population: number }[]>(Prisma.sql`
				SELECT * FROM Region WHERE MATCH(name) AGAINST (${`"${phrase}"`} IN BOOLEAN MODE) AND name = ${query}
				ORDER BY population DESC LIMIT 5`);
		const containing = await prisma.region.findMany({ where: { name: { contains: lower } }, orderBy: { population: "desc" }, take: 20 });
		const seen = new Set(exact.map(r => r.id));
		const results = [...exact, ...containing.filter(r => !seen.has(r.id))];
		return results.sort((a, b) => {
			const an = a.name.toLowerCase(); const bn = b.name.toLowerCase();
			const ae = an === lower ? 0 : 1; const be = bn === lower ? 0 : 1;
			if (ae !== be) return ae - be;
			const as = an.startsWith(lower) ? 0 : 1; const bs = bn.startsWith(lower) ? 0 : 1;
			if (as !== bs) return as - bs;
			if ((a.population ?? 0) !== (b.population ?? 0)) return (b.population ?? 0) - (a.population ?? 0);
			return an.length - bn.length;
		})
			.slice(0, 10)
			.map(r => r.id);
	}

	const longName = "Llanfairpwllgwyngyllgogerychwyrndrobwllllantysiliogogogoch Village Extended";

	beforeAll(async () => {
		await region("Springfield", 5000);
		await region("Springfield Heights", 300);
		await region("West Springfield", 900);
		await region("Spring", 20);
		await region("Old Spring Town", 20);
		for (let i = 0; i < 25; i++) await region(`Riverside ${String.fromCharCode(65 + i)}`, 100 + i);
		await region("Riverside", 5);
		await region("La Paz", 800);
		await region("Paz", 3);
		await region("1945", 1);
		for (let i = 0; i < 22; i++) await region(`Route 1945 ${String.fromCharCode(65 + i)}`, 200 + i);
		await region(longName, 2);
	});

	it("answers the same regions as before for names the old exact search found", async () => {
		clearAutocompleteCache();
		for (const query of ["Springfield", "springfield", "SPRING", "spring", "Riverside", "riverside a", "field", "Old Spring Town", "town", "Heights", "ide", "paz"]) {
			const res = await (await agent()).get("/v1/autocomplete").query({ text: query });
			expect(res.status).toBe(200);
			expect(res.body.features.map((f: { properties: { id: number } }) => f.properties.id)).toEqual(await referenceSearch(query));
		}
	});

	it("finds an exact name made of digits, of short words or of stop words (P-45 fix)", async () => {
		clearAutocompleteCache();
		const year = await prisma.region.findFirstOrThrow({ where: { name: "1945" } });
		const res = await (await agent()).get("/v1/autocomplete").query({ text: "1945" });
		expect(res.body.features[0].properties.id).toBe(year.id);
		// The old phrase filter removed the digits, so the exact match was
		// lost behind 20 larger places that contain the query.
		expect(await referenceSearch("1945")).not.toContain(year.id);
		const laPaz = await prisma.region.findFirstOrThrow({ where: { name: "La Paz" } });
		expect((await (await agent()).get("/v1/autocomplete").query({ text: "la paz" })).body.features[0].properties.id).toBe(laPaz.id);
	});

	it("answers an empty list for 1 character and for more than 191 characters, without a database read", async () => {
		clearAutocompleteCache();
		const search = vi.spyOn(RegionService.prototype, "findRegionsByQuery");
		for (const text of ["s", "é", "x".repeat(192), `${longName} ${"x".repeat(191 - longName.length)}`]) {
			const res = await (await agent()).get("/v1/autocomplete").query({ text });
			expect(res.status).toBe(200);
			expect(res.body).toEqual({ type: "FeatureCollection", features: [] });
		}
		expect(search).not.toHaveBeenCalled();
		// A name longer than 64 characters is still found in full.
		const res = await (await agent()).get("/v1/autocomplete").query({ text: longName });
		expect(res.body.features.map((f: { properties: { name: string } }) => f.properties.name)).toEqual([longName]);
		// Two characters is the shortest query that searches.
		expect((await (await agent()).get("/v1/autocomplete").query({ text: "pa" })).body.features.length).toBeGreaterThan(0);
	});

	it("keeps answers in memory by lower-cased query", async () => {
		clearAutocompleteCache();
		const search = vi.spyOn(RegionService.prototype, "findRegionsByQuery");
		const a = await (await agent()).get("/v1/autocomplete").query({ text: "Springfield" });
		const b = await (await agent()).get("/v1/autocomplete").query({ text: "SPRINGFIELD" });
		const c = await (await agent()).get("/v1/autocomplete").query({ text: "springfield" });
		expect(search).toHaveBeenCalledTimes(1);
		expect(b.body).toEqual(a.body);
		expect(c.body).toEqual(a.body);
	});

	it("sends public caching headers on answers only", async () => {
		const ok = await (await agent()).get("/v1/autocomplete").query({ text: "Spring" });
		expect(ok.headers["cache-control"]).toBe(AUTOCOMPLETE_CACHE_CONTROL);
		expect(AUTOCOMPLETE_CACHE_CONTROL).toBe("public, max-age=300");
		const bad = await (await agent()).get("/v1/autocomplete");
		expect(bad.status).toBe(400);
		expect(bad.headers["cache-control"]).toBe("private, must-revalidate");
	});

	it("answers 500 JSON when the search fails", async () => {
		clearAutocompleteCache();
		vi.spyOn(RegionService.prototype, "findRegionsByQuery").mockRejectedValue(new Error("database down"));
		vi.spyOn(console, "error").mockImplementation(() => {});
		const res = await (await agent()).get("/v1/autocomplete").query({ text: "Springfield" });
		expect(res.status).toBe(500);
		expect(res.body).toEqual({ error: "Internal Server Error", status: 500 });
		expect(res.headers["cache-control"]).toBe("private, must-revalidate");
	});

	it("limits each address to 120 requests a minute", async () => {
		const previous = process.env["ENABLE_RATE_LIMIT"];
		process.env["ENABLE_RATE_LIMIT"] = "true";
		try {
			const a = await agent();
			for (let i = 0; i < AUTOCOMPLETE_RATE_LIMIT_ATTEMPTS; i++) {
				const res = await a.get("/v1/autocomplete").set("cf-connecting-ip", "203.0.113.77").query({ text: "Spring" });
				expect(res.status).toBe(200);
			}
			const blocked = await a.get("/v1/autocomplete").set("cf-connecting-ip", "203.0.113.77").query({ text: "Spring" });
			expect(blocked.status).toBe(429);
			expect(blocked.body).toEqual({ error: "Too many requests. Please slow down." });
			expect(blocked.headers["cache-control"]).toBe("private, must-revalidate");
			// Another address is not affected.
			expect((await a.get("/v1/autocomplete").set("cf-connecting-ip", "203.0.113.78").query({ text: "Spring" })).status).toBe(200);
		} finally {
			process.env["ENABLE_RATE_LIMIT"] = previous;
		}
	});
});

describe("global leaderboard rebuilds (P-14, P-15)", () => {
	type Internals = { updateLeaderboardView(type: string, mode: string, entityId?: number, snapshotTime?: Date): Promise<void> };
	const internals = leaderboardService as unknown as Internals;
	let painter: Awaited<ReturnType<typeof createUser>>;

	beforeAll(async () => {
		painter = await createUser({ name: "p14_painter", pixelsPainted: 30 });
		const today = dayBucket();
		await prisma.region.create({ data: { cityId: 9101, name: "P14 City", number: 1, countryId: 91, latitude: 1, longitude: 1 } });
		await prisma.userRegionStats.create({ data: { userId: painter.id, regionCityId: 9101, regionCountryId: 91, allianceId: 0, timePeriod: today, pixelsPainted: 30, lastPaintedAt: new Date() } });
		await prisma.userRegionStats.create({ data: { userId: painter.id, regionCityId: 9101, regionCountryId: 91, allianceId: 0, timePeriod: new Date(today.getTime() - 40 * DAY_MS), pixelsPainted: 7, lastPaintedAt: new Date(today.getTime() - 40 * DAY_MS + 1000) } });
	});

	it("the warm-up rebuilds all 16 boards with its one snapshot time", async () => {
		const rebuild = vi.spyOn(internals, "updateLeaderboardView");
		await leaderboardService.warmupGlobalLeaderboards();
		expect(rebuild).toHaveBeenCalledTimes(16);
		const snapshots = new Set(rebuild.mock.calls.map(call => call[3]?.getTime()));
		expect(snapshots.size).toBe(1);
		expect([...snapshots][0]).toBeTypeOf("number");
		expect(leaderboardService.getStats().queueSize).toBe(0);
	});

	it("skips the rebuild while the stats do not change", async () => {
		const rebuild = vi.spyOn(internals, "updateLeaderboardView");
		await leaderboardService.warmupGlobalLeaderboards();
		expect(rebuild).not.toHaveBeenCalled();
		// The boards still answer from the view.
		const res = await (await agent()).get("/leaderboard/country/today");
		expect(res.body).toEqual([{ id: 91, pixelsPainted: 30 }]);
	});

	it("rebuilds after a paint (today's stats row changes)", async () => {
		await prisma.userRegionStats.updateMany({ where: { userId: painter.id, timePeriod: dayBucket() }, data: { pixelsPainted: { increment: 5 } } });
		const rebuild = vi.spyOn(internals, "updateLeaderboardView");
		await leaderboardService.warmupGlobalLeaderboards();
		expect(rebuild).toHaveBeenCalledTimes(16);
		expect((await (await agent()).get("/leaderboard/country/today")).body).toEqual([{ id: 91, pixelsPainted: 35 }]);
	});

	it("rebuilds after a wipe or restore of an old day (in-process change count)", async () => {
		const old = new Date(dayBucket().getTime() - 40 * DAY_MS);
		await ensureTile(1401, 1400);
		await prisma.deletedPixel.create({ data: { batchId: "p14-old", season: 0, tileX: 1401, tileY: 1400, x: 1, y: 1, colorId: 3, paintedBy: painter.id, paintedAt: new Date(old.getTime() + 1000), regionCityId: 9101, regionCountryId: 91, deletedBy: 0, cause: "user-wipe", expiresAt: new Date(Date.now() + DAY_MS) } });
		await adjustLeaderboardStats(prisma, Prisma.sql`batchId = ${"p14-old"}`, -1, "p14 test");
		const rebuild = vi.spyOn(internals, "updateLeaderboardView");
		await leaderboardService.warmupGlobalLeaderboards();
		expect(rebuild).toHaveBeenCalledTimes(16);
		expect((await (await agent()).get("/leaderboard/country/all-time")).body).toEqual([{ id: 91, pixelsPainted: 41 }]);
	});

	it("rebuilds every board at least every 10 minutes", async () => {
		const rebuild = vi.spyOn(internals, "updateLeaderboardView");
		await leaderboardService.warmupGlobalLeaderboards();
		expect(rebuild).not.toHaveBeenCalled();
		const later = Date.now() + 11 * 60 * 1000;
		vi.spyOn(Date, "now").mockReturnValue(later);
		await leaderboardService.warmupGlobalLeaderboards();
		expect(rebuild).toHaveBeenCalledTimes(16);
	});

	it("sends public 30 s caching headers on board answers only (P-15)", async () => {
		expect(LEADERBOARD_CACHE_CONTROL).toBe("public, max-age=30, s-maxage=30");
		const a = await agent();
		for (const path of ["/leaderboard/player/today", "/leaderboard/alliance/week", "/leaderboard/country/month", "/leaderboard/region/all-time/0", "/leaderboard/region/today/91", "/leaderboard/region/players/9101/week", "/leaderboard/region/alliances/9101/month"]) {
			const res = await a.get(path);
			expect(res.status, path).toBe(200);
			expect(res.headers["cache-control"], path).toBe(LEADERBOARD_CACHE_CONTROL);
		}
		const bad = await a.get("/leaderboard/player/yearly");
		expect(bad.status).toBe(400);
		expect(bad.headers["cache-control"]).toBe("private, must-revalidate");
	});
});

describe("broadcast signals are spread on a busy server (P-48)", () => {
	it("up to 100 streams get the signal at once, as before", () => {
		const probes = Array.from({ length: BROADCAST_BURST_STREAMS }, (_, i) => liveProbe(900_000 + i));
		try {
			emitToAll("notification");
			for (const probe of probes) expect(probe.chunks.at(-1)).toBe("event: notification\ndata: {}\n\n");
		} finally {
			for (const probe of probes) probe.close();
		}
	});

	it("more streams get the same signal within 10 s, each after its own delay", () => {
		vi.useFakeTimers();
		const probes = Array.from({ length: 150 }, (_, i) => liveProbe(910_000 + i));
		try {
			const before = probes.map(p => p.chunks.length);
			emitToAll("notification");
			expect(probes.filter((p, i) => p.chunks.length > before[i]!)).toHaveLength(0);
			// A stream that closes during the delay gets nothing.
			probes[0]!.close();
			vi.advanceTimersByTime(BROADCAST_SPREAD_MAX_MS);
			for (const [i, probe] of probes.entries()) {
				if (i === 0) {
					expect(probe.chunks.length).toBe(before[0]);
				} else {
					expect(probe.chunks.at(-1)).toBe("event: notification\ndata: {}\n\n");
				}
			}
		} finally {
			for (const probe of probes) probe.close();
		}
	});
});
