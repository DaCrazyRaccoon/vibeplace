/**
 * Upgrade compatibility (audit T-3, the owner's requirement): an UPSTREAM
 * openplace database (openplaceteam/openplace 8918adc) takes the patch
 * deployment, keeps every upstream value except the documented changes, and
 * the patched game still reads it.
 *
 * Steps, all on one scratch database (scratchNameFor("upgrade")):
 * 1. Build the upstream schema with ONLY the 28 upstream migrations.
 * 2. Load fixtures/upstream-sample.sql (synthetic, upstream columns only).
 * 3. Snapshot every upstream column of every upstream table (blobs as HEX).
 * 4. Run the real patch deployment: `prisma migrate deploy` with every local
 *    migration.
 * 5. Snapshot again and compare. Documented changes, and nothing else:
 *    - User.name: all accounts but one of a shared name take `<name>_<id>`
 *      (never a deleted account keeps the name; then not banned, most
 *      pixels, lowest id); each rename is recorded in UserNameChange;
 *    - UserRegionStats: NULL keys become 0 and rows that are duplicates under
 *      NULL-as-0 merge onto the lowest id (sum of pixels, latest paint), so
 *      every per-user sum stays the same; the original values of every
 *      changed or deleted row are kept in UserRegionStats_pre_patch;
 *    - LeaderboardView: the upstream table is kept as it is under the name
 *      LeaderboardView_pre_patch; the new LeaderboardView starts empty and
 *      the warm-up fills it;
 *    - new columns: emailVerified (false: upstream emails are not verified,
 *      audit D-17), suspendedAt (banned or timed out at deploy time).
 * 6. Run the boot checks the server awaits before it listens
 *    (src/services/boot-checks.ts). Documented changes: the plaintext emails
 *    are encrypted (normalised to lower case) and get their lookup hash,
 *    updatedAt keeps its value, and the exact upstream text of an email that
 *    normalisation changed goes to LegacyEmailOriginal; each renamed player
 *    gets one notification.
 * 7. Read the data through the real app (src/app.ts, imported only after
 *    DATABASE_URL names the scratch database): login, /me, an old session,
 *    tile PNG, pixel info, leaderboards, alliance, notifications and profile
 *    pictures, each compared with the pre-upgrade rows.
 *
 * The edge cases of the same deployment (D-1, D-5, D-6, D-13, D-18) are in
 * upgrade-edge-cases.test.ts; the way back is in return-to-upstream.test.ts.
 */
import { PrismaClient } from "@prisma/client";
import jwt from "jsonwebtoken";
import request from "supertest";
import type TestAgent from "supertest/lib/agent.js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { testDatabaseUrl } from "../helpers/test-db.js";
import {
	appliedMigrations,
	compareMigrationHistory,
	diffTableContent,
	listTables,
	localMigrations,
	tableContent,
	type MigrationRow,
	type TableContent
} from "./checksums.js";
import { FIXTURE_EMAIL_KEY, FIXTURE_PASSWORD } from "./fixtures/constants.js";
import {
	createScratchDatabase,
	databaseUrlFor,
	dropScratchDatabase,
	MIGRATIONS_DIR,
	restoreSqlScript,
	runPrisma,
	SCHEMA_PATH,
	scratchNameFor,
	type CliResult,
	type RestoreResult
} from "./helpers.js";
import {
	appliedByDeploy,
	deployPatch,
	deployUpstream,
	readUpstreamSample,
	stageUpstreamMigrations,
	UPSTREAM_MIGRATION_COUNT,
	UPSTREAM_MIGRATION_PATTERN,
	UPSTREAM_TABLES,
	type StagedMigrations
} from "./upgrade.js";

const SCRATCH = scratchNameFor("upgrade");
const scratchUrl = databaseUrlFor(SCRATCH);
const harnessUrl = testDatabaseUrl();
const local = localMigrations(MIGRATIONS_DIR);
const patchMigrations = local.filter(m => !UPSTREAM_MIGRATION_PATTERN.test(m.name))
	.map(m => m.name);

/** Facts of fixtures/upstream-sample.sql (see build-upstream-sample.ts). */
const SAMPLE = {
	/** Dedupe renames `<name>_<id>`: carol(5), carol(6, banned), Carol(7, most pixels) and dave(8), dave(9, more pixels). */
	renames: { 5: "carol_5", 6: "carol_6", 8: "dave_8" } as Record<number, string>,
	/** Plaintext emails as upstream stored them. */
	emails: { 1: "Alice@Example.com", 2: "bob@example.org" } as Record<number, string>,
	/** Banned (sentinels -1/-2 and 6, 12, 13) or timed out until 2030 (14) at deploy time. */
	suspended: [-2, -1, 6, 12, 13, 14],
	/** Race duplicates under NULL-as-0: groups of 2, 3 and 2 rows merge into 3 rows. */
	mergedStatsRows: 4
} as const;
const UNCHANGED_TABLES = UPSTREAM_TABLES.filter(t => !["User", "UserRegionStats", "LeaderboardView"].includes(t));

