/**
 * TB5 (d): the checksum helper module (tests/data/checksums.ts) and the
 * restore helpers (tests/data/helpers.ts) — pure functions on synthetic
 * input, then the DB-backed functions against the restored fixture.
 */
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ensureRegion, ensureSystemUsers, prisma, resetDb } from "../helpers/db.js";
import {
	appliedMigrations,
	compareMigrationHistory,
	diffSnapshots,
	diffTableContent,
	listTables,
	localMigrations,
	migrationChecksum,
	MIGRATIONS_TABLE,
	PIXEL_CRC_COLUMNS,
	pixelChecksum,
	quoteIdentifier,
	rowChecksum,
	snapshot,
	tableContent,
	tableCounts,
	TABLES_IN_FK_ORDER,
	tileChecksums,
	toNumber,
	userSnapshot,
	type DataSnapshot,
	type LocalMigration,
	type MigrationRow
} from "./checksums.js";
import {
	assertScratchDatabase,
	createScratchDatabase,
	databaseNameOf,
	databaseUrlFor,
	MIGRATIONS_DIR,
	readFixtureSidecar,
	restorePreviewSample,
	restoreSqlScript,
	runPrisma,
	SCRATCH_DB_PREFIX,
	splitSqlStatements
} from "./helpers.js";

const sidecar = readFixtureSidecar();

function fakeDb() {
	const executed: string[] = [];
	return {
		executed,
		$executeRawUnsafe: async (query: string) => {
			executed.push(query);
			return 1;
		}
	};
}

function migration(name: string, checksum: string): LocalMigration {
	return { name, checksum, path: `/migrations/${name}/migration.sql` };
}

function applied(name: string, checksum: string, overrides: Partial<MigrationRow> = {}): MigrationRow {
	return {
		name,
		checksum,
		startedAt: "2026-01-01T00:00:00.000Z",
		finishedAt: "2026-01-01T00:00:01.000Z",
		rolledBackAt: null,
		appliedStepsCount: 1,
		logs: null,
		...overrides
	};
}

function baseSnapshot(): DataSnapshot {
	return {
		takenAt: "2026-01-01T00:00:00.000Z",
		tables: { User: 16, Pixel: 2400, Tile: 5 },
		pixelsWhere: null,
		pixels: { count: 2400, crcSum: "5123456789012", minId: 1, maxId: 99 },
		tiles: [{ id: 1, season: 0, x: 600, y: 1100, length: 2000, crc32: 123456789, updatedAt: "2026-08-31T12:00:00.000Z" }],
		users: [{ id: 2, name: "player1", droplets: 9000, pixelsPainted: 48000, level: 122.5, role: "user" }],
		migrations: null
	};
}

describe("quoteIdentifier / toNumber", () => {
	it("backtick-quotes plain identifiers", () => {
		expect(quoteIdentifier("Pixel")).toBe("`Pixel`");
		expect(quoteIdentifier("_prisma_migrations")).toBe("`_prisma_migrations`");
		expect(quoteIdentifier("tileX")).toBe("`tileX`");
	});

	it("refuses anything that is not a plain identifier", () => {
		for (const bad of ["", "a b", "x;--", "Pixel`", "1abc", "col-name", "Pixel; DROP TABLE User"]) {
			expect(() => quoteIdentifier(bad), bad).toThrow(/Invalid SQL identifier/);
		}
	});

	it("converts driver values (number, bigint, Decimal-like, string, null) to numbers", () => {
		expect(toNumber(5)).toBe(5);
		expect(toNumber(7n)).toBe(7);
		expect(toNumber({ toString: () => "1788554757.761" })).toBe(1788554757.761);
		expect(toNumber("42")).toBe(42);
		expect(toNumber(null)).toBe(0);
		expect(toNumber(undefined)).toBe(0);
	});
});

