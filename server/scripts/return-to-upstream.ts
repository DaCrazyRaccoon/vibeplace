#!/usr/bin/env tsx
/**
 * The way back from the patched database to upstream openplace (8918adc):
 * audit D-4, owner answer Q9. A verified full backup stays the first way
 * back; this script is for a database that already ran the patch for a
 * while. Nothing is dropped: patch tables, and patch columns with data, move
 * to the archive database `<database>_patch_archive`.
 *
 * Steps:
 *  1. Pre-checks, read only. When one fails, the script stops before any
 *     change. The dry run (the default) stops after them.
 *  2. Emails: upstream stores plaintext, the patch stores ciphertext. Every
 *     `enc:v1:` email is decrypted with EMAIL_ENCRYPTION_KEY. Where the boot
 *     sweep kept the exact upstream text (LegacyEmailOriginal) and the
 *     address did not change since, that text comes back byte for byte.
 *  3. Every applied patch migration's rollback.sql, newest first. Each file
 *     removes its own row from `_prisma_migrations`.
 *  4. scripts/return-to-upstream.sql brings UserRegionStatsDaily level with
 *     UserRegionStats for the rows that changed after the deploy (the patch
 *     does not write the daily table). It runs after the rollbacks, because
 *     it needs the upstream keys (NULL for "none") back in UserRegionStats.
 *  5. Verification: `prisma migrate diff` from the database to the upstream
 *     schema.prisma must be empty; no table outside the 20 upstream tables
 *     and no patch row in `_prisma_migrations` may remain.
 *
 * Usage (stop the backend and take a full backup first):
 *   DATABASE_URL=mysql://… EMAIL_ENCRYPTION_KEY=… npx tsx scripts/return-to-upstream.ts          (dry run)
 *   DATABASE_URL=mysql://… EMAIL_ENCRYPTION_KEY=… npx tsx scripts/return-to-upstream.ts --yes    (changes the database)
 * Option: --upstream-schema <file>: upstream prisma/schema.prisma (default:
 *   `git show 8918adc:prisma/schema.prisma` in the backend checkout).
 *
 * The database user needs CREATE on `<database>_patch_archive` and ALTER,
 * DROP, INSERT on both databases (RENAME TABLE to another database). The
 * script prints counts only: no names, emails or other player data.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { PrismaClient } from "@prisma/client";

export const BACKEND_ROOT = path.resolve(import.meta.dirname, "..");
const MIGRATIONS_DIR = path.join(BACKEND_ROOT, "prisma", "migrations");
const DEFERRED_DIR = path.join(BACKEND_ROOT, "prisma", "deferred");
const PRISMA_CLI = path.join(BACKEND_ROOT, "node_modules", "prisma", "build", "index.js");
const DAILY_BACKFILL_SQL = path.join(BACKEND_ROOT, "scripts", "return-to-upstream.sql");

export const UPSTREAM_COMMIT = "8918adc";
/** Upstream migration folders: every 2025 folder and the one of 2026-03-02. */
export const UPSTREAM_MIGRATION_PATTERN = /^(2025\d{10}|20260302\d{6})_/;
/** The 20 tables of the upstream schema. */
export const UPSTREAM_TABLES = [
	"Alliance",
	"AllianceInvite",
	"BannedIP",
	"BannedUser",
	"FavoriteLocation",
	"LeaderboardView",
	"Notification",
	"PasswordResetToken",
	"Pixel",
	"ProfilePicture",
	"Region",
	"Session",
	"SystemNotification",
	"SystemNotificationRead",
	"Ticket",
	"Tile",
	"User",
	"UserNote",
	"UserRegionStats",
	"UserRegionStatsDaily"
] as const;

const INT_MAX = 2_147_483_647;

/** Backup tables that a rollback reads; a database without them ran an older version of the migration. */
const REQUIRED_TABLES: Record<string, string[]> = {
	"20260905000000_batch6_dedupe_user_names": ["UserNameChange"],
	"20260905000003_batch6_leaderboard_view": ["LeaderboardView_pre_patch"],
	"20260905000005_batch6_region_stats_sentinel": ["UserRegionStats_pre_patch"],
	"20260926000002_clamp_negative_pixels_painted": ["User_pixelsPainted_pre_patch"]
};