/** A DATETIME(3) text value ('YYYY-MM-DD HH:MM:SS.mmm', UTC) as ISO 8601. */
function iso(value: string | null | undefined): string | null {
	return value === null || value === undefined ? null : new Date(`${value.replace(" ", "T")}Z`).toISOString();
}

let server: PrismaClient;
let scratch: PrismaClient;
let staged: StagedMigrations;
let upstreamBuild: CliResult;
let upstreamHistory: MigrationRow[] | null = null;
let upstreamTables: string[] = [];
let load: RestoreResult | null = null;
let deploy: CliResult | null = null;
const before = new Map<string, TableContent>();
const afterDeploy = new Map<string, TableContent>();
const afterDeployUpstream = new Map<string, TableContent>();
const afterBoot = new Map<string, TableContent>();
let bootReport: unknown = null;
let bootError: unknown = null;
const bootLog: string[] = [];
let handler: Parameters<typeof request>[0] | null = null;
let appPrisma: PrismaClient | null = null;
let jwtSecret = "";
let decryptEmail: (stored: string | null) => string | null = () => null;
let hashEmail: (email: string) => string = () => "";
const originalEnv = { DATABASE_URL: process.env["DATABASE_URL"], EMAIL_ENCRYPTION_KEY: process.env["EMAIL_ENCRYPTION_KEY"] };

/** One pre-upgrade row as column -> text value. */
function row(snapshot: Map<string, TableContent>, table: string, id: number | string): Record<string, string | null> {
	const content = snapshot.get(table)!;
	const idIndex = content.columns.indexOf("id");
	const found = content.rows.find(r => r[idIndex] === String(id));
	if (!found) throw new Error(`${table} has no row ${id}`);
	return Object.fromEntries(content.columns.map((c, i) => [c, found[i] ?? null]));
}

function rows(snapshot: Map<string, TableContent>, table: string): Record<string, string | null>[] {
	const content = snapshot.get(table)!;
	return content.rows.map(r => Object.fromEntries(content.columns.map((c, i) => [c, r[i] ?? null])));
}

/** Every base table (all current columns) of the scratch database. */
async function snapshotAll(target: Map<string, TableContent>): Promise<void> {
	for (const table of await listTables(scratch)) {
		target.set(table, await tableContent(scratch, table));
	}
}

async function signIn(name: string): Promise<TestAgent> {
	const agent = request.agent(handler!);
	const res = await agent.post("/login")
		.send({ username: name, password: FIXTURE_PASSWORD });
	expect(res.status, `login ${name}: ${res.text}`).toBe(200);
	return agent;
}

beforeAll(async () => {
	server = new PrismaClient({ datasourceUrl: harnessUrl });
	staged = stageUpstreamMigrations();
	await createScratchDatabase(server, SCRATCH);
	scratch = new PrismaClient({ datasourceUrl: scratchUrl });

	// 1-2. Upstream schema, then the upstream sample.
	upstreamBuild = await deployUpstream(SCRATCH, staged);
	if (upstreamBuild.code !== 0) return;
	upstreamHistory = await appliedMigrations(scratch);
	upstreamTables = await listTables(scratch);
	load = await restoreSqlScript(scratch, readUpstreamSample());

	// 3. Every upstream column of every upstream table.
	for (const table of upstreamTables) before.set(table, await tableContent(scratch, table));

	// 4-5. The real patch deployment.
	deploy = await deployPatch(SCRATCH);
	if (deploy.code !== 0) return;
	await snapshotAll(afterDeploy);
	// The upstream columns only, read before the boot checks write anything.
	for (const [table, content] of before) {
		const now = afterDeploy.get(table);
		if (now) afterDeployUpstream.set(table, await tableContent(scratch, table, content.columns.filter(c => now.columns.includes(c))));
	}

	// 6-7. Boot checks and the app, against the scratch database.
	process.env["DATABASE_URL"] = scratchUrl;
	process.env["EMAIL_ENCRYPTION_KEY"] = FIXTURE_EMAIL_KEY;
	const database = await import("../../src/config/database.js");
	appPrisma = database.prisma;
	const bootChecks = await import("../../src/services/boot-checks.js");
	const accountSecurity = await import("../../src/services/account-security.js");
	decryptEmail = accountSecurity.decryptEmail;
	hashEmail = accountSecurity.hashEmail;
	const consoleLog = vi.spyOn(console, "log")
		.mockImplementation((...args: unknown[]) => {
			bootLog.push(args.map(String)
				.join(" "));
		});
	try {
		bootReport = await bootChecks.runBootChecks(appPrisma, {
			error: (...args: unknown[]) => bootLog.push(`error: ${args.map(String)
				.join(" ")}`),
			warn: (...args: unknown[]) => bootLog.push(`warn: ${args.map(String)
				.join(" ")}`)
		});
	} catch (error) {
		bootError = error;
	} finally {
		consoleLog.mockRestore();
	}
	await snapshotAll(afterBoot);

	const { createApp } = await import("../../src/app.js");
	handler = (await createApp({ staticDir: null })).attach as Parameters<typeof request>[0];
	jwtSecret = (await import("../../src/config/auth.js")).JWT_SECRET!;
}, 600_000);

