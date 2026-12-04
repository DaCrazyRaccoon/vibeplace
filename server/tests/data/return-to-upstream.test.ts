/**
 * @module-tag slow (about 90 s: skip it locally with --tags-filter="!slow", audit T-31)
 *
 * The way back to upstream (audit D-4, owner answer Q9): every patch
 * migration has a rollback.sql, and scripts/return-to-upstream.ts runs them
 * after it decrypts the emails.
 *
 * Scenario A, without play (scratch database `…_rtu`):
 *  1. Upstream database (28 upstream migrations) + fixtures/upstream-sample.sql.
 *  2. Snapshot: every column of every upstream table (tableContent), the
 *     structure of the upstream tables (schemaSignature) and the history.
 *  3. The real patch deployment and the boot checks (emails encrypted, rename
 *     notifications sent).
 *  4. return-to-upstream: a dry run changes nothing; then --yes.
 *  5. Every upstream table is byte for byte what it was (emails plaintext
 *     again, in their exact upstream text), the structure and the history
 *     are the same, `prisma migrate diff` to the upstream schema is empty,
 *     and the patch data waits in `<database>_patch_archive`.
 *  6. The patch deploys again; a second return stops before any change while
 *     the archive holds the tables of the first one.
 *
 * Scenario B, with play after the upgrade (`…_rtu_play`): the rollbacks keep
 * what players did on the patch (pixels on merged stats rows, new stats rows,
 * a later name change), and UserRegionStatsDaily catches up.
 */
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testDatabaseUrl } from "../helpers/test-db.js";
import type { ReturnReport } from "../../scripts/return-to-upstream.js";
import {
	appliedMigrations,
	diffTableContent,
	listTables,
	schemaSignature,
	tableContent,
	type MigrationRow,
	type SchemaSignature,
	type TableContent
} from "./checksums.js";
import { FIXTURE_EMAIL_KEY } from "./fixtures/constants.js";
import { createScratchDatabase, databaseUrlFor, dropScratchDatabase, runPrisma, SCHEMA_PATH, scratchNameFor, type CliResult } from "./helpers.js";
import { deployPatch, deployUpstream, readUpstreamSample, stageUpstreamMigrations, UPSTREAM_TABLES, type StagedMigrations } from "./upgrade.js";
import { restoreSqlScript } from "./helpers.js";

const A = scratchNameFor("rtu");
const B = scratchNameFor("rtu_play");
const archiveOf = (database: string) => `${database}_patch_archive`;
const quiet = { error: () => undefined, warn: () => undefined };
const originalKey = process.env["EMAIL_ENCRYPTION_KEY"];

let server: PrismaClient;
let staged: StagedMigrations;
let a: PrismaClient;
let b: PrismaClient;
let returnToUpstream: typeof import("../../scripts/return-to-upstream.js").returnToUpstream;
let runBootChecks: typeof import("../../src/services/boot-checks.js").runBootChecks;

const beforeA = new Map<string, TableContent>();
let signatureA: SchemaSignature;
let historyA: MigrationRow[] | null = null;
let deployA: CliResult | null = null;
let dryRunA: ReturnReport | null = null;
let historyAfterDryRun: MigrationRow[] | null = null;
let reportA: ReturnReport | null = null;
const returnLog: string[] = [];
const afterA = new Map<string, TableContent>();

async function buildUpstream(database: string, client: PrismaClient): Promise<void> {
	await createScratchDatabase(server, database);
	await dropScratchDatabase(server, archiveOf(database));
	const upstream = await deployUpstream(database, staged);
	if (upstream.code !== 0) throw new Error(upstream.output);
	await restoreSqlScript(client, readUpstreamSample());
}

async function snapshotUpstream(client: PrismaClient, target: Map<string, TableContent>): Promise<void> {
	for (const table of UPSTREAM_TABLES) target.set(table, await tableContent(client, table));
}

