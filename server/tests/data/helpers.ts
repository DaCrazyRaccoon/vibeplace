/**
 * Helpers private to the data-compatibility tests: fixture restore (SQL
 * splitter + statement runner), sidecar loading, scratch databases and a
 * guarded Prisma CLI runner. No app imports.
 */
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { PreviewSampleSidecar } from "./sidecar.js";
import { assertTestDatabase, databaseNameOf, testDatabaseUrl } from "../helpers/test-db.js";

export const BACKEND_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
export const FIXTURE_DIR = path.join(BACKEND_ROOT, "tests", "data", "fixtures");
export const FIXTURE_SQL = path.join(FIXTURE_DIR, "preview-sample.sql");
export const FIXTURE_JSON = path.join(FIXTURE_DIR, "preview-sample.json");
export const MIGRATIONS_DIR = path.join(BACKEND_ROOT, "prisma", "migrations");
export const SCHEMA_PATH = path.join(BACKEND_ROOT, "prisma", "schema.prisma");
export const PRISMA_CLI = path.join(BACKEND_ROOT, "node_modules", "prisma", "build", "index.js");

/** Only databases with this prefix may be created, dropped or targeted by the CLI from tests. */
export const SCRATCH_DB_PREFIX = "openplace_test_";

export interface RawExecutable {
	$executeRawUnsafe(query: string, ...values: unknown[]): Promise<number>;
}

/**
 * Splits a mariadb-dump script into executable statements. Quote-aware
 * (' " ` with backslash and doubled-quote escapes), drops `--`, `#` and
 * block comments (including MariaDB executable comments such as the
 * `/*M!999999 …` sandbox marker), and never emits an empty statement.
 */
export function splitSqlStatements(sql: string): string[] {
	const statements: string[] = [];
	let current = "";
	let hasContent = false;
	const n = sql.length;
	let i = 0;

	const flush = () => {
		if (hasContent) statements.push(current.trim());
		current = "";
		hasContent = false;
	};

	while (i < n) {
		const c = sql[i]!;

		if (c === "'" || c === "\"" || c === "`") {
			const quote = c;
			let j = i + 1;
			while (j < n) {
				const d = sql[j]!;
				if (d === "\\" && quote !== "`") {
					j += 2;
					continue;
				}
				if (d === quote) {
					if (sql[j + 1] === quote) {
						j += 2;
						continue;
					}
					break;
				}
				j++;
			}
			current += sql.slice(i, j + 1);
			hasContent = true;
			i = j + 1;
			continue;
		}

		if (c === "-" && sql[i + 1] === "-" && (i + 2 >= n || /\s/.test(sql[i + 2]!))) {
			while (i < n && sql[i] !== "\n") i++;
			continue;
		}

		if (c === "#") {
			while (i < n && sql[i] !== "\n") i++;
			continue;
		}

		if (c === "/" && sql[i + 1] === "*") {
			const end = sql.indexOf("*/", i + 2);
			i = end === -1 ? n : end + 2;
			continue;
		}

		if (c === ";") {
			flush();
			i++;
			continue;
		}

		current += c;
		if (!/\s/.test(c)) hasContent = true;
		i++;
	}
	flush();
	return statements;
}

/** Session-level statements a dump carries that must not run through a pooled client. */
const SKIPPED_STATEMENTS = [
	/^set\s+autocommit\b/i,
	/^commit\b/i,
	/^start\s+transaction\b/i,
	/^(un)?lock\s+tables\b/i,
	/^set\s+@/i,
	/^set\s+(names|character_set\w*|time_zone|sql_mode|unique_checks|foreign_key_checks|sql_notes)\b/i
];

export interface RestoreResult {
	executed: number;
	skipped: string[];
}

/** Runs every data statement of a dump, one by one, through `$executeRawUnsafe`. */
export async function restoreSqlScript(db: RawExecutable, sql: string): Promise<RestoreResult> {
	const result: RestoreResult = { executed: 0, skipped: [] };
	for (const statement of splitSqlStatements(sql)) {
		if (SKIPPED_STATEMENTS.some(re => re.test(statement))) {
			result.skipped.push(statement.slice(0, 40));
			continue;
		}
		await db.$executeRawUnsafe(statement);
		result.executed++;
	}
	return result;
}

