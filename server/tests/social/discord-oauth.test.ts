import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type TestAgent from "supertest/lib/agent.js";

// routes/discord.ts builds its DiscordService when the module loads, so the
// three OAuth variables must exist BEFORE the app is imported (vi.hoisted runs
// ahead of the static imports below).
vi.hoisted(() => {
	process.env["DISCORD_CLIENT_ID"] = "test-client-id";
	process.env["DISCORD_CLIENT_SECRET"] = "test-client-secret";
	process.env["DISCORD_REDIRECT_URL"] = "http://localhost:3010/discord/callback";
});

import { createUser, ensureRegion, ensureSystemUsers, prisma, resetDb } from "../helpers/db.js";
import { COOLDOWN_MS } from "../../src/services/user.js";
import { signedIn } from "./helpers.js";

/*
 * The configured OAuth flow of routes/discord.ts + services/discord.ts. The
 * Discord API is replaced by a fetch stub (vi.stubGlobal), so no request ever
 * leaves the process; the Discord bot stays unconfigured (no bot token), so
 * discordBot.updateUserId is a no-op returning null.
 */

beforeAll(async () => {
	await resetDb();
	await ensureSystemUsers();
	await ensureRegion();
});

afterAll(() => {
	delete process.env["DISCORD_CLIENT_ID"];
	delete process.env["DISCORD_CLIENT_SECRET"];
	delete process.env["DISCORD_REDIRECT_URL"];
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

const TOKEN_URL = "https://discord.com/api/oauth2/token";
const ME_URL = "https://discord.com/api/users/@me";
const INVALID_STATE = "<h1>Error: Invalid or expired state token</h1><a href=\"/auth/discord\">Try again</a>";

interface FetchCall {
	url: string;
	init: RequestInit | undefined;
}

const okJson = (body: unknown) => () => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
const failed = (status: number, statusText: string) => () => new Response("", { status, statusText });

/** Replaces global fetch; records every call; answers the two Discord endpoints. */
function stubDiscord(options: { discordId?: string; username?: string; token?: () => Response; me?: () => Response } = {}): FetchCall[] {
	const calls: FetchCall[] = [];
	const token = options.token ?? okJson({ access_token: "tok-1" });
	const me = options.me ?? okJson({ id: options.discordId ?? "disc-default", username: options.username ?? "player", discriminator: "0" });
	vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
		const url = typeof input === "string" ? input : (input instanceof URL ? input.href : input.url);
		calls.push({ url, init });
		if (url === TOKEN_URL) return token();
		if (url === ME_URL) return me();
		throw new Error(`unexpected fetch ${url}`);
	}));
	return calls;
}

async function stateFor(a: TestAgent): Promise<{ url: URL; state: string }> {
	const res = await a.post("/discord/auth-url");
	expect(res.status).toBe(200);
	const url = new URL(res.body.url as string);
	return { url, state: url.searchParams.get("state")! };
}

function redirectTarget(res: { status: number; headers: Record<string, string> }): URL {
	expect(res.status).toBe(302);
	return new URL(res.headers["location"]!, "http://localhost");
}

describe("GET /discord/configured (configured)", () => {
	it("answers {configured: true}", async () => {
		const { agent: a } = await signedIn();
		const res = await a.get("/discord/configured");
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ configured: true });
	});
});

describe("POST /discord/auth-url (configured)", () => {
	it("answers the Discord authorize URL with the client id, redirect uri, identify scope and a 64-hex state", async () => {
		const { agent: a } = await signedIn();
		const { url, state } = await stateFor(a);
		expect(url.origin + url.pathname).toBe("https://discord.com/api/oauth2/authorize");
		expect(Object.fromEntries(url.searchParams)).toEqual({
			client_id: "test-client-id",
			redirect_uri: "http://localhost:3010/discord/callback",
			response_type: "code",
			scope: "identify",
			state
		});
		expect(state).toMatch(/^[\da-f]{64}$/);
	});

	it("issues a fresh state on every call", async () => {
		const { agent: a } = await signedIn();
		const first = await stateFor(a);
		const second = await stateFor(a);
		expect(second.state).not.toBe(first.state);
	});

	it("answers 400 when the user already has a linked Discord account", async () => {
		const { user, agent: a } = await signedIn();
		await prisma.user.update({ where: { id: user.id }, data: { discordUserId: "already-1" } });
		const res = await a.post("/discord/auth-url");
		expect(res.status).toBe(400);
		expect(res.body).toEqual({ error: "Discord account is already linked", status: 400 });
	});
});