beforeAll(async () => {
	process.env["EMAIL_ENCRYPTION_KEY"] = FIXTURE_EMAIL_KEY;
	returnToUpstream = (await import("../../scripts/return-to-upstream.js")).returnToUpstream;
	runBootChecks = (await import("../../src/services/boot-checks.js")).runBootChecks;
	server = new PrismaClient({ datasourceUrl: testDatabaseUrl() });
	staged = stageUpstreamMigrations();
	a = new PrismaClient({ datasourceUrl: databaseUrlFor(A) });
	b = new PrismaClient({ datasourceUrl: databaseUrlFor(B) });

	// Scenario A.
	await buildUpstream(A, a);
	await snapshotUpstream(a, beforeA);
	signatureA = await schemaSignature(a, UPSTREAM_TABLES);
	historyA = await appliedMigrations(a);
	deployA = await deployPatch(A);
	if (deployA.code !== 0) return;
	await runBootChecks(a, quiet);
	dryRunA = await returnToUpstream({ databaseUrl: databaseUrlFor(A), log: () => undefined });
	historyAfterDryRun = await appliedMigrations(a);
	reportA = await returnToUpstream({ databaseUrl: databaseUrlFor(A), apply: true, log: line => returnLog.push(line) });
	await snapshotUpstream(a, afterA);
}, 900_000);

afterAll(async () => {
	await a?.$disconnect();
	await b?.$disconnect();
	for (const database of [A, B]) {
		await dropScratchDatabase(server, database);
		await dropScratchDatabase(server, archiveOf(database));
	}
	await server.$disconnect();
	staged?.cleanup();
	if (originalKey === undefined) delete process.env["EMAIL_ENCRYPTION_KEY"];
	else process.env["EMAIL_ENCRYPTION_KEY"] = originalKey;
});

