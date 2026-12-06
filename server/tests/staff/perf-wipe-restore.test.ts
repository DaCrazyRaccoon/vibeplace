// @module-tag slow (about 20 s: skip it locally with --tags-filter="!slow", audit T-31)
import { Prisma } from "@prisma/client";
import sharp from "sharp";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
	adjustLeaderboardStats,
	MAX_CLEAR_TILE_SPAN,
	moderationStatsVersion,
	purgeExpiredDeletions,
	restoreBatch,
	restoreUserPixels,
	validateClearArea,
	wipeAreaPixels,
	wipeUserPixels
} from "../../src/services/pixel-moderation.js";
import { batchPreviewBounds, renderBinPreview } from "../../src/services/moderation-log.js";
import { COLOR_PALETTE } from "../../src/utils/colors.js";
import { encodePng } from "../helpers/png.js";
import { createUser, ensureTile, paintPixels, prisma, setupDb, staffAgent, UserRole } from "./helpers.js";

/*
 * Batches 5 and 6, staff paths (audit P-5, P-38, P-39, P-40, P-41): the
 * wipe and restore chunks follow index order, the counter updates are
 * batched, the preview checks its box first, and area tools refuse more
 * than 4 × 4 tiles. Every result, counter and image stays the same.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/** A fingerprint of rows without their id: count + CRC sums over every other column. */
async function pixelFingerprint(table: "Pixel" | "DeletedPixel", where: Prisma.Sql): Promise<string> {
	const [row] = await prisma.$queryRaw<{ n: bigint; a: unknown; b: unknown }[]>(Prisma.sql`
		SELECT COUNT(*) AS n,
			COALESCE(SUM(CRC32(CONCAT_WS(',', season, tileX, tileY, x, y, colorId, paintedBy, paintedAt, COALESCE(regionCityId, -1), COALESCE(regionCountryId, -1)))), 0) AS a,
			COALESCE(BIT_XOR(CRC32(CONCAT_WS('|', season, tileX, tileY, x, y, colorId, paintedBy, paintedAt))), 0) AS b
		FROM ${Prisma.raw(table)} WHERE ${where}
	`);
	return `${Number(row!.n)}:${String(row!.a)}:${String(row!.b)}`;
}

async function statsRows(userIds: number[]): Promise<{ id: number; pixelsPainted: number }[]> {
	return prisma.userRegionStats.findMany({ where: { userId: { in: userIds } }, orderBy: { id: "asc" }, select: { id: true, pixelsPainted: true } });
}

/** A small deterministic pseudo-random generator (the tests must be repeatable). */
function random(seed: number): () => number {
	let state = seed >>> 0;
	return () => {
		state = (state * 1_664_525 + 1_013_904_223) >>> 0;
		return state / 2 ** 32;
	};
}

beforeAll(async () => {
	await setupDb();
}, 60_000);

afterEach(() => {
	vi.restoreAllMocks();
});

