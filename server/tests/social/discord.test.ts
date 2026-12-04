import { beforeAll, describe, expect, it } from "vitest";
import { agent } from "../helpers/app.js";
import { createUser, ensureRegion, ensureSystemUsers, prisma, resetDb } from "../helpers/db.js";
import DiscordService from "../../src/services/discord.js";
import { COOLDOWN_MS } from "../../src/services/user.js";
import { signedIn } from "./helpers.js";

// The route module built its DiscordService at import time, with no
// DISCORD_CLIENT_ID / DISCORD_CLIENT_SECRET / DISCORD_REDIRECT_URL in the
// environment (tests/setup.ts and .env set none), so every route runs its
// "not configured" path. No network call is ever made here.

beforeAll(async () => {
	await resetDb();
	await ensureSystemUsers();
	await ensureRegion();
	for (const key of ["DISCORD_CLIENT_ID", "DISCORD_CLIENT_SECRET", "DISCORD_REDIRECT_URL"]) {
		// tests/setup.ts sets them to "" (read as unset by the app).
		expect(process.env[key] ?? "").toBe("");
	}
});

const NOT_CONFIGURED = { error: "Discord OAuth is not configured", status: 503 };

describe("GET /discord/link and /discord/unlink", () => {
	it("redirect (302) to the SPA's /login/discord page without a session", async () => {
		const a = await agent();
		const link = await a.get("/discord/link");
		expect(link.status).toBe(302);
		expect(link.headers["location"]).toBe("/login/discord");
		const unlink = await a.get("/discord/unlink");
		expect(unlink.status).toBe(302);
		expect(unlink.headers["location"]).toBe("/login/discord");
	});
});

describe("GET /discord/configured", () => {
	it("answers 401 without a session", async () => {
		expect((await (await agent()).get("/discord/configured")).status).toBe(401);
	});

	it("answers 503 when OAuth is not configured", async () => {
		const { agent: a } = await signedIn();
		const res = await a.get("/discord/configured");
		expect(res.status).toBe(503);
		expect(res.body).toEqual(NOT_CONFIGURED);
	});
});

describe("POST /discord/auth-url", () => {
	it("answers 401 without a session", async () => {
		expect((await (await agent()).post("/discord/auth-url")).status).toBe(401);
	});

	it("answers 503 when OAuth is not configured, even for an already-linked user", async () => {
		const { user, agent: a } = await signedIn();
		expect((await a.post("/discord/auth-url")).body).toEqual(NOT_CONFIGURED);
		await prisma.user.update({ where: { id: user.id }, data: { discordUserId: "111" } });
		const res = await a.post("/discord/auth-url");
		expect(res.status).toBe(503);
		expect(res.body).toEqual(NOT_CONFIGURED);
	});
});

describe("GET /discord/callback", () => {
	it("answers 401 without a session", async () => {
		expect((await (await agent()).get("/discord/callback").query({ code: "c", state: "s" })).status).toBe(401);
	});

	it("answers 400 HTML for a missing code", async () => {
		const { agent: a } = await signedIn();
		const res = await a.get("/discord/callback");
		expect(res.status).toBe(400);
		expect(res.text).toBe("<h1>Error: Missing authorization code</h1><a href=\"/auth/discord\">Try again</a>");
	});

	it("answers 400 HTML for a missing state", async () => {
		const { agent: a } = await signedIn();
		const res = await a.get("/discord/callback").query({ code: "abc" });
		expect(res.status).toBe(400);
		expect(res.text).toBe("<h1>Error: Missing state parameter</h1><a href=\"/auth/discord\">Try again</a>");
	});

	it("answers 400 HTML for an unknown state token (no token exchange is attempted)", async () => {
		const { agent: a } = await signedIn();
		const res = await a.get("/discord/callback").query({ code: "abc", state: "not-issued" });
		expect(res.status).toBe(400);
		expect(res.text).toBe("<h1>Error: Invalid or expired state token</h1><a href=\"/auth/discord\">Try again</a>");
	});
});

describe("POST /discord/unlink", () => {
	it("answers 401 without a session", async () => {
		expect((await (await agent()).post("/discord/unlink")).status).toBe(401);
	});

	it("answers 400 when no Discord account is linked", async () => {
		const { agent: a } = await signedIn();
		const res = await a.post("/discord/unlink");
		expect(res.status).toBe(400);
		expect(res.body).toEqual({ error: "Discord account is not linked", status: 400 });
	});

	it("clears discordUserId, resets the cooldown to the base value and keeps the discord username", async () => {
		const { user, agent: a } = await signedIn();
		await prisma.user.update({
			where: { id: user.id },
			data: { discordUserId: "424242", discord: "player#1", chargesCooldownMs: 10_000 }
		});
		const res = await a.post("/discord/unlink");
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ success: true, message: "Discord account unlinked" });
		const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
		expect(row.discordUserId).toBeNull();
		expect(row.chargesCooldownMs).toBe(COOLDOWN_MS);
		expect(row.discord).toBe("player#1");
		const again = await a.post("/discord/unlink");
		expect(again.status).toBe(400);
	});
});

