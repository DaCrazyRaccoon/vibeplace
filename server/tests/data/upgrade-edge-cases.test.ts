/**
 * @module-tag slow (about 40 s: skip it locally with --tags-filter="!slow", audit T-31)
 *
 * Upgrade edge cases (audit Section 6d), each on its own scratch database
 * built from ONLY the 28 upstream migrations, then deployed with the real
 * `prisma migrate deploy`.
 *
 * Batch 1 locked the failure modes in as `it.fails`; Batch 3 fixed them and
 * turned them into plain tests:
 *
 * - D-1, D-18: the dedupe migration gives every account but one of a shared
 *   name the name `<name>_<id>` (the name cut to fit 191 characters), never
 *   lets a `deleted` account keep the name, records each rename in
 *   UserNameChange, and the boot checks send one notification per renamed
 *   player. When a new name is taken already (the Batch 1 scenario `bob`,
 *   `Bob`, `bob_2` with ids 1, 2, 3: `Bob_2`), the migration stops with a
 *   clear error BEFORE it changes a row.
 * - D-5: a duplicate LeaderboardView (type, mode, entityId) or a NULL
 *   entityId no longer blocks the deploy: the upstream table is kept as
 *   LeaderboardView_pre_patch and the new table starts empty.
 * - D-6: `Alice@example.com` and ` alice@example.com` normalise to one
 *   address; the legacy-email sweep leaves the second one as it is, logs it
 *   and the boot checks finish.
 * - D-13: a negative pixelsPainted becomes 0; the old value is kept in
 *   User_pixelsPainted_pre_patch.
 */
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testDatabaseUrl } from "../helpers/test-db.js";
import { FIXTURE_EMAIL_KEY } from "./fixtures/constants.js";
import { createScratchDatabase, databaseUrlFor, dropScratchDatabase, scratchNameFor, type CliResult } from "./helpers.js";
import { deployPatch, deployUpstream, stageUpstreamMigrations, type StagedMigrations } from "./upgrade.js";

/** The sentinel users that upstream `npm run setup` creates. */
const SENTINELS = "INSERT INTO `User` (id, name, country, passwordHash, banned, updatedAt) VALUES (-1, 'System', 'XX', '', 1, '2025-10-05 00:00:00.000'), (-2, 'Deleted Account', 'XX', '', 1, '2025-10-05 00:00:00.000')";

const LONG_LOWER = "x".repeat(190);
const LONG_UPPER = "X".repeat(190);

/** d1: every shape the dedupe rule must handle; the expected new names. */
const D1_RENAMES: Record<number, string> = {
	11: "Bob_11",
	20: "eve_20",
	21: "Eve_21",
	31: `${"X".repeat(188)}_31`,
	40: "zed_40",
	51: "zoe_51"
};