describe("wipe and restore chunks in index order (P-5)", () => {
	const TOTAL = 120_037;
	const TILE = { x: 1200, y: 1200 };
	const extraStats = 3;
	let painter: Awaited<ReturnType<typeof createUser>>;
	let other: Awaited<ReturnType<typeof createUser>>;
	let alliance: { id: number };
	let original: string;
	let otherOriginal: string;
	let expectedStats: Map<number, number>;

	beforeAll(async () => {
		alliance = await prisma.alliance.create({ data: { name: "P5 Alliance", pixelsPainted: TOTAL + 20 } });
		painter = await createUser({ name: "p5_painter", pixelsPainted: TOTAL + 10 });
		other = await createUser({ name: "p5_other", pixelsPainted: 500 });
		await prisma.user.update({ where: { id: painter.id }, data: { allianceId: alliance.id } });
		await ensureTile(TILE.x, TILE.y);

		// 18 blocks of 7,000 rows; each block shares ONE paint time (ties at
		// the chunk borders), and the block times are shuffled against the
		// insert order, so id order and (paintedAt, id) order differ.
		const base = Date.UTC(2026, 5, 1, 10, 0, 0);
		const blockDays = [9, 2, 15, 0, 7, 12, 4, 17, 1, 11, 6, 14, 3, 16, 8, 13, 5, 10];
		const regions: [number | null, number | null][] = [[101, 11], [102, 11], [201, 22], [null, null]];
		const counts = new Map<string, number>();
		const rows: Prisma.PixelCreateManyInput[] = [];
		for (let i = 0; i < TOTAL; i++) {
			const block = Math.floor(i / 7000);
			const paintedAt = new Date(base + blockDays[block]! * DAY_MS + (i % 7000 < 6500 ? 0 : (i % 7)));
			const [city, country] = regions[i % 4]!;
			rows.push({ season: 0, tileX: TILE.x, tileY: TILE.y, x: i % 400, y: Math.floor(i / 400), colorId: 1 + (i % 30), paintedBy: painter.id, paintedAt, regionCityId: city, regionCountryId: country });
			const day = new Date(Date.UTC(paintedAt.getUTCFullYear(), paintedAt.getUTCMonth(), paintedAt.getUTCDate())).getTime();
			const key = `${city ?? 0}:${country ?? 0}:${day}`;
			counts.set(key, (counts.get(key) ?? 0) + 1);
		}
		for (let start = 0; start < rows.length; start += 10_000) {
			await prisma.pixel.createMany({ data: rows.slice(start, start + 10_000) });
		}
		// Another painter on the same tile, with paint times in between: never moved.
		await paintPixels({ userId: other.id, tileX: TILE.x, tileY: TILE.y, paintedAt: new Date(base + 5 * DAY_MS), pixels: Array.from({ length: 300 }, (_, i) => ({ x: 400 + i, y: 7 })) });

		// One stats row per (city, country, day), as the paint path writes them.
		expectedStats = new Map();
		for (const [key, n] of counts) {
			const [city, country, day] = key.split(":").map(Number);
			const row = await prisma.userRegionStats.create({
				data: { userId: painter.id, regionCityId: city!, regionCountryId: country!, allianceId: alliance.id, timePeriod: new Date(day!), pixelsPainted: n + extraStats, lastPaintedAt: new Date(day! + 3600_000) }
			});
			expectedStats.set(row.id, n + extraStats);
		}
		original = await pixelFingerprint("Pixel", Prisma.sql`paintedBy = ${painter.id}`);
		otherOriginal = await pixelFingerprint("Pixel", Prisma.sql`paintedBy = ${other.id}`);
	}, 240_000);

	it("a user wipe moves every pixel in 3 chunks and debits the counters exactly", async () => {
		const versionBefore = moderationStatsVersion();
		const wipe = await wipeUserPixels(prisma, { userId: painter.id, deletedBy: 0, cause: "user-wipe" });
		expect(wipe).toMatchObject({ deleted: TOTAL, tiles: 1 });
		// One committed transaction per chunk of 50,000 rows.
		expect(moderationStatsVersion()).toBe(versionBefore + 3);
		expect(await prisma.pixel.count({ where: { paintedBy: painter.id } })).toBe(0);
		expect(await pixelFingerprint("DeletedPixel", Prisma.sql`batchId = ${wipe.batchId}`)).toBe(original);
		expect(await pixelFingerprint("Pixel", Prisma.sql`paintedBy = ${other.id}`)).toBe(otherOriginal);
		expect((await prisma.user.findUniqueOrThrow({ where: { id: painter.id } })).pixelsPainted).toBe(10);
		expect((await prisma.alliance.findUniqueOrThrow({ where: { id: alliance.id } })).pixelsPainted).toBe(20);
		for (const row of await statsRows([painter.id])) expect(row.pixelsPainted).toBe(extraStats);
		expect(await prisma.deletionBatch.findUniqueOrThrow({ where: { id: wipe.batchId } })).toMatchObject({
			count: TOTAL,
			minX: TILE.x * 1000,
			maxX: TILE.x * 1000 + 399,
			minY: TILE.y * 1000,
			maxY: TILE.y * 1000 + Math.floor((TOTAL - 1) / 400)
		});

		const restored = await restoreBatch(prisma, wipe.batchId, 0);
		expect(restored).toEqual({ restored: TOTAL, skipped: 0, tiles: 1 });
		expect(await pixelFingerprint("Pixel", Prisma.sql`paintedBy = ${painter.id}`)).toBe(original);
		expect(await prisma.deletedPixel.count({ where: { batchId: wipe.batchId } })).toBe(0);
		expect((await prisma.user.findUniqueOrThrow({ where: { id: painter.id } })).pixelsPainted).toBe(TOTAL + 10);
		expect((await prisma.alliance.findUniqueOrThrow({ where: { id: alliance.id } })).pixelsPainted).toBe(TOTAL + 20);
		for (const row of await statsRows([painter.id])) expect(row.pixelsPainted).toBe(expectedStats.get(row.id));
	}, 240_000);

	it("a ban wipe and the unban restore (restore by painter) give back the same rows and counters", async () => {
		const wipe = await wipeUserPixels(prisma, { userId: painter.id, deletedBy: 0, cause: "ban" });
		expect(wipe.deleted).toBe(TOTAL);
		const result = await restoreUserPixels(prisma, { userId: painter.id, causes: ["ban"] });
		expect(result).toEqual({ restored: TOTAL, skipped: 0, tiles: 1 });
		expect(await pixelFingerprint("Pixel", Prisma.sql`paintedBy = ${painter.id}`)).toBe(original);
		expect((await prisma.user.findUniqueOrThrow({ where: { id: painter.id } })).pixelsPainted).toBe(TOTAL + 10);
		for (const row of await statsRows([painter.id])) expect(row.pixelsPainted).toBe(expectedStats.get(row.id));
	}, 240_000);

	it("an area wipe of 60,000 pixels on one tile moves them in 2 chunks and restores them", async () => {
		const area = { season: 0, x0: TILE.x * 1000, y0: TILE.y * 1000, x1: TILE.x * 1000 + 399, y1: TILE.y * 1000 + 149 };
		const inArea = Prisma.sql`paintedBy = ${painter.id} AND tileX = ${TILE.x} AND tileY = ${TILE.y} AND y <= 149`;
		const before = await pixelFingerprint("Pixel", inArea);
		const versionBefore = moderationStatsVersion();
		const wipe = await wipeAreaPixels(prisma, { ...area, deletedBy: 0, userIds: [painter.id] });
		expect(wipe).toMatchObject({ deleted: 60_000, tiles: 1 });
		expect(moderationStatsVersion()).toBe(versionBefore + 2);
		expect(await pixelFingerprint("DeletedPixel", Prisma.sql`batchId = ${wipe.batchId}`)).toBe(before);
		expect((await prisma.user.findUniqueOrThrow({ where: { id: painter.id } })).pixelsPainted).toBe(TOTAL + 10 - 60_000);
		expect(await restoreBatch(prisma, wipe.batchId, 0)).toEqual({ restored: 60_000, skipped: 0, tiles: 1 });
		expect(await pixelFingerprint("Pixel", Prisma.sql`paintedBy = ${painter.id}`)).toBe(original);
		expect((await prisma.user.findUniqueOrThrow({ where: { id: painter.id } })).pixelsPainted).toBe(TOTAL + 10);
		for (const row of await statsRows([painter.id])) expect(row.pixelsPainted).toBe(expectedStats.get(row.id));
	}, 240_000);
});

