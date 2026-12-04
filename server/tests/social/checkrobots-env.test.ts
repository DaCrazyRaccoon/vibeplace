import { App } from "@tinyhttp/app";
import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";

/*
 * routes/checkrobots.ts reads its ALLOW_* flags ONCE, when the module loads.
 * Each case below sets the environment, resets the module registry and
 * mounts a freshly imported copy of the route on a bare tinyhttp app — no
 * database, no shared app instance.
 */

const KEYS = [
	"ALLOW_MULTI_ACCOUNT",
	"ALLOW_OFFENSIVE_CONTENT",
	"ALLOW_EXPLICIT_CONTENT",
	"ALLOW_GRIEFING",
	"ALLOW_KIND_GRIEFING",
	"ALLOW_POLITICAL_GRIEFING",
	"ALLOW_VPN",
	"ALLOW_BOTS",
	"EXTRA_RULES"
] as const;
type Key = (typeof KEYS)[number];

const saved: Partial<Record<Key, string>> = {};
for (const key of KEYS) {
	const value = process.env[key];
	if (value !== undefined) saved[key] = value;
}

afterEach(() => {
	for (const key of KEYS) {
		if (saved[key] === undefined) {
			delete process.env[key];
		} else {
			process.env[key] = saved[key];
		}
	}
});

async function rulesWith(env: Partial<Record<Key, string>>): Promise<Record<string, unknown>> {
	for (const key of KEYS) delete process.env[key];
	for (const [key, value] of Object.entries(env)) process.env[key] = value;
	vi.resetModules();
	const mod = await import("../../src/routes/checkrobots.js");
	const app = new App();
	mod.default(app);
	const res = await request(app.attach as Parameters<typeof request>[0]).get("/checkrobots");
	expect(res.status).toBe(200);
	return res.body as Record<string, unknown>;
}

const ALL_OFF = {
	isMultiAccountAllowed: false,
	isOffensiveContentAllowed: false,
	isExplicitContentAllowed: false,
	isGriefingAllowed: false,
	isKindGriefingAllowed: false,
	isPoliticalGriefingAllowed: false,
	isVPNAllowed: false,
	isBottingAllowed: false
};

describe("routes/checkrobots.ts — rule parsing", () => {
	it("with no ALLOW_* variable every rule is false except kind griefing, and extraRules is absent", async () => {
		expect(await rulesWith({})).toEqual({ ...ALL_OFF, isKindGriefingAllowed: true });
	});

	it("'1' and 'true' switch a rule on", async () => {
		expect(await rulesWith({ ALLOW_MULTI_ACCOUNT: "1", ALLOW_VPN: "true", ALLOW_BOTS: "1" })).toEqual({
			...ALL_OFF,
			isMultiAccountAllowed: true,
			isKindGriefingAllowed: true,
			isVPNAllowed: true,
			isBottingAllowed: true
		});
	});

	it("any other value ('TRUE', 'yes', 'on', '0', '') is off — the comparison is exact", async () => {
		expect(await rulesWith({
			ALLOW_MULTI_ACCOUNT: "TRUE",
			ALLOW_OFFENSIVE_CONTENT: "yes",
			ALLOW_EXPLICIT_CONTENT: "on",
			ALLOW_GRIEFING: "0",
			ALLOW_POLITICAL_GRIEFING: ""
		})).toEqual({ ...ALL_OFF, isKindGriefingAllowed: true });
	});

	it("ALLOW_KIND_GRIEFING can be switched off explicitly, and its default only applies when unset", async () => {
		expect((await rulesWith({ ALLOW_KIND_GRIEFING: "0" }))["isKindGriefingAllowed"]).toBe(false);
		expect((await rulesWith({ ALLOW_KIND_GRIEFING: "false" }))["isKindGriefingAllowed"]).toBe(false);
		expect((await rulesWith({ ALLOW_KIND_GRIEFING: "" }))["isKindGriefingAllowed"]).toBe(false);
		expect((await rulesWith({ ALLOW_KIND_GRIEFING: "true" }))["isKindGriefingAllowed"]).toBe(true);
	});

	it("passes EXTRA_RULES through verbatim as a string (an empty string is kept, not dropped)", async () => {
		expect((await rulesWith({ EXTRA_RULES: "No bots. **Be kind.**" }))["extraRules"]).toBe("No bots. **Be kind.**");
		expect((await rulesWith({ EXTRA_RULES: "" }))["extraRules"]).toBe("");
		expect(await rulesWith({})).not.toHaveProperty("extraRules");
	});

	it("every flag is a JSON boolean", async () => {
		const body = await rulesWith({ ALLOW_GRIEFING: "1" });
		for (const key of Object.keys(ALL_OFF)) {
			expect(typeof body[key]).toBe("boolean");
		}
	});
});
