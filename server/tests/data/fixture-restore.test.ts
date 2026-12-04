/**
 * TB5 (a): the synthetic pre-upgrade data sample restores into a fresh
 * database and every expected number that the fixture builder computed from
 * the generated rows holds when SQL computes it again after the restore.
 */
import bcrypt from "bcryptjs";
import { beforeAll, describe, expect, it } from "vitest";
import { ensureRegion, ensureSystemUsers, prisma, resetDb } from "../helpers/db.js";
import { appliedMigrations, compareMigrationHistory, diffSnapshots, listTables, localMigrations, snapshot, type DataSnapshot } from "./checksums.js";
import { FIXTURE_PASSWORD } from "./fixtures/constants.js";
import { MIGRATIONS_DIR, readFixtureSidecar, readFixtureSql, restorePreviewSample, type RestoreResult } from "./helpers.js";

const sidecar = readFixtureSidecar();
const FIXTURE_TABLES = Object.keys(sidecar.tables);

let restore: RestoreResult;
/** Taken right after the restore, before the harness adds the -1/-2 sentinel users. */
let restored: DataSnapshot;

async function restoreAndSnapshot(): Promise<{ restore: RestoreResult; snap: DataSnapshot }> {
	await resetDb();
	const result = await restorePreviewSample(prisma);
	const snap = await snapshot(prisma, { tables: FIXTURE_TABLES, pixelsWhere: sidecar.sample.pixelsWhere });
	return { restore: result, snap };
}