describe("GET /discord/callback (configured)", () => {
	it("exchanges the code, fetches the profile, links the account and redirects to /login/discord", async () => {
		const { user, agent: a } = await signedIn();
		const { state } = await stateFor(a);
		const calls = stubDiscord({ discordId: "disc-link-1", username: "linked" });

		const res = await a.get("/discord/callback").query({ code: "the-code", state });
		expect(redirectTarget(res).pathname + redirectTarget(res).search).toBe("/login/discord");

		expect(calls.map(c => c.url)).toEqual([TOKEN_URL, ME_URL]);
		expect(calls[0]!.init?.method).toBe("POST");
		expect((calls[0]!.init?.headers as Record<string, string>)["Content-Type"]).toBe("application/x-www-form-urlencoded");
		expect(Object.fromEntries(new URLSearchParams(String(calls[0]!.init?.body)))).toEqual({
			client_id: "test-client-id",
			client_secret: "test-client-secret",
			grant_type: "authorization_code",
			code: "the-code",
			redirect_uri: "http://localhost:3010/discord/callback"
		});
		expect((calls[1]!.init?.headers as Record<string, string>)["Authorization"]).toBe("Bearer tok-1");

		const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
		expect(row).toMatchObject({ discordUserId: "disc-link-1", discord: "linked" });
	});

	it("a state token is single-use: a second callback with it answers 400 without calling Discord", async () => {
		const { agent: a } = await signedIn();
		const { state } = await stateFor(a);
		stubDiscord({ discordId: "disc-once" });
		expect((await a.get("/discord/callback").query({ code: "c1", state })).status).toBe(302);
		const calls = stubDiscord({ discordId: "disc-once-again" });
		const again = await a.get("/discord/callback").query({ code: "c2", state });
		expect(again.status).toBe(400);
		expect(again.text).toBe(INVALID_STATE);
		expect(calls).toHaveLength(0);
	});

	it("rejects a state issued to another user — and consumes it, so the owner cannot use it either", async () => {
		const { agent: owner } = await signedIn();
		const { state } = await stateFor(owner);
		const { agent: intruder } = await signedIn();
		const calls = stubDiscord({ discordId: "disc-stolen" });
		const res = await intruder.get("/discord/callback").query({ code: "c", state });
		expect(res.status).toBe(400);
		expect(res.text).toBe(INVALID_STATE);
		expect(calls).toHaveLength(0);
		expect((await owner.get("/discord/callback").query({ code: "c", state })).status).toBe(400);
	});

	it("rejects a state older than 10 minutes", async () => {
		const { agent: a } = await signedIn();
		const { state } = await stateFor(a);
		const calls = stubDiscord({ discordId: "disc-late" });
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(Date.now() + 10 * 60 * 1000 + 1);
		const res = await a.get("/discord/callback").query({ code: "c", state });
		expect(res.status).toBe(400);
		expect(res.text).toBe(INVALID_STATE);
		expect(calls).toHaveLength(0);
	});

	it("accepts a state 9 minutes old", async () => {
		const { user, agent: a } = await signedIn();
		const { state } = await stateFor(a);
		stubDiscord({ discordId: "disc-in-time" });
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(Date.now() + 9 * 60 * 1000);
		const res = await a.get("/discord/callback").query({ code: "c", state });
		expect(res.status).toBe(302);
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).discordUserId).toBe("disc-in-time");
	});

	it("redirects to /login/discord?error=… when the token exchange fails; the account stays unlinked and the state is spent", async () => {
		const { user, agent: a } = await signedIn();
		const { state } = await stateFor(a);
		const calls = stubDiscord({ token: failed(400, "Bad Request") });
		const res = await a.get("/discord/callback").query({ code: "bad", state });
		const target = redirectTarget(res);
		expect(target.pathname).toBe("/login/discord");
		expect(target.searchParams.get("error")).toBe("Failed to exchange code for token: Bad Request");
		expect(calls.map(c => c.url)).toEqual([TOKEN_URL]);
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).discordUserId).toBeNull();
		expect((await a.get("/discord/callback").query({ code: "bad", state })).status).toBe(400);
	});

	it("redirects with an error when the profile request fails", async () => {
		const { agent: a } = await signedIn();
		const { state } = await stateFor(a);
		stubDiscord({ me: failed(401, "Unauthorized") });
		const target = redirectTarget(await a.get("/discord/callback").query({ code: "c", state }));
		expect(target.searchParams.get("error")).toBe("Failed to get Discord user: Unauthorized");
	});

	it("redirects with an error when the Discord account already belongs to another user", async () => {
		const other = await createUser();
		await prisma.user.update({ where: { id: other.id }, data: { discordUserId: "disc-taken", discord: "first" } });
		const { user, agent: a } = await signedIn();
		const { state } = await stateFor(a);
		stubDiscord({ discordId: "disc-taken", username: "second" });
		const target = redirectTarget(await a.get("/discord/callback").query({ code: "c", state }));
		expect(target.pathname).toBe("/login/discord");
		expect(target.searchParams.get("error")).toBe("This Discord account is already linked to another user");
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).discordUserId).toBeNull();
		expect((await prisma.user.findUniqueOrThrow({ where: { id: other.id } })).discord).toBe("first");
	});

	it("a network failure during the exchange also lands on the error redirect", async () => {
		const { agent: a } = await signedIn();
		const { state } = await stateFor(a);
		vi.stubGlobal("fetch", vi.fn(async () => {
			throw new TypeError("fetch failed");
		}));
		const target = redirectTarget(await a.get("/discord/callback").query({ code: "c", state }));
		expect(target.searchParams.get("error")).toBe("fetch failed");
	});
});

describe("link then unlink (configured)", () => {
	it("after a successful link, auth-url is refused and unlink resets the cooldown", async () => {
		const { user, agent: a } = await signedIn();
		await prisma.user.update({ where: { id: user.id }, data: { chargesCooldownMs: 10_000 } });
		const { state } = await stateFor(a);
		stubDiscord({ discordId: "disc-cycle", username: "cycler" });
		await a.get("/discord/callback").query({ code: "c", state });
		expect((await a.post("/discord/auth-url")).status).toBe(400);
		const unlink = await a.post("/discord/unlink");
		expect(unlink.status).toBe(200);
		expect(unlink.body).toEqual({ success: true, message: "Discord account unlinked" });
		const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
		expect(row.discordUserId).toBeNull();
		expect(row.discord).toBe("cycler");
		expect(row.chargesCooldownMs).toBe(COOLDOWN_MS);
		expect((await a.post("/discord/auth-url")).status).toBe(200);
	});
});
