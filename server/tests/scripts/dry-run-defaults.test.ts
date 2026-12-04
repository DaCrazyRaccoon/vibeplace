/**
 * Operator scripts that change data (audit D-11, T-11, L-31, D-12): each one
 * writes nothing unless the caller asks for it (--yes), and the write path
 * does what its help text says. Runs on the guarded test database.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createUser, prisma, resetDb } from "../helpers/db.js";
import { importIpList } from "../../scripts/import-ip-list.js";
import { main as initLeaderboardMain } from "../../scripts/init-leaderboard.js";
import { migrateRegionStats } from "../../scripts/migrate-region-stats.js";
import { redrawTiles } from "../../scripts/redraw-tiles.js";
import { unescapeNicknames } from "../../scripts/unescape-nicknames.js";
import { recountPixels, main as updateUserPixelsMain } from "../../scripts/update-user-pixels.js";

const quiet = (line: string): void => void line;

async function tileRow(x: number, y: number) {
	return prisma.tile.create({ data: { season: 0, x, y } });
}

/** Three pixels on tile (10, 20), painted by `userId`, with a region, on two UTC days. */
async function seedPixels(userId: number) {
	await tileRow(10, 20);
	const base = { season: 0, tileX: 10, tileY: 20, colorId: 5, paintedBy: userId, regionCityId: 11, regionCountryId: 22 };
	await prisma.pixel.createMany({
		data: [
			{ ...base, x: 1, y: 1, paintedAt: new Date("2026-03-10T23:30:00Z") },
			{ ...base, x: 2, y: 1, paintedAt: new Date("2026-03-10T08:00:00Z") },
			{ ...base, x: 3, y: 1, paintedAt: new Date("2026-03-11T00:15:00Z") }
		]
	});
}

/** A Tile row with the invalid date 0000-00-00 in updatedAt, as `INSERT IGNORE` wrote it (D-12). */
async function zeroDateTile(x: number, y: number) {
	await prisma.$transaction(async (tx) => {
		const [row] = await tx.$queryRawUnsafe<{ mode: string }[]>("SELECT @@SESSION.sql_mode AS mode");
		await tx.$executeRawUnsafe("SET SESSION sql_mode = ''");
		try {
			await tx.$executeRawUnsafe("INSERT INTO Tile (season, x, y, imageData, createdAt, updatedAt) VALUES (0, ?, ?, NULL, NOW(3), '0000-00-00 00:00:00.000')", x, y);
		} finally {
			await tx.$executeRawUnsafe(`SET SESSION sql_mode = '${(row?.mode ?? "").replaceAll("'", "")}'`);
		}
	});
}

beforeEach(async () => {
	await resetDb();
});

describe("scripts/update-user-pixels (D-11)", () => {
	it("prints the help and touches nothing with --help", async () => {
		await expect(updateUserPixelsMain(["--help"])).resolves.toBe(0);
	});

	it("is a dry run by default: it reports the difference and writes nothing", async () => {
		const user = await createUser({ pixelsPainted: 10 });
		await seedPixels(user.id);
		await prisma.leaderboardView.create({ data: { type: "player", mode: "today", entityId: user.id, rank: 1, pixelsPainted: 10 } });

		const result = await recountPixels(prisma, { apply: false, log: quiet });

		expect(result.applied)
			.toBe(false);
		expect(result.users)
			.toEqual([{ id: user.id, name: user.name, current: 10, actual: 3 }]);
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).pixelsPainted)
			.toBe(10);
		expect(await prisma.leaderboardView.count())
			.toBe(1);
	});

	it("writes the standing-pixel count with apply, and keeps the leaderboard cache", async () => {
		const user = await createUser({ pixelsPainted: 10 });
		const unchanged = await createUser({ pixelsPainted: 0 });
		await seedPixels(user.id);
		await prisma.leaderboardView.create({ data: { type: "player", mode: "today", entityId: user.id, rank: 1, pixelsPainted: 10 } });

		const result = await recountPixels(prisma, { apply: true, log: quiet });

		expect(result.applied)
			.toBe(true);
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).pixelsPainted)
			.toBe(3);
		expect((await prisma.user.findUniqueOrThrow({ where: { id: unchanged.id } })).pixelsPainted)
			.toBe(0);
		expect(await prisma.leaderboardView.count())
			.toBe(1);
	});

	it("reads every user once when there are more users than one page", async () => {
		const users = [];
		for (let i = 0; i < 105; i++) users.push(await createUser({ pixelsPainted: 1 }));

		const result = await recountPixels(prisma, { apply: false, log: quiet });

		expect(result.users.map(c => c.id)
			.sort((a, b) => a - b))
			.toEqual(users.map(u => u.id)
				.sort((a, b) => a - b));
	});
});