describe("restore by painter keeps the oldest bin row of a coordinate (P-5 order)", () => {
	it("two wipes of one coordinate: the older bin row goes back, the newer one is skipped, as with id order", async () => {
		const user = await createUser({ name: "p5_twice", pixelsPainted: 2 });
		await paintPixels({ userId: user.id, tileX: 1210, tileY: 1200, paintedAt: new Date("2026-09-01T10:00:00.000Z"), pixels: [{ x: 5, y: 5, colorId: 3 }] });
		const first = await wipeUserPixels(prisma, { userId: user.id, deletedBy: 0, cause: "user-wipe" });
		await paintPixels({ userId: user.id, tileX: 1210, tileY: 1200, paintedAt: new Date("2026-09-02T10:00:00.000Z"), pixels: [{ x: 5, y: 5, colorId: 9 }] });
		const second = await wipeUserPixels(prisma, { userId: user.id, deletedBy: 0, cause: "user-wipe" });
		expect([first.deleted, second.deleted]).toEqual([1, 1]);
		const result = await restoreUserPixels(prisma, { userId: user.id, causes: ["user-wipe"] });
		expect(result).toEqual({ restored: 1, skipped: 1, tiles: 1 });
		const pixel = await prisma.pixel.findFirstOrThrow({ where: { paintedBy: user.id } });
		expect(pixel.colorId).toBe(3);
	});
});

