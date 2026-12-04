/**
 * Audit D-12: `Tile.updatedAt` has no column default, so `INSERT IGNORE INTO
 * Tile (season, x, y)` stored the zero date, which Prisma cannot read (P2020:
 * `prisma.tile.findMany({ select: { updatedAt: true } })` throws). Both
 * INSERT IGNORE sites (paint path, bin restore) now write NOW(3). The
 * production copy of 2026-09-18 holds 4 such rows (NULL image, pixels
 * under them): the first image request draws them and heals the date.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createUser, ensureRegion, ensureSystemUsers, prisma, resetDb } from "../helpers/db.js";
import { PixelService } from "../../src/services/pixel.js";
import { tileChecksums } from "./checksums.js";

const ZERO = "0000-00-00 00:00:00.000";
const service = new PixelService(prisma);

async function storedUpdatedAt(x: number, y: number): Promise<string | null> {
	const rows = await prisma.$queryRawUnsafe<{ t: string }[]>("SELECT CAST(updatedAt AS CHAR) AS t FROM `Tile` WHERE season = 0 AND x = ? AND y = ?", x, y);
	return rows[0]?.t ?? null;
}

beforeAll(async () => {
	await resetDb();
	await ensureSystemUsers();
	await ensureRegion();
});

afterAll(async () => {
	await resetDb();
	await ensureSystemUsers();
	await ensureRegion();
});

describe("Tile.updatedAt (audit D-12)", () => {
	it("a paint on a tile without a row creates the row with a real date, readable by Prisma", async () => {
		const created = await createUser();
		await prisma.user.update({ where: { id: created.id }, data: { chargesCooldownMs: 1_000_000_000 } });
		const started = Date.now();
		await service.paintPixels({ userId: created.id, ip: "127.0.0.1" }, { tileX: 640, tileY: 700, colors: [5], coords: [3, 4] });
		const stored = await storedUpdatedAt(640, 700);
		expect(stored).not.toBeNull();
		expect(stored).not.toBe(ZERO);
		const tile = await prisma.tile.findFirstOrThrow({ where: { season: 0, x: 640, y: 700 }, select: { updatedAt: true } });
		expect(tile.updatedAt.getTime()).toBeGreaterThanOrEqual(started - 60_000);
	});

	it("a legacy row with the zero date and no image heals on the first image request", async () => {
		// The old statement, as upstream and the old patch ran it.
		await prisma.$executeRawUnsafe("INSERT IGNORE INTO `Tile` (season, x, y) VALUES (0, 641, 700)");
		expect(await storedUpdatedAt(641, 700)).toBe(ZERO);
		const painter = await createUser();
		await prisma.$executeRawUnsafe("INSERT INTO `Pixel` (season, tileX, tileY, x, y, colorId, paintedBy, paintedAt) VALUES (0, 641, 700, 10, 10, 5, ?, NOW(3))", painter.id);
		await expect(prisma.tile.findFirstOrThrow({ where: { season: 0, x: 641, y: 700 }, select: { updatedAt: true } })).rejects.toThrow();

		const image = await service.getTileImage(641, 700);
		expect(image.buffer.length).toBeGreaterThan(0);
		expect(await storedUpdatedAt(641, 700)).not.toBe(ZERO);
		const healed = await prisma.tile.findFirstOrThrow({ where: { season: 0, x: 641, y: 700 }, select: { updatedAt: true, imageData: true } });
		expect(healed.imageData).not.toBeNull();
		expect(healed.updatedAt.getTime()).toBe(image.updatedAt.getTime());
	});

	it("the checksum snapshot of the upgrade guide reads a zero-date tile, and normal dates as Prisma does", async () => {
		await prisma.$executeRawUnsafe("INSERT IGNORE INTO `Tile` (season, x, y) VALUES (0, 642, 700)");
		await prisma.$executeRawUnsafe("INSERT INTO `Tile` (season, x, y, updatedAt) VALUES (0, 643, 700, '2026-09-18 01:02:03.456')");
		expect(await storedUpdatedAt(642, 700)).toBe(ZERO);
		const tiles = await tileChecksums(prisma);
		expect(tiles.find(t => t.x === 642 && t.y === 700)?.updatedAt).toBe(ZERO);
		const normal = await prisma.tile.findFirstOrThrow({ where: { season: 0, x: 643, y: 700 }, select: { updatedAt: true } });
		expect(tiles.find(t => t.x === 643 && t.y === 700)?.updatedAt).toBe("2026-09-18T01:02:03.456Z");
		expect(normal.updatedAt.toISOString()).toBe("2026-09-18T01:02:03.456Z");
	});
});