describe("preview sample fixture: restore", () => {
	beforeAll(async () => {
		({ restore, snap: restored } = await restoreAndSnapshot());
		await ensureSystemUsers();
		await ensureRegion();
	});

	it("runs every INSERT of the dump and skips only the dump's session statements", () => {
		const insertStatements = readFixtureSql()
			.match(/^INSERT INTO `/gm)?.length ?? 0;
		expect(insertStatements).toBeGreaterThan(0);
		expect(restore.executed).toBe(insertStatements);
		expect(restore.skipped.length).toBeGreaterThan(0);
		for (const skipped of restore.skipped) {
			expect(skipped).toMatch(/^(set autocommit|commit)/i);
		}
	});

	it("covers only real tables of the current schema", async () => {
		const tables = await listTables(prisma);
		for (const table of FIXTURE_TABLES) {
			expect(tables).toContain(table);
		}
	});

	it("restores the expected row count of every fixture table", () => {
		expect(restored.tables).toEqual(sidecar.tables);
	});

	it("restores the sampled Pixel rows with the expected CRC sum, count and id range", () => {
		expect(restored.pixels).toEqual(sidecar.pixels);
		expect(restored.pixels.count).toBeLessThanOrEqual(sidecar.sample.pixelLimit);
	});

	it("restores the expected number of pixels (and distinct cities) per sampled tile", async () => {
		const rows = await prisma.$queryRawUnsafe<{ tileX: number; tileY: number; n: bigint; cities: bigint }[]>(
			`SELECT tileX, tileY, COUNT(*) AS n, COUNT(DISTINCT regionCityId) AS cities FROM \`Pixel\` WHERE ${sidecar.sample.pixelsWhere} GROUP BY tileX, tileY ORDER BY tileX, tileY`
		);
		expect(rows.map(r => ({ tileX: r.tileX, tileY: r.tileY, count: Number(r.n), cities: Number(r.cities) }))).toEqual(sidecar.pixelsPerTile);
	});

	it("restores every user tuple (id, name, droplets, pixelsPainted, level, role) exactly", () => {
		expect(restored.users).toEqual(sidecar.users);
		expect(restored.users.map(u => u.name)).toContain("player1");
		expect(restored.users.map(u => u.name)).toContain("staffadmin");
	});

	it("restores the extra user details the API tests rely on", async () => {
		const users = await prisma.user.findMany({
			orderBy: { id: "asc" },
			select: {
				id: true,
				nickname: true,
				banned: true,
				verified: true,
				allianceId: true,
				allianceRole: true,
				currentCharges: true,
				maxCharges: true,
				emailVerified: true,
				email: true,
				picture: true,
				equippedFlag: true,
				discord: true,
				discordUserId: true,
				extraColorsBitmap: true,
				_count: { select: { favoriteLocations: true } }
			}
		});
		expect(users.filter(u => u.id > 0)
			.map(u => ({
				id: u.id,
				nickname: u.nickname,
				banned: u.banned,
				verified: u.verified,
				allianceId: u.allianceId,
				allianceRole: u.allianceRole,
				favoriteLocations: u._count.favoriteLocations,
				currentCharges: u.currentCharges,
				maxCharges: u.maxCharges,
				emailVerified: u.emailVerified,
				hasEmail: u.email !== null,
				pictureLength: u.picture?.length ?? 0,
				equippedFlag: u.equippedFlag,
				discord: u.discord,
				discordUserId: u.discordUserId,
				extraColorsBitmap: u.extraColorsBitmap
			}))).toEqual(sidecar.userDetails);
	});

	it("keeps linked emails as ciphertext (enc:v1:…) with a lookup hash — the fixture carries no plaintext addresses", async () => {
		const withEmail = await prisma.user.findMany({ where: { email: { not: null } }, select: { name: true, email: true, emailHash: true } });
		expect(withEmail.map(u => u.name)
			.sort()).toEqual(Object.keys(sidecar.facts.emails)
			.sort());
		expect(withEmail.length).toBe(sidecar.userDetails.filter(u => u.hasEmail).length);
		for (const { email, emailHash } of withEmail) {
			expect(email).toMatch(/^enc:v1:/);
			expect(email).not.toContain("@");
			expect(emailHash).toMatch(/^[0-9a-f]{64}$/);
		}
	});

	it("is synthetic: only documentation IP ranges and example.com / example.org email domains", async () => {
		expect(sidecar.source.kind).toBe("synthetic");
		const users = await prisma.user.findMany({ select: { registrationIP: true, lastIP: true } });
		for (const ip of users.flatMap(u => [u.registrationIP, u.lastIP])) {
			if (ip === null) continue;
			expect(ip).toMatch(/^(192\.0\.2\.|198\.51\.100\.|203\.0\.113\.|2001:db8:)/);
		}
		for (const email of Object.values(sidecar.facts.emails)) {
			expect(email).toMatch(/@example\.(com|org)$/);
		}
		expect(readFixtureSql()).not.toMatch(/@(?!example\.(com|org))[a-z0-9-]+\.[a-z]{2,}/i);
	});

	it("restores every tile PNG blob byte-exact (length + CRC32 per tile)", () => {
		expect(restored.tiles).toEqual(sidecar.tiles);
		expect(restored.tiles.length).toBe(sidecar.tables["Tile"]);
		for (const tile of restored.tiles) {
			expect(tile.length).toBeGreaterThan(0);
		}
	});

	it("stores tile blobs that start with the PNG signature", async () => {
		const rows = await prisma.$queryRawUnsafe<{ head: Buffer }[]>("SELECT SUBSTRING(imageData, 1, 8) AS head FROM `Tile`");
		expect(rows.length).toBe(sidecar.tables["Tile"]);
		for (const { head } of rows) {
			expect(Buffer.from(head).toString("hex")).toBe("89504e470d0a1a0a");
		}
	});

	it("restores the Alliance rows", async () => {
		const alliances = await prisma.alliance.findMany({ orderBy: { id: "asc" }, select: { id: true, name: true, pixelsPainted: true } });
		expect(alliances).toEqual(sidecar.alliances);
	});

	it("restores every LeaderboardView row", async () => {
		const rows = await prisma.leaderboardView.findMany({
			orderBy: { id: "asc" },
			select: { id: true, type: true, mode: true, entityId: true, rank: true, pixelsPainted: true }
		});
		expect(rows).toEqual(sidecar.leaderboardView);
	});

	it("LeaderboardView has no regionId column and its unique key is (type, mode, entityId) (Batch 6, AUDIT D18)", async () => {
		const columns = await prisma.$queryRawUnsafe<{ COLUMN_NAME: string }[]>(
			"SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'LeaderboardView'"
		);
		expect(columns.map(c => c.COLUMN_NAME)).not.toContain("regionId");
		const keys = await prisma.$queryRawUnsafe<{ INDEX_NAME: string; COLUMN_NAME: string; NON_UNIQUE: number | bigint }[]>(
			"SELECT INDEX_NAME, COLUMN_NAME, NON_UNIQUE FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'LeaderboardView' ORDER BY INDEX_NAME, SEQ_IN_INDEX"
		);
		const unique = keys.filter(k => k.INDEX_NAME === "LeaderboardView_type_mode_entityId_key");
		expect(unique.map(k => k.COLUMN_NAME)).toEqual(["type", "mode", "entityId"]);
		expect(unique.every(k => Number(k.NON_UNIQUE) === 0)).toBe(true);
		expect(sidecar.leaderboardView.every(row => typeof row.entityId === "number")).toBe(true);
	});

	it("restores the region-stats tables, including rows that reference a deleted alliance and the cityId-0 fallback", async () => {
		expect(await prisma.userRegionStats.count()).toBe(sidecar.stats.userRegionStats);
		expect(await prisma.userRegionStatsDaily.count()).toBe(sidecar.stats.userRegionStatsDaily);
		const orphan = await prisma.$queryRawUnsafe<{ n: bigint }[]>(
			"SELECT COUNT(*) AS n FROM `UserRegionStats` s LEFT JOIN `Alliance` a ON a.id = s.allianceId WHERE s.allianceId > 0 AND a.id IS NULL"
		);
		expect(Number(orphan[0]!.n)).toBe(sidecar.stats.orphanAllianceStatsRows);
		expect(await prisma.userRegionStats.count({ where: { regionCityId: 0 } })).toBe(sidecar.stats.zeroCityStatsRows);
	});

	it("has a Region row for every city referenced by the sampled pixels, the stats tables and the leaderboard", async () => {
		const cityIds = sidecar.regions.map(r => r.cityId);
		expect(await prisma.region.count({ where: { cityId: { in: cityIds } } })).toBe(cityIds.length);
		for (const cityId of sidecar.pixelRegionCityIds) {
			expect(cityIds).toContain(cityId);
		}
		const regionEntries = sidecar.leaderboardView.filter(row => row.type === "region" && row.entityId !== null && row.entityId > 0);
		for (const row of regionEntries) {
			expect(cityIds).toContain(row.entityId);
		}
		const regions = await prisma.region.findMany({
			where: { cityId: { in: cityIds } },
			orderBy: { id: "asc" },
			select: { id: true, cityId: true, name: true, number: true, countryId: true }
		});
		expect(regions).toEqual(sidecar.regions);
	});

	it("adds the filler Region rows (lowest ids) that nothing references on top of the referenced cities", async () => {
		const filler = sidecar.sample.regionFiller;
		expect(filler).toBeGreaterThan(0);
		expect(await prisma.region.count({ where: { id: { lte: filler } } })).toBe(filler);
		expect(sidecar.tables["Region"]).toBe(filler + sidecar.regions.length);
		expect(sidecar.regions.every(r => r.id > filler)).toBe(true);
	});

	it("gives every fixture account the documented test password (sidecar facts.password)", async () => {
		expect(sidecar.facts.password).toBe(FIXTURE_PASSWORD);
		const users = await prisma.user.findMany({ where: { id: { gt: 0 } }, select: { name: true, passwordHash: true } });
		expect(users.length).toBe(sidecar.tables["User"]);
		for (const user of users) {
			expect(user.passwordHash, user.name).toMatch(/^\$2b\$10\$/);
			expect(await bcrypt.compare(FIXTURE_PASSWORD, user.passwordHash), user.name).toBe(true);
		}
		for (const name of ["player1", "staffadmin"]) {
			const user = users.find(u => u.name === name);
			expect(user, name).toBeDefined();
			expect(await bcrypt.compare("wrong-password", user!.passwordHash), name).toBe(false);
		}
	});

	it("the harness sentinel users (-1, -2) are the only rows outside the fixture", async () => {
		expect(await prisma.user.count()).toBe(sidecar.tables["User"]! + 2);
		expect(await prisma.user.count({ where: { id: { lt: 0 } } })).toBe(2);
		expect(await prisma.user.count({ where: { id: { gt: 0 } } })).toBe(sidecar.tables["User"]);
	});

	it("the restore leaves the harness migration history alone (the harness is built with prisma migrate deploy, audit T-2)", async () => {
		expect(compareMigrationHistory(localMigrations(MIGRATIONS_DIR), await appliedMigrations(prisma)).ok).toBe(true);
	});

	it("restores deterministically: a second reset + restore yields an identical snapshot", async () => {
		const second = await restoreAndSnapshot();
		expect(second.restore).toEqual(restore);
		expect(diffSnapshots(restored, second.snap)).toEqual([]);
		await ensureSystemUsers();
		await ensureRegion();
	});
});