describe("purge of expired bin rows (P-5: expiresAt, id order)", () => {
	it("removes every expired row and keeps the others", async () => {
		const user = await createUser({ name: "p5_purge" });
		await paintPixels({ userId: user.id, tileX: 1211, tileY: 1200, pixels: [{ x: 1, y: 1 }, { x: 2, y: 1 }, { x: 3, y: 1 }] });
		const wipe = await wipeUserPixels(prisma, { userId: user.id, deletedBy: 0, cause: "user-wipe" });
		await prisma.deletedPixel.updateMany({ where: { batchId: wipe.batchId, x: { lt: 3 } }, data: { expiresAt: new Date(Date.now() - 1000) } });
		const purged = await purgeExpiredDeletions(prisma);
		expect(purged).toBeGreaterThanOrEqual(2);
		expect(await prisma.deletedPixel.count({ where: { batchId: wipe.batchId } })).toBe(1);
	});
});

describe("batched counter updates keep the largest-row rule (P-39)", () => {
	/** The code before P-39: one UPDATE … ORDER BY pixelsPainted DESC LIMIT 1 per group, in group order. */
	async function referenceAdjust(where: Prisma.Sql, sign: 1 | -1): Promise<void> {
		const groups = await prisma.$queryRaw<{ userId: number; regionCityId: number | null; regionCountryId: number | null; day: Date; n: bigint }[]>(Prisma.sql`
			SELECT paintedBy AS userId, regionCityId, regionCountryId, DATE(paintedAt) AS day, COUNT(*) AS n
			FROM DeletedPixel WHERE ${where}
			GROUP BY paintedBy, regionCityId, regionCountryId, DATE(paintedAt)
		`);
		for (const g of groups) {
			await prisma.$executeRaw`
				UPDATE UserRegionStats SET pixelsPainted = GREATEST(0, pixelsPainted + ${sign * Number(g.n)})
				WHERE userId = ${g.userId} AND regionCityId = ${g.regionCityId ?? 0} AND regionCountryId = ${g.regionCountryId ?? 0} AND timePeriod = ${g.day}
				ORDER BY pixelsPainted DESC LIMIT 1
			`;
		}
	}

	async function seedRound(seed: number, batchId: string): Promise<number[]> {
		const next = random(seed);
		const users = [
			await createUser({ name: `p39_a_${seed}`, pixelsPainted: 10_000 }),
			await createUser({ name: `p39_b_${seed}`, pixelsPainted: 10_000 })
		];
		const days = [0, 1, 2].map(d => new Date(Date.UTC(2026, 7, 10 + d)));
		const regions: [number | null, number | null][] = [[301, 31], [302, 31], [null, null], [0, 0]];
		const tileX = 1300 + seed;
		await ensureTile(tileX, 1300);
		let x = 0;
		const bin: Prisma.DeletedPixelCreateManyInput[] = [];
		for (const user of users) {
			for (const day of days) {
				for (const [city, country] of regions) {
					// Several alliance rows per key, with ties on purpose.
					const rows = 1 + Math.floor(next() * 3);
					const base = Math.floor(next() * 4) * 5;
					for (let r = 0; r < rows; r++) {
						// Skip some keys, so a group can find no stats row.
						if (city === 302 && next() < 0.2) continue;
						await prisma.userRegionStats.create({
							data: { userId: user.id, regionCityId: city ?? 0, regionCountryId: country ?? 0, allianceId: 900 + r * 7 + Math.floor(next() * 3), timePeriod: day, pixelsPainted: next() < 0.5 ? base : base + Math.floor(next() * 6), lastPaintedAt: new Date(day.getTime() + 1000) }
						}).catch(() => undefined); // an allianceId drawn twice: the unique key refuses it
					}
					const n = 1 + Math.floor(next() * 12);
					for (let k = 0; k < n; k++) {
						bin.push({ batchId, season: 0, tileX, tileY: 1300, x: x % 1000, y: Math.floor(x / 1000), colorId: 4, paintedBy: user.id, paintedAt: new Date(day.getTime() + 60_000 * k), regionCityId: city, regionCountryId: country, deletedBy: 0, cause: "user-wipe", expiresAt: new Date(Date.now() + DAY_MS) });
						x++;
					}
				}
			}
		}
		await prisma.deletedPixel.createMany({ data: bin });
		return users.map(u => u.id);
	}

	for (const seed of [1, 2, 3, 4, 5, 6]) {
		it(`gives the same stats rows as one UPDATE per group (seed ${seed}, debit and credit)`, async () => {
			const batchId = `p39-${seed}`;
			const userIds = await seedRound(seed, batchId);
			const where = Prisma.sql`batchId = ${batchId}`;
			const initial = await statsRows(userIds);
			for (const sign of [-1, 1] as const) {
				await adjustLeaderboardStats(prisma, where, sign, `p39 test ${seed}`);
				const batched = await statsRows(userIds);
				for (const row of initial) await prisma.userRegionStats.update({ where: { id: row.id }, data: { pixelsPainted: row.pixelsPainted } });
				await referenceAdjust(where, sign);
				const reference = await statsRows(userIds);
				expect(batched).toEqual(reference);
				for (const row of initial) await prisma.userRegionStats.update({ where: { id: row.id }, data: { pixelsPainted: row.pixelsPainted } });
			}
		});
	}
});