describe("splitSqlStatements", () => {
	it("splits on semicolons and keeps a trailing statement without one", () => {
		expect(splitSqlStatements("INSERT INTO a VALUES (1);\nINSERT INTO b VALUES (2)")).toEqual([
			"INSERT INTO a VALUES (1)",
			"INSERT INTO b VALUES (2)"
		]);
	});

	it("does not split on semicolons inside quoted strings or identifiers", () => {
		const sql = "INSERT INTO `t` (`a;b`) VALUES ('x;y', \"p;q\", 'it''s; fine', 'back\\'slash; too');\nSELECT 1;";
		expect(splitSqlStatements(sql)).toEqual([
			"INSERT INTO `t` (`a;b`) VALUES ('x;y', \"p;q\", 'it''s; fine', 'back\\'slash; too')",
			"SELECT 1"
		]);
	});

	it("drops line comments, block comments and MariaDB executable comments without emitting empty statements", () => {
		const sql = [
			"/*M!999999\\- enable the sandbox mode */ ",
			"-- header; with semicolon",
			"# hash comment; too",
			"/*!40101 SET @saved_cs_client = @@character_set_client */;",
			"INSERT INTO a VALUES (1); /* trailing; */",
			";;",
			"INSERT INTO b VALUES ('--not a comment', 'a--b');"
		].join("\n");
		expect(splitSqlStatements(sql)).toEqual([
			"INSERT INTO a VALUES (1)",
			"INSERT INTO b VALUES ('--not a comment', 'a--b')"
		]);
	});

	it("treats `--` as a comment only when followed by whitespace", () => {
		expect(splitSqlStatements("SELECT 1--2;\nSELECT 3 -- tail\n;")).toEqual(["SELECT 1--2", "SELECT 3"]);
	});

	it("handles CRLF input and returns nothing for whitespace-only input", () => {
		expect(splitSqlStatements("INSERT INTO a VALUES (1);\r\nINSERT INTO b VALUES (2);\r\n")).toEqual([
			"INSERT INTO a VALUES (1)",
			"INSERT INTO b VALUES (2)"
		]);
		expect(splitSqlStatements("  \n\t ")).toEqual([]);
		expect(splitSqlStatements("")).toEqual([]);
	});

	it("splits a dump-style script into one statement each, session statements included", () => {
		const statements = splitSqlStatements("INSERT INTO `Alliance` (`id`) VALUES (1);\nset autocommit=0;\ncommit;");
		expect(statements).toEqual(["INSERT INTO `Alliance` (`id`) VALUES (1)", "set autocommit=0", "commit"]);
	});
});

describe("restoreSqlScript", () => {
	it("executes data statements and skips the dump's session statements", async () => {
		const db = fakeDb();
		const result = await restoreSqlScript(db, [
			"/*M!999999\\- enable the sandbox mode */ ",
			"set autocommit=0;",
			"START TRANSACTION;",
			"LOCK TABLES `User` WRITE;",
			"SET NAMES utf8mb4;",
			"SET @OLD_FOREIGN_KEY_CHECKS=@@FOREIGN_KEY_CHECKS;",
			"SET FOREIGN_KEY_CHECKS=0;",
			"INSERT INTO `User` (`id`) VALUES (1);",
			"UNLOCK TABLES;",
			"commit;"
		].join("\n"));
		expect(db.executed).toEqual(["INSERT INTO `User` (`id`) VALUES (1)"]);
		expect(result.executed).toBe(1);
		expect(result.skipped).toEqual([
			"set autocommit=0",
			"START TRANSACTION",
			"LOCK TABLES `User` WRITE",
			"SET NAMES utf8mb4",
			"SET @OLD_FOREIGN_KEY_CHECKS=@@FOREIGN_KE",
			"SET FOREIGN_KEY_CHECKS=0",
			"UNLOCK TABLES",
			"commit"
		]);
	});

	it("propagates the first failing statement", async () => {
		const db = {
			$executeRawUnsafe: async (query: string) => {
				if (query.includes("boom")) throw new Error("boom failed");
				return 1;
			}
		};
		await expect(restoreSqlScript(db, "INSERT INTO a VALUES (1); INSERT INTO boom VALUES (2); INSERT INTO c VALUES (3);"))
			.rejects.toThrow("boom failed");
	});
});

