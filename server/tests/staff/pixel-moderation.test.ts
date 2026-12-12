import { beforeAll, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";
import { dayBucket } from "../../src/utils/day-bucket.js";
import {
	adjustLeaderboardStats,
	listAreaPainters,
	listAreaPixels,
	listDeletionBatches,
	MAX_AREA_PIXELS,
	MAX_CLEAR_AREA,
	PIXEL_APPEAL_DAYS,
	purgeExpiredDeletions,
	readOpProgress,
	redrawTiles,
	restoreBatch,
	restoreUserPixels,
	validateClearArea,
	wipeAreaPixels,
	wipeUserPixels
} from "../../src/services/pixel-moderation.js";
import {
	createUser,
	DAY_MS,
	isPng,
	paintPixels,
	prisma,
	setupDb,
	utcMidnight,
	waitFor,
	waitForLog
} from "./helpers.js";

const PAINTED_AT = new Date("2026-09-01T10:00:00.000Z");
const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/;

async function tileImage(tileX: number, tileY: number) {
	const tile = await prisma.tile.findUnique({ where: { season_x_y: { season: 0, x: tileX, y: tileY } } });
	return tile?.imageData ? Buffer.from(tile.imageData) : null;
}

describe("services/pixel-moderation", () => {
	let mod: Awaited<ReturnType<typeof createUser>>;

	beforeAll(async () => {
		await setupDb();
		mod = await createUser({ name: "pm_mod", role: "moderator" as never });
	});

	describe("constants", () => {
		it("defaults the appeal window to 90 days and the area cap to 1M pixels", () => {
			expect(PIXEL_APPEAL_DAYS).toBe(90);
			expect(MAX_CLEAR_AREA).toBe(1_000_000);
		});
	});

	describe("validateClearArea", () => {
		it("accepts an in-range rectangle", () => {
			expect(validateClearArea({ x0: 0, y0: 0, x1: 999, y1: 999 })).toBeNull();
			expect(validateClearArea({ x0: 5, y0: 5, x1: 5, y1: 5 })).toBeNull();
		});

		it("rejects non-integers, negatives and coordinates past the world edge", () => {
			expect(validateClearArea({ x0: 0.5, y0: 0, x1: 1, y1: 1 })).toBe("Coordinates out of range");
			expect(validateClearArea({ x0: -1, y0: 0, x1: 1, y1: 1 })).toBe("Coordinates out of range");
			expect(validateClearArea({ x0: 0, y0: 0, x1: 2_048_000, y1: 1 })).toBe("Coordinates out of range");
			expect(validateClearArea({ x0: 0, y0: 0, x1: 2_047_999, y1: 0 })).not.toBe("Coordinates out of range");
			expect(validateClearArea({ x0: Number.NaN, y0: 0, x1: 1, y1: 1 })).toBe("Coordinates out of range");
		});

		it("rejects inverted corners", () => {
			expect(validateClearArea({ x0: 10, y0: 0, x1: 5, y1: 1 })).toBe("Rectangle corners are inverted");
			expect(validateClearArea({ x0: 0, y0: 10, x1: 5, y1: 1 })).toBe("Rectangle corners are inverted");
		});

		it("rejects areas above MAX_CLEAR_AREA (inclusive corners)", () => {
			expect(validateClearArea({ x0: 0, y0: 0, x1: 999, y1: 999 })).toBeNull();
			expect(validateClearArea({ x0: 0, y0: 0, x1: 1000, y1: 999 })).toBe("Area too large (max 1000000 pixels)");
		});
	});

	describe("readOpProgress", () => {
		it("answers zeros/unfinished for an unknown op", () => {
			expect(readOpProgress("never-started-op")).toEqual({ done: 0, total: 0, finished: false });
		});

		it("forgets entries older than 5 minutes the next time ANY operation reports progress", async () => {
			const old = await createUser({ name: "pm_ttl_old" });
			await paintPixels({ userId: old.id, tileX: 950, tileY: 950, paintedAt: PAINTED_AT, pixels: [{ x: 1, y: 1 }] });
			const nobody = await createUser({ name: "pm_ttl_nobody" });
			// Only the clock is faked (timers stay real so the database I/O runs).
			vi.useFakeTimers({ toFake: ["Date"] });
			try {
				const base = new Date("2026-09-04T12:00:00Z");
				vi.setSystemTime(base);
				await wipeUserPixels(prisma, { userId: old.id, deletedBy: mod.id, cause: "user-wipe", opId: "ttl-op-old-000001" });
				expect(readOpProgress("ttl-op-old-000001")).toEqual({ done: 1, total: 1, finished: true });

				// Exactly 5 minutes later is not "older than" the TTL: still there.
				vi.setSystemTime(new Date(base.getTime() + 5 * 60_000));
				await wipeUserPixels(prisma, { userId: nobody.id, deletedBy: mod.id, cause: "user-wipe", opId: "ttl-op-mid-000001" });
				expect(readOpProgress("ttl-op-old-000001")).toEqual({ done: 1, total: 1, finished: true });

				vi.setSystemTime(new Date(base.getTime() + 5 * 60_000 + 1));
				await wipeUserPixels(prisma, { userId: nobody.id, deletedBy: mod.id, cause: "user-wipe", opId: "ttl-op-new-000001" });
				expect(readOpProgress("ttl-op-old-000001")).toEqual({ done: 0, total: 0, finished: false });
				expect(readOpProgress("ttl-op-mid-000001")).toEqual({ done: 0, total: 0, finished: true });
				expect(readOpProgress("ttl-op-new-000001")).toEqual({ done: 0, total: 0, finished: true });
			} finally {
				vi.useRealTimers();
			}
			await waitForLog("wipe-user", { targetUserId: old.id });
		});
	});

	describe("wipeUserPixels", () => {
		let painter: Awaited<ReturnType<typeof createUser>>;
		let bystander: Awaited<ReturnType<typeof createUser>>;
		let alliance: { id: number };
		const T1 = { x: 100, y: 100 };
		const T2 = { x: 101, y: 100 };

		beforeAll(async () => {
			alliance = await prisma.alliance.create({ data: { name: "PM Wipe Alliance", pixelsPainted: 50 } });
			painter = await createUser({ name: "pm_painter", pixelsPainted: 10 });
			await prisma.user.update({ where: { id: painter.id }, data: { allianceId: alliance.id } });
			bystander = await createUser({ name: "pm_bystander", pixelsPainted: 4 });
			await paintPixels({
				userId: painter.id, tileX: T1.x, tileY: T1.y, paintedAt: PAINTED_AT, regionCityId: 1, regionCountryId: 1,
				pixels: [{ x: 1, y: 1, colorId: 7 }, { x: 2, y: 1, colorId: 7 }, { x: 3, y: 1, colorId: 7 }, { x: 4, y: 1, colorId: 7 }, { x: 5, y: 1, colorId: 7 }]
			});
			await paintPixels({
				userId: painter.id, tileX: T2.x, tileY: T2.y, paintedAt: PAINTED_AT, regionCityId: 1, regionCountryId: 1,
				pixels: [{ x: 1, y: 1 }, { x: 2, y: 1 }, { x: 3, y: 1 }]
			});
			await paintPixels({ userId: bystander.id, tileX: T1.x, tileY: T1.y, paintedAt: PAINTED_AT, pixels: [{ x: 50, y: 50 }] });
			// Day-bucketed stats: one bucket at UTC midnight (what SQL DATE() maps to)
			// and one at a "local midnight" style offset that the match never hits.
			const utcBucket = utcMidnight(PAINTED_AT);
			const offsetBucket = new Date(utcBucket.getTime() - 2 * 60 * 60 * 1000);
			await prisma.userRegionStats.createMany({
				data: [
					{ userId: painter.id, regionCityId: 1, regionCountryId: 1, allianceId: alliance.id, timePeriod: utcBucket, pixelsPainted: 20 },
					{ userId: painter.id, regionCityId: 1, regionCountryId: 1, allianceId: 0, timePeriod: offsetBucket, pixelsPainted: 20 }
				]
			});
		});

		it("moves every pixel of the user into the bin and reports the batch", async () => {
			const result = await wipeUserPixels(prisma, { userId: painter.id, deletedBy: mod.id, cause: "user-wipe", opId: "wipe-op-000001" });
			expect(result.deleted).toBe(8);
			expect(result.tiles).toBe(2);
			expect(result.batchId).toMatch(UUID);

			expect(await prisma.pixel.count({ where: { paintedBy: painter.id } })).toBe(0);
			expect(await prisma.pixel.count({ where: { paintedBy: bystander.id } })).toBe(1);

			const bin = await prisma.deletedPixel.findMany({ where: { batchId: result.batchId }, orderBy: [{ tileX: "asc" }, { x: "asc" }] });
			expect(bin).toHaveLength(8);
			expect(bin.every(r => r.paintedBy === painter.id && r.cause === "user-wipe" && r.deletedBy === mod.id)).toBe(true);
			expect(bin[0]).toMatchObject({ season: 0, tileX: T1.x, tileY: T1.y, x: 1, y: 1, colorId: 7, regionCityId: 1, regionCountryId: 1 });
			expect(bin[0]!.paintedAt).toEqual(PAINTED_AT);
			expect(bin[0]!.expiresAt.getTime() - bin[0]!.deletedAt.getTime()).toBe(PIXEL_APPEAL_DAYS * DAY_MS);
			expect(readOpProgress("wipe-op-000001")).toEqual({ done: 8, total: 8, finished: true });
		});

		it("debits the lifetime counter with a zero floor", async () => {
			const user = await prisma.user.findUnique({ where: { id: painter.id } });
			// 10 painted - 8 wiped = 2.
			expect(user!.pixelsPainted).toBe(2);
		});

		it("debits the UTC-midnight day bucket in the stats table, floored at zero", async () => {
			const utcBucket = utcMidnight(PAINTED_AT);
			const stats = await prisma.userRegionStats.findFirst({ where: { userId: painter.id, timePeriod: utcBucket } });
			expect(stats!.pixelsPainted).toBe(12);
		});

		it("leaves a bucket keyed off UTC midnight (local-midnight style) untouched", async () => {
			const offsetBucket = new Date(utcMidnight(PAINTED_AT).getTime() - 2 * 60 * 60 * 1000);
			const stats = await prisma.userRegionStats.findFirst({ where: { userId: painter.id, timePeriod: offsetBucket } });
			expect(stats!.pixelsPainted).toBe(20);
		});

		it("uses the same UTC day bucket as the paint path (Batch 3, D30)", () => {
			expect(dayBucket(PAINTED_AT).getTime()).toBe(utcMidnight(PAINTED_AT).getTime());
			expect(dayBucket(new Date("2026-09-01T23:59:59.999Z")).getTime()).toBe(utcMidnight(PAINTED_AT).getTime());
		});

		it("debits Alliance.pixelsPainted of the painter's current alliance (Batch 3, D30)", async () => {
			const row = await prisma.alliance.findUnique({ where: { id: alliance.id } });
			expect(row!.pixelsPainted).toBe(42);
		});


		it("redraws the touched tiles in the background", async () => {
			const t1 = await waitFor(() => tileImage(T1.x, T1.y), { label: "tile redraw" });
			expect(isPng(t1)).toBe(true);
			const t2 = await waitFor(() => tileImage(T2.x, T2.y), { label: "tile redraw" });
			expect(isPng(t2)).toBe(true);
		});

		it("records a wipe-user audit entry (no preview: the batch spans more than 512 world pixels)", async () => {
			const log = await waitForLog("wipe-user", { targetUserId: painter.id });
			expect(log.actorId).toBe(mod.id);
			const details = JSON.parse(log.details);
			expect(details).toMatchObject({ cause: "user-wipe", deleted: 8, tiles: 2 });
			expect(details.batchId).toMatch(UUID);
			expect(typeof details.expiresAt).toBe("string");
			expect(log.image).toBeNull();
		});

		it("is a no-op with an empty result when the user has no pixels", async () => {
			const nobody = await createUser({ name: "pm_nobody" });
			const result = await wipeUserPixels(prisma, { userId: nobody.id, deletedBy: mod.id, cause: "ban", opId: "wipe-op-empty01" });
			expect(result).toEqual({ deleted: 0, batchId: expect.stringMatching(UUID), tiles: 0 });
			expect(readOpProgress("wipe-op-empty01")).toEqual({ done: 0, total: 0, finished: true });
			expect(await prisma.moderationLog.count({ where: { action: "wipe-user", targetUserId: nobody.id } })).toBe(0);
		});

		it("stamps the cause on the bin rows (ban / erase / area-wipe are distinct)", async () => {
			const user = await createUser({ name: "pm_cause" });
			await paintPixels({ userId: user.id, tileX: 102, tileY: 100, pixels: [{ x: 0, y: 0 }] });
			const result = await wipeUserPixels(prisma, { userId: user.id, deletedBy: 0, cause: "ban" });
			const rows = await prisma.deletedPixel.findMany({ where: { batchId: result.batchId } });
			expect(rows.map(r => r.cause)).toEqual(["ban"]);
			expect(rows[0]!.deletedBy).toBe(0);
			const log = await waitForLog("wipe-user", { targetUserId: user.id });
			// A compact batch gets a rendered preview attached to the audit row.
			expect(log.actorId).toBe(0);
			expect(isPng(Buffer.from(log.image!))).toBe(true);
		});
	});

	describe("listAreaPainters", () => {
		let a: Awaited<ReturnType<typeof createUser>>;
		let b: Awaited<ReturnType<typeof createUser>>;

		beforeAll(async () => {
			a = await createUser({ name: "pm_area_a" });
			b = await createUser({ name: "pm_area_b", banned: true });
			await prisma.user.update({ where: { id: b.id }, data: { nickname: "Bee" } });
			// Rectangle (200_990, 200_000)–(201_005, 200_002) spans tiles 200 and 201.
			await paintPixels({ userId: a.id, tileX: 200, tileY: 200, pixels: [{ x: 990, y: 0 }, { x: 991, y: 0 }, { x: 999, y: 2 }, { x: 989, y: 0 }] });
			await paintPixels({ userId: b.id, tileX: 201, tileY: 200, pixels: [{ x: 0, y: 0 }, { x: 5, y: 2 }, { x: 5, y: 1 }, { x: 6, y: 2 }, { x: 0, y: 3 }] });
			await paintPixels({ userId: b.id, tileX: 200, tileY: 200, pixels: [{ x: 995, y: 1 }] });
		});

		it("counts live pixels per painter inside the rectangle, sorted by count", async () => {
			const painters = await listAreaPainters(prisma, { season: 0, x0: 200_990, y0: 200_000, x1: 201_005, y1: 200_002 });
			expect(painters).toEqual([
				{ userId: b.id, name: "Bee", banned: true, count: 4 },
				{ userId: a.id, name: "pm_area_a", banned: false, count: 3 }
			]);
		});

		it("returns an empty list for an empty rectangle", async () => {
			expect(await listAreaPainters(prisma, { season: 0, x0: 300_000, y0: 300_000, x1: 300_010, y1: 300_010 })).toEqual([]);
		});

		it("ignores other seasons", async () => {
			expect(await listAreaPainters(prisma, { season: 1, x0: 200_990, y0: 200_000, x1: 201_005, y1: 200_002 })).toEqual([]);
		});
	});

	describe("listAreaPixels", () => {
		let a: Awaited<ReturnType<typeof createUser>>;
		let b: Awaited<ReturnType<typeof createUser>>;
		let c: Awaited<ReturnType<typeof createUser>>;
		// Spans tiles 210 and 211 across, 210 and 211 down.
		const area = { season: 0, x0: 210_998, y0: 210_998, x1: 211_001, y1: 211_001 };
		const pairs = (xy: number[]) => {
			const out: string[] = [];
			for (let i = 0; i < xy.length; i += 2) out.push(`${xy[i]},${xy[i + 1]}`);
			return out.sort();
		};

		beforeAll(async () => {
			a = await createUser({ name: "pm_px_a" });
			b = await createUser({ name: "pm_px_b" });
			c = await createUser({ name: "pm_px_c" });
			await paintPixels({ userId: a.id, tileX: 210, tileY: 210, pixels: [{ x: 998, y: 998 }, { x: 999, y: 999 }, { x: 997, y: 999 }] });
			await paintPixels({ userId: a.id, tileX: 211, tileY: 210, pixels: [{ x: 0, y: 999 }, { x: 2, y: 999 }] });
			await paintPixels({ userId: a.id, tileX: 210, tileY: 211, pixels: [{ x: 999, y: 0 }, { x: 999, y: 2 }] });
			await paintPixels({ userId: a.id, tileX: 211, tileY: 211, pixels: [{ x: 1, y: 1 }] });
			await paintPixels({ userId: b.id, tileX: 211, tileY: 211, pixels: [{ x: 0, y: 0 }] });
			await paintPixels({ userId: c.id, tileX: 210, tileY: 210, pixels: [{ x: 999, y: 998 }] });
		});

		it("caps an answer at 250,000 pixels by default", () => {
			expect(MAX_AREA_PIXELS).toBe(250_000);
		});

		it("gives each painter's pixels as offsets from the corner, across tile seams", async () => {
			const result = await listAreaPixels(prisma, { ...area, userIds: [a.id, b.id] });
			expect(result.count).toBe(6);
			expect(result.truncated).toBe(false);
			const byUser = new Map(result.painters.map(p => [p.userId, pairs(p.xy)]));
			expect([...byUser.keys()].sort()).toEqual([a.id, b.id].sort());
			// (210_997, 210_999), (211_002, 210_999) and (210_999, 211_002) lie outside.
			expect(byUser.get(a.id)).toEqual(["0,0", "1,1", "1,2", "2,1", "3,3"]);
			expect(byUser.get(b.id)).toEqual(["2,2"]);
		});

		it("leaves out painters that were not asked for", async () => {
			const result = await listAreaPixels(prisma, { ...area, userIds: [c.id] });
			expect(result).toEqual({ painters: [{ userId: c.id, xy: [1, 0] }], count: 1, truncated: false });
			expect(await listAreaPixels(prisma, { ...area, userIds: [999_999] })).toEqual({ painters: [], count: 0, truncated: false });
		});

		it("stops at the cap and says so", async () => {
			const cut = await listAreaPixels(prisma, { ...area, userIds: [a.id, b.id, c.id], limit: 4 });
			expect(cut.count).toBe(4);
			expect(cut.truncated).toBe(true);
			expect(cut.painters.reduce((sum, p) => sum + p.xy.length / 2, 0)).toBe(4);
			const exact = await listAreaPixels(prisma, { ...area, userIds: [a.id, b.id, c.id], limit: 7 });
			expect(exact.count).toBe(7);
			expect(exact.truncated).toBe(false);
		});

		it("ignores other seasons", async () => {
			expect((await listAreaPixels(prisma, { ...area, season: 1, userIds: [a.id] })).count).toBe(0);
		});
	});

	describe("wipeAreaPixels", () => {
		let a: Awaited<ReturnType<typeof createUser>>;
		let b: Awaited<ReturnType<typeof createUser>>;

		beforeAll(async () => {
			a = await createUser({ name: "pm_wipe_a", pixelsPainted: 5 });
			b = await createUser({ name: "pm_wipe_b", pixelsPainted: 5 });
			await paintPixels({ userId: a.id, tileX: 400, tileY: 400, pixels: [{ x: 998, y: 10 }, { x: 999, y: 10 }, { x: 0, y: 0 }] });
			await paintPixels({ userId: b.id, tileX: 401, tileY: 400, pixels: [{ x: 0, y: 10 }, { x: 1, y: 11 }, { x: 900, y: 900 }] });
		});

		it("with userIds only moves those painters' pixels and targets the log at a single user", async () => {
			const result = await wipeAreaPixels(prisma, { season: 0, x0: 400_998, y0: 400_010, x1: 401_001, y1: 400_011, deletedBy: mod.id, userIds: [a.id] });
			expect(result).toEqual({ deleted: 2, batchId: expect.stringMatching(UUID), tiles: 1 });
			expect(await prisma.pixel.count({ where: { paintedBy: a.id } })).toBe(1);
			expect(await prisma.pixel.count({ where: { paintedBy: b.id } })).toBe(3);
			const rows = await prisma.deletedPixel.findMany({ where: { batchId: result.batchId } });
			expect(rows.every(r => r.cause === "area-wipe" && r.deletedBy === mod.id)).toBe(true);
			const log = await waitForLog("area-wipe", { targetUserId: a.id });
			expect(JSON.parse(log.details)).toEqual({ x0: 400_998, y0: 400_010, x1: 401_001, y1: 400_011, userIds: [a.id], deleted: 2, batchId: result.batchId, tiles: 1 });
			expect(isPng(Buffer.from(log.image!))).toBe(true);
			expect((await prisma.user.findUnique({ where: { id: a.id } }))!.pixelsPainted).toBe(3);
		});

		it("without userIds clears everyone in the rectangle across tiles and awaits the redraw", async () => {
			const result = await wipeAreaPixels(prisma, { season: 0, x0: 400_990, y0: 400_000, x1: 401_010, y1: 400_020, deletedBy: mod.id });
			expect(result.deleted).toBe(2);
			expect(result.tiles).toBe(1);
			// Only tile 401 held pixels in the rectangle now, so only it counts as touched.
			expect(isPng((await tileImage(401, 400))!)).toBe(true);
			expect(await prisma.pixel.count({ where: { paintedBy: b.id } })).toBe(1);
			const log = await waitForLog("area-wipe", { targetUserId: null });
			expect(JSON.parse(log.details)).toMatchObject({ deleted: 2, tiles: 1, batchId: result.batchId });
			expect(JSON.parse(log.details)).not.toHaveProperty("userIds");
		});

		it("with several userIds logs a null target and keeps the id list in the details", async () => {
			await paintPixels({ userId: a.id, tileX: 402, tileY: 400, pixels: [{ x: 1, y: 1 }] });
			await paintPixels({ userId: b.id, tileX: 402, tileY: 400, pixels: [{ x: 2, y: 1 }] });
			const result = await wipeAreaPixels(prisma, { season: 0, x0: 402_000, y0: 400_000, x1: 402_005, y1: 400_005, deletedBy: mod.id, userIds: [a.id, b.id] });
			expect(result.deleted).toBe(2);
			const log = await waitFor(async () => {
				const row = await prisma.moderationLog.findFirst({ where: { action: "area-wipe", details: { contains: result.batchId } } });
				return row;
			});
			expect(log.targetUserId).toBeNull();
			expect(JSON.parse(log.details).userIds).toEqual([a.id, b.id]);
		});

		it("returns zeros (and still logs) for an empty rectangle", async () => {
			const result = await wipeAreaPixels(prisma, { season: 0, x0: 500_000, y0: 500_000, x1: 500_001, y1: 500_001, deletedBy: mod.id });
			expect(result).toEqual({ deleted: 0, batchId: expect.stringMatching(UUID), tiles: 0 });
			const log = await waitFor(() => prisma.moderationLog.findFirst({ where: { action: "area-wipe", details: { contains: result.batchId } } }));
			expect(log.image).toBeNull();
		});
	});

	describe("restoreBatch", () => {
		let painter: Awaited<ReturnType<typeof createUser>>;
		let overwriter: Awaited<ReturnType<typeof createUser>>;
		let batchId: string;

		beforeAll(async () => {
			painter = await createUser({ name: "pm_restore", pixelsPainted: 3 });
			overwriter = await createUser({ name: "pm_overwriter" });
			await paintPixels({ userId: painter.id, tileX: 600, tileY: 600, paintedAt: PAINTED_AT, pixels: [{ x: 1, y: 1, colorId: 9 }, { x: 2, y: 1, colorId: 9 }, { x: 3, y: 1, colorId: 9 }] });
			const wiped = await wipeUserPixels(prisma, { userId: painter.id, deletedBy: mod.id, cause: "user-wipe" });
			batchId = wiped.batchId;
			await waitForLog("wipe-user", { targetUserId: painter.id });
			// One coordinate gets painted over while the batch sits in the bin.
			await paintPixels({ userId: overwriter.id, tileX: 600, tileY: 600, pixels: [{ x: 2, y: 1, colorId: 1 }] });
		});

		it("puts the bin rows back, skipping painted-over coordinates, and empties the batch", async () => {
			const result = await restoreBatch(prisma, batchId, mod.id, "restore-op-0001");
			expect(result).toEqual({ restored: 2, skipped: 1, tiles: 1 });
			expect(readOpProgress("restore-op-0001")).toEqual({ done: 3, total: 3, finished: true });
			const pixels = await prisma.pixel.findMany({ where: { tileX: 600, tileY: 600 }, orderBy: { x: "asc" } });
			expect(pixels.map(p => [p.x, p.paintedBy, p.colorId])).toEqual([[1, painter.id, 9], [2, overwriter.id, 1], [3, painter.id, 9]]);
			expect(pixels[0]!.paintedAt).toEqual(PAINTED_AT);
			expect(await prisma.deletedPixel.count({ where: { batchId } })).toBe(0);
		});

		it("re-credits only the restored pixels to the lifetime counter, not the skipped one (Batch 4, B-6)", async () => {
			const user = await prisma.user.findUnique({ where: { id: painter.id } });
			expect(user!.pixelsPainted).toBe(2);
		});

		it("records a restore-batch audit entry with a preview rendered before the rows vanished", async () => {
			const log = await waitForLog("restore-batch", { actorId: mod.id });
			expect(log.targetUserId).toBeNull();
			expect(JSON.parse(log.details)).toEqual({ batchId, restored: 2, skipped: 1, tiles: 1, batches: 1 });
			expect(isPng(Buffer.from(log.image!))).toBe(true);
		});

		it("redraws the tile in the background", async () => {
			const image = await waitFor(() => tileImage(600, 600));
			expect(isPng(image)).toBe(true);
		});

		it("returns zeros and logs nothing for an unknown batch", async () => {
			const before = await prisma.moderationLog.count({ where: { action: "restore-batch" } });
			expect(await restoreBatch(prisma, "no-such-batch", mod.id, "restore-op-none")).toEqual({ restored: 0, skipped: 0, tiles: 0 });
			expect(readOpProgress("restore-op-none")).toEqual({ done: 0, total: 0, finished: true });
			expect(await prisma.moderationLog.count({ where: { action: "restore-batch" } })).toBe(before);
		});

		it("ignores bin rows whose appeal window has expired", async () => {
			const user = await createUser({ name: "pm_expired" });
			await paintPixels({ userId: user.id, tileX: 601, tileY: 600, pixels: [{ x: 1, y: 1 }] });
			const wiped = await wipeUserPixels(prisma, { userId: user.id, deletedBy: mod.id, cause: "user-wipe" });
			await waitForLog("wipe-user", { targetUserId: user.id });
			await prisma.deletedPixel.updateMany({ where: { batchId: wiped.batchId }, data: { expiresAt: new Date(Date.now() - 1000) } });
			expect(await restoreBatch(prisma, wiped.batchId)).toEqual({ restored: 0, skipped: 0, tiles: 0 });
			expect(await prisma.deletedPixel.count({ where: { batchId: wiped.batchId } })).toBe(1);
			expect(await prisma.pixel.count({ where: { paintedBy: user.id } })).toBe(0);
		});

		it("recreates a missing Tile row before inserting (INSERT IGNORE Tile)", async () => {
			const user = await createUser({ name: "pm_tileless" });
			await paintPixels({ userId: user.id, tileX: 603, tileY: 600, pixels: [{ x: 1, y: 1 }] });
			const wiped = await wipeUserPixels(prisma, { userId: user.id, deletedBy: mod.id, cause: "user-wipe" });
			await waitForLog("wipe-user", { targetUserId: user.id });
			// Let the wipe's background redraw finish before pulling the Tile row.
			await waitFor(() => tileImage(603, 600));
			await prisma.tile.delete({ where: { season_x_y: { season: 0, x: 603, y: 600 } } });
			expect(await restoreBatch(prisma, wiped.batchId, mod.id)).toEqual({ restored: 1, skipped: 0, tiles: 1 });
			expect(await prisma.tile.count({ where: { season: 0, x: 603, y: 600 } })).toBe(1);
			expect(await prisma.pixel.count({ where: { paintedBy: user.id } })).toBe(1);
			await waitFor(() => prisma.moderationLog.findFirst({ where: { action: "restore-batch", details: { contains: wiped.batchId } } }));
		});

		it("defaults the actor to 0 (system)", async () => {
			const user = await createUser({ name: "pm_sys_restore" });
			await paintPixels({ userId: user.id, tileX: 602, tileY: 600, pixels: [{ x: 1, y: 1 }] });
			const wiped = await wipeUserPixels(prisma, { userId: user.id, deletedBy: mod.id, cause: "user-wipe" });
			await waitForLog("wipe-user", { targetUserId: user.id });
			await restoreBatch(prisma, wiped.batchId);
			const log = await waitFor(() => prisma.moderationLog.findFirst({ where: { action: "restore-batch", details: { contains: wiped.batchId } } }));
			expect(log.actorId).toBe(0);
		});
	});

	describe("restoreUserPixels", () => {
		let user: Awaited<ReturnType<typeof createUser>>;
		let banBatch: string;
		let manualBatch: string;

		beforeAll(async () => {
			user = await createUser({ name: "pm_restore_user" });
			await paintPixels({ userId: user.id, tileX: 700, tileY: 700, pixels: [{ x: 1, y: 1 }, { x: 2, y: 1 }] });
			manualBatch = (await wipeUserPixels(prisma, { userId: user.id, deletedBy: mod.id, cause: "user-wipe" })).batchId;
			await waitForLog("wipe-user", { targetUserId: user.id });
			await paintPixels({ userId: user.id, tileX: 701, tileY: 700, pixels: [{ x: 1, y: 1 }, { x: 2, y: 1 }, { x: 3, y: 1 }] });
			banBatch = (await wipeUserPixels(prisma, { userId: user.id, deletedBy: 0, cause: "ban" })).batchId;
			await waitFor(() => prisma.moderationLog.findFirst({ where: { action: "wipe-user", details: { contains: banBatch } } }));
		});

		it("does nothing when no causes are given", async () => {
			expect(await restoreUserPixels(prisma, { userId: user.id, causes: [] })).toEqual({ restored: 0, skipped: 0, tiles: 0 });
			expect(await prisma.deletedPixel.count({ where: { paintedBy: user.id } })).toBe(5);
		});

		it("restores only the batches with the requested causes", async () => {
			const result = await restoreUserPixels(prisma, { userId: user.id, causes: ["ban"], actorId: mod.id, opId: "restore-user-op1" });
			expect(result).toEqual({ restored: 3, skipped: 0, tiles: 1 });
			expect(readOpProgress("restore-user-op1")).toEqual({ done: 3, total: 3, finished: true });
			expect(await prisma.deletedPixel.count({ where: { batchId: banBatch } })).toBe(0);
			expect(await prisma.deletedPixel.count({ where: { batchId: manualBatch } })).toBe(2);
			expect(await prisma.pixel.count({ where: { paintedBy: user.id } })).toBe(3);
			const log = await waitForLog("restore-user", { targetUserId: user.id });
			expect(log.actorId).toBe(mod.id);
			expect(JSON.parse(log.details)).toEqual({ causes: ["ban"], restored: 3, skipped: 0, tiles: 1, batches: 1 });
		});

		it("restores several causes at once, counting the distinct batches", async () => {
			await paintPixels({ userId: user.id, tileX: 702, tileY: 700, pixels: [{ x: 1, y: 1 }] });
			// A user wipe takes EVERY live pixel: the 3 restored on tile 701 plus the new one.
			const erase = await wipeUserPixels(prisma, { userId: user.id, deletedBy: mod.id, cause: "erase" });
			expect(erase.deleted).toBe(4);
			await waitFor(() => prisma.moderationLog.findFirst({ where: { action: "wipe-user", details: { contains: erase.batchId } } }));
			const result = await restoreUserPixels(prisma, { userId: user.id, causes: ["user-wipe", "erase"] });
			expect(result).toEqual({ restored: 6, skipped: 0, tiles: 3 });
			expect(await prisma.deletedPixel.count({ where: { paintedBy: user.id } })).toBe(0);
			const log = await waitFor(() => prisma.moderationLog.findFirst({ where: { action: "restore-user", targetUserId: user.id, actorId: 0 } }));
			expect(JSON.parse(log.details)).toMatchObject({ causes: ["user-wipe", "erase"], batches: 2 });
		});
	});

	describe("listDeletionBatches", () => {
		let staff: Awaited<ReturnType<typeof createUser>>;
		let u1: Awaited<ReturnType<typeof createUser>>;
		let u2: Awaited<ReturnType<typeof createUser>>;
		let u3: Awaited<ReturnType<typeof createUser>>;
		let u4: Awaited<ReturnType<typeof createUser>>;
		let areaBatch: string;
		let userBatch: string;

		beforeAll(async () => {
			await prisma.deletedPixel.deleteMany();
			await prisma.deletionBatch.deleteMany();
			staff = await createUser({ name: "pm_list_staff", role: "moderator" as never });
			await prisma.user.update({ where: { id: staff.id }, data: { nickname: "Staffy" } });
			u1 = await createUser({ name: "pm_list_u1" });
			u2 = await createUser({ name: "pm_list_u2" });
			u3 = await createUser({ name: "pm_list_u3" });
			u4 = await createUser({ name: "pm_list_u4" });
			await paintPixels({ userId: u1.id, tileX: 800, tileY: 800, pixels: [{ x: 10, y: 10 }, { x: 11, y: 10 }, { x: 12, y: 10 }, { x: 13, y: 10 }] });
			await paintPixels({ userId: u2.id, tileX: 800, tileY: 800, pixels: [{ x: 10, y: 11 }, { x: 11, y: 11 }, { x: 12, y: 11 }] });
			await paintPixels({ userId: u3.id, tileX: 800, tileY: 800, pixels: [{ x: 10, y: 12 }, { x: 11, y: 12 }] });
			await paintPixels({ userId: u4.id, tileX: 800, tileY: 800, pixels: [{ x: 20, y: 20 }] });
			areaBatch = (await wipeAreaPixels(prisma, { season: 0, x0: 800_010, y0: 800_010, x1: 800_020, y1: 800_020, deletedBy: staff.id })).batchId;
			await waitFor(() => prisma.moderationLog.findFirst({ where: { action: "area-wipe", details: { contains: areaBatch } } }));
			await paintPixels({ userId: u4.id, tileX: 801, tileY: 800, pixels: [{ x: 5, y: 5 }, { x: 6, y: 5 }] });
			userBatch = (await wipeUserPixels(prisma, { userId: u4.id, deletedBy: 0, cause: "ban" })).batchId;
			await waitFor(() => prisma.moderationLog.findFirst({ where: { action: "wipe-user", details: { contains: userBatch } } }));
			// Pin the batch timestamps so the ordering is unambiguous.
			await prisma.deletedPixel.updateMany({ where: { batchId: areaBatch }, data: { deletedAt: new Date("2026-09-02T00:00:00Z") } });
			await prisma.deletedPixel.updateMany({ where: { batchId: userBatch }, data: { deletedAt: new Date("2026-09-03T00:00:00Z") } });
			// The listing orders by the summary row since Batch 6 (D11).
			await prisma.deletionBatch.update({ where: { id: areaBatch }, data: { deletedAt: new Date("2026-09-02T00:00:00Z") } });
			await prisma.deletionBatch.update({ where: { id: userBatch }, data: { deletedAt: new Date("2026-09-03T00:00:00Z") } });
		});

		it("summarises batches newest first with top-3 owners, bbox and staff name", async () => {
			const batches = await listDeletionBatches(prisma);
			expect(batches.map(b => b.batchId)).toEqual([userBatch, areaBatch]);
			const area = batches[1]!;
			expect(area).toMatchObject({
				batchId: areaBatch,
				cause: "area-wipe",
				count: 10,
				deletedBy: staff.id,
				deletedByName: "Staffy",
				ownerCount: 4,
				bbox: { minX: 800_010, minY: 800_010, maxX: 800_020, maxY: 800_020 }
			});
			expect(area.deletedAt).toEqual(new Date("2026-09-02T00:00:00Z"));
			expect(area.owners).toEqual([
				{ id: u1.id, name: "pm_list_u1", count: 4 },
				{ id: u2.id, name: "pm_list_u2", count: 3 },
				{ id: u3.id, name: "pm_list_u3", count: 2 }
			]);
			expect(area.expiresAt).toBeInstanceOf(Date);
			const ban = batches[0]!;
			expect(ban).toMatchObject({ cause: "ban", count: 2, deletedBy: 0, deletedByName: null, ownerCount: 1, bbox: { minX: 801_005, minY: 800_005, maxX: 801_006, maxY: 800_005 } });
			// The 4th owner is only counted, not named (top 3 are resolved).
			expect(ban.owners).toEqual([{ id: u4.id, name: "pm_list_u4", count: 2 }]);
		});

		it("filters to batches holding a given user's pixels", async () => {
			expect((await listDeletionBatches(prisma, { userId: u4.id })).map(b => b.batchId)).toEqual([userBatch, areaBatch]);
			expect((await listDeletionBatches(prisma, { userId: u1.id })).map(b => b.batchId)).toEqual([areaBatch]);
			expect(await listDeletionBatches(prisma, { userId: 999_999 })).toEqual([]);
		});

		it("counts only the filtered user's rows in the batch it matched", async () => {
			const [batch] = await listDeletionBatches(prisma, { userId: u4.id });
			// groupBy runs with the paintedBy filter, so count is per user here.
			expect(batch!.count).toBe(2);
			const [area] = (await listDeletionBatches(prisma, { userId: u1.id }));
			expect(area!.count).toBe(4);
			// …while the owner list still reflects the whole batch.
			expect(area!.ownerCount).toBe(4);
		});

		it("clamps limit to 1..100", async () => {
			expect(await listDeletionBatches(prisma, { limit: 0 })).toHaveLength(1);
			expect(await listDeletionBatches(prisma, { limit: 1 })).toHaveLength(1);
			expect(await listDeletionBatches(prisma, { limit: 500 })).toHaveLength(2);
		});

		it("writes one DeletionBatch summary row per wipe with the bbox and the initial count (Batch 6, D11)", async () => {
			const area = await prisma.deletionBatch.findUniqueOrThrow({ where: { id: areaBatch } });
			expect(area).toMatchObject({ cause: "area-wipe", deletedBy: staff.id, count: 10, minX: 800_010, minY: 800_010, maxX: 800_020, maxY: 800_020 });
			const ban = await prisma.deletionBatch.findUniqueOrThrow({ where: { id: userBatch } });
			expect(ban).toMatchObject({ cause: "ban", deletedBy: 0, count: 2, minX: 801_005, maxX: 801_006 });
			expect(ban.expiresAt.getTime()).toBeGreaterThan(Date.now());
		});

		it("the listing reads the summary table, not a GROUP BY over the bin", async () => {
			const groupBy = vi.spyOn(prisma.deletedPixel, "groupBy");
			await listDeletionBatches(prisma);
			expect(groupBy).not.toHaveBeenCalled();
			groupBy.mockRestore();
		});

		it("drops the summary row once every row of a batch is restored; a partial restore keeps it with the live count", async () => {
			await restoreBatch(prisma, userBatch, staff.id);
			await waitForLog("restore-batch", { actorId: staff.id });
			expect(await prisma.deletionBatch.findUnique({ where: { id: userBatch } })).toBeNull();
			expect((await listDeletionBatches(prisma)).map(b => b.batchId)).toEqual([areaBatch]);

			await restoreUserPixels(prisma, { userId: u1.id, causes: ["area-wipe"], actorId: staff.id });
			await waitForLog("restore-user", { targetUserId: u1.id });
			const area = await prisma.deletionBatch.findUniqueOrThrow({ where: { id: areaBatch } });
			expect(area.count).toBe(10); // the initial count stays
			const [listed] = await listDeletionBatches(prisma);
			expect(listed).toMatchObject({ batchId: areaBatch, count: 6, ownerCount: 3 });
		});

		it("returns an empty list when the bin is empty", async () => {
			await prisma.deletedPixel.deleteMany();
			expect(await listDeletionBatches(prisma)).toEqual([]);
		});
	});

	describe("purgeExpiredDeletions", () => {
		beforeAll(async () => {
			await prisma.deletedPixel.deleteMany();
		});

		it("returns 0 and logs nothing when nothing has expired", async () => {
			await prisma.deletedPixel.create({
				data: { batchId: "purge-fresh", season: 0, tileX: 1, tileY: 1, x: 1, y: 1, colorId: 1, paintedBy: mod.id, paintedAt: PAINTED_AT, deletedBy: 0, cause: "ban", expiresAt: new Date(Date.now() + DAY_MS) }
			});
			expect(await purgeExpiredDeletions(prisma)).toBe(0);
			expect(await prisma.moderationLog.count({ where: { action: "purge" } })).toBe(0);
		});

		it("drops rows whose expiresAt has passed and logs the count as a system action", async () => {
			await prisma.deletedPixel.createMany({
				data: [1, 2, 3].map(i => ({
					batchId: "purge-old", season: 0, tileX: 1, tileY: 1, x: i, y: 5, colorId: 1, paintedBy: mod.id, paintedAt: PAINTED_AT, deletedBy: 0, cause: "ban", expiresAt: new Date(Date.now() - 1000)
				}))
			});
			expect(await purgeExpiredDeletions(prisma)).toBe(3);
			expect(await prisma.deletedPixel.count()).toBe(1);
			const log = await waitForLog("purge");
			expect(log.actorId).toBe(0);
			expect(log.targetUserId).toBeNull();
			expect(JSON.parse(log.details)).toEqual({ purged: 3 });
		});
	});

	describe("redrawTiles", () => {
		it("does nothing for an empty list", async () => {
			const before = await prisma.tile.count();
			await redrawTiles(prisma, [], "noop");
			expect(await prisma.tile.count()).toBe(before);
		});

		it("re-renders the PNG from the Pixel table (creating the Tile row when missing)", async () => {
			const user = await createUser({ name: "pm_redraw" });
			await paintPixels({ userId: user.id, tileX: 900, tileY: 900, pixels: [{ x: 0, y: 0, colorId: 7 }] });
			await prisma.tile.update({ where: { season_x_y: { season: 0, x: 900, y: 900 } }, data: { imageData: null } });
			await redrawTiles(prisma, [{ season: 0, tileX: 900, tileY: 900 }, { season: 0, tileX: 901, tileY: 901 }], "test");
			const drawn = await tileImage(900, 900);
			expect(isPng(drawn!)).toBe(true);
			const empty = await tileImage(901, 901);
			expect(isPng(empty!)).toBe(true);
		});
	});

	describe("adjustLeaderboardStats", () => {
		it("adds with sign +1 and never drops a counter below zero with sign -1", async () => {
			const user = await createUser({ name: "pm_adjust", pixelsPainted: 1 });
			await prisma.deletedPixel.createMany({
				data: [1, 2, 3].map(i => ({
					batchId: "adjust-batch", season: 0, tileX: 1, tileY: 1, x: i, y: 9, colorId: 1, paintedBy: user.id, paintedAt: PAINTED_AT, deletedBy: 0, cause: "ban", expiresAt: new Date(Date.now() + DAY_MS)
				}))
			});
			await adjustLeaderboardStats(prisma, Prisma.sql`batchId = ${"adjust-batch"}`, -1, "test");
			expect((await prisma.user.findUnique({ where: { id: user.id } }))!.pixelsPainted).toBe(0);
			await adjustLeaderboardStats(prisma, Prisma.sql`batchId = ${"adjust-batch"}`, 1, "test");
			// LOCK-IN B-6: the re-credit will match the amount debited per batch (1 → 0 → 1), not the full batch (1 → 0 → 3).
			// Batch 4 kept this: the debited amount per batch needs a schema change (no column holds it). With
			// counters that are not already below the live pixel count, no debit hits the floor.
			expect((await prisma.user.findUnique({ where: { id: user.id } }))!.pixelsPainted).toBe(3);
		});

		it("is a no-op for an empty selection", async () => {
			await expect(adjustLeaderboardStats(prisma, Prisma.sql`batchId = ${"nope"}`, -1, "test")).resolves.toBeUndefined();
		});

		it("swallows query errors", async () => {
			await expect(adjustLeaderboardStats(prisma, Prisma.sql`no_such_column = 1`, -1, "test")).resolves.toBeUndefined();
		});

		it("only debits the largest matching day-bucket row (LIMIT 1) so alliance splits never over-subtract", async () => {
			const user = await createUser({ name: "pm_adjust_split" });
			const bucket = utcMidnight(PAINTED_AT);
			await prisma.userRegionStats.createMany({
				data: [
					{ userId: user.id, regionCityId: 2, regionCountryId: 2, allianceId: 0, timePeriod: bucket, pixelsPainted: 1 },
					{ userId: user.id, regionCityId: 2, regionCountryId: 2, allianceId: 12_345, timePeriod: bucket, pixelsPainted: 4 }
				]
			});
			await prisma.deletedPixel.createMany({
				data: [1, 2].map(i => ({
					batchId: "adjust-split", season: 0, tileX: 1, tileY: 1, x: i, y: 8, colorId: 1, paintedBy: user.id, paintedAt: PAINTED_AT, regionCityId: 2, regionCountryId: 2, deletedBy: 0, cause: "ban", expiresAt: new Date(Date.now() + DAY_MS)
				}))
			});
			await adjustLeaderboardStats(prisma, Prisma.sql`batchId = ${"adjust-split"}`, -1, "test");
			const rows = await prisma.userRegionStats.findMany({ where: { userId: user.id }, orderBy: { allianceId: "asc" } });
			expect(rows.map(r => r.pixelsPainted)).toEqual([1, 2]);
		});
	});
});