const SCENARIOS = {
	d1stop: [
		SENTINELS,
		"INSERT INTO `User` (id, name, country, passwordHash, pixelsPainted, banned, updatedAt) VALUES (1, 'bob', 'BV', 'x', 50, 0, '2026-01-01 00:00:00.000'), (2, 'Bob', 'BV', 'x', 10, 0, '2026-01-01 00:00:00.000'), (3, 'bob_2', 'BV', 'x', 5, 0, '2026-01-01 00:00:00.000')"
	],
	d1: [
		SENTINELS,
		// bob keeps the name (most pixels); Bob takes Bob_11; bob_2 is not a candidate any more.
		"INSERT INTO `User` (id, name, country, passwordHash, pixelsPainted, banned, role, updatedAt) VALUES (10, 'bob', 'BV', 'x', 50, 0, 'user', '2026-01-01 00:00:00.000'), (11, 'Bob', 'BV', 'x', 10, 0, 'user', '2026-01-01 00:00:00.000'), (12, 'bob_2', 'BV', 'x', 5, 0, 'user', '2026-01-01 00:00:00.000')",
		// D-18: a deleted account never keeps the name, even with the most pixels; banned comes next.
		"INSERT INTO `User` (id, name, country, passwordHash, pixelsPainted, banned, role, updatedAt) VALUES (20, 'eve', 'BV', 'x', 900, 0, 'deleted', '2026-01-01 00:00:00.000'), (21, 'Eve', 'BV', 'x', 5, 1, 'user', '2026-01-01 00:00:00.000'), (22, 'EVE', 'BV', 'x', 1, 0, 'user', '2026-01-01 00:00:00.000')",
		// 190 characters: the new name is cut to fit the 191 of the column (the old rule failed with 1406).
		`INSERT INTO \`User\` (id, name, country, passwordHash, pixelsPainted, banned, role, updatedAt) VALUES (30, '${LONG_LOWER}', 'BV', 'x', 3, 0, 'user', '2026-01-01 00:00:00.000'), (31, '${LONG_UPPER}', 'BV', 'x', 1, 0, 'user', '2026-01-01 00:00:00.000')`,
		// A trailing space and an accent: one name for the collation.
		"INSERT INTO `User` (id, name, country, passwordHash, pixelsPainted, banned, role, updatedAt) VALUES (40, 'zed', 'BV', 'x', 1, 0, 'user', '2026-01-01 00:00:00.000'), (41, 'zed ', 'BV', 'x', 2, 0, 'user', '2026-01-01 00:00:00.000'), (50, 'Zoë', 'BV', 'x', 0, 0, 'user', '2026-01-01 00:00:00.000'), (51, 'zoe', 'BV', 'x', 0, 0, 'user', '2026-01-01 00:00:00.000')"
	],
	d5dup: [
		SENTINELS,
		"INSERT INTO `User` (id, name, country, passwordHash, updatedAt) VALUES (1, 'player1', 'BV', 'x', '2026-01-01 00:00:00.000')",
		"INSERT INTO `LeaderboardView` (type, mode, entityId, regionId, `rank`, pixelsPainted, lastUpdated) VALUES ('player', 'today', 1, NULL, 1, 10, '2026-01-01 00:00:00.000'), ('player', 'today', 1, NULL, 1, 10, '2026-01-01 00:00:01.000')"
	],
	d5null: [
		SENTINELS,
		"INSERT INTO `User` (id, name, country, passwordHash, updatedAt) VALUES (1, 'player1', 'BV', 'x', '2026-01-01 00:00:00.000')",
		"INSERT INTO `LeaderboardView` (type, mode, entityId, regionId, `rank`, pixelsPainted, lastUpdated) VALUES ('player', 'week', 1, NULL, 1, 30, '2026-01-01 00:00:00.000'), ('player', 'week', NULL, NULL, 2, 3, '2026-01-01 00:00:00.000')"
	],
	d6: [
		SENTINELS,
		"INSERT INTO `User` (id, name, country, passwordHash, email, updatedAt) VALUES (1, 'alice1', 'BV', 'x', 'Alice@example.com', '2026-01-01 00:00:00.000'), (2, 'alice2', 'BV', 'x', ' alice@example.com', '2026-01-01 00:00:00.000'), (3, 'carl', 'BV', 'x', 'carl@example.org', '2026-01-01 00:00:00.000')"
	],
	d13: [
		SENTINELS,
		"INSERT INTO `User` (id, name, country, passwordHash, pixelsPainted, updatedAt) VALUES (1, 'negative', 'BV', 'x', -1000000, '2026-01-01 00:00:00.000'), (2, 'positive', 'BV', 'x', 5, '2026-01-01 00:00:00.000')"
	]
} as const;
type ScenarioName = keyof typeof SCENARIOS;

interface ScenarioResult {
	database: string;
	upstream: CliResult | null;
	loadError: unknown;
	deploy: CliResult | null;
	client: PrismaClient;
}

type BootOutcome = { ok: true; report: Awaited<ReturnType<typeof import("../../src/services/boot-checks.js").runBootChecks>> } | { ok: false; error: unknown };

let server: PrismaClient;
let staged: StagedMigrations;
const results = {} as Record<ScenarioName, ScenarioResult>;
const boot: Partial<Record<ScenarioName, BootOutcome>> = {};
let d1SecondBoot: BootOutcome | null = null;
const bootErrors: string[] = [];
const originalKey = process.env["EMAIL_ENCRYPTION_KEY"];