describe("scripts/migrate-region-stats (D-11)", () => {
	it("is a dry run by default: the stats rows and the pixels stay as they are", async () => {
		const user = await createUser();
		await seedPixels(user.id);
		await prisma.userRegionStats.create({ data: { userId: user.id, regionCityId: 11, regionCountryId: 22, allianceId: 0, timePeriod: new Date("2026-01-01T00:00:00Z"), pixelsPainted: 999 } });

		const result = await migrateRegionStats(prisma, { apply: false, rebuildLeaderboards: false, log: quiet });

		expect(result.applied)
			.toBe(false);
		expect(result.plan)
			.toMatchObject({ statsRows: 1, statsPixels: 999, pixelsTotal: 3, pixelsWithRegion: 3, pixelsWithoutRegion: 0 });
		const rows = await prisma.userRegionStats.findMany();
		expect(rows)
			.toHaveLength(1);
		expect(rows[0]?.pixelsPainted)
			.toBe(999);
	});

	it("rebuilds the stats from the standing pixels in UTC day buckets with apply", async () => {
		const user = await createUser();
		await seedPixels(user.id);
		await prisma.userRegionStats.create({ data: { userId: user.id, regionCityId: 11, regionCountryId: 22, allianceId: 0, timePeriod: new Date("2026-01-01T00:00:00Z"), pixelsPainted: 999 } });

		const result = await migrateRegionStats(prisma, { apply: true, rebuildLeaderboards: false, log: quiet });

		expect(result.applied)
			.toBe(true);
		const rows = await prisma.userRegionStats.findMany({ orderBy: { timePeriod: "asc" } });
		expect(rows.map(r => [r.timePeriod.toISOString(), r.pixelsPainted, r.regionCityId, r.regionCountryId, r.allianceId]))
			.toEqual([
				["2026-03-10T00:00:00.000Z", 2, 11, 22, 0],
				["2026-03-11T00:00:00.000Z", 1, 11, 22, 0]
			]);
		expect(result.statsPixels)
			.toBe(3);
	});
});

describe("scripts/redraw-tiles (D-12)", () => {
	it("is a dry run by default and counts tiles with the zero date without reading them", async () => {
		await tileRow(1, 1);
		await zeroDateTile(2, 2);

		const result = await redrawTiles(prisma, { apply: false, log: quiet });

		expect(result)
			.toEqual({ tiles: 2, zeroDateTiles: 1, redrawn: 0, failed: [] });
		const [row] = await prisma.$queryRaw<{ n: bigint }[]>`SELECT COUNT(*) AS n FROM Tile WHERE imageData IS NULL`;
		expect(Number(row?.n))
			.toBe(2);
	});

	it("redraws every tile with --yes and leaves no zero date behind", async () => {
		const user = await createUser();
		await seedPixels(user.id);
		await zeroDateTile(2, 2);

		const result = await redrawTiles(prisma, { apply: true, log: quiet });

		expect(result)
			.toMatchObject({ tiles: 2, zeroDateTiles: 1, redrawn: 2, failed: [] });
		const tiles = await prisma.tile.findMany({ select: { x: true, updatedAt: true, imageData: true }, orderBy: { x: "asc" } });
		expect(tiles.every(t => t.updatedAt.getUTCFullYear() > 2000))
			.toBe(true);
		expect(tiles.every(t => t.imageData !== null))
			.toBe(true);
	});
});

describe("scripts/unescape-nicknames", () => {
	it("is a dry run by default and decodes only with apply", async () => {
		const user = await createUser();
		await prisma.user.update({ where: { id: user.id }, data: { nickname: "Tom &amp; J" } });

		expect(await unescapeNicknames(prisma, { apply: false, log: quiet }))
			.toEqual({ candidates: 1, changed: 1, applied: 0 });
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).nickname)
			.toBe("Tom &amp; J");

		expect(await unescapeNicknames(prisma, { apply: true, log: quiet }))
			.toEqual({ candidates: 1, changed: 1, applied: 1 });
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).nickname)
			.toBe("Tom & J");
	});
});

describe("scripts/init-leaderboard (L-31)", () => {
	it("finishes: main() resolves after the views are rebuilt", async () => {
		await expect(initLeaderboardMain()).resolves.toBe(0);
	});
});

describe("scripts/import-ip-list", () => {
	const dir = mkdtempSync(path.join(tmpdir(), "openplace-ip-list-"));
	afterAll(() => rmSync(dir, { recursive: true, force: true }));

	it("reads every line once and skips comments, invalid lines and entries that exist", async () => {
		const file = path.join(dir, "list.txt");
		writeFileSync(file, "# test list\r\n203.0.113.7\r\n198.51.100.0/24\r\nnot-an-ip\r\n\r\n2001:db8::1\n203.0.113.7");

		expect(await importIpList(prisma, file, quiet))
			.toEqual({ lines: 7, created: 3 });
		expect(await importIpList(prisma, file, quiet))
			.toEqual({ lines: 7, created: 0 });
		expect((await prisma.bannedIP.findMany({ select: { cidr: true }, orderBy: { cidr: "asc" } })).map(r => r.cidr))
			.toEqual(["198.51.100.0/24", "2001:db8::1/128", "203.0.113.7/32"]);
	});
});