export function readFixtureSql(): string {
	return readFileSync(FIXTURE_SQL, "utf8");
}

export function readFixtureSidecar(): PreviewSampleSidecar {
	return JSON.parse(readFileSync(FIXTURE_JSON, "utf8")) as PreviewSampleSidecar;
}

/** Restores tests/data/fixtures/preview-sample.sql into the current (already emptied) database. */
export function restorePreviewSample(db: RawExecutable): Promise<RestoreResult> {
	return restoreSqlScript(db, readFixtureSql());
}

export { databaseNameOf };

/** Throws unless the database name (or the URL's database) is a test database (openplace_test or openplace_test_*). */
export function assertScratchDatabase(nameOrUrl: string): string {
	return assertTestDatabase(nameOrUrl);
}

/** The guarded test database URL with another database name (same host, port and credentials). */
export function databaseUrlFor(name: string): string {
	assertScratchDatabase(name);
	const url = new URL(testDatabaseUrl());
	url.pathname = `/${name}`;
	return url.toString();
}

/**
 * A scratch database name derived from this run's harness database, so two
 * runs on different test databases never share a scratch database.
 */
export function scratchNameFor(suffix: string): string {
	return assertScratchDatabase(`${databaseNameOf(testDatabaseUrl())}_${suffix}`);
}

/** Create and drop never touch the harness database itself. */
function assertNotHarness(name: string): void {
	if (name === databaseNameOf(testDatabaseUrl())) {
		throw new Error(`Refusing to drop or re-create the harness database ${JSON.stringify(name)}`);
	}
}

export async function createScratchDatabase(db: RawExecutable, name: string): Promise<void> {
	assertScratchDatabase(name);
	assertNotHarness(name);
	await db.$executeRawUnsafe(`DROP DATABASE IF EXISTS \`${name}\``);
	await db.$executeRawUnsafe(`CREATE DATABASE \`${name}\``);
}

export async function dropScratchDatabase(db: RawExecutable, name: string): Promise<void> {
	assertScratchDatabase(name);
	assertNotHarness(name);
	await db.$executeRawUnsafe(`DROP DATABASE IF EXISTS \`${name}\``);
}

export interface CliResult {
	code: number;
	stdout: string;
	stderr: string;
	/** stdout + stderr, for substring assertions. */
	output: string;
}

export interface PrismaEnv {
	DATABASE_URL: string;
	SHADOW_DATABASE_URL?: string;
}

/**
 * Runs the local Prisma CLI (node_modules/prisma) from the backend root with
 * the given database URLs. Refuses any URL outside the scratch prefix so a
 * stray .env can never route a migration at the preview database.
 */
export async function runPrisma(args: string[], env: PrismaEnv, timeoutMs = 120_000): Promise<CliResult> {
	assertScratchDatabase(env.DATABASE_URL);
	if (env.SHADOW_DATABASE_URL) assertScratchDatabase(env.SHADOW_DATABASE_URL);
	for (let i = 0; i < args.length; i++) {
		const value = args[i]!;
		if (value.includes("://")) assertScratchDatabase(value);
	}
	return new Promise((resolve) => {
		execFile(
			process.execPath,
			[PRISMA_CLI, ...args],
			{
				cwd: BACKEND_ROOT,
				env: { ...process.env, ...env, PRISMA_HIDE_UPDATE_MESSAGE: "1" },
				timeout: timeoutMs,
				maxBuffer: 16 * 1024 * 1024,
				windowsHide: true
			},
			(error, stdout, stderr) => {
				const code = error && typeof (error as NodeJS.ErrnoException & { code?: unknown }).code === "number"
					? (error as { code: number }).code
					: error ? 1 : 0;
				resolve({ code, stdout, stderr, output: `${stdout}\n${stderr}` });
			}
		);
	});
}