/** Values that a narrowing rollback cannot keep; each count must be 0. */
const FIT_CHECKS: { migration: string; what: string; sql: string }[] = [
	{ migration: "20260926000000_widen_event_payouts_log_details", what: "GameEvent.payouts values longer than 65535 bytes", sql: "SELECT COUNT(*) AS n FROM `GameEvent` WHERE LENGTH(`payouts`) > 65535" },
	{ migration: "20260926000000_widen_event_payouts_log_details", what: "ModerationLog.details values longer than 65535 bytes", sql: "SELECT COUNT(*) AS n FROM `ModerationLog` WHERE LENGTH(`details`) > 65535" },
	{ migration: "20260905000004_batch6_widen_columns", what: "Alliance.description values longer than 191 characters", sql: "SELECT COUNT(*) AS n FROM `Alliance` WHERE CHAR_LENGTH(`description`) > 191" },
	{ migration: "20260905000004_batch6_widen_columns", what: "UserNote.content values longer than 191 characters", sql: "SELECT COUNT(*) AS n FROM `UserNote` WHERE CHAR_LENGTH(`content`) > 191" },
	{ migration: "20260905000004_batch6_widen_columns", what: "Ticket.notes values longer than 191 characters", sql: "SELECT COUNT(*) AS n FROM `Ticket` WHERE CHAR_LENGTH(`notes`) > 191" },
	{ migration: "20260905000004_batch6_widen_columns", what: "ProfilePicture.url values longer than 65535 bytes", sql: "SELECT COUNT(*) AS n FROM `ProfilePicture` WHERE LENGTH(`url`) > 65535" },
	{ migration: "20260905000004_batch6_widen_columns", what: "User.picture values longer than 65535 bytes", sql: "SELECT COUNT(*) AS n FROM `User` WHERE LENGTH(`picture`) > 65535" },
	{ migration: "20260905000006_batch6_pixel_bigint", what: "Pixel ids past the INT range", sql: `SELECT COUNT(*) AS n FROM \`Pixel\` WHERE \`id\` > ${INT_MAX}` },
	{ migration: "20260905000006_batch6_pixel_bigint", what: "DeletedPixel ids past the INT range", sql: `SELECT COUNT(*) AS n FROM \`DeletedPixel\` WHERE \`id\` > ${INT_MAX}` }
];

export interface ReturnOptions {
	databaseUrl: string;
	/** false (default): pre-checks only, nothing changes. */
	apply?: boolean;
	/** Upstream prisma/schema.prisma; default `git show 8918adc:prisma/schema.prisma`. */
	upstreamSchemaPath?: string;
	log?: (line: string) => void;
}

export interface ReturnReport {
	database: string;
	archive: string;
	/** Applied patch migrations, in the order their rollbacks run (newest first). */
	rollbacks: string[];
	/** Pre-check failures; not empty = nothing was changed. */
	problems: string[];
	emails: { encrypted: number; decrypted: number; exactOriginals: number; unchanged: number };
	daily: { rowsBefore: number; rowsAfter: number; pixelsBefore: string; pixelsAfter: string; since: string | null } | null;
	/** Rolled-back patch rows removed from `_prisma_migrations` (they carry no schema). */
	staleHistoryRows: number;
	verification: { schemaDiffEmpty: boolean; extraTables: string[]; patchHistoryRows: string[]; diff: string } | null;
	applied: boolean;
}

interface HistoryRow {
	migration_name: string;
	checksum: string;
	started: string;
	finished_at: unknown;
	rolled_back_at: unknown;
}

interface CliResult { code: number; output: string }

function run(command: string, args: string[], env: NodeJS.ProcessEnv, timeoutMs = 3_600_000): Promise<CliResult> {
	return new Promise((resolve) => {
		execFile(command, args, { cwd: BACKEND_ROOT, env, timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
			const code = error ? (typeof (error as { code?: unknown }).code === "number" ? (error as { code: number }).code : 1) : 0;
			resolve({ code, output: `${stdout}\n${stderr}`.trim() });
		});
	});
}

function prismaCli(args: string[], databaseUrl: string): Promise<CliResult> {
	return run(process.execPath, [PRISMA_CLI, ...args], { ...process.env, DATABASE_URL: databaseUrl, PRISMA_HIDE_UPDATE_MESSAGE: "1" });
}

function toNumber(value: unknown): number {
	return typeof value === "bigint" ? Number(value) : Number(value ?? 0);
}