describe("area tools refuse more than 4 × 4 tiles (P-40)", () => {
	it("validateClearArea accepts 4 tiles across and refuses 5, also for a thin strip", () => {
		expect(MAX_CLEAR_TILE_SPAN).toBe(4);
		expect(validateClearArea({ x0: 999, y0: 0, x1: 3000, y1: 10 })).toBeNull(); // tiles 0..3
		expect(validateClearArea({ x0: 999, y0: 0, x1: 4000, y1: 10 })).toBe("Area spans too many tiles (5 × 1; max 4 × 4 tiles)");
		expect(validateClearArea({ x0: 5, y0: 999, x1: 5, y1: 4000 })).toBe("Area spans too many tiles (1 × 5; max 4 × 4 tiles)");
		// The area cap is checked first, as before.
		expect(validateClearArea({ x0: 0, y0: 0, x1: 1_000_000, y1: 0 })).toBe("Area too large (max 1000000 pixels)");
		expect(validateClearArea({ x0: 0, y0: 0, x1: 999, y1: 999 })).toBeNull();
	});

	it("clear-area and area-painters answer 400 with the reason", async () => {
		const { agent } = await staffAgent(UserRole.Moderator);
		const strip = { season: 0, x0: 100, y0: 5, x1: 4100, y1: 5 };
		const clear = await agent.post("/moderator/pixels/clear-area").send(strip);
		expect(clear.status).toBe(400);
		expect(clear.body.error).toBe("Area spans too many tiles (5 × 1; max 4 × 4 tiles)");
		const painters = await agent.post("/moderator/pixels/area-painters").send(strip);
		expect(painters.status).toBe(400);
		expect(painters.body.error).toBe("Area spans too many tiles (5 × 1; max 4 × 4 tiles)");
		const inside = await agent.post("/moderator/pixels/area-painters").send({ season: 0, x0: 100, y0: 5, x1: 3100, y1: 5 });
		expect(inside.status).toBe(200);
	});
});

