/**
 * TB5 (c): migration integrity.
 *
 * @module-tag slow (about 25 s: skip it locally with --tags-filter="!slow", audit T-31)
 *
 * `prisma migrate deploy` on an EMPTY scratch database must apply every
 * folder of prisma/migrations, record a history that matches the local files
 * byte-for-byte (SHA-256 checksums) and produce exactly the schema that
 * schema.prisma describes (`prisma migrate diff` reports no difference).
 * Then the pre-upgrade sample (tests/data/fixtures) must restore into that
 * migrations-built database with the numbers recorded in the sidecar.
 *
 * Scratch databases used (created and dropped here, nothing else is
 * touched): openplace_test_migrate and openplace_test_migrate_shadow. The
 * Prisma CLI is only ever pointed at openplace_test_* databases —
 * helpers.runPrisma refuses anything else — so the preview database can
 * never become a target even though the backend .env names it.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ensureRegion, ensureSystemUsers, prisma, resetDb } from "../helpers/db.js";
import {
	appliedMigrations,
	compareMigrationHistory,
	diffSnapshots,
	listTables,
	localMigrations,
	MIGRATIONS_TABLE,
	pixelChecksum,
	snapshot,
	tableCounts,
	TABLES_IN_FK_ORDER,
	tileChecksums,
	UPGRADE_BACKUP_TABLES,
	userSnapshot,
	type MigrationRow
} from "./checksums.js";
import {
	BACKEND_ROOT,
	createScratchDatabase,
	databaseUrlFor,
	dropScratchDatabase,
	scratchNameFor,
	MIGRATIONS_DIR,
	PRISMA_CLI,
	readFixtureSidecar,
	readFixtureSql,
	restorePreviewSample,
	runPrisma,
	SCHEMA_PATH,
	type CliResult,
	type RestoreResult
} from "./helpers.js";

const MIGRATE_DB = scratchNameFor("migrate");
const SHADOW_DB = scratchNameFor("migrate_shadow");
/** Every CLI call spawns Prisma's schema engine; allow for a busy machine. */
const CLI_TIMEOUT = 180_000;
const INITIAL_MIGRATION = "20251005115411_initial";
const BAN_PROVENANCE_MIGRATION = "20260905000009_batch6_ban_provenance";
/** The migrations of upstream openplace 8918adc: a fixed set, unlike the patch migrations. */
const UPSTREAM_PATTERN = /^(2025\d{10}|20260302\d{6})_/;
const UPSTREAM_COUNT = 28;

const sidecar = readFixtureSidecar();
const FIXTURE_TABLES = Object.keys(sidecar.tables);
const local = localMigrations(MIGRATIONS_DIR);
/** "N migrations found" as the Prisma CLI prints it (audit T-28: derived from the folder list, never hard-coded). */
const FOUND = `${local.length} migrations found in prisma/migrations`;
const migrateUrl = databaseUrlFor(MIGRATE_DB);
const shadowUrl = databaseUrlFor(SHADOW_DB);
const harnessUrl = process.env["DATABASE_URL"]!;

/** The project's Prisma CLI against the migrate scratch database (the shadow is always distinct: Prisma refuses equal URLs). */
function cli(args: string[]): Promise<CliResult> {
	return runPrisma(args, { DATABASE_URL: migrateUrl, SHADOW_DATABASE_URL: shadowUrl }, CLI_TIMEOUT);
}

function readMigration(name: string): string {
	return readFileSync(path.join(MIGRATIONS_DIR, name, "migration.sql"), "utf8");
}

/** Base tables of another database on the same server (the harness client can read information_schema for all of them). */
async function tablesOf(schema: string): Promise<string[]> {
	const rows = await prisma.$queryRawUnsafe<{ TABLE_NAME: string }[]>(
		"SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_TYPE = 'BASE TABLE'",
		schema
	);
	return rows.map(r => r.TABLE_NAME)
		.sort();
}

let scratch: PrismaClient | undefined;
let pending: CliResult;
let deploy: CliResult;
let applied: MigrationRow[] | null;

afterAll(async () => {
	await scratch?.$disconnect();
	await dropScratchDatabase(prisma, SHADOW_DB);
	await dropScratchDatabase(prisma, MIGRATE_DB);
	// Leave the harness database the way every other file expects to find it.
	await resetDb();
	await ensureSystemUsers();
	await ensureRegion();
});