describe("DiscordService (unconfigured)", () => {
	const service = new DiscordService();

	it("reports isConfigured false and refuses to build an authorization URL", () => {
		expect(service.isConfigured).toBe(false);
		expect(() => service.getAuthorizationUrl("state")).toThrow("Discord auth not configured");
	});

	it("refuses the token exchange without a network call", async () => {
		await expect(service.exchangeCodeForToken("code")).rejects.toThrow("Discord auth not configured");
	});

	it("isDiscordLinked follows discordUserId", async () => {
		const user = await createUser();
		expect(await service.isDiscordLinked(user.id)).toBe(false);
		await prisma.user.update({ where: { id: user.id }, data: { discordUserId: "777" } });
		expect(await service.isDiscordLinked(user.id)).toBe(true);
		expect(await service.isDiscordLinked(999_999_999)).toBe(false);
	});

	it("linkDiscordAccount stores id and username, and rejects an id already used by another user", async () => {
		const owner = await createUser();
		const other = await createUser();
		await service.linkDiscordAccount(owner.id, { id: "dis-1", username: "owner", discriminator: "0" });
		const row = await prisma.user.findUniqueOrThrow({ where: { id: owner.id } });
		expect(row).toMatchObject({ discordUserId: "dis-1", discord: "owner" });
		// Re-linking the same account to the same user is allowed.
		await service.linkDiscordAccount(owner.id, { id: "dis-1", username: "owner2", discriminator: "0" });
		expect((await prisma.user.findUniqueOrThrow({ where: { id: owner.id } })).discord).toBe("owner2");
		await expect(service.linkDiscordAccount(other.id, { id: "dis-1", username: "x", discriminator: "0" }))
			.rejects.toThrow("This Discord account is already linked to another user");
	});

	it("unlinkDiscordAccount clears the id and resets the cooldown", async () => {
		const user = await createUser();
		await prisma.user.update({ where: { id: user.id }, data: { discordUserId: "u-1", chargesCooldownMs: 5000 } });
		await service.unlinkDiscordAccount(user.id);
		const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
		expect(row.discordUserId).toBeNull();
		expect(row.chargesCooldownMs).toBe(COOLDOWN_MS);
	});
});

describe("DiscordService (configured through the environment)", () => {
	it("builds the Discord authorization URL from the env values read at construction", () => {
		process.env["DISCORD_CLIENT_ID"] = "cid";
		process.env["DISCORD_CLIENT_SECRET"] = "sec";
		process.env["DISCORD_REDIRECT_URL"] = "http://localhost:3010/discord/callback";
		try {
			const configured = new DiscordService();
			expect(configured.isConfigured).toBe(true);
			const url = new URL(configured.getAuthorizationUrl("st4te"));
			expect(url.origin + url.pathname).toBe("https://discord.com/api/oauth2/authorize");
			expect(Object.fromEntries(url.searchParams)).toEqual({
				client_id: "cid",
				redirect_uri: "http://localhost:3010/discord/callback",
				response_type: "code",
				scope: "identify",
				state: "st4te"
			});
		} finally {
			delete process.env["DISCORD_CLIENT_ID"];
			delete process.env["DISCORD_CLIENT_SECRET"];
			delete process.env["DISCORD_REDIRECT_URL"];
		}
	});

	it("is not configured when any one of the three values is missing", () => {
		process.env["DISCORD_CLIENT_ID"] = "cid";
		process.env["DISCORD_CLIENT_SECRET"] = "sec";
		try {
			expect(new DiscordService().isConfigured).toBe(false);
		} finally {
			delete process.env["DISCORD_CLIENT_ID"];
			delete process.env["DISCORD_CLIENT_SECRET"];
		}
	});
});

describe("GET /discord/callback — repeated query keys", () => {
	it("treats a repeated code (an array) as a missing code", async () => {
		const { agent: a } = await signedIn();
		const res = await a.get("/discord/callback?code=a&code=b&state=x");
		expect(res.status).toBe(400);
		expect(res.text).toBe("<h1>Error: Missing authorization code</h1><a href=\"/auth/discord\">Try again</a>");
	});

	it("treats a repeated state (an array) as a missing state", async () => {
		const { agent: a } = await signedIn();
		const res = await a.get("/discord/callback?code=a&state=x&state=y");
		expect(res.status).toBe(400);
		expect(res.text).toBe("<h1>Error: Missing state parameter</h1><a href=\"/auth/discord\">Try again</a>");
	});
});