afterAll(async () => {
	await appPrisma?.$disconnect();
	await scratch?.$disconnect();
	await dropScratchDatabase(server, SCRATCH);
	await server.$disconnect();
	staged?.cleanup();
	process.env["DATABASE_URL"] = originalEnv.DATABASE_URL;
	if (originalEnv.EMAIL_ENCRYPTION_KEY === undefined) delete process.env["EMAIL_ENCRYPTION_KEY"];
	else process.env["EMAIL_ENCRYPTION_KEY"] = originalEnv.EMAIL_ENCRYPTION_KEY;
});

describe("1. the upstream database (28 upstream migrations only)", () => {
	it("builds with `prisma migrate deploy` of exactly the 28 upstream migrations", () => {
		expect(upstreamBuild.code, upstreamBuild.output).toBe(0);
		expect(upstreamBuild.output).toContain(`${UPSTREAM_MIGRATION_COUNT} migrations found`);
		expect(staged.names).toHaveLength(UPSTREAM_MIGRATION_COUNT);
		expect(upstreamHistory!.map(m => m.name)).toEqual(staged.names);
		expect(upstreamHistory!.every(m => m.finishedAt !== null && m.rolledBackAt === null)).toBe(true);
	});

	it("has the 20 upstream tables and none of the patch tables", () => {
		expect(upstreamTables).toEqual([...UPSTREAM_TABLES].sort());
	});

	it("loads every INSERT of the synthetic upstream sample", () => {
		const inserts = readUpstreamSample()
			.match(/^INSERT INTO `/gm)?.length ?? 0;
		expect(inserts).toBeGreaterThan(0);
		expect(load?.executed).toBe(inserts);
	});

	it("holds the shapes the upgrade must survive: sentinels, shared names, plaintext emails, NULL stats keys, race duplicates", () => {
		const users = rows(before, "User");
		expect(users.filter(u => Number(u["id"]) < 0)
			.map(u => u["name"])).toEqual(["Deleted Account", "System"]);
		expect(users.filter(u => ["carol", "dave"].includes(u["name"]!.toLowerCase())).length).toBe(5);
		expect(users.filter(u => u["email"] !== null)
			.map(u => u["email"])).toEqual(Object.values(SAMPLE.emails));
		const stats = rows(before, "UserRegionStats");
		expect(stats.some(s => s["regionCityId"] === null)).toBe(true);
		expect(stats.some(s => s["allianceId"] === null)).toBe(true);
		expect(stats.some(s => s["regionCityId"] === "0")).toBe(true);
		expect(rows(before, "LeaderboardView")
			.every(r => r["regionId"] === null)).toBe(true);
		expect(rows(before, "Tile")
			.filter(t => t["imageData"] !== null)
			.every(t => t["imageData"]!.startsWith("89504E470D0A1A0A"))).toBe(true);
		expect(rows(before, "Notification")
			.some(n => n["title"]!.includes("🎨"))).toBe(true);
	});
});

describe("2. the patch deployment on the upstream database", () => {
	it("succeeds and applies exactly the patch migrations, in order", () => {
		expect(deploy?.code, deploy?.output).toBe(0);
		expect(deploy!.output).toContain(`${local.length} migrations found in prisma/migrations`);
		expect(appliedByDeploy(deploy!)).toEqual(patchMigrations);
		expect(deploy!.output).toContain("All migrations have been successfully applied.");
	});

	it("leaves a migration history that matches every local migration file", async () => {
		expect(compareMigrationHistory(local, await appliedMigrations(scratch)).ok).toBe(true);
	});

	it("produces exactly the schema of prisma/schema.prisma (migrate diff is empty)", async () => {
		const diff = await runPrisma(["migrate", "diff", "--from-url", scratchUrl, "--to-schema-datamodel", SCHEMA_PATH, "--exit-code"], { DATABASE_URL: scratchUrl }, 180_000);
		expect(diff.code, diff.output).toBe(0);
		expect(diff.output).toContain("No difference detected.");
	}, 180_000);

	it("keeps every upstream table and every upstream column, except LeaderboardView.regionId (the upstream table itself lives on as LeaderboardView_pre_patch)", () => {
		for (const [table, content] of before) {
			const after = afterDeploy.get(table);
			expect(after, table).toBeDefined();
			const dropped = content.columns.filter(c => !after!.columns.includes(c));
			expect(dropped, table).toEqual(table === "LeaderboardView" ? ["regionId"] : []);
		}
	});
});

describe("3. upstream data after the deployment", () => {
	for (const table of UNCHANGED_TABLES) {
		it(`${table}: every upstream column of every row is unchanged`, () => {
			const old = before.get(table)!;
			const now = afterDeployUpstream.get(table)!;
			expect(diffTableContent(old, now)).toEqual({ missing: [], added: [], changed: [] });
			expect(now.rows.length, table).toBe(old.rows.length);
			expect(now.sha256, table).toBe(old.sha256);
		});
	}

	it("Pixel keeps its INT ids (the BIGINT change waits in prisma/deferred, audit D-7); the auto-increment continues after the highest id", async () => {
		const pixels = before.get("Pixel")!;
		expect(pixels.rows.length).toBeGreaterThan(1000);
		const maxId = Math.max(...pixels.rows.map(r => Number(r[0])));
		const [status] = await scratch.$queryRawUnsafe<{ AUTO_INCREMENT: bigint | number }[]>(
			"SELECT AUTO_INCREMENT FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'Pixel'"
		);
		expect(Number(status!.AUTO_INCREMENT)).toBeGreaterThan(maxId);
		const types = await scratch.$queryRawUnsafe<{ TABLE_NAME: string; DATA_TYPE: string }[]>(
			"SELECT TABLE_NAME, DATA_TYPE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('Pixel', 'DeletedPixel') AND COLUMN_NAME = 'id' ORDER BY TABLE_NAME"
		);
		expect(types.map(t => [t.TABLE_NAME, t.DATA_TYPE])).toEqual([["DeletedPixel", "int"], ["Pixel", "int"]]);
	});

	it("LeaderboardView: the upstream table is LeaderboardView_pre_patch now, every column of every row unchanged; the new table starts empty", () => {
		const old = before.get("LeaderboardView")!;
		const kept = afterDeploy.get("LeaderboardView_pre_patch")!;
		expect(kept.columns).toEqual(old.columns);
		expect(diffTableContent(old, kept)).toEqual({ missing: [], added: [], changed: [] });
		expect(kept.sha256).toBe(old.sha256);
		expect(afterDeploy.get("LeaderboardView")!.rows).toEqual([]);
	});

	it("User: the only change to an upstream column is the dedupe rename of the shared names", () => {
		const diff = diffTableContent(before.get("User")!, afterDeploy.get("User")!);
		expect(diff.missing).toEqual([]);
		expect(diff.added).toEqual([]);
		expect(diff.changed).toEqual(Object.entries(SAMPLE.renames)
			.map(([id, name]) => {
				const old = row(before, "User", id)["name"];
				return { key: id, column: "name", before: old, after: name };
			}));
	});

	it("User: every name is unique after the deployment, compared the way the collation compares (case-insensitive)", () => {
		const names = rows(afterDeploy, "User")
			.map(u => u["name"]!.toLowerCase());
		expect(new Set(names).size).toBe(names.length);
	});

	it("User: every rename is recorded in UserNameChange with the exact old and new name (not yet notified)", () => {
		expect(rows(afterDeploy, "UserNameChange")
			.map(c => ({ userId: c["userId"], oldName: c["oldName"], newName: c["newName"], notifiedAt: c["notifiedAt"], notificationId: c["notificationId"] })))
			.toEqual(Object.entries(SAMPLE.renames)
				.map(([id, name]) => ({ userId: id, oldName: row(before, "User", id)["name"], newName: name, notifiedAt: null, notificationId: null })));
	});

	it("User: the new columns are filled as documented (no upstream email is verified, suspendedAt for suspended players, the rest empty)", () => {
		const users = rows(afterDeploy, "User");
		expect(users.filter(u => u["emailVerified"] !== "0")).toEqual([]);
		expect(users.filter(u => u["suspendedAt"] !== null)
			.map(u => Number(u["id"]))).toEqual([...SAMPLE.suspended]);
		for (const column of ["emailHash", "recoveryCodeHash", "recoveryCodeEnc", "bannedViaUserId"]) {
			expect(users.filter(u => u[column] !== null), column).toEqual([]);
		}
	});

	it("UserRegionStats: NULL keys become 0 and race duplicates merge onto the lowest id with the summed pixels and the latest paint", () => {
		const old = before.get("UserRegionStats")!;
		const col = (name: string) => old.columns.indexOf(name);
		const groups = new Map<string, (string | null)[]>();
		for (const r of old.rows) {
			const key = ["userId", "regionCityId", "regionCountryId", "allianceId", "timePeriod"].map(c => r[col(c)] ?? "0")
				.join("|");
			const kept = groups.get(key);
			if (!kept) {
				groups.set(key, [...r]);
				continue;
			}
			if (Number(r[col("id")]) < Number(kept[col("id")])) kept[col("id")] = r[col("id")]!;
			kept[col("pixelsPainted")] = String(Number(kept[col("pixelsPainted")]) + Number(r[col("pixelsPainted")]));
			if (r[col("lastPaintedAt")]! > kept[col("lastPaintedAt")]!) kept[col("lastPaintedAt")] = r[col("lastPaintedAt")]!;
		}
		const expected = [...groups.values()]
			.map(r => r.map((value, i) => (["regionCityId", "regionCountryId", "allianceId"].includes(old.columns[i]!) ? value ?? "0" : value)))
			.sort((a, b) => Number(a[col("id")]) - Number(b[col("id")]));
		const now = afterDeploy.get("UserRegionStats")!;
		expect(now.columns).toEqual(old.columns);
		expect(old.rows.length - now.rows.length).toBe(SAMPLE.mergedStatsRows);
		expect(now.rows).toEqual(expected);
	});

	it("UserRegionStats_pre_patch keeps the original values of every row the migration changed or deleted (a NULL or 0 key, or a merge group)", () => {
		const old = before.get("UserRegionStats")!;
		const col = (name: string) => old.columns.indexOf(name);
		const keyOf = (r: (string | null)[]) => ["userId", "regionCityId", "regionCountryId", "allianceId", "timePeriod"].map(c => r[col(c)] ?? "0")
			.join("|");
		const lowestId = new Map<string, number>();
		const groupSize = new Map<string, number>();
		for (const r of old.rows) {
			const key = keyOf(r);
			lowestId.set(key, Math.min(lowestId.get(key) ?? Infinity, Number(r[col("id")])));
			groupSize.set(key, (groupSize.get(key) ?? 0) + 1);
		}
		const expected = old.rows
			.filter(r => groupSize.get(keyOf(r))! > 1
				|| ["regionCityId", "regionCountryId", "allianceId"].some(c => r[col(c)] === null || r[col(c)] === "0"))
			.map((r) => {
				const keep = lowestId.get(keyOf(r))!;
				return [...r, groupSize.get(keyOf(r))! > 1 && keep !== Number(r[col("id")]) ? String(keep) : null];
			});
		const backup = afterDeploy.get("UserRegionStats_pre_patch")!;
		expect(backup.columns).toEqual([...old.columns, "mergedIntoId"]);
		expect(backup.rows).toEqual(expected);
		expect(backup.rows.filter(r => r.at(-1) !== null).length).toBe(SAMPLE.mergedStatsRows);
	});

	it("UserRegionStats: the pixel sum of every user is unchanged", () => {
		const sums = (content: TableContent) => {
			const out = new Map<string, number>();
			const user = content.columns.indexOf("userId");
			const pixels = content.columns.indexOf("pixelsPainted");
			for (const r of content.rows) out.set(r[user]!, (out.get(r[user]!) ?? 0) + Number(r[pixels]));
			return out;
		};
		const old = sums(before.get("UserRegionStats")!);
		expect(old.size).toBeGreaterThan(10);
		expect(sums(afterDeploy.get("UserRegionStats")!)).toEqual(old);
	});
});

describe("4. the boot checks (awaited before the server listens)", () => {
	it("pass on the upgraded database: no plaintext email left, both sentinel users present, one notification per renamed player", () => {
		expect(bootError).toBeNull();
		expect(bootReport).toEqual({ plaintextEmails: 0, legacyEmailsSkipped: [], missingSentinelUsers: [], renameNotificationsSent: 3 });
		expect(bootLog).toEqual([
			"[AccountSecurity] encrypted 2 legacy plaintext email(s)",
			"[Boot] sent 3 renamed player(s) a notification about the new login name"
		]);
	});

	it("User: the plaintext emails become ciphertext of the normalised address, with the lookup hash; updatedAt keeps its value", () => {
		const diff = diffTableContent(afterDeploy.get("User")!, afterBoot.get("User")!);
		expect(diff.missing).toEqual([]);
		expect(diff.added).toEqual([]);
		expect(diff.changed.map(c => `${c.key}.${c.column}`)
			.sort()).toEqual(Object.keys(SAMPLE.emails)
			.flatMap(id => [`${id}.email`, `${id}.emailHash`])
			.sort());
		for (const [id, plain] of Object.entries(SAMPLE.emails)) {
			const now = row(afterBoot, "User", id);
			expect(now["email"]).toMatch(/^enc:v1:/);
			expect(decryptEmail(now["email"] ?? null)).toBe(plain.trim()
				.toLowerCase());
			expect(now["emailHash"]).toBe(hashEmail(plain));
		}
	});

	it("LegacyEmailOriginal keeps the exact upstream text of the email that normalisation changed (Alice@Example.com), encrypted", () => {
		const originals = rows(afterBoot, "LegacyEmailOriginal");
		expect(originals.map(o => o["userId"])).toEqual(["1"]);
		expect(originals[0]!["email"]).toMatch(/^enc:v1:/);
		expect(decryptEmail(originals[0]!["email"] ?? null)).toBe(SAMPLE.emails[1]);
	});

	it("Notification gets one rename notice per renamed player (sender System), and UserNameChange records it", () => {
		const diff = diffTableContent(afterDeploy.get("Notification")!, afterBoot.get("Notification")!);
		expect(diff.missing).toEqual([]);
		expect(diff.changed).toEqual([]);
		expect(diff.added).toHaveLength(3);
		const added = rows(afterBoot, "Notification")
			.filter(n => diff.added.includes(n["id"]!));
		expect(added.map(n => [n["userId"], n["sendingUserId"], n["title"], n["read"]])).toEqual(Object.keys(SAMPLE.renames)
			.map(id => [id, "-1", "Your login name changed", "0"]));
		const changes = rows(afterBoot, "UserNameChange");
		expect(changes.map(c => [c["userId"], c["notificationId"]])).toEqual(added.map(n => [n["userId"], n["id"]]));
		expect(changes.every(c => c["notifiedAt"] !== null)).toBe(true);
	});

	it("change nothing else", () => {
		for (const [table, content] of afterDeploy) {
			if (["User", "Notification", "UserNameChange", "LegacyEmailOriginal"].includes(table)) continue;
			expect(afterBoot.get(table)!.sha256, table).toBe(content.sha256);
		}
	});
});

describe("5. the patched game reads the upgraded data", () => {
	it("an admin signs in with the old password; /me returns the pre-upgrade row (the email now decrypted and lower case)", async () => {
		const old = row(before, "User", 1);
		const player = await signIn(old["name"]!);
		const res = await player.get("/me");
		expect(res.status).toBe(200);
		expect(res.body).toMatchObject({
			id: 1,
			name: old["nickname"] ?? old["name"],
			role: old["role"],
			droplets: Number(old["droplets"]),
			pixelsPainted: Number(old["pixelsPainted"]),
			level: Number(old["level"]),
			banned: false,
			verified: old["verified"] === "1",
			country: old["country"],
			allianceId: Number(old["allianceId"]),
			allianceRole: old["allianceRole"],
			equippedFlag: Number(old["equippedFlag"]),
			extraColorsBitmap: Number(old["extraColorsBitmap"]),
			showLastPixel: old["showLastPixel"] === "1",
			discord: old["discord"] ?? "",
			discordUserId: old["discordUserId"],
			timeoutUntil: iso(old["timeoutUntil"]),
			email: SAMPLE.emails[1]!.toLowerCase(),
			emailVerified: false,
			picture: old["picture"] ?? "",
			suspensionReason: null
		});
		expect(res.body.charges.max).toBe(Number(old["maxCharges"]));
		const favorites = rows(before, "FavoriteLocation")
			.filter(f => f["userId"] === "1")
			.map(f => ({ id: Number(f["id"]), name: f["name"], latitude: Number(f["latitude"]), longitude: Number(f["longitude"]), folderId: null }));
		expect(favorites.length).toBe(2);
		expect(res.body.favoriteLocations).toEqual(favorites);
	});

	it("an upstream session stays valid: a cookie for the stored Session row reaches /me", async () => {
		const session = rows(before, "Session")
			.find(s => s["userId"] === "1")!;
		const expiresAt = new Date(iso(session["expiresAt"])!);
		const token = jwt.sign({ userId: 1, sessionId: session["id"], role: "admin", iss: "openplace", exp: Math.floor(expiresAt.getTime() / 1000), iat: Math.floor(Date.now() / 1000) }, jwtSecret);
		const res = await request(handler!)
			.get("/me")
			.set("Cookie", `j=${token}`);
		expect(res.status).toBe(200);
		expect(res.body.id).toBe(1);
	});

	it("renamed players sign in with their new name; the winner of the shared name keeps it", async () => {
		for (const [name, id] of [["carol_5", 5], ["Carol", 7]] as const) {
			const player = await signIn(name);
			const res = await player.get("/me");
			expect(res.status, name).toBe(200);
			expect(res.body.id, name).toBe(id);
			expect(res.body.pixelsPainted, name).toBe(Number(row(before, "User", id)["pixelsPainted"]));
		}
	});

	it("serves every stored tile PNG byte for byte, dated with the stored updatedAt", async () => {
		const tiles = rows(before, "Tile")
			.filter(t => t["imageData"] !== null);
		expect(tiles.length).toBe(2);
		for (const tile of tiles) {
			const res = await request(handler!)
				.get(`/files/s0/tiles/${tile["x"]}/${tile["y"]}.png`)
				.buffer(true)
				.parse((response, cb) => {
					const chunks: Buffer[] = [];
					response.on("data", (chunk: Buffer) => chunks.push(chunk));
					response.on("end", () => cb(null, Buffer.concat(chunks)));
				});
			expect(res.status).toBe(200);
			expect(res.headers["content-type"]).toBe("image/png");
			expect((res.body as Buffer).toString("hex")
				.toUpperCase()).toBe(tile["imageData"]);
			expect(new Date(res.headers["last-modified"]!).getTime()).toBe(Math.floor(new Date(iso(tile["updatedAt"])!).getTime() / 1000) * 1000);
		}
	});

	it("pixel info names the renamed painter and the stored region; a banned painter shows as Banned", async () => {
		const users = new Map(rows(afterBoot, "User")
			.map(u => [u["id"]!, u]));
		const regions = rows(before, "Region");
		const pixels = rows(before, "Pixel");
		const pixel = pixels.find(p => p["paintedBy"] === "5" && p["regionCityId"] !== null);
		expect(pixel, "a pixel of player 5 with a region").toBeDefined();
		const painter = users.get("5")!;
		const alliance = row(before, "Alliance", painter["allianceId"]!);
		const region = regions.find(r => r["cityId"] === pixel!["regionCityId"])!;
		const res = await request(handler!)
			.get(`/s0/pixel/${pixel!["tileX"]}/${pixel!["tileY"]}`)
			.query({ x: pixel!["x"], y: pixel!["y"] });
		expect(res.status).toBe(200);
		expect(res.body.paintedBy).toEqual({
			id: 5,
			name: "carol_5",
			allianceId: Number(painter["allianceId"]),
			allianceName: alliance["name"],
			equippedFlag: Number(painter["equippedFlag"]),
			picture: painter["picture"],
			discord: painter["discord"],
			discordUserId: painter["discordUserId"],
			verified: painter["verified"] === "1",
			paintedAt: iso(pixel!["paintedAt"])
		});
		expect(res.body.region).toEqual({
			id: Number(region["id"]),
			cityId: Number(region["cityId"]),
			name: region["name"],
			number: Number(region["number"]),
			countryId: Number(region["countryId"]),
			flagId: Number(region["countryId"])
		});

		const bannedPixel = pixels.find(p => users.get(p["paintedBy"]!)!["banned"] === "1")!;
		expect(bannedPixel, "a pixel of a banned player").toBeDefined();
		const banned = await request(handler!)
			.get(`/s0/pixel/${bannedPixel["tileX"]}/${bannedPixel["tileY"]}`)
			.query({ x: bannedPixel["x"], y: bannedPixel["y"] });
		expect(banned.body.paintedBy).toEqual({ id: -1, name: "Banned", paintedAt: iso(bannedPixel["paintedAt"]) });
	});

	it("leaderboards: player all-time from User and alliance all-time from Alliance as before; the view-based boards are empty until the warm-up, then show what it computed from the upgraded stats", async () => {
		const users = rows(afterBoot, "User");
		const allTime = await request(handler!)
			.get("/leaderboard/player/all-time");
		expect(allTime.status).toBe(200);
		const expected = rows(before, "User")
			.filter(u => Number(u["pixelsPainted"]) > 0)
			.sort((a, b) => Number(b["pixelsPainted"]) - Number(a["pixelsPainted"]))
			.slice(0, 50)
			.map((u) => {
				const now = users.find(n => n["id"] === u["id"])!;
				return { id: Number(u["id"]), name: now["nickname"] ?? now["name"], pixelsPainted: Number(u["pixelsPainted"]) };
			});
		expect(allTime.body.map((r: { id: number; name: string; pixelsPainted: number }) => ({ id: r.id, name: r.name, pixelsPainted: r.pixelsPainted }))).toEqual(expected);

		const alliances = rows(before, "Alliance");
		const allianceAllTime = await request(handler!)
			.get("/leaderboard/alliance/all-time");
		expect(allianceAllTime.body).toEqual(alliances.map(a => ({ id: Number(a["id"]), name: a["name"], pixelsPainted: Number(a["pixelsPainted"]) }))
			.sort((a, b) => b.pixelsPainted - a.pixelsPainted));

		// The upstream view rows are in LeaderboardView_pre_patch; the new view starts empty.
		for (const board of ["/leaderboard/player/today", "/leaderboard/alliance/week", "/leaderboard/country/all-time"]) {
			const empty = await request(handler!)
				.get(board);
			expect(empty.status, board).toBe(200);
			expect(empty.body, board).toEqual([]);
		}

		// One warm-up (the server runs it at start and every minute) fills the view from UserRegionStats.
		const { leaderboardService } = await import("../../src/services/leaderboard.js");
		await leaderboardService.warmupGlobalLeaderboards();
		// The warm-up queues the boards; the queue drains in the background in batches.
		const deadline = Date.now() + 30_000;
		for (;;) {
			const [filled] = await scratch.$queryRawUnsafe<{ n: bigint }[]>("SELECT COUNT(*) AS n FROM `LeaderboardView` WHERE type = 'country' AND mode = 'all-time'");
			if ((Number(filled!.n) > 0 && leaderboardService.getStats().queueSize === 0) || Date.now() > deadline) break;
			await new Promise(resolve => setTimeout(resolve, 200));
		}
		const stats = rows(afterBoot, "UserRegionStats");
		const byCountry = new Map<number, number>();
		for (const s of stats) {
			const country = Number(s["regionCountryId"]);
			if (country > 0) byCountry.set(country, (byCountry.get(country) ?? 0) + Number(s["pixelsPainted"]));
		}
		const byPixels = (a: { id: number; pixelsPainted: number }, b: { id: number; pixelsPainted: number }) => b.pixelsPainted - a.pixelsPainted || a.id - b.id;
		const expectedCountries = [...byCountry].map(([id, pixelsPainted]) => ({ id, pixelsPainted }))
			.filter(c => c.pixelsPainted > 0)
			.sort(byPixels)
			.slice(0, 50);
		expect(expectedCountries.length).toBeGreaterThan(0);
		const countryAllTime = await request(handler!)
			.get("/leaderboard/country/all-time");
		expect(countryAllTime.status).toBe(200);
		expect((countryAllTime.body as { id: number; pixelsPainted: number }[]).map(c => ({ id: c.id, pixelsPainted: c.pixelsPainted }))
			.sort(byPixels)).toEqual(expectedCountries);
	});

	it("alliance: GET /alliance returns the upstream alliance of its admin with the member count", async () => {
		const player = await signIn("player1");
		const alliance = row(before, "Alliance", 1);
		const res = await player.get("/alliance");
		expect(res.status).toBe(200);
		expect(res.body).toEqual({
			id: 1,
			name: alliance["name"],
			description: alliance["description"],
			hq: { latitude: Number(alliance["hqLatitude"]), longitude: Number(alliance["hqLongitude"]) },
			members: rows(before, "User")
				.filter(u => u["allianceId"] === "1").length,
			pixelsPainted: Number(alliance["pixelsPainted"]),
			role: "admin",
			// Leaders see when the next rename is allowed; null: now.
			renameFrom: null,
			createdAt: iso(alliance["createdAt"]),
			updatedAt: iso(alliance["updatedAt"]),
			// Alliance additions: an upstream alliance starts with nothing.
			treasury: 0,
			hqPublic: false,
			hqPaid: false,
			avatarHash: null,
			bannerHash: null,
			costs: { avatar: 5000, banner: 10_000, hqShow: 10_000, hqMove: 5000 },
			hqBonus: { radius: 500, pixelsPerDroplet: 20 },
			// Alliance social: level 1 (5,000 lifetime pixels), no discount, nothing waiting.
			level: 1,
			levelStart: 0,
			nextLevelAt: 10_000,
			discountPercent: 0,
			paybackMultiplier: 1,
			levels: expect.any(Array),
			baseCosts: { avatar: 5000, banner: 10_000, hqShow: 10_000, hqMove: 5000 },
			acceptRequests: true,
			chatLatestId: 0,
			requests: 0
		});
	});

	it("notifications: 4-byte characters, read flags and the read broadcast survive", async () => {
		const player = await signIn("player2");
		// Signing in files the one-time "Verify your email" notice in the
		// background (player2 has no verified email); wait for it, then set it aside.
		const NUDGE = "Verify your email";
		await vi.waitFor(async () => expect(await appPrisma!.notification.count({ where: { userId: 2, title: NUDGE } })).toBe(1));
		const page = await player.get("/notification/page");
		expect(page.status).toBe(200);
		const stored = rows(before, "Notification")
			.filter(n => n["userId"] === "2");
		expect(page.body.notifications.filter((n: { title: string }) => n.title !== NUDGE).map((n: { id: number; title: string; read: boolean; isSystem: boolean }) => ({ id: n.id, title: n.title, read: n.read, isSystem: n.isSystem }))).toEqual([
			...stored.map(n => ({ id: Number(n["id"]), title: n["title"], read: n["read"] === "1", isSystem: false }))
				.toReversed(),
			{ id: -1, title: "Maintenance", read: true, isSystem: true }
		]);
		const emoji = page.body.notifications.find((n: { title: string }) => n.title.includes("🎨"));
		expect(emoji.title).toBe("Unicode ✓ 日本 🎨");
		expect(emoji.message).toContain("emoji 🎨 and a clef 𝄞 in the text");
		const count = await player.get("/notification/count");
		expect(count.body).toEqual({ count: stored.filter(n => n["read"] === "0").length + 1 });
	});

	it("profile pictures: the owned upstream picture is listed for its owner", async () => {
		const player = await signIn("player1");
		const res = await player.get("/me/profile-pictures");
		expect(res.status).toBe(200);
		expect(res.body).toEqual(rows(before, "ProfilePicture")
			.filter(p => p["userId"] === "1")
			.map(p => ({ id: Number(p["id"]), url: p["url"] })));
		expect(res.body[0].url).toMatch(/^data:image\/png;base64,/);
	});
});