async function runScenario(name: ScenarioName): Promise<void> {
	const database = scratchNameFor(`edge_${name}`);
	await createScratchDatabase(server, database);
	const result: ScenarioResult = { database, upstream: null, loadError: null, deploy: null, client: new PrismaClient({ datasourceUrl: databaseUrlFor(database) }) };
	results[name] = result;
	result.upstream = await deployUpstream(database, staged);
	if (result.upstream.code !== 0) return;
	try {
		for (const statement of SCENARIOS[name]) await result.client.$executeRawUnsafe(statement);
	} catch (error) {
		result.loadError = error;
		return;
	}
	result.deploy = await deployPatch(database);
}

async function names(name: ScenarioName): Promise<Map<number, string>> {
	const rows = await results[name].client.$queryRawUnsafe<{ id: number; name: string }[]>("SELECT id, name FROM `User` ORDER BY id");
	return new Map(rows.map(r => [Number(r.id), r.name]));
}

beforeAll(async () => {
	server = new PrismaClient({ datasourceUrl: testDatabaseUrl() });
	staged = stageUpstreamMigrations();
	// Independent databases: build them side by side.
	await Promise.all((Object.keys(SCENARIOS) as ScenarioName[]).map(runScenario));

	// The boot checks of the server, with an email key, on each deployed database.
	process.env["EMAIL_ENCRYPTION_KEY"] = FIXTURE_EMAIL_KEY;
	const { runBootChecks } = await import("../../src/services/boot-checks.js");
	const quiet = { error: (...args: unknown[]) => bootErrors.push(args.map(String)
		.join(" ")), warn: () => undefined };
	for (const name of ["d1", "d6"] as const) {
		if (results[name].deploy?.code !== 0) continue;
		boot[name] = await runBootChecks(results[name].client, quiet)
			.then(report => ({ ok: true as const, report }), (error: unknown) => ({ ok: false as const, error }));
	}
	if (boot.d1?.ok) {
		d1SecondBoot = await runBootChecks(results.d1.client, quiet)
			.then(report => ({ ok: true as const, report }), (error: unknown) => ({ ok: false as const, error }));
	}
}, 600_000);

afterAll(async () => {
	for (const result of Object.values(results)) {
		await result.client.$disconnect();
		await dropScratchDatabase(server, result.database);
	}
	await server.$disconnect();
	staged?.cleanup();
	if (originalKey === undefined) delete process.env["EMAIL_ENCRYPTION_KEY"];
	else process.env["EMAIL_ENCRYPTION_KEY"] = originalKey;
});