/** The folder of a patch migration: prisma/migrations, or prisma/deferred for a migration held back. */
function migrationFolder(name: string): string | null {
	for (const dir of [MIGRATIONS_DIR, DEFERRED_DIR]) {
		const folder = path.join(dir, name);
		if (existsSync(path.join(folder, "migration.sql"))) return folder;
	}
	return null;
}

/** Checksums that the same migration.sql gets on Linux (LF) and on a Windows checkout (CRLF). */
function acceptedChecksums(file: string): string[] {
	const raw = readFileSync(file, "utf8");
	const lf = raw.replaceAll("\r\n", "\n");
	return [raw, lf, lf.replaceAll("\n", "\r\n")].map(text => createHash("sha256")
		.update(text)
		.digest("hex"));
}

/** Archive tables that a rollback.sql creates (`… @archive, '`.`Name`' …). */
export function archiveTablesOf(rollbackSql: string): string[] {
	return [...new Set([...rollbackSql.matchAll(/@archive, '`\.`(\w+)`/g)].map(m => m[1]!))];
}

async function readUpstreamSchema(options: ReturnOptions): Promise<string> {
	if (options.upstreamSchemaPath) return readFileSync(options.upstreamSchemaPath, "utf8");
	const shown = await run("git", ["show", `${UPSTREAM_COMMIT}:prisma/schema.prisma`], process.env);
	if (shown.code !== 0) throw new Error(`git show ${UPSTREAM_COMMIT}:prisma/schema.prisma failed; pass --upstream-schema <file>:\n${shown.output}`);
	return shown.output;
}

type EmailSecurity = Pick<typeof import("../src/services/account-security.js"), "decryptEmail" | "normalizeEmail" | "emailCryptoConfigured">;

interface EmailPlan {
	updates: { id: number; from: string; to: string }[];
	encrypted: number;
	exactOriginals: number;
	problems: string[];
}

/** Works out the plaintext of every email (read only). */
async function planEmails(db: PrismaClient, hasOriginals: boolean): Promise<EmailPlan> {
	const plan: EmailPlan = { updates: [], encrypted: 0, exactOriginals: 0, problems: [] };
	const rows = await db.$queryRawUnsafe<{ id: number; email: string }[]>("SELECT `id`, `email` FROM `User` WHERE `email` IS NOT NULL ORDER BY `id`");
	const originals = hasOriginals
		? await db.$queryRawUnsafe<{ userId: number; email: string }[]>("SELECT `userId`, `email` FROM `LegacyEmailOriginal`")
		: [];
	plan.encrypted = rows.filter(r => r.email.startsWith("enc:v1:")).length;
	if (plan.encrypted === 0 && originals.length === 0) return plan;

	const key = process.env["EMAIL_ENCRYPTION_KEY"] ?? "";
	if (key.length < 16) {
		plan.problems.push(`EMAIL_ENCRYPTION_KEY is not set (or shorter than 16 characters), but ${plan.encrypted} email(s) are encrypted`);
		return plan;
	}
	const security: EmailSecurity = await import("../src/services/account-security.js");
	const originalOf = new Map(originals.map(o => [toNumber(o.userId), o.email]));
	let undecryptable = 0;
	const finals: { id: number; value: string }[] = [];
	for (const row of rows) {
		const id = toNumber(row.id);
		const plain = row.email.startsWith("enc:v1:") ? security.decryptEmail(row.email) : row.email;
		if (plain === null) {
			undecryptable++;
			continue;
		}
		let value = plain;
		const stored = originalOf.get(id);
		const original = stored === undefined ? null : security.decryptEmail(stored);
		if (stored !== undefined && original === null) undecryptable++;
		if (original !== null && security.normalizeEmail(original) === plain) {
			value = original;
			plan.exactOriginals++;
		}
		finals.push({ id, value });
		if (value !== row.email) plan.updates.push({ id, from: row.email, to: value });
	}
	if (undecryptable > 0) plan.problems.push(`${undecryptable} email(s) do not decrypt with this EMAIL_ENCRYPTION_KEY`);
	const tooLong = finals.filter(f => [...f.value].length > 191).length;
	if (tooLong > 0) plan.problems.push(`${tooLong} email(s) are longer than 191 characters (upstream column VARCHAR(191))`);

	// The upstream unique index compares like the column (utf8mb4_unicode_ci):
	// count the values that would share one index entry.
	if (finals.length > 0) {
		const shared = await db.$transaction(async (tx) => {
			await tx.$executeRawUnsafe("CREATE TEMPORARY TABLE `_rtu_email` (`email` VARCHAR(191) NOT NULL) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci");
			for (const f of finals) await tx.$executeRawUnsafe("INSERT INTO `_rtu_email` (`email`) VALUES (?)", [...f.value].slice(0, 191)
				.join(""));
			const groups = await tx.$queryRawUnsafe<{ n: unknown }[]>("SELECT COUNT(*) AS n FROM (SELECT `email` FROM `_rtu_email` GROUP BY `email` HAVING COUNT(*) > 1) d");
			await tx.$executeRawUnsafe("DROP TEMPORARY TABLE `_rtu_email`");
			return toNumber(groups[0]?.n);
		}, { timeout: 600_000 });
		if (shared > 0) plan.problems.push(`${shared} email value(s) would be held by more than one account under the upstream unique index`);
	}
	return plan;
}

async function tableNames(db: PrismaClient, schema: string): Promise<string[]> {
	const rows = await db.$queryRawUnsafe<{ TABLE_NAME: string }[]>(
		"SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME",
		schema
	);
	return rows.map(r => r.TABLE_NAME);
}

async function dailyTotals(db: PrismaClient): Promise<{ rows: number; pixels: string }> {
	const [row] = await db.$queryRawUnsafe<{ n: unknown; p: unknown }[]>("SELECT COUNT(*) AS n, CAST(IFNULL(SUM(`pixelsPainted`), 0) AS CHAR) AS p FROM `UserRegionStatsDaily`");
	return { rows: toNumber(row?.n), pixels: String(row?.p ?? "0") };
}

export async function returnToUpstream(options: ReturnOptions): Promise<ReturnReport> {
	const log = options.log ?? ((line: string) => console.log(line));
	const db = new PrismaClient({ datasourceUrl: options.databaseUrl });
	const temp = mkdtempSync(path.join(os.tmpdir(), "openplace-return-"));
	const datasourceSchema = path.join(temp, "datasource.prisma");
	writeFileSync(datasourceSchema, "datasource db {\n\tprovider = \"mysql\"\n\turl      = env(\"DATABASE_URL\")\n}\n");
	try {
		const [current] = await db.$queryRawUnsafe<{ name: string | null }[]>("SELECT DATABASE() AS name");
		const database = current?.name ?? "";
		if (!database) throw new Error("DATABASE_URL names no database");
		const archive = `${database}_patch_archive`;
		const report: ReturnReport = {
			database,
			archive,
			rollbacks: [],
			problems: [],
			emails: { encrypted: 0, decrypted: 0, exactOriginals: 0, unchanged: 0 },
			daily: null,
			staleHistoryRows: 0,
			verification: null,
			applied: false
		};
		const tables = new Set(await tableNames(db, database));
		const upstreamSchema = await readUpstreamSchema(options);
		const upstreamSchemaPath = path.join(temp, "upstream-schema.prisma");
		writeFileSync(upstreamSchemaPath, upstreamSchema);

		// 1. Pre-checks (read only).
		if (!tables.has("_prisma_migrations")) {
			report.problems.push("the database has no _prisma_migrations table (it was not deployed with prisma migrate deploy)");
			return report;
		}
		const history = await db.$queryRawUnsafe<HistoryRow[]>(
			"SELECT `migration_name`, `checksum`, DATE_FORMAT(`started_at`, '%Y-%m-%d %H:%i:%s.%f') AS started, `finished_at`, `rolled_back_at` FROM `_prisma_migrations` ORDER BY `started_at`"
		);
		const patchRows = history.filter(h => !UPSTREAM_MIGRATION_PATTERN.test(h.migration_name));
		const applied = patchRows.filter(h => h.finished_at !== null && h.rolled_back_at === null);
		const failed = patchRows.filter(h => h.finished_at === null && h.rolled_back_at === null);
		for (const row of failed) {
			report.problems.push(`migration ${row.migration_name} failed and is not resolved: repair it and run prisma migrate resolve first`);
		}
		const staleNames = new Set(patchRows.filter(h => h.rolled_back_at !== null)
			.map(h => h.migration_name));
		for (const row of applied) staleNames.delete(row.migration_name);
		report.rollbacks = [...new Set(applied.map(h => h.migration_name))].sort()
			.toReversed();

		const rollbackFiles = new Map<string, string>();
		const archiveTargets: string[] = [];
		for (const name of report.rollbacks) {
			const folder = migrationFolder(name);
			const rollback = folder ? path.join(folder, "rollback.sql") : null;
			if (!folder || !rollback || !existsSync(rollback)) {
				report.problems.push(`migration ${name} has no rollback.sql in prisma/migrations or prisma/deferred`);
				continue;
			}
			const recorded = applied.filter(h => h.migration_name === name)
				.map(h => h.checksum);
			const accepted = acceptedChecksums(path.join(folder, "migration.sql"));
			if (!recorded.every(c => accepted.includes(c))) {
				report.problems.push(`migration ${name} was applied from another version of migration.sql; its rollback.sql may not fit this database`);
			}
			for (const table of REQUIRED_TABLES[name] ?? []) {
				if (!tables.has(table)) report.problems.push(`migration ${name}: the backup table ${table} is missing`);
			}
			rollbackFiles.set(name, rollback);
			archiveTargets.push(...archiveTablesOf(readFileSync(rollback, "utf8")));
		}
		const archived = new Set(await tableNames(db, archive));
		const taken = archiveTargets.filter(t => archived.has(t));
		if (taken.length > 0) report.problems.push(`the archive database ${archive} holds ${taken.length} table(s) that the rollbacks create (${taken.join(", ")}): move them away first`);

		const appliedNames = new Set(report.rollbacks);
		for (const check of FIT_CHECKS) {
			if (!appliedNames.has(check.migration)) continue;
			const [row] = await db.$queryRawUnsafe<{ n: unknown }[]>(check.sql);
			const n = toNumber(row?.n);
			if (n > 0) report.problems.push(`${n} ${check.what}: the rollback of ${check.migration} cannot narrow the column`);
		}

		const emailsEncryptedByPatch = appliedNames.has("20260719000004_account_security");
		const emailPlan = emailsEncryptedByPatch
			? await planEmails(db, tables.has("LegacyEmailOriginal"))
			: { updates: [], encrypted: 0, exactOriginals: 0, problems: [] };
		report.problems.push(...emailPlan.problems);
		report.emails = {
			encrypted: emailPlan.encrypted,
			decrypted: emailPlan.updates.length,
			exactOriginals: emailPlan.exactOriginals,
			unchanged: 0
		};

		log(`Database ${database}; archive database ${archive}.`);
		log(`${report.rollbacks.length} patch migration(s) applied; rollbacks run newest first: ${report.rollbacks.join(", ") || "(none)"}.`);
		log(`Emails: ${emailPlan.encrypted} encrypted; ${emailPlan.updates.length} will change; ${emailPlan.exactOriginals} get their exact upstream text back.`);
		if (report.problems.length > 0) {
			for (const problem of report.problems) log(`STOP: ${problem}`);
			log("Nothing was changed.");
			return report;
		}
		if (!options.apply) {
			log("Pre-checks passed. Dry run: nothing was changed. Run again with --yes to return to upstream.");
			return report;
		}

		// 2. Archive database, then the emails.
		report.applied = true;
		await db.$executeRawUnsafe(`CREATE DATABASE IF NOT EXISTS \`${archive}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
		const since = applied.map(h => h.started)
			.sort()[0] ?? null;
		if (emailPlan.updates.length > 0) {
			await db.$transaction(async (tx) => {
				for (const update of emailPlan.updates) {
					const changed = await tx.$executeRawUnsafe("UPDATE `User` SET `email` = ? WHERE `id` = ? AND `email` = ?", update.to, update.id, update.from);
					if (changed !== 1) throw new Error(`the email of user ${update.id} changed during the run; nothing was written`);
				}
			}, { timeout: 600_000 });
			log(`Emails: ${emailPlan.updates.length} row(s) hold plaintext again.`);
		}

		// 3. The rollbacks, newest first.
		for (const name of report.rollbacks) {
			const started = Date.now();
			const result = await prismaCli(["db", "execute", "--schema", datasourceSchema, "--file", rollbackFiles.get(name)!], options.databaseUrl);
			if (result.code !== 0) {
				throw new Error(`rollback of ${name} failed (the rollbacks before it are done; fix the cause and run this script again):\n${result.output}`);
			}
			const [left] = await db.$queryRawUnsafe<{ n: unknown }[]>("SELECT COUNT(*) AS n FROM `_prisma_migrations` WHERE `migration_name` = ?", name);
			if (toNumber(left?.n) !== 0) throw new Error(`rollback of ${name} ran but left its row in _prisma_migrations`);
			log(`Rolled back ${name} (${Date.now() - started} ms).`);
		}

		// 4. The daily stats of the patch era.
		if (since !== null && (await tableNames(db, database)).includes("UserRegionStatsDaily")) {
			const before = await dailyTotals(db);
			const file = path.join(temp, "daily-backfill.sql");
			writeFileSync(file, `SET @since = '${since.replaceAll(/[^\d .:-]/g, "")}';\n${readFileSync(DAILY_BACKFILL_SQL, "utf8")}`);
			const result = await prismaCli(["db", "execute", "--schema", datasourceSchema, "--file", file], options.databaseUrl);
			if (result.code !== 0) throw new Error(`the UserRegionStatsDaily back-fill failed (every rollback is done):\n${result.output}`);
			const after = await dailyTotals(db);
			report.daily = { rowsBefore: before.rows, rowsAfter: after.rows, pixelsBefore: before.pixels, pixelsAfter: after.pixels, since };
			log(`UserRegionStatsDaily: ${before.rows} -> ${after.rows} rows, ${before.pixels} -> ${after.pixels} pixels (changes after ${since}).`);
		}

		// Rolled-back patch rows describe no schema; upstream has no such migration.
		if (staleNames.size > 0) {
			for (const name of staleNames) {
				report.staleHistoryRows += await db.$executeRawUnsafe("DELETE FROM `_prisma_migrations` WHERE `migration_name` = ? AND `rolled_back_at` IS NOT NULL", name);
			}
			log(`Removed ${report.staleHistoryRows} rolled-back patch row(s) from _prisma_migrations.`);
		}

		// 5. Verification.
		const diff = await prismaCli(["migrate", "diff", "--from-schema-datasource", datasourceSchema, "--to-schema-datamodel", upstreamSchemaPath, "--exit-code"], options.databaseUrl);
		const left = await db.$queryRawUnsafe<{ migration_name: string }[]>("SELECT `migration_name` FROM `_prisma_migrations`");
		const upstream = new Set<string>(UPSTREAM_TABLES);
		report.verification = {
			schemaDiffEmpty: diff.code === 0,
			extraTables: (await tableNames(db, database)).filter(t => t !== "_prisma_migrations" && !upstream.has(t)),
			patchHistoryRows: left.map(r => r.migration_name)
				.filter(n => !UPSTREAM_MIGRATION_PATTERN.test(n)),
			diff: diff.code === 0 ? "" : diff.output
		};
		log(`Verification: schema diff to upstream ${UPSTREAM_COMMIT} ${report.verification.schemaDiffEmpty ? "is empty" : "is NOT empty"}; `
			+ `${report.verification.extraTables.length} extra table(s); ${report.verification.patchHistoryRows.length} patch history row(s).`);
		if (!report.verification.schemaDiffEmpty) log(report.verification.diff);
		return report;
	} finally {
		await db.$disconnect();
		rmSync(temp, { recursive: true, force: true });
	}
}

function usage(): never {
	console.error("Usage: DATABASE_URL=mysql://… EMAIL_ENCRYPTION_KEY=… npx tsx scripts/return-to-upstream.ts [--yes] [--upstream-schema <file>]");
	process.exit(2);
}

async function main(argv: string[]): Promise<void> {
	const databaseUrl = process.env["DATABASE_URL"];
	if (!databaseUrl) usage();
	let apply = false;
	let upstreamSchemaPath: string | undefined;
	for (let i = 0; i < argv.length; i++) {
		if (argv[i] === "--yes") apply = true;
		else if (argv[i] === "--upstream-schema" && argv[i + 1]) upstreamSchemaPath = argv[++i];
		else usage();
	}
	const report = await returnToUpstream({ databaseUrl, apply, ...(upstreamSchemaPath ? { upstreamSchemaPath } : {}) });
	const ok = report.problems.length === 0
		&& (!report.applied || (report.verification?.schemaDiffEmpty === true
			&& report.verification.extraTables.length === 0
			&& report.verification.patchHistoryRows.length === 0));
	process.exit(ok ? 0 : 1);
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
	try {
		await main(process.argv.slice(2));
	} catch (error) {
		console.error(error);
		process.exit(1);
	}
}