describe("A. return-to-upstream after an upgrade without play", () => {
	it("the patch deployed on the upstream sample", () => {
		expect(deployA?.code, deployA?.output).toBe(0);
	});

	it("the dry run passes every pre-check and changes nothing", () => {
		expect(dryRunA?.problems).toEqual([]);
		expect(dryRunA?.applied).toBe(false);
		expect(dryRunA?.rollbacks.length).toBeGreaterThan(20);
		expect(dryRunA?.rollbacks).toEqual([...dryRunA!.rollbacks].sort()
			.toReversed());
		expect(dryRunA?.emails).toEqual({ encrypted: 2, decrypted: 2, exactOriginals: 1, unchanged: 0 });
		expect(historyAfterDryRun?.length).toBe((historyA?.length ?? 0) + dryRunA!.rollbacks.length);
	});

	it("runs every rollback, newest first, and the verification passes: schema diff to upstream 8918adc empty, no extra table, no patch history row", () => {
		expect(reportA?.problems).toEqual([]);
		expect(reportA?.applied).toBe(true);
		expect(reportA?.verification).toEqual({ schemaDiffEmpty: true, extraTables: [], patchHistoryRows: [], diff: "" });
		expect(returnLog.filter(line => line.startsWith("Rolled back ")).length).toBe(reportA!.rollbacks.length);
		expect(returnLog.join("\n")).not.toMatch(/@example\./);
	});

	for (const table of UPSTREAM_TABLES) {
		it(`${table}: every column of every row is byte for byte what it was before the upgrade`, () => {
			const old = beforeA.get(table)!;
			const now = afterA.get(table)!;
			expect(now.columns).toEqual(old.columns);
			expect(diffTableContent(old, now)).toEqual({ missing: [], added: [], changed: [] });
			expect(now.sha256).toBe(old.sha256);
		});
	}

	it("the emails are plaintext again, in their exact upstream text", () => {
		const users = afterA.get("User")!;
		const email = users.columns.indexOf("email");
		expect(users.rows.map(r => r[email])
			.filter(e => e !== null)).toEqual(["Alice@Example.com", "bob@example.org"]);
	});

	it("the structure of every upstream table is what it was (columns in order, types, defaults, collations, indexes, foreign keys)", async () => {
		expect(await schemaSignature(a, UPSTREAM_TABLES)).toEqual(signatureA);
		expect(await listTables(a)).toEqual([...UPSTREAM_TABLES].sort());
	});

	it("the migration history is the upstream history again, row for row", async () => {
		expect(await appliedMigrations(a)).toEqual(historyA);
	});

	it("the patch data waits in the archive database, nothing dropped (tables, column values, the rename notices)", async () => {
		const archived = await server.$queryRawUnsafe<{ TABLE_NAME: string; TABLE_ROWS: unknown }[]>(
			"SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME",
			archiveOf(A)
		);
		expect(archived.map(t => t.TABLE_NAME)).toEqual([
			"AccountSignal", "Appeal", "BotFlag", "DeletedPixel", "DeletionBatch", "EmailVerificationToken", "GameEvent", "GameEventAward", "GameEventMember", "GameEventTarget", "GameEvent_types", "LeaderboardView", "LegacyEmailOriginal",
			"ModerationLog", "Notification_renamed", "OverviewTile", "OverviewTile_versions", "PaintEvent", "ProfilePicture_deletedAt",
			"SystemNotificationHidden", "SystemNotification_attachments", "SystemNotification_eventId", "SystemNotification_sticky", "UserNameChange",
			"UserRegionStats_pre_patch", "User_bannedViaUserId", "User_emailHash", "User_emailVerified", "User_pixelsPainted_pre_patch",
			"User_recoveryCodeEnc", "User_recoveryCodeHash", "User_suspendedAt"
		]);
		const count = async (table: string) => Number((await server.$queryRawUnsafe<{ n: bigint }[]>(`SELECT COUNT(*) AS n FROM \`${archiveOf(A)}\`.\`${table}\``))[0]!.n);
		expect(await count("UserNameChange")).toBe(3);
		expect(await count("Notification_renamed")).toBe(3);
		expect(await count("User_emailHash")).toBe(2);
		expect(await count("LegacyEmailOriginal")).toBe(1);
		expect(await count("User_suspendedAt")).toBe(6);
	});

	it("the patch deploys again on the returned database; the drift check is empty", async () => {
		const again = await deployPatch(A);
		expect(again.code, again.output).toBe(0);
		const diff = await runPrisma(["migrate", "diff", "--from-url", databaseUrlFor(A), "--to-schema-datamodel", SCHEMA_PATH, "--exit-code"], { DATABASE_URL: databaseUrlFor(A) }, 180_000);
		expect(diff.code, diff.output).toBe(0);
	}, 300_000);

	it("a second return stops before any change while the archive holds the tables of the first one", async () => {
		const history = await appliedMigrations(a);
		const second = await returnToUpstream({ databaseUrl: databaseUrlFor(A), apply: true, log: () => undefined });
		expect(second.applied).toBe(false);
		expect(second.problems.some(p => p.includes(archiveOf(A)) && p.includes("move them away first"))).toBe(true);
		expect(await appliedMigrations(a)).toEqual(history);
	}, 300_000);
});