describe("upgrade edge cases (each on its own upstream-built scratch database)", () => {
	it("builds every edge database from the 28 upstream migrations and loads its rows", () => {
		for (const [name, result] of Object.entries(results)) {
			expect(result.upstream?.code, `${name}: ${result.upstream?.output}`).toBe(0);
			expect(result.loadError, name).toBeNull();
			expect(result.deploy, name).not.toBeNull();
		}
		expect(Object.keys(results)
			.sort()).toEqual(Object.keys(SCENARIOS)
			.sort());
	});

	describe("D-1, D-18: shared user names", () => {
		it("the deploy succeeds; bob and bob_2 keep their names, Bob becomes Bob_11", async () => {
			const deploy = results.d1.deploy!;
			expect(deploy.code, deploy.output).toBe(0);
			const all = await names("d1");
			expect(all.get(10)).toBe("bob");
			expect(all.get(12)).toBe("bob_2");
			expect(all.get(11)).toBe("Bob_11");
		});

		it("a deleted account never keeps the name (D-18); then not banned, most pixels, lowest id", async () => {
			const all = await names("d1");
			expect(all.get(22)).toBe("EVE");
			expect(all.get(20)).toBe("eve_20");
			expect(all.get(21)).toBe("Eve_21");
			expect(all.get(41)).toBe("zed ");
			expect(all.get(40)).toBe("zed_40");
			expect(all.get(50)).toBe("Zoë");
			expect(all.get(51)).toBe("zoe_51");
		});

		it("a 190-character name is cut so that `<name>_<id>` fits the 191 characters of the column", async () => {
			const all = await names("d1");
			expect(all.get(30)).toBe(LONG_LOWER);
			expect(all.get(31)).toBe(D1_RENAMES[31]);
			expect([...all.get(31)!].length).toBe(191);
		});

		it("every name is unique for the collation, and the unique index exists", async () => {
			const client = results.d1.client;
			const [row] = await client.$queryRawUnsafe<{ total: bigint; distinctNames: bigint }[]>("SELECT COUNT(*) AS total, COUNT(DISTINCT name) AS distinctNames FROM `User`");
			expect(Number(row!.distinctNames)).toBe(Number(row!.total));
			const index = await client.$queryRawUnsafe<{ NON_UNIQUE: number | bigint }[]>(
				"SELECT NON_UNIQUE FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'User' AND INDEX_NAME = 'User_name_key'"
			);
			expect(index.map(i => Number(i.NON_UNIQUE))).toEqual([0]);
		});

		it("UserNameChange records every rename with the exact old and new name, and nothing else", async () => {
			const rows = await results.d1.client.$queryRawUnsafe<{ userId: number; oldName: string; newName: string }[]>(
				"SELECT userId, oldName, newName FROM `UserNameChange` ORDER BY userId"
			);
			const expectedOld: Record<number, string> = { 11: "Bob", 20: "eve", 21: "Eve", 31: LONG_UPPER, 40: "zed", 51: "zoe" };
			expect(rows.map(r => ({ userId: Number(r.userId), oldName: r.oldName, newName: r.newName }))).toEqual(
				Object.entries(D1_RENAMES)
					.map(([id, newName]) => ({ userId: Number(id), oldName: expectedOld[Number(id)], newName }))
			);
		});

		it("the boot checks send each renamed player exactly one notification and record it; a second start sends none", async () => {
			expect(boot.d1?.ok, boot.d1?.ok === false ? String(boot.d1.error) : "").toBe(true);
			if (!boot.d1?.ok || !d1SecondBoot?.ok) throw new Error("boot checks did not run");
			expect(boot.d1.report.renameNotificationsSent).toBe(Object.keys(D1_RENAMES).length);
			expect(d1SecondBoot.report.renameNotificationsSent).toBe(0);
			const client = results.d1.client;
			const notes = await client.$queryRawUnsafe<{ id: number; userId: number; sendingUserId: number; title: string; message: string }[]>(
				"SELECT id, userId, sendingUserId, title, message FROM `Notification` ORDER BY userId"
			);
			expect(notes.map(n => Number(n.userId))).toEqual(Object.keys(D1_RENAMES)
				.map(Number));
			expect(new Set(notes.map(n => n.title))).toEqual(new Set(["Your login name changed"]));
			expect(notes.every(n => Number(n.sendingUserId) === -1)).toBe(true);
			const bob = notes.find(n => Number(n.userId) === 11)!;
			expect(bob.message).toContain("**Bob\\_11**");
			expect(bob.message).toContain("**Bob**");
			const changes = await client.$queryRawUnsafe<{ userId: number; notificationId: number | null; notifiedAt: Date | null }[]>(
				"SELECT userId, notificationId, notifiedAt FROM `UserNameChange` ORDER BY userId"
			);
			expect(changes.every(c => c.notifiedAt !== null)).toBe(true);
			expect(changes.map(c => Number(c.notificationId))).toEqual(Object.keys(D1_RENAMES)
				.map(id => Number(notes.find(n => Number(n.userId) === Number(id))!.id)));
		});

		it("a new name that is taken already stops the dedupe migration BEFORE it changes a row (bob, Bob, bob_2 with ids 1, 2, 3)", async () => {
			const deploy = results.d1stop.deploy!;
			expect(deploy.code).not.toBe(0);
			expect(deploy.output).toContain("P3018");
			expect(deploy.output).toContain("20260905000000_batch6_dedupe_user_names");
			expect(deploy.output).toContain("Stopped before any change: 1 new user name(s) of the form <name>_<id> are taken already");
			const all = await names("d1stop");
			expect([...all.values()]).toEqual(["Deleted Account", "System", "bob", "Bob", "bob_2"]);
			const client = results.d1stop.client;
			const table = await client.$queryRawUnsafe<{ n: bigint }[]>("SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'UserNameChange'");
			expect(Number(table[0]!.n)).toBe(0);
			const history = await client.$queryRawUnsafe<{ migration_name: string; finished_at: Date | null }[]>(
				"SELECT migration_name, finished_at FROM `_prisma_migrations` WHERE migration_name LIKE '20260905%'"
			);
			expect(history).toEqual([{ migration_name: "20260905000000_batch6_dedupe_user_names", finished_at: null }]);
		});
	});

	describe("D-5: LeaderboardView", () => {
		for (const name of ["d5dup", "d5null"] as const) {
			it(`${name === "d5dup" ? "a duplicate (type, mode, entityId)" : "an entityId NULL"} does not block the deploy; the upstream rows stay in LeaderboardView_pre_patch and the new table starts empty`, async () => {
				const deploy = results[name].deploy!;
				expect(deploy.code, deploy.output).toBe(0);
				expect(deploy.output).toContain("All migrations have been successfully applied.");
				const client = results[name].client;
				const kept = await client.$queryRawUnsafe<{ type: string; mode: string; entityId: number | null; pixelsPainted: number }[]>(
					"SELECT type, mode, entityId, pixelsPainted FROM `LeaderboardView_pre_patch` ORDER BY id"
				);
				expect(kept.map(r => [r.type, r.mode, r.entityId === null ? null : Number(r.entityId), Number(r.pixelsPainted)])).toEqual(name === "d5dup"
					? [["player", "today", 1, 10], ["player", "today", 1, 10]]
					: [["player", "week", 1, 30], ["player", "week", null, 3]]);
				const fresh = await client.$queryRawUnsafe<{ n: bigint }[]>("SELECT COUNT(*) AS n FROM `LeaderboardView`");
				expect(Number(fresh[0]!.n)).toBe(0);
			});
		}
	});

	describe("D-6: the legacy-email sweep", () => {
		it("the deploy succeeds with two emails that normalise to one address", () => {
			const deploy = results.d6.deploy!;
			expect(deploy.code, deploy.output).toBe(0);
		});

		it("the boot checks finish: the second address stays plaintext and is reported; every account keeps its row", async () => {
			expect(boot.d6?.ok, boot.d6?.ok === false ? String(boot.d6.error) : "").toBe(true);
			if (!boot.d6?.ok) throw new Error("boot checks did not run");
			expect(boot.d6.report.legacyEmailsSkipped).toEqual([2]);
			expect(bootErrors.some(line => line.includes("legacy email of user 2 left as plaintext") && line.includes("P2002"))).toBe(true);
			expect([...(await names("d6")).values()]).toEqual(["Deleted Account", "System", "alice1", "alice2", "carl"]);
			const emails = await results.d6.client.$queryRawUnsafe<{ id: number; email: string; emailHash: string | null }[]>(
				"SELECT id, email, emailHash FROM `User` WHERE email IS NOT NULL ORDER BY id"
			);
			expect(emails.map(e => [Number(e.id), e.email.startsWith("enc:v1:"), e.emailHash !== null])).toEqual([[1, true, true], [2, false, false], [3, true, true]]);
			expect(emails.find(e => Number(e.id) === 2)!.email).toBe(" alice@example.com");
		});

		it("keeps the exact upstream text of an email that the sweep normalised (for the way back), and no copy of one it did not change", async () => {
			const rows = await results.d6.client.$queryRawUnsafe<{ userId: number; email: string }[]>("SELECT userId, email FROM `LegacyEmailOriginal` ORDER BY userId");
			expect(rows.map(r => Number(r.userId))).toEqual([1]);
			const { decryptEmail } = await import("../../src/services/account-security.js");
			expect(decryptEmail(rows[0]!.email)).toBe("Alice@example.com");
		});
	});

	describe("D-13: negative pixelsPainted", () => {
		it("the negative value becomes 0 and is kept in User_pixelsPainted_pre_patch; other accounts do not change", async () => {
			const deploy = results.d13.deploy!;
			expect(deploy.code, deploy.output).toBe(0);
			const client = results.d13.client;
			const users = await client.$queryRawUnsafe<{ id: number; pixelsPainted: number }[]>("SELECT id, pixelsPainted FROM `User` WHERE id > 0 ORDER BY id");
			expect(users.map(u => [Number(u.id), Number(u.pixelsPainted)])).toEqual([[1, 0], [2, 5]]);
			const kept = await client.$queryRawUnsafe<{ userId: number; pixelsPainted: number }[]>("SELECT userId, pixelsPainted FROM `User_pixelsPainted_pre_patch`");
			expect(kept.map(k => [Number(k.userId), Number(k.pixelsPainted)])).toEqual([[1, -1_000_000]]);
		});
	});
});