describe("wipe tile list from the moved rows (P-41)", () => {
	it("returns and redraws the tiles of the moved pixels", async () => {
		const user = await createUser({ name: "p41_tiles", pixelsPainted: 4 });
		await paintPixels({ userId: user.id, tileX: 1220, tileY: 1200, pixels: [{ x: 1, y: 1 }, { x: 2, y: 1 }] });
		await paintPixels({ userId: user.id, tileX: 1221, tileY: 1201, pixels: [{ x: 1, y: 1 }, { x: 2, y: 1 }] });
		const wipe = await wipeUserPixels(prisma, { userId: user.id, deletedBy: 0, cause: "user-wipe" });
		expect(wipe).toMatchObject({ deleted: 4, tiles: 2 });
		const empty = await wipeUserPixels(prisma, { userId: user.id, deletedBy: 0, cause: "user-wipe" });
		expect(empty).toMatchObject({ deleted: 0, tiles: 0 });
		expect(await prisma.deletionBatch.count({ where: { id: empty.batchId } })).toBe(0);
	});
});

describe("bin preview (P-38)", () => {
	/** The code before P-38: one fillRect per pixel after reading up to 300,000 rows. */
	async function referencePreview(where: Prisma.Sql): Promise<Buffer | null> {
		const rows = await prisma.$queryRaw<{ tileX: number; tileY: number; x: number; y: number; colorId: number }[]>(
			Prisma.sql`SELECT tileX, tileY, x, y, colorId FROM DeletedPixel WHERE ${where} LIMIT 300000`
		);
		if (rows.length === 0) return null;
		let minX = Infinity; let minY = Infinity; let maxX = -Infinity; let maxY = -Infinity;
		for (const r of rows) {
			const gx = r.tileX * 1000 + r.x;
			const gy = r.tileY * 1000 + r.y;
			minX = Math.min(minX, gx); maxX = Math.max(maxX, gx); minY = Math.min(minY, gy); maxY = Math.max(maxY, gy);
		}
		const width = maxX - minX + 1;
		const height = maxY - minY + 1;
		if (width > 512 || height > 512) return null;
		const scale = Math.max(1, Math.floor(256 / Math.max(width, height)));
		const rgba = new Uint8Array(width * scale * height * scale * 4);
		for (const r of rows) {
			const color = COLOR_PALETTE[r.colorId];
			if (!color || r.colorId === 0) continue;
			const left = (r.tileX * 1000 + r.x - minX) * scale;
			const top = (r.tileY * 1000 + r.y - minY) * scale;
			for (let dy = 0; dy < scale; dy++) {
				for (let dx = 0; dx < scale; dx++) rgba.set([...color.rgb, 255], ((top + dy) * width * scale + left + dx) * 4);
			}
		}
		return encodePng(rgba, width * scale, height * scale);
	}

	/** Width, height and every RGBA value of a PNG. */
	async function pixelsOf(png: Buffer): Promise<{ width: number; height: number; data: Buffer }> {
		const { data, info } = await sharp(png)
			.ensureAlpha()
			.raw()
			.toBuffer({ resolveWithObject: true });
		return { width: info.width, height: info.height, data };
	}

	async function binBatch(batchId: string, pixels: { tileX: number; tileY: number; x: number; y: number; colorId: number }[]) {
		await prisma.deletedPixel.createMany({
			data: pixels.map(p => ({ batchId, season: 0, ...p, paintedBy: 1, paintedAt: new Date(), deletedBy: 0, cause: "area-wipe", expiresAt: new Date(Date.now() + DAY_MS) }))
		});
	}

	it("draws the same picture, pixel for pixel, for small, wide and tile-crossing batches", async () => {
		const next = random(38);
		const cases: [string, { tileX: number; tileY: number; x: number; y: number; colorId: number }[]][] = [
			["single", [{ tileX: 10, tileY: 10, x: 5, y: 5, colorId: 7 }]],
			["transparent-and-colours", Array.from({ length: 64 }, (_, i) => ({ tileX: 11, tileY: 10, x: i % 8, y: Math.floor(i / 8), colorId: i % 64 }))],
			["tile-crossing", Array.from({ length: 300 }, () => {
				const right = next() < 0.5;
				return { tileX: right ? 13 : 12, tileY: 10, x: right ? Math.floor(next() * 10) : 990 + Math.floor(next() * 10), y: Math.floor(next() * 40), colorId: 1 + Math.floor(next() * 30) };
			})],
			["wide", Array.from({ length: 500 }, () => ({ tileX: 14, tileY: 10, x: Math.floor(next() * 500), y: Math.floor(next() * 100), colorId: 1 + Math.floor(next() * 60) }))]
		];
		for (const [name, pixels] of cases) {
			const unique = [...new Map(pixels.map(p => [`${p.tileX}:${p.x}:${p.y}`, p])).values()];
			await binBatch(`p38-${name}`, unique);
			const where = Prisma.sql`batchId = ${`p38-${name}`}`;
			const expected = await referencePreview(where);
			expect(expected).not.toBeNull();
			const reference = await pixelsOf(expected!);
			const drawn = await pixelsOf((await renderBinPreview(prisma, where))!);
			expect([drawn.width, drawn.height]).toEqual([reference.width, reference.height]);
			expect(drawn.data.equals(reference.data)).toBe(true);
			// With a box that holds the rows (the batch summary) the image is the same.
			const boxed = await pixelsOf((await renderBinPreview(prisma, where, { minX: 0, minY: 0, maxX: 99_999_999, maxY: 99_999_999, exact: false }))!);
			expect(boxed.data.equals(reference.data)).toBe(true);
		}
	});

	it("an exact box that is too large refuses before any row is read", async () => {
		await binBatch("p38-large", [{ tileX: 20, tileY: 10, x: 0, y: 0, colorId: 3 }, { tileX: 21, tileY: 10, x: 999, y: 0, colorId: 3 }]);
		const reads = vi.spyOn(prisma, "$queryRaw");
		expect(await renderBinPreview(prisma, Prisma.sql`batchId = ${"p38-large"}`, { minX: 20_000, minY: 10_000, maxX: 21_999, maxY: 10_000, exact: true })).toBeNull();
		expect(reads).not.toHaveBeenCalled();
		// Without the box, the database checks the span; no row travels either.
		expect(await renderBinPreview(prisma, Prisma.sql`batchId = ${"p38-large"}`)).toBeNull();
		expect(reads).toHaveBeenCalledTimes(1);
	});

	it("a small box skips the span check: one read, the rows", async () => {
		await binBatch("p38-small", [{ tileX: 22, tileY: 10, x: 3, y: 4, colorId: 3 }]);
		const reads = vi.spyOn(prisma, "$queryRaw");
		const png = await renderBinPreview(prisma, Prisma.sql`batchId = ${"p38-small"}`, { minX: 22_003, minY: 10_004, maxX: 22_003, maxY: 10_004, exact: true });
		expect(png).not.toBeNull();
		expect(reads).toHaveBeenCalledTimes(1);
	});

	it("batchPreviewBounds reads the summary row of a wipe", async () => {
		const user = await createUser({ name: "p38_bounds" });
		await paintPixels({ userId: user.id, tileX: 1230, tileY: 1200, pixels: [{ x: 1, y: 2 }, { x: 7, y: 9 }] });
		const wipe = await wipeUserPixels(prisma, { userId: user.id, deletedBy: 0, cause: "user-wipe" });
		expect(await batchPreviewBounds(prisma, wipe.batchId, true)).toEqual({ minX: 1_230_001, minY: 1_200_002, maxX: 1_230_007, maxY: 1_200_009, exact: true });
		expect(await batchPreviewBounds(prisma, "no-such-batch", true)).toBeNull();
	});
});