describe("B. return-to-upstream after play on the patch", () => {
	const before = new Map<string, TableContent>();
	let report: ReturnReport | null = null;
	let keptId = 0;
	let mergedIds: number[] = [];
	let newRowId = 0;
	let since = "";

	beforeAll(async () => {
		await buildUpstream(B, b);
		await snapshotUpstream(b, before);
		const deploy = await deployPatch(B);
		if (deploy.code !== 0) throw new Error(deploy.output);
		await runBootChecks(b, quiet);

		// Play on the patch, the way the patched code writes. The merge group of
		// player 7 (city 0 and city NULL: two keys for upstream, so one daily
		// twin per row; an exact duplicate would share its daily twins):
		const [group] = await b.$queryRawUnsafe<{ mergedIntoId: number }[]>("SELECT mergedIntoId FROM `UserRegionStats_pre_patch` WHERE mergedIntoId IS NOT NULL AND userId = 7");
		keptId = Number(group!.mergedIntoId);
		mergedIds = (await b.$queryRawUnsafe<{ id: number }[]>("SELECT id FROM `UserRegionStats_pre_patch` WHERE mergedIntoId = ?", keptId)).map(r => Number(r.id));
		// - 5 more pixels on a row that the upgrade merged;
		await b.$executeRawUnsafe("UPDATE `UserRegionStats` SET pixelsPainted = pixelsPainted + 5, lastPaintedAt = NOW(3) WHERE id = ?", keptId);
		// - a first paint of a new day without region or alliance (0 = none on the patch);
		await b.$executeRawUnsafe("INSERT INTO `UserRegionStats` (userId, regionCityId, regionCountryId, allianceId, timePeriod, pixelsPainted, lastPaintedAt) VALUES (3, 0, 0, 0, '2030-01-01 00:00:00.000', 4, NOW(3))");
		newRowId = Number((await b.$queryRawUnsafe<{ id: number }[]>("SELECT MAX(id) AS id FROM `UserRegionStats`"))[0]!.id);
		// - a renamed player picks another name.
		await b.$executeRawUnsafe("UPDATE `User` SET name = 'dave_new' WHERE id = 8");
		since = String((await b.$queryRawUnsafe<{ s: string }[]>("SELECT DATE_FORMAT(MIN(started_at), '%Y-%m-%d %H:%i:%s.%f') AS s FROM `_prisma_migrations` WHERE migration_name LIKE '20260719%'"))[0]!.s);

		report = await returnToUpstream({ databaseUrl: databaseUrlFor(B), apply: true, log: () => undefined });
	}, 900_000);

	it("the return succeeds and the schema is upstream again", () => {
		expect(report?.problems).toEqual([]);
		expect(report?.verification?.schemaDiffEmpty).toBe(true);
	});

	it("the merged row keeps the pixels painted on the patch; the rows the upgrade merged come back as they were", async () => {
		const old = before.get("UserRegionStats")!;
		const col = (name: string) => old.columns.indexOf(name);
		const oldRow = (id: number) => old.rows.find(r => Number(r[col("id")]) === id)!;
		const now = await tableContent(b, "UserRegionStats");
		const nowRow = (id: number) => now.rows.find(r => Number(r[col("id")]) === id);
		expect(Number(nowRow(keptId)![col("pixelsPainted")])).toBe(Number(oldRow(keptId)[col("pixelsPainted")]) + 5);
		for (const id of mergedIds) expect(nowRow(id)).toEqual(oldRow(id));
		for (const key of ["regionCityId", "regionCountryId", "allianceId", "userId", "timePeriod"]) {
			expect(nowRow(keptId)![col(key)], key).toBe(oldRow(keptId)[col(key)]);
		}
	});

	it("a stats row written on the patch gets NULL for \"none\", as upstream writes it", async () => {
		const [row] = await b.$queryRawUnsafe<{ regionCityId: number | null; regionCountryId: number | null; allianceId: number | null }[]>(
			"SELECT regionCityId, regionCountryId, allianceId FROM `UserRegionStats` WHERE id = ?", newRowId
		);
		expect(row).toEqual({ regionCityId: null, regionCountryId: null, allianceId: null });
	});

	it("UserRegionStatsDaily catches up for the rows that changed after the deploy, and only for them", async () => {
		expect(report?.daily?.since).toBe(since);
		const oldDaily = before.get("UserRegionStatsDaily")!;
		const nowDaily = await tableContent(b, "UserRegionStatsDaily");
		const diff = diffTableContent(oldDaily, nowDaily);
		expect(diff.missing).toEqual([]);
		expect(diff.added).toHaveLength(1);
		const col = (name: string) => nowDaily.columns.indexOf(name);
		const added = nowDaily.rows.find(r => r[col("id")] === diff.added[0])!;
		expect([added[col("userId")], added[col("regionCityId")], added[col("allianceId")], added[col("date")], added[col("pixelsPainted")]])
			.toEqual(["3", null, null, "2030-01-01 00:00:00.000", "4"]);
		// The daily copy of the merged row gets the 5 new pixels (both tables held the same numbers before).
		expect(diff.changed.filter(c => c.column === "pixelsPainted")
			.map(c => Number(c.after) - Number(c.before))).toEqual([5]);
	});

	it("a name the player changed after the upgrade stays; the other renames are undone", async () => {
		const users = await b.$queryRawUnsafe<{ id: number; name: string }[]>("SELECT id, name FROM `User` WHERE id IN (5, 6, 8) ORDER BY id");
		expect(users.map(u => [Number(u.id), u.name])).toEqual([[5, "carol"], [6, "carol"], [8, "dave_new"]]);
	});
});
