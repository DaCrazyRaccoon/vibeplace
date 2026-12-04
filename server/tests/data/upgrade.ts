/**
 * Helpers for the upgrade tests (upgrade-compat.test.ts, upgrade-edge-cases
 * .test.ts): build a scratch database the way an UPSTREAM openplace instance
 * has it (only the 28 migrations of openplaceteam/openplace 8918adc), then
 * run the real patch deployment (`prisma migrate deploy` with every local
 * migration) on it. No app imports; every database goes through the
 * scratch guard of helpers.ts.
 */
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { type CliResult, databaseUrlFor, FIXTURE_DIR, MIGRATIONS_DIR, runPrisma } from "./helpers.js";

/** Upstream migration folders: every 2025 folder and the one of 2026-03-02 (8918adc). */
export const UPSTREAM_MIGRATION_PATTERN = /^(2025\d{10}|20260302\d{6})_/;
/** openplace 8918adc ships exactly this many migrations; the patch adds its own after them. */
export const UPSTREAM_MIGRATION_COUNT = 28;

/** The 20 tables of the upstream schema (8918adc prisma/schema.prisma). */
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

export const UPSTREAM_SAMPLE_SQL = path.join(FIXTURE_DIR, "upstream-sample.sql");

/** Names of the local upstream migration folders, sorted. */
export function upstreamMigrationNames(): string[] {
	return readdirSync(MIGRATIONS_DIR)
		.filter(name => UPSTREAM_MIGRATION_PATTERN.test(name))
		.sort();
}

export interface StagedMigrations {
	/** A datasource-only schema.prisma; Prisma reads the migrations next to it. */
	schemaPath: string;
	names: string[];
	cleanup(): void;
}

/**
 * Copies the upstream migration folders (byte for byte, so the checksums in
 * `_prisma_migrations` equal the ones the patched deploy computes) and the
 * lock file into a temporary folder next to a datasource-only schema.
 */
export function stageUpstreamMigrations(): StagedMigrations {
	const dir = mkdtempSync(path.join(os.tmpdir(), "openplace-upstream-"));
	const target = path.join(dir, "migrations");
	mkdirSync(target);
	const names = upstreamMigrationNames();
	for (const name of names) {
		cpSync(path.join(MIGRATIONS_DIR, name), path.join(target, name), { recursive: true });
	}
	copyFileSync(path.join(MIGRATIONS_DIR, "migration_lock.toml"), path.join(target, "migration_lock.toml"));
	const schemaPath = path.join(dir, "schema.prisma");
	writeFileSync(schemaPath, "datasource db {\n\tprovider = \"mysql\"\n\turl      = env(\"DATABASE_URL\")\n}\n");
	return { schemaPath, names, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

/** `prisma migrate deploy` of the staged upstream migrations on an (empty) scratch database. */
export function deployUpstream(database: string, staged: StagedMigrations, timeoutMs = 300_000): Promise<CliResult> {
	return runPrisma(["migrate", "deploy", "--schema", staged.schemaPath], { DATABASE_URL: databaseUrlFor(database) }, timeoutMs);
}

/** The real patch deployment: `prisma migrate deploy` with the project's schema and every local migration. */
export function deployPatch(database: string, timeoutMs = 300_000): Promise<CliResult> {
	return runPrisma(["migrate", "deploy"], { DATABASE_URL: databaseUrlFor(database) }, timeoutMs);
}

export function readUpstreamSample(): string {
	return readFileSync(UPSTREAM_SAMPLE_SQL, "utf8");
}

/** Names of the migrations that `migrate deploy` reported as applied ("Applying migration `…`"). */
export function appliedByDeploy(result: CliResult): string[] {
	return [...result.output.matchAll(/Applying migration `([^`]+)`/g)].map(m => m[1]!);
}