describe("migration files (prisma/migrations)", () => {
	it("has one timestamped folder per migration, in name order, each with a non-empty migration.sql", () => {
		const folders = readdirSync(MIGRATIONS_DIR, { withFileTypes: true })
			.filter(entry => entry.isDirectory())
			.map(entry => entry.name)
			.sort();
		expect(local.map(m => m.name)).toEqual(folders);
		expect(local.map(m => m.name)).toEqual([...local.map(m => m.name)].sort());
		for (const m of local) {
			expect(m.name, m.name).toMatch(/^\d{14}_[a-z0-9_]+$/);
			expect(statSync(m.path).size, m.name).toBeGreaterThan(0);
		}
	});

	it("starts with the 28 upstream migrations of 8918adc; every patch migration sorts after them", () => {
		const upstream = local.filter(m => UPSTREAM_PATTERN.test(m.name));
		const patch = local.filter(m => !UPSTREAM_PATTERN.test(m.name));
		expect(upstream.length).toBe(UPSTREAM_COUNT);
		expect(local.slice(0, UPSTREAM_COUNT)).toEqual(upstream);
		expect(patch.length).toBe(local.length - UPSTREAM_COUNT);
		expect(patch.length).toBeGreaterThan(0);
		expect(local[0]!.name).toBe(INITIAL_MIGRATION);
		expect(patch.map(m => m.name)).toContain(BAN_PROVENANCE_MIGRATION);
	});

	it("a history recorded from LF files (the Linux server) mismatches exactly the migrations this checkout holds with CRLF endings (AUDIT 4d)", () => {
		// Prisma checksums the raw bytes of migration.sql. Git may check the
		// upstream files out with CRLF on Windows, so a rehearsal there records
		// different checksums than the Linux production server. The list of CRLF
		// files depends on the checkout; the invariant below holds on every one.
		const crlf = local.filter(m => readFileSync(m.path, "utf8")
			.includes("\r"))
			.map(m => m.name);
		const linuxHistory: MigrationRow[] = local.map(m => ({
			name: m.name,
			checksum: createHash("sha256")
				.update(readFileSync(m.path, "utf8")
					.replaceAll("\r\n", "\n"))
				.digest("hex"),
			startedAt: "2026-01-01T00:00:00.000Z",
			finishedAt: "2026-01-01T00:00:01.000Z",
			rolledBackAt: null,
			appliedStepsCount: 1,
			logs: null
		}));
		const report = compareMigrationHistory(local, linuxHistory);
		expect(report.checksumMismatch).toEqual(crlf);
		expect(report.missing).toEqual([]);
		expect(report.unknown).toEqual([]);
		expect(report.ok).toBe(crlf.length === 0);
	});
	it("every migration file has uniform line endings, so its checksum is the same wherever the patch is applied (AUDIT 4d)", () => {
		// The files travel inside openplace-backend-spa.patch, which carries them
		// byte for byte, so Windows and the Linux server record the same checksum.
		// A file with mixed endings would break that, and a .gitattributes rule
		// that rewrote the committed files would change the checksums of the
		// migrations an instance has already applied.
		const uniform = (text: string) => {
			const returns = text.split(String.fromCodePoint(13)).length - 1;
			const breaks = text.split(String.fromCodePoint(10)).length - 1;
			return returns === 0 || returns === breaks;
		};
		for (const migration of local) {
			expect(uniform(readFileSync(migration.path, "utf8")), migration.name).toBe(true);
			const rollback = path.join(path.dirname(migration.path), "rollback.sql");
			if (!existsSync(rollback)) continue;
			expect(uniform(readFileSync(rollback, "utf8")), `${migration.name} rollback`).toBe(true);
		}
	});

	it("pins the mysql provider in migration_lock.toml", () => {
		const lock = readFileSync(path.join(MIGRATIONS_DIR, "migration_lock.toml"), "utf8");
		expect(lock).toMatch(/^provider = "mysql"$/m);
	});

	it("starts by creating the 12 core tables; 20260905000009 adds the User.bannedViaUserId column (Batch 6)", () => {
		const initial = readMigration(INITIAL_MIGRATION);
		const created = [...initial.matchAll(/CREATE TABLE `(\w+)`/g)].map(m => m[1]);
		expect(created).toEqual([
			"User", "Alliance", "BannedUser", "AllianceInvite", "FavoriteLocation", "Tile",
			"Pixel", "Region", "ProfilePicture", "Session", "Ticket", "UserNote"
		]);
		expect(readMigration(BAN_PROVENANCE_MIGRATION)).toContain("ALTER TABLE `User` ADD COLUMN `bannedViaUserId` INTEGER NULL;");
	});

	it("20251102041731_drop_indexes_pixel relies on MariaDB-only `DROP INDEX IF EXISTS … ON` while the lock file says mysql (AUDIT 4d / B5-31)", () => {
		const sql = readMigration("20251102041731_drop_indexes_pixel");
		expect(sql.match(/DROP INDEX IF EXISTS `Pixel_\w+` ON `Pixel`;/g)).toHaveLength(5);
	});
	it("the MariaDB requirement is documented next to the migrations (Batch 6, AUDIT 4d / B5-31)", () => {
		const readme = readFileSync(path.join(MIGRATIONS_DIR, "README.md"), "utf8");
		expect(readme).toContain("MariaDB 10.11");
		expect(readme).toContain("DROP INDEX IF EXISTS");
		expect(readme).toContain("migrate resolve --applied");
	});

	it("every patch migration ships a rollback.sql (utf8mb4) that removes its own history row, and no more (audit D-4, Q9)", () => {
		const patch = local.filter(m => !UPSTREAM_PATTERN.test(m.name));
		expect(patch.length).toBeGreaterThan(20);
		for (const m of patch) {
			const rollback = path.join(path.dirname(m.path), "rollback.sql");
			expect(existsSync(rollback), m.name).toBe(true);
			const sql = readFileSync(rollback, "utf8");
			expect(sql, m.name).toContain("SET NAMES utf8mb4;");
			const historyDeletes = sql.match(/DELETE FROM `_prisma_migrations`[^\n]*/g) ?? [];
			expect(historyDeletes, m.name).toEqual([`DELETE FROM \`_prisma_migrations\` WHERE \`migration_name\` = '${m.name}';`]);
			expect(sql.trimEnd()
				.endsWith(historyDeletes[0]!), m.name).toBe(true);
		}
	});

	it("no rollback.sql drops or empties a table: patch tables and patch column values move to <database>_patch_archive (hard rule)", () => {
		const patch = local.filter(m => !UPSTREAM_PATTERN.test(m.name));
		let droppedColumns = 0;
		for (const m of patch) {
			const sql = readFileSync(path.join(path.dirname(m.path), "rollback.sql"), "utf8");
			expect(sql, m.name).not.toMatch(/DROP\s+TABLE/i);
			expect(sql, m.name).not.toMatch(/TRUNCATE/i);
			// A column is dropped only after its values went to the archive in the same file.
			for (const [statement, table] of sql.matchAll(/ALTER TABLE `(\w+)`[^;]*;/g)) {
				for (const [, column] of statement.matchAll(/DROP COLUMN IF EXISTS `(\w+)`/g)) {
					droppedColumns++;
					const archived = new RegExp(`CREATE TABLE \`', @archive, '\`\\.\`\\w+\` AS SELECT [^']*\`${column}\`[^']*FROM \`${table}\``);
					expect(sql, `${m.name}: ${table}.${column}`).toMatch(archived);
				}
			}
		}
		expect(droppedColumns).toBe(23);
	});

	it("a rollback.sql with a pre-check runs every pre-check before its first change (it stops before any change)", () => {
		const patch = local.filter(m => !UPSTREAM_PATTERN.test(m.name));
		const changes = /^\s*(ALTER|UPDATE|INSERT|DELETE|CREATE|DROP|RENAME|START|EXECUTE IMMEDIATE CONCAT\('(CREATE|RENAME))/im;
		let withPreCheck = 0;
		for (const m of patch) {
			const sql = readFileSync(path.join(path.dirname(m.path), "rollback.sql"), "utf8")
				.replaceAll(/^--[^\n]*\n/gm, "");
			const signal = sql.lastIndexOf("SIGNAL SQLSTATE");
			if (signal === -1) continue;
			withPreCheck++;
			expect(sql.search(changes), m.name).toBeGreaterThan(signal);
		}
		expect(withPreCheck).toBeGreaterThan(20);
	});

	it("the patch migrations change or remove upstream rows only after they kept the old data (no DROP TABLE, no TRUNCATE)", () => {
		const sql = local.filter(m => !UPSTREAM_PATTERN.test(m.name))
			.map(m => readFileSync(m.path, "utf8"))
			.join("\n");
		expect(sql).not.toMatch(/DROP\s+TABLE/i);
		expect(sql).not.toMatch(/TRUNCATE/i);
		// The only DELETE merges duplicate UserRegionStats rows; step 1 of the same migration kept them.
		const deletes = (sql.match(/^\s*DELETE\b[^\n]*/gim) ?? []).map(line => line.trim());
		expect(deletes).toEqual(["DELETE s FROM `UserRegionStats` s"]);
		const merge = readMigration("20260905000005_batch6_region_stats_sentinel");
		expect(merge.indexOf("INSERT IGNORE INTO `UserRegionStats_pre_patch`")).toBeLessThan(merge.indexOf("DELETE s FROM `UserRegionStats` s"));
		const dedupe = readMigration("20260905000000_batch6_dedupe_user_names");
		expect(dedupe.indexOf("SIGNAL SQLSTATE")).toBeLessThan(dedupe.indexOf("CREATE TABLE IF NOT EXISTS `UserNameChange`"));
		expect(dedupe.indexOf("INSERT IGNORE INTO `UserNameChange`")).toBeLessThan(dedupe.indexOf("UPDATE `User` `u`"));
		const clamp = readMigration("20260926000002_clamp_negative_pixels_painted");
		expect(clamp.indexOf("INSERT IGNORE INTO `User_pixelsPainted_pre_patch`")).toBeLessThan(clamp.indexOf("UPDATE `User` `u`"));
		expect(readMigration("20260905000001_batch6_indexes")).toContain("CREATE UNIQUE INDEX `User_name_key` ON `User`(`name`);");
		// The LeaderboardView cache is renamed, not converted (audit D-5).
		expect(readMigration("20260905000003_batch6_leaderboard_view")).toContain("RENAME TABLE `LeaderboardView` TO `LeaderboardView_pre_patch`;");
	});

	it("upstream emails are not marked verified (audit D-17)", () => {
		const sql = readMigration("20260719000008_email_verification");
		expect(sql).toContain("ADD COLUMN `emailVerified` BOOLEAN NOT NULL DEFAULT false");
		expect(sql).not.toMatch(/UPDATE\s+`User`/i);
	});

	it("the Pixel BIGINT migration waits in prisma/deferred with its rollback and a README (audit D-7, Q10); Pixel.id is INT", () => {
		const deferred = path.join(BACKEND_ROOT, "prisma", "deferred", "20260905000006_batch6_pixel_bigint");
		expect(local.map(m => m.name)).not.toContain("20260905000006_batch6_pixel_bigint");
		expect(readFileSync(path.join(deferred, "migration.sql"), "utf8")).toContain("MODIFY `id` BIGINT NOT NULL AUTO_INCREMENT");
		expect(readFileSync(path.join(deferred, "rollback.sql"), "utf8")).toContain("SIGNAL SQLSTATE");
		expect(readFileSync(path.join(deferred, "README.md"), "utf8")).toContain("When to apply it");
		const schema = readFileSync(SCHEMA_PATH, "utf8");
		expect(schema).toMatch(/model Pixel \{\n\s+id\s+Int\s+@id @default\(autoincrement\(\)\)/);
		expect(schema).toMatch(/model DeletedPixel \{\n\s+id\s+Int\s+@id @default\(autoincrement\(\)\)/);
	});

	it("the upgrade backup tables are models with @@ignore (the client never reads them; the drift check covers them)", () => {
		const schema = readFileSync(SCHEMA_PATH, "utf8");
		for (const table of UPGRADE_BACKUP_TABLES) {
			const model = new RegExp(`model \\w+ \\{[^}]*@@map\\("${table}"\\)\\n\\s+@@ignore\\n\\}`);
			expect(schema, table).toMatch(model);
		}
	});

	it("20260719000004_account_security is the only 20260719 patch migration that drops anything: the User_email_key unique index (AUDIT 4d / B5-30)", () => {
		const dropping = local
			.filter(m => m.name.startsWith("20260719") && /\bDROP\b/i.test(readFileSync(m.path, "utf8")))
			.map(m => m.name);
		expect(dropping).toEqual(["20260719000004_account_security"]);
		const sql = readMigration("20260719000004_account_security");
		expect(sql).toContain("DROP INDEX `User_email_key` ON `User`;");
		expect(sql).toContain("ADD COLUMN `emailHash` VARCHAR(191) NULL");
		expect(sql).toContain("CREATE UNIQUE INDEX `User_emailHash_key` ON `User`(`emailHash`);");
	});
	it("the boot checks (legacy-email sweep, sentinel users) are awaited before listen (Batch 6, AUDIT 4d / B5-30)", () => {
		const index = readFileSync(path.join(BACKEND_ROOT, "src", "index.ts"), "utf8");
		const checks = index.indexOf("await runBootChecks(prisma);");
		const listen = index.indexOf("app.listen(");
		expect(checks).toBeGreaterThan(0);
		expect(listen).toBeGreaterThan(checks);
		expect(index).not.toContain("encryptLegacyEmails(prisma)\n\t\t.catch");
	});

	it.skip("docker-compose runs only `prisma migrate deploy` — no `prisma db push` after it (Batch 6, AUDIT 4d)", () => {
		const compose = readFileSync(path.join(BACKEND_ROOT, "docker-compose.yml"), "utf8");
		expect(compose).toContain("npx prisma migrate deploy");
		expect(compose).not.toContain("prisma db push");
	});
});

describe("prisma migrate deploy on an empty scratch database", () => {
	beforeAll(async () => {
		await createScratchDatabase(prisma, MIGRATE_DB);
		await createScratchDatabase(prisma, SHADOW_DB);
		pending = await cli(["migrate", "status"]);
		deploy = await cli(["migrate", "deploy"]);
		scratch = new PrismaClient({ datasourceUrl: migrateUrl });
	});

	it("uses the project's own Prisma CLI from node_modules", () => {
		expect(existsSync(PRISMA_CLI)).toBe(true);
		expect(PRISMA_CLI.startsWith(BACKEND_ROOT)).toBe(true);
	});

	it("before the deploy, migrate status lists every migration as pending and exits 1", () => {
		expect(pending.code, pending.output).toBe(1);
		expect(pending.output).toContain(`Datasource "db": MySQL database "${MIGRATE_DB}"`);
		expect(pending.output).toContain(FOUND);
		expect(pending.output).toContain("Following migrations have not yet been applied:");
		for (const m of local) {
			expect(pending.output, m.name).toContain(m.name);
		}
	});

	it("targets the scratch datasource (the .env DATABASE_URL is overridden), finds every migration and applies all of them", () => {
		expect(deploy.code, deploy.output).toBe(0);
		expect(deploy.output).toContain(`Datasource "db": MySQL database "${MIGRATE_DB}"`);
		expect(deploy.output).not.toContain("MySQL database \"openplace\"");
		expect(deploy.output).toContain(FOUND);
		expect(deploy.output).toContain("All migrations have been successfully applied.");
		for (const m of local) {
			expect(deploy.output, m.name).toContain(`${m.name}/`);
		}
	});

	it("records one finished row per migration in _prisma_migrations, in name order, none rolled back, no logs", async () => {
		applied = await appliedMigrations(scratch!);
		expect(applied).not.toBeNull();
		expect(applied!.length).toBe(local.length);
		expect(applied!.map(m => m.name)).toEqual(local.map(m => m.name));
		for (const row of applied!) {
			expect(row.finishedAt, row.name).not.toBeNull();
			expect(new Date(row.finishedAt!).getTime(), row.name).toBeGreaterThanOrEqual(new Date(row.startedAt).getTime());
			expect(row.rolledBackAt, row.name).toBeNull();
			expect(row.appliedStepsCount, row.name).toBe(1);
			expect(row.logs, row.name).toBeNull();
		}
	});

	it("stores the SHA-256 of each migration.sql as the checksum, so the local files and the history agree", () => {
		expect(compareMigrationHistory(local, applied)).toEqual({
			missing: [],
			unknown: [],
			checksumMismatch: [],
			unfinished: [],
			rolledBack: [],
			ok: true
		});
	});

	it("creates exactly the application tables of schema.prisma plus the bookkeeping table, all empty", async () => {
		expect(await listTables(scratch!)).toEqual([...TABLES_IN_FK_ORDER].sort());
		expect(await tablesOf(MIGRATE_DB)).toEqual([MIGRATIONS_TABLE, ...TABLES_IN_FK_ORDER].sort());
		const counts = await tableCounts(scratch!);
		expect(Object.keys(counts).length).toBe(TABLES_IN_FK_ORDER.length);
		for (const [table, n] of Object.entries(counts)) {
			expect(n, table).toBe(0);
		}
	});

	it("migrate status then reports the schema as up to date and exits 0", async () => {
		const status = await cli(["migrate", "status"]);
		expect(status.code, status.output).toBe(0);
		expect(status.output).toContain(FOUND);
		expect(status.output).toContain("Database schema is up to date!");
	}, CLI_TIMEOUT);

	it("a second migrate deploy is a no-op and leaves the history untouched", async () => {
		const again = await cli(["migrate", "deploy"]);
		expect(again.code, again.output).toBe(0);
		expect(again.output).toContain("No pending migrations to apply.");
		expect(again.output).not.toContain("Applying migration");
		expect(await appliedMigrations(scratch!)).toEqual(applied);
	}, CLI_TIMEOUT);

	it("migrate diff from the deployed database to schema.prisma detects no difference", async () => {
		const diff = await cli(["migrate", "diff", "--from-url", migrateUrl, "--to-schema-datamodel", SCHEMA_PATH, "--exit-code"]);
		expect(diff.code, diff.output).toBe(0);
		expect(diff.output).toContain("No difference detected.");
	}, CLI_TIMEOUT);

	it("migrate diff from the migration folder (replayed on the shadow database) to schema.prisma detects no difference", async () => {
		const diff = await cli([
			"migrate", "diff",
			"--from-migrations", MIGRATIONS_DIR,
			"--to-schema-datamodel", SCHEMA_PATH,
			"--shadow-database-url", shadowUrl,
			"--exit-code"
		]);
		expect(diff.code, diff.output).toBe(0);
		expect(diff.output).toContain("No difference detected.");
	}, CLI_TIMEOUT);

	it("the migrations-built schema and the harness database schema are identical", async () => {
		const diff = await cli(["migrate", "diff", "--from-url", migrateUrl, "--to-url", harnessUrl, "--exit-code"]);
		expect(diff.code, diff.output).toBe(0);
		expect(diff.output).toContain("No difference detected.");
	}, CLI_TIMEOUT);

	it("the harness database matches schema.prisma", async () => {
		const diff = await cli(["migrate", "diff", "--from-url", harnessUrl, "--to-schema-datamodel", SCHEMA_PATH, "--exit-code"]);
		expect(diff.code, diff.output).toBe(0);
		expect(diff.output).toContain("No difference detected.");
	}, CLI_TIMEOUT);

	it("negative control: a datamodel with one extra model makes the same diff exit 2 with a CREATE TABLE script", async () => {
		const dir = mkdtempSync(path.join(os.tmpdir(), "openplace-tb5-schema-"));
		try {
			const drifted = path.join(dir, "schema.prisma");
			writeFileSync(drifted, `${readFileSync(SCHEMA_PATH, "utf8")}\nmodel Tb5DriftCheck {\n  id Int @id @default(autoincrement())\n}\n`);
			const diff = await cli(["migrate", "diff", "--from-url", migrateUrl, "--to-schema-datamodel", drifted, "--exit-code", "--script"]);
			expect(diff.code, diff.output).toBe(2);
			expect(diff.output).toContain("CREATE TABLE `Tb5DriftCheck`");
			expect(diff.output).not.toContain("No difference detected.");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	}, CLI_TIMEOUT);
});

describe("the pre-upgrade sample restores into the migrations-built database", () => {
	let restore: RestoreResult;

	beforeAll(async () => {
		restore = await restorePreviewSample(scratch!);
	});

	it("runs every INSERT of the dump", () => {
		const inserts = readFixtureSql()
			.match(/^INSERT INTO `/gm)?.length ?? 0;
		expect(inserts).toBeGreaterThan(0);
		expect(restore.executed).toBe(inserts);
	});

	it("every fixture table has the expected row count", async () => {
		expect(await tableCounts(scratch!, FIXTURE_TABLES)).toEqual(sidecar.tables);
	});

	it("the sampled pixels keep their count, CRC sum and id range", async () => {
		expect(await pixelChecksum(scratch!, sidecar.sample.pixelsWhere)).toEqual(sidecar.pixels);
		expect(await pixelChecksum(scratch!)).toEqual(sidecar.pixels);
	});

	it("tile PNG blobs and user tuples are exact", async () => {
		expect(await tileChecksums(scratch!)).toEqual(sidecar.tiles);
		expect(await userSnapshot(scratch!)).toEqual(sidecar.users);
	});

	it("keeps the migration history next to the restored data", async () => {
		expect(compareMigrationHistory(local, await appliedMigrations(scratch!)).ok).toBe(true);
	});

	it("is identical to the same restore into the harness database, migration history included (both are built by migrate deploy)", async () => {
		await resetDb();
		await restorePreviewSample(prisma);
		const options = { tables: FIXTURE_TABLES, pixelsWhere: sidecar.sample.pixelsWhere };
		const lines = diffSnapshots(await snapshot(prisma, options), await snapshot(scratch!, options));
		expect(lines).toEqual([]);
	});
});
