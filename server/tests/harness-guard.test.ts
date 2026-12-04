import { afterEach, describe, expect, it, vi } from "vitest";

/*
 * Self-test of the harness safety net (audit T-1, T-9). If one of these
 * fails, the suite could touch a real database or pick up a developer .env.
 */

const SECRET_KEYS = ["SMTP_HOST", "EMAIL_ENCRYPTION_KEY", "DISCORD_BOT_TOKEN"] as const;

// Captured at the real start of the file: after tests/setup.ts, before the
// imports below (vi.hoisted runs first).
const ENV_AT_START = vi.hoisted(() => ({
	SMTP_HOST: process.env["SMTP_HOST"],
	EMAIL_ENCRYPTION_KEY: process.env["EMAIL_ENCRYPTION_KEY"],
	DISCORD_BOT_TOKEN: process.env["DISCORD_BOT_TOKEN"]
}));

import { existsSync, readFileSync } from "node:fs";
import dotenv, { config as namedConfig } from "dotenv";
import { prisma, resetDb } from "./helpers/db.js";
import { assertTestDatabase, databaseNameOf, testDatabaseUrl } from "./helpers/test-db.js";

/** The secret keys a developer .env at the repository root defines (names only). */
const DOTENV_SECRETS: string[] = (() => {
	const file = new URL("../.env", import.meta.url);
	if (!existsSync(file)) return [];
	const names = new Set(readFileSync(file, "utf8").split(/\r?\n/)
		.map(line => /^\s*(?:export\s+)?([A-Za-z_]\w*)\s*=/.exec(line)?.[1])
		.filter((name): name is string => name !== undefined));
	return SECRET_KEYS.filter(key => names.has(key));
})();

const SERVER = "mysql://root:testpass@127.0.0.1:3308";

const ACCEPTED = ["openplace_test", "openplace_test_a1", "openplace_test_wpa_migrate"];
const REJECTED = [
	"openplace",
	"openplace_live",
	"openplace_restore",
	"openplace_prod_20260918",
	"openplace_test-x",
	"openplace_testx",
	"openplace_test_x;drop",
	"",
	"OPENPLACE_TEST",
	"openplace_test_"
];

describe("assertTestDatabase", () => {
	it.each(ACCEPTED)("accepts %s, as a name and as a URL", (name) => {
		expect(assertTestDatabase(name)).toBe(name);
		expect(assertTestDatabase(`${SERVER}/${name}`)).toBe(name);
		expect(assertTestDatabase(`${SERVER}/${name}?connection_limit=1`)).toBe(name);
	});

	it.each(REJECTED.filter(name => name !== ""))("refuses %s, as a name and as a URL", (name) => {
		expect(() => assertTestDatabase(name)).toThrow(/^Refusing to touch database/);
		expect(() => assertTestDatabase(`${SERVER}/${name}`)).toThrow(/^Refusing to touch database/);
	});

	it("refuses an empty name and a URL without a database", () => {
		expect(() => assertTestDatabase("")).toThrow(/^Refusing to touch database ""/);
		expect(() => assertTestDatabase(`${SERVER}/`)).toThrow("No database name");
		expect(() => databaseNameOf(SERVER)).toThrow("No database name");
	});
});

describe("the environment tests/setup.ts leaves behind", () => {
	it("points DATABASE_URL at the guarded test database", () => {
		expect(process.env["DATABASE_URL"]).toBe(testDatabaseUrl());
		expect(assertTestDatabase(process.env["DATABASE_URL"]!)).toBe(databaseNameOf(testDatabaseUrl()));
	});

	it("the live connection really uses that database", async () => {
		const [row] = await prisma.$queryRaw<{ name: string | null }[]>`SELECT DATABASE() AS name`;
		expect(row?.name).toBe(databaseNameOf(testDatabaseUrl()));
	});

	it("clears developer secrets: SMTP_HOST, EMAIL_ENCRYPTION_KEY and DISCORD_BOT_TOKEN are empty (read as unset) at file start", () => {
		expect(ENV_AT_START).toEqual({ SMTP_HOST: "", EMAIL_ENCRYPTION_KEY: "", DISCORD_BOT_TOKEN: "" });
	});

	// The Prisma client constructor loads <repo>/.env with its own bundled
	// dotenv (not the mocked "dotenv" module), for every key that is not set.
	// setup.ts sets the keys to "" so that loader has nothing to fill. The
	// check needs such a key in .env, so without one it is skipped.
	(DOTENV_SECRETS.length > 0 ? it : it.skip)("T-9: the secrets in .env stay empty after the app's Prisma client is built", () => {
		const leaked = DOTENV_SECRETS.filter(key => (process.env[key] ?? "") !== "");
		expect(leaked).toEqual([]);
	});

	it("mocks dotenv: config() loads nothing from a .env file", () => {
		expect(dotenv.config()).toEqual({ parsed: {} });
		expect(namedConfig()).toEqual({ parsed: {} });
	});
});

describe("resetDb", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("refuses to truncate when the connection reports a non-test database", async () => {
		vi.spyOn(prisma, "$queryRaw").mockResolvedValueOnce([{ name: "openplace_live" }] as never);
		// Never reached; mocked so a broken guard still cannot truncate anything.
		const truncate = vi.spyOn(prisma, "$executeRawUnsafe").mockResolvedValue(0 as never);
		await expect(resetDb()).rejects.toThrow("Refusing to touch database \"openplace_live\"");
		expect(truncate).not.toHaveBeenCalled();
	});

	it("refuses when the connection has no current database", async () => {
		vi.spyOn(prisma, "$queryRaw").mockResolvedValueOnce([{ name: null }] as never);
		const truncate = vi.spyOn(prisma, "$executeRawUnsafe").mockResolvedValue(0 as never);
		await expect(resetDb()).rejects.toThrow(/^Refusing to touch database/);
		expect(truncate).not.toHaveBeenCalled();
	});
});