describe("migration file helpers", () => {
	let dir: string;

	beforeAll(() => {
		dir = mkdtempSync(path.join(os.tmpdir(), "openplace-tb5-"));
	});

	afterAll(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	it("migrationChecksum is the SHA-256 of the raw file bytes (line endings included)", () => {
		const lf = path.join(dir, "lf.sql");
		const crlf = path.join(dir, "crlf.sql");
		writeFileSync(lf, "abc");
		writeFileSync(crlf, "CREATE TABLE x (id INT);\r\n");
		expect(migrationChecksum(lf)).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
		expect(migrationChecksum(crlf)).toBe(createHash("sha256")
			.update("CREATE TABLE x (id INT);\r\n")
			.digest("hex"));
		expect(migrationChecksum(crlf)).not.toBe(createHash("sha256")
			.update("CREATE TABLE x (id INT);\n")
			.digest("hex"));
	});

	it("localMigrations lists folders with a migration.sql, sorted by name, ignoring strays", () => {
		const root = path.join(dir, "migrations");
		mkdirSync(path.join(root, "20250102000000_second"), { recursive: true });
		mkdirSync(path.join(root, "20250101000000_first"), { recursive: true });
		mkdirSync(path.join(root, "20250103000000_no_sql"), { recursive: true });
		writeFileSync(path.join(root, "20250102000000_second", "migration.sql"), "B");
		writeFileSync(path.join(root, "20250101000000_first", "migration.sql"), "A");
		writeFileSync(path.join(root, "migration_lock.toml"), "provider = \"mysql\"");
		const local = localMigrations(root);
		expect(local.map(m => m.name)).toEqual(["20250101000000_first", "20250102000000_second"]);
		expect(local[0]!.checksum).toBe(createHash("sha256")
			.update("A")
			.digest("hex"));
		expect(local[1]!.path).toBe(path.join(root, "20250102000000_second", "migration.sql"));
	});

	it("reads the project's migrations: one entry per timestamped folder, sorted, first is the initial one (audit T-28: no fixed count)", () => {
		const local = localMigrations(MIGRATIONS_DIR);
		const folders = readdirSync(MIGRATIONS_DIR, { withFileTypes: true })
			.filter(entry => entry.isDirectory() && /^\d{14}_/.test(entry.name))
			.map(entry => entry.name)
			.sort();
		expect(folders.length).toBeGreaterThan(0);
		expect(local.map(m => m.name)).toEqual(folders);
		expect(local[0]!.name).toBe("20251005115411_initial");
		expect(local.map(m => m.name)).toEqual([...local.map(m => m.name)].sort());
		for (const m of local) {
			expect(m.name).toMatch(/^\d{14}_[a-z0-9_]+$/);
			expect(m.checksum).toMatch(/^[0-9a-f]{64}$/);
		}
	});

	it("compareMigrationHistory reports missing, unknown, mismatched, unfinished and rolled-back migrations", () => {
		const local = [migration("a", "1"), migration("b", "2"), migration("c", "3")];
		expect(compareMigrationHistory(local, null)).toEqual({
			missing: ["a", "b", "c"],
			unknown: [],
			checksumMismatch: [],
			unfinished: [],
			rolledBack: [],
			ok: false
		});
		expect(compareMigrationHistory(local, [applied("a", "1"), applied("b", "2"), applied("c", "3")]).ok).toBe(true);
		const report = compareMigrationHistory(local, [
			applied("a", "1"),
			applied("b", "changed"),
			applied("c", "3", { finishedAt: null }),
			applied("d", "4"),
			applied("e", "5", { rolledBackAt: "2026-01-02T00:00:00.000Z" })
		]);
		expect(report).toEqual({
			missing: [],
			unknown: ["d", "e"],
			checksumMismatch: ["b"],
			unfinished: ["c"],
			rolledBack: ["e"],
			ok: false
		});
	});

	it("an empty history (table present, no rows) is not ok either", () => {
		expect(compareMigrationHistory([migration("a", "1")], []).ok).toBe(false);
		expect(compareMigrationHistory([], []).ok).toBe(true);
	});
});

describe("diffSnapshots", () => {
	it("reports nothing for identical snapshots", () => {
		expect(diffSnapshots(baseSnapshot(), baseSnapshot())).toEqual([]);
	});

	it("names every changed table count, pixel checksum, tile blob, user field and migration", () => {
		const after = baseSnapshot();
		after.tables["User"] = 17;
		delete after.tables["Tile"];
		after.tables["Extra"] = 1;
		after.pixels.crcSum = "1";
		after.pixels.count = 2399;
		after.tiles[0]!.crc32 = 7;
		after.tiles.push({ id: 2, season: 0, x: 1, y: 1, length: 1, crc32: 1, updatedAt: "2026-09-04T20:56:39.749Z" });
		after.users[0]!.droplets = 0;
		after.users.push({ id: 3, name: "new", droplets: 0, pixelsPainted: 0, level: 1, role: "user" });
		after.migrations = [applied("20251005115411_initial", "x")];
		const lines = diffSnapshots(baseSnapshot(), after);
		expect(lines).toEqual([
			"table User: 16 -> 17 rows",
			"table Tile: missing (had 5 rows)",
			"table Extra: new (1 rows)",
			"pixels.count: 2400 -> 2399",
			"pixels.crcSum: 5123456789012 -> 1",
			"tile 0/600/1100: blob 2000/123456789 -> 2000/7",
			"tile 0/1/1: new",
			"user 2 droplets: 9000 -> 0",
			"user 3 (new): new",
			"migration 20251005115411_initial: newly applied",
			"migration history table: absent -> present"
		]);
	});

	it("reports removed tiles, users and migrations and a changed where clause", () => {
		const before = baseSnapshot();
		before.migrations = [applied("m1", "1")];
		const after = baseSnapshot();
		after.pixelsWhere = "tileX = 1";
		after.tiles = [];
		after.users = [];
		after.migrations = [];
		expect(diffSnapshots(before, after)).toEqual([
			"pixels: where clause differs (all vs tileX = 1)",
			"tile 0/600/1100: missing",
			"user 2 (player1): missing",
			"migration m1: no longer recorded"
		]);
	});
});

describe("scratch database guards", () => {
	it("databaseNameOf reads the database from a mysql URL", () => {
		expect(databaseNameOf("mysql://root:testpass@127.0.0.1:3307/openplace_test_compat")).toBe("openplace_test_compat");
		expect(() => databaseNameOf("mysql://root:testpass@127.0.0.1:3307/")).toThrow(/No database name/);
	});

	it("assertScratchDatabase accepts only openplace_test_* names and URLs", () => {
		expect(assertScratchDatabase("openplace_test_migrate")).toBe("openplace_test_migrate");
		expect(assertScratchDatabase("mysql://root:x@127.0.0.1:3307/openplace_test_compat")).toBe("openplace_test_compat");
		for (const bad of ["openplace", "openplace_restore", "mysql://root:x@127.0.0.1:3307/openplace", "openplace_test-bad", "openplace_test_x;drop"]) {
			expect(() => assertScratchDatabase(bad), bad).toThrow(/Refusing to touch database/);
		}
		expect(SCRATCH_DB_PREFIX).toBe("openplace_test_");
	});

	it("databaseUrlFor swaps only the database name of the test URL", () => {
		const url = new URL(databaseUrlFor("openplace_test_migrate"));
		const base = new URL(process.env["DATABASE_URL"]!);
		expect(url.pathname).toBe("/openplace_test_migrate");
		expect(url.host).toBe(base.host);
		expect(url.username).toBe(base.username);
		expect(url.password).toBe(base.password);
		expect(() => databaseUrlFor("openplace")).toThrow(/Refusing/);
	});

	it("createScratchDatabase and runPrisma refuse non-scratch databases before touching anything", async () => {
		await expect(createScratchDatabase(prisma, "openplace")).rejects.toThrow(/Refusing/);
		await expect(runPrisma(["migrate", "status"], { DATABASE_URL: "mysql://root:x@127.0.0.1:3307/openplace" })).rejects.toThrow(/Refusing/);
		await expect(runPrisma(["migrate", "diff", "--from-url", "mysql://root:x@127.0.0.1:3307/openplace"], { DATABASE_URL: databaseUrlFor("openplace_test_compat") }))
			.rejects.toThrow(/Refusing/);
	});
});

describe("DB-backed checksums on the restored fixture", () => {
	beforeAll(async () => {
		await resetDb();
		await restorePreviewSample(prisma);
		await ensureSystemUsers();
		await ensureRegion();
	});

	it("listTables returns every application table and hides the Prisma bookkeeping table", async () => {
		const tables = await listTables(prisma);
		expect(tables).toEqual([...TABLES_IN_FK_ORDER].sort());
		expect(tables).not.toContain(MIGRATIONS_TABLE);
	});

	it("tableCounts defaults to every table and matches the sidecar for the fixture tables", async () => {
		const counts = await tableCounts(prisma);
		expect(Object.keys(counts).sort()).toEqual([...TABLES_IN_FK_ORDER].sort());
		for (const [table, expected] of Object.entries(sidecar.tables)) {
			const actual = table === "User" ? counts[table]! - 2 : counts[table];
			expect(actual, table).toBe(expected);
		}
		expect(counts["Session"]).toBe(0);
		expect(await tableCounts(prisma, ["Tile", "Alliance"])).toEqual({ Tile: sidecar.tables["Tile"], Alliance: sidecar.tables["Alliance"] });
	});

	it("pixelChecksum over the whole table equals the sidecar (only the sample is present) and honours a where clause", async () => {
		expect(await pixelChecksum(prisma)).toEqual(sidecar.pixels);
		expect(await pixelChecksum(prisma, sidecar.sample.pixelsWhere)).toEqual(sidecar.pixels);
		const [tile] = sidecar.sample.tiles;
		const single = await pixelChecksum(prisma, `tileX = ${tile!.x} AND tileY = ${tile!.y}`);
		expect(single.count).toBe(sidecar.pixelsPerTile.find(t => t.tileX === tile!.x && t.tileY === tile!.y)!.count);
		expect(BigInt(single.crcSum)).toBeLessThan(BigInt(sidecar.pixels.crcSum));
	});

	it("rowChecksum returns count 0 / crcSum '0' / null ids for an empty result", async () => {
		expect(await rowChecksum(prisma, "Pixel", PIXEL_CRC_COLUMNS, "1 = 0")).toEqual({ count: 0, crcSum: "0", minId: null, maxId: null });
	});

	it("rowChecksum works for other tables and rejects bad identifiers without querying", async () => {
		const users = await rowChecksum(prisma, "User", ["id", "name", "droplets"], "id > 0");
		expect(users.count).toBe(sidecar.tables["User"]);
		expect(users.minId).toBe(1);
		expect(users.maxId).toBe(sidecar.users.at(-1)!.id);
		expect(users.crcSum).toMatch(/^\d+$/);
		await expect(rowChecksum(prisma, "User", ["id; DROP"])).rejects.toThrow(/Invalid SQL identifier/);
		await expect(rowChecksum(prisma, "User", [])).rejects.toThrow(/at least one column/);
		await expect(rowChecksum(prisma, "Us er", ["id"])).rejects.toThrow(/Invalid SQL identifier/);
	});

	it("tileChecksums and userSnapshot equal the sidecar", async () => {
		expect(await tileChecksums(prisma)).toEqual(sidecar.tiles);
		expect((await userSnapshot(prisma)).filter(u => u.id > 0)).toEqual(sidecar.users);
	});

	it("tableContent reads every column as text (blobs as HEX, NULL apart from text) and diffTableContent names each changed cell", async () => {
		const tiles = await tableContent(prisma, "Tile");
		expect(tiles.columns).toEqual(["id", "season", "x", "y", "imageData", "createdAt", "updatedAt"]);
		expect(tiles.primaryKey).toEqual(["id"]);
		expect(tiles.rows.length).toBe(sidecar.tables["Tile"]);
		const first = sidecar.tiles.find(t => t.id === Number(tiles.rows[0]![0]))!;
		expect(tiles.rows[0]![4]).toMatch(/^89504E470D0A1A0A[0-9A-F]+$/);
		expect(tiles.rows[0]![4]!.length).toBe(first.length! * 2);
		expect(tiles.rows[0]![6]).toBe(first.updatedAt.replace("T", " ").replace("Z", ""));
		expect(tiles.sha256).toMatch(/^[0-9a-f]{64}$/);

		const users = await tableContent(prisma, "User", ["id", "name", "nickname"]);
		expect(users.rows.some(r => r[2] === null)).toBe(true);
		const player = await prisma.user.findFirstOrThrow({ where: { name: "player1" } });
		await prisma.user.update({ where: { id: player.id }, data: { nickname: null } });
		try {
			const after = await tableContent(prisma, "User", ["id", "name", "nickname"]);
			expect(after.sha256).not.toBe(users.sha256);
			expect(diffTableContent(users, after)).toEqual({
				missing: [],
				added: [],
				changed: [{ key: String(player.id), column: "nickname", before: player.nickname, after: null }]
			});
		} finally {
			await prisma.user.update({ where: { id: player.id }, data: { nickname: player.nickname } });
		}
		expect(diffTableContent(users, await tableContent(prisma, "User", ["id", "name", "nickname"]))).toEqual({ missing: [], added: [], changed: [] });
		await expect(tableContent(prisma, "User", ["nope"])).rejects.toThrow(/has no column nope/);
	});

	it("appliedMigrations reads the harness history: the harness is built with prisma migrate deploy (audit T-2)", async () => {
		expect(compareMigrationHistory(localMigrations(MIGRATIONS_DIR), await appliedMigrations(prisma)).ok).toBe(true);
	});

	it("snapshot bundles counts, pixel checksum, tiles, users and migration history", async () => {
		const snap = await snapshot(prisma, { tables: ["Tile", "Pixel"], pixelsWhere: sidecar.sample.pixelsWhere });
		expect(Object.keys(snap.tables)).toEqual(["Tile", "Pixel"]);
		expect(snap.pixelsWhere).toBe(sidecar.sample.pixelsWhere);
		expect(snap.pixels).toEqual(sidecar.pixels);
		expect(snap.tiles).toEqual(sidecar.tiles);
		expect(snap.users.length).toBe(sidecar.users.length + 2);
		expect(snap.migrations?.length).toBe(localMigrations(MIGRATIONS_DIR).length);
		expect(new Date(snap.takenAt).getTime()).not.toBeNaN();
		expect(diffSnapshots(snap, await snapshot(prisma, { tables: ["Tile", "Pixel"], pixelsWhere: sidecar.sample.pixelsWhere }))).toEqual([]);
	});

	it("diffSnapshots detects a real data change and is silent again once it is reverted", async () => {
		const before = await snapshot(prisma, { tables: ["User"] });
		const player = await prisma.user.findFirstOrThrow({ where: { name: "player1" } });
		await prisma.user.update({ where: { id: player.id }, data: { droplets: player.droplets + 1 } });
		try {
			const lines = diffSnapshots(before, await snapshot(prisma, { tables: ["User"] }));
			expect(lines).toEqual([`user ${player.id} droplets: ${player.droplets} -> ${player.droplets + 1}`]);
		} finally {
			await prisma.user.update({ where: { id: player.id }, data: { droplets: player.droplets } });
		}
		expect(diffSnapshots(before, await snapshot(prisma, { tables: ["User"] }))).toEqual([]);
	});
});
