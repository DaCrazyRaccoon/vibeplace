import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type TestAgent from "supertest/lib/agent.js";
import { agent } from "../helpers/app.js";
import { login } from "../helpers/session.js";
import { LINK_CODE_ALPHABET, resetLinkCodes } from "../../src/services/bot-link.js";
import { invalidateEventCache, resetEventScans } from "../../src/services/game-event.js";
import { UserService } from "../../src/services/user.js";
import { BanReason } from "../../src/types/index.js";
import { COOLDOWN_MS } from "../../src/services/user.js";
import { createUser, DAY_MS, paintPixels, prisma, setupDb, staffAgent, UserRole, waitFor, waitForLog } from "./helpers.js";

/**
 * The outside Discord bot's routes (routes/bot.ts) and the player's link code.
 * BOT_API_KEY is read on every request, so each test sets it as it needs.
 */

const KEY = "test-bot-key-0123456789-abcdefghijklmnop";
const NOT_FOUND = { error: "Not Found", status: 404 };
const UNAUTHORIZED = { error: "Unauthorized", status: 401 };
const HOUR = 60 * 60 * 1000;

let nextDiscordId = 100_000_000_000_000_000n;
/** A fresh Discord id (18 digits). */
function discordId(): string {
	nextDiscordId += 1n;
	return String(nextDiscordId);
}

async function botGet(url: string, key: string | null = KEY) {
	const req = (await agent()).get(url);
	return key === null ? req : req.set("Authorization", `Bearer ${key}`);
}

async function botPost(url: string, body: unknown, key: string | null = KEY) {
	const req = (await agent()).post(url);
	return (key === null ? req : req.set("Authorization", `Bearer ${key}`)).send(body as object);
}

async function signedIn(input: Parameters<typeof createUser>[0] = {}) {
	const user = await createUser(input);
	const a = await agent();
	await login(a, user.name, user.password);
	return { agent: a, user };
}

/** A staff account already linked to a Discord account. */
async function linkedStaff(role: UserRole, name: string) {
	const user = await createUser({ role, name });
	const id = discordId();
	await prisma.user.update({ where: { id: user.id }, data: { discordUserId: id } });
	return { user, discordId: id };
}

async function codeFor(a: TestAgent): Promise<string> {
	const res = await a.post("/discord/bot-link/code");
	expect(res.status).toBe(200);
	return res.body.code as string;
}

const stored = (id: number) => prisma.user.findUniqueOrThrow({ where: { id } });

describe("Discord bot routes", () => {
	beforeAll(async () => {
		await setupDb();
		// An empty archive folder: /bot/ping reads the snapshot list.
		process.env["ARCHIVE_DIR"] = mkdtempSync(path.join(tmpdir(), "bot-archive-"));
	});

	beforeEach(() => {
		process.env["BOT_API_KEY"] = KEY;
		resetLinkCodes();
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	afterAll(() => {
		process.env["BOT_API_KEY"] = "";
		delete process.env["ARCHIVE_DIR"];
	});

	describe("switched off", () => {
		const everyRoute = async () => [
			await botGet("/bot/ping"),
			await botGet("/bot/events"),
			await botPost("/bot/link", { code: "ABCD-EFGH", discordUserId: discordId(), discordName: "someone" }),
			await botPost("/bot/unlink", { discordUserId: discordId() }),
			await botPost("/bot/lift-suspension", { userId: 1, staffDiscordId: discordId() })
		];

		it("answers 404 on every bot route without a key, and with a key of 31 characters", async () => {
			for (const key of ["", "x".repeat(31)]) {
				process.env["BOT_API_KEY"] = key;
				for (const res of await everyRoute()) {
					expect(res.status).toBe(404);
					expect(res.body).toEqual(NOT_FOUND);
				}
				// The same answer as a path that never existed, also for the key itself.
				const sent = await botGet("/bot/ping", key);
				expect(sent.status).toBe(404);
				expect(sent.body).toEqual((await botGet("/bot/no-such-route", key)).body);
			}
		});

		it("tells the player that link codes are off and makes none", async () => {
			process.env["BOT_API_KEY"] = "";
			const { agent: a } = await signedIn();
			const state = await a.get("/discord/bot-link");
			expect(state.status).toBe(200);
			expect(state.body).toEqual({ enabled: false });
			const code = await a.post("/discord/bot-link/code");
			expect(code.status).toBe(503);
			expect(code.body).toEqual({ error: "Discord linking is not configured", status: 503 });
		});
	});

	describe("key check", () => {
		it("answers 401 for a missing, wrong, same-length or badly formed key", async () => {
			const sameLength = `${KEY.slice(0, -1)}q`;
			expect(sameLength).toHaveLength(KEY.length);
			for (const key of [null, "wrong", sameLength, `${KEY}x`, KEY.slice(0, -1)]) {
				const res = await botGet("/bot/ping", key);
				expect(res.status).toBe(401);
				expect(res.body).toEqual(UNAUTHORIZED);
			}
			const basic = await (await agent()).get("/bot/ping")
				.set("Authorization", `Basic ${KEY}`);
			expect(basic.status).toBe(401);
			const bare = await (await agent()).get("/bot/ping")
				.set("Authorization", KEY);
			expect(bare.status).toBe(401);
			const post = await botPost("/bot/unlink", { discordUserId: discordId() }, sameLength);
			expect(post.status).toBe(401);
			expect(post.body).toEqual(UNAUTHORIZED);
		});

		it("hides the routes from a request that came through Cloudflare, even with the right key", async () => {
			for (const header of ["cf-connecting-ip", "cf-ray"]) {
				const res = await (await agent()).get("/bot/ping")
					.set("Authorization", `Bearer ${KEY}`)
					.set(header, "203.0.113.7");
				expect(res.status).toBe(404);
				expect(res.body).toEqual(NOT_FOUND);
				const post = await (await agent()).post("/bot/unlink")
					.set("Authorization", `Bearer ${KEY}`)
					.set(header, "203.0.113.7")
					.send({ discordUserId: discordId() });
				expect(post.status).toBe(404);
			}
		});

		it("never writes the key to the log", async () => {
			const lines: string[] = [];
			for (const method of ["log", "warn", "error", "info"] as const) {
				vi.spyOn(console, method)
					.mockImplementation((...args: unknown[]) => { lines.push(args.map(String)
						.join(" ")); });
			}
			await botGet("/bot/ping");
			await botGet("/bot/ping", "wrong-key-wrong-key-wrong-key-wrong-key");
			await botPost("/bot/link", { code: 5 });
			expect(lines.join("\n")).not.toContain(KEY);
			expect(lines.join("\n")).not.toContain("wrong-key");
		});

		it("GET /bot/ping answers with the brand and the archive state", async () => {
			const res = await botGet("/bot/ping");
			expect(res.status).toBe(200);
			expect(res.body).toEqual({ ok: true, time: expect.any(String), brand: "openplace", archive: { snapshots: 0, lastTakenAt: null } });
			expect(Math.abs(Date.parse(res.body.time) - Date.now())).toBeLessThan(60_000);
		});
	});

	describe("link codes (player)", () => {
		it("needs a session", async () => {
			expect((await (await agent()).get("/discord/bot-link")).status).toBe(401);
			expect((await (await agent()).post("/discord/bot-link/code")).status).toBe(401);
		});

		it("makes a code of the form ABCD-EFGH that is valid for 10 minutes", async () => {
			const { agent: a } = await signedIn();
			expect((await a.get("/discord/bot-link")).body).toEqual({ enabled: true });
			const res = await a.post("/discord/bot-link/code");
			expect(res.status).toBe(200);
			expect(Object.keys(res.body)
				.toSorted()).toEqual(["code", "expiresAt"]);
			expect(res.body.code).toMatch(new RegExp(`^[${LINK_CODE_ALPHABET}]{4}-[${LINK_CODE_ALPHABET}]{4}$`));
			const left = Date.parse(res.body.expiresAt) - Date.now();
			expect(left).toBeGreaterThan(9 * 60 * 1000);
			expect(left).toBeLessThanOrEqual(10 * 60 * 1000);
		});

		it("refuses an account that is already linked", async () => {
			const { agent: a, user } = await signedIn();
			await prisma.user.update({ where: { id: user.id }, data: { discordUserId: discordId() } });
			const res = await a.post("/discord/bot-link/code");
			expect(res.status).toBe(400);
			expect(res.body).toEqual({ error: "Discord account is already linked", status: 400 });
		});

		it("gives an account 5 codes an hour", async () => {
			const { agent: a } = await signedIn();
			const other = await signedIn();
			for (let i = 0; i < 5; i++) await codeFor(a);
			const sixth = await a.post("/discord/bot-link/code");
			expect(sixth.status).toBe(429);
			expect(sixth.body).toEqual({ error: "Too many codes. Try again in an hour.", status: 429 });
			// The limit is per account, and it ends after the hour.
			await codeFor(other.agent);
			const now = Date.now();
			vi.spyOn(Date, "now")
				.mockReturnValue(now + HOUR + 1000);
			expect((await a.post("/discord/bot-link/code")).status).toBe(200);
		});
	});

	describe("POST /bot/link", () => {
		it("links the account of the code, whatever its case and dashes, once", async () => {
			const { agent: a, user } = await signedIn({ name: "bot_linker" });
			await prisma.user.update({ where: { id: user.id }, data: { nickname: "Linker Nick" } });
			const code = await codeFor(a);
			const id = discordId();
			const typed = ` ${code.replace("-", "")
				.toLowerCase()} `;
			const res = await botPost("/bot/link", { code: typed, discordUserId: id, discordName: `  ${"n".repeat(40)}  ` });
			expect(res.status).toBe(200);
			expect(res.body).toEqual({ userId: user.id, name: "bot_linker", displayName: "Linker Nick" });
			expect(await stored(user.id)).toMatchObject({ discordUserId: id, discord: "n".repeat(32) });
			// The player's page sees it on its next profile read.
			expect((await a.get("/me")).body.discordUserId).toBe(id);

			// A code works once.
			const again = await botPost("/bot/link", { code, discordUserId: id, discordName: "name" });
			expect(again.status).toBe(404);
			expect(again.body).toEqual({ error: "Unknown or expired code", status: 404 });
		});

		it("uses the login name as display name when there is no nickname", async () => {
			const { agent: a, user } = await signedIn({ name: "bot_plain" });
			const res = await botPost("/bot/link", { code: await codeFor(a), discordUserId: discordId(), discordName: "plain" });
			expect(res.body).toEqual({ userId: user.id, name: "bot_plain", displayName: "bot_plain" });
		});

		it("refuses an unknown, a replaced and an expired code", async () => {
			const unknown = await botPost("/bot/link", { code: "ZZZZ-ZZZZ", discordUserId: discordId(), discordName: "name" });
			expect(unknown.status).toBe(404);
			expect(unknown.body).toEqual({ error: "Unknown or expired code", status: 404 });

			const { agent: a, user } = await signedIn();
			const first = await codeFor(a);
			const second = await codeFor(a);
			expect((await botPost("/bot/link", { code: first, discordUserId: discordId(), discordName: "name" })).status).toBe(404);

			const now = Date.now();
			vi.spyOn(Date, "now")
				.mockReturnValue(now + 10 * 60 * 1000 + 1);
			const expired = await botPost("/bot/link", { code: second, discordUserId: discordId(), discordName: "name" });
			expect(expired.status).toBe(404);
			expect(expired.body).toEqual({ error: "Unknown or expired code", status: 404 });
			expect((await stored(user.id)).discordUserId).toBeNull();
		});

		it("refuses a Discord account that another player holds, and keeps the code", async () => {
			const holder = await createUser();
			const id = discordId();
			await prisma.user.update({ where: { id: holder.id }, data: { discordUserId: id } });
			const { agent: a, user } = await signedIn();
			const code = await codeFor(a);
			const res = await botPost("/bot/link", { code, discordUserId: id, discordName: "name" });
			expect(res.status).toBe(409);
			expect(res.body).toEqual({ error: "This Discord account is already linked to another player", status: 409 });
			expect((await stored(user.id)).discordUserId).toBeNull();
			expect((await stored(holder.id)).discordUserId).toBe(id);

			// After the other account lets go, the same code still works.
			expect((await botPost("/bot/unlink", { discordUserId: id })).body).toEqual({ success: true, userId: holder.id });
			expect((await botPost("/bot/link", { code, discordUserId: id, discordName: "name" })).status).toBe(200);
			expect((await stored(user.id)).discordUserId).toBe(id);
		});

		it("refuses when the account got another Discord account after the code was made", async () => {
			const { agent: a, user } = await signedIn();
			const code = await codeFor(a);
			const other = discordId();
			await prisma.user.update({ where: { id: user.id }, data: { discordUserId: other } });
			const res = await botPost("/bot/link", { code, discordUserId: discordId(), discordName: "name" });
			expect(res.status).toBe(409);
			expect(res.body).toEqual({ error: "This player is already linked to another Discord account", status: 409 });
			expect((await stored(user.id)).discordUserId).toBe(other);
		});

		it("answers 400 for a bad body", async () => {
			const good = { code: "ABCD-EFGH", discordUserId: discordId(), discordName: "name" };
			const bad = [
				{},
				{ ...good, code: 12_345_678 },
				{ ...good, code: "A".repeat(65) },
				{ ...good, discordUserId: "12345" },
				{ ...good, discordUserId: "1".repeat(23) },
				{ ...good, discordUserId: 123_456_789_012_345_680 },
				{ ...good, discordUserId: "12345678901234567a" },
				{ ...good, discordName: "   " },
				{ ...good, discordName: 5 }
			];
			for (const body of bad) {
				const res = await botPost("/bot/link", body);
				expect(res.status).toBe(400);
				expect(res.body).toEqual({ error: "Bad Request", status: 400 });
			}
		});
	});

	describe("POST /bot/unlink", () => {
		it("unlinks the account that holds the Discord id", async () => {
			const user = await createUser();
			const id = discordId();
			await prisma.user.update({ where: { id: user.id }, data: { discordUserId: id, chargesCooldownMs: 5000 } });
			const res = await botPost("/bot/unlink", { discordUserId: id });
			expect(res.status).toBe(200);
			expect(res.body).toEqual({ success: true, userId: user.id });
			expect(await stored(user.id)).toMatchObject({ discordUserId: null, chargesCooldownMs: COOLDOWN_MS });
		});

		it("answers 404 when no account has it and 400 for a bad id", async () => {
			const res = await botPost("/bot/unlink", { discordUserId: discordId() });
			expect(res.status).toBe(404);
			expect(res.body).toEqual({ error: "No player is linked to this Discord account", status: 404 });
			expect((await botPost("/bot/unlink", { discordUserId: "abc" })).status).toBe(400);
			expect((await botPost("/bot/unlink", {})).status).toBe(400);
		});
	});

	describe("POST /bot/lift-suspension", () => {
		const userService = new UserService(prisma);
		let mod: Awaited<ReturnType<typeof linkedStaff>>;
		let admin: Awaited<ReturnType<typeof linkedStaff>>;

		beforeAll(async () => {
			mod = await linkedStaff(UserRole.Moderator, "bot_mod");
			admin = await linkedStaff(UserRole.Admin, "bot_admin");
		});

		async function bannedPlayer() {
			const player = await createUser({ banned: true });
			await prisma.user.update({ where: { id: player.id }, data: { suspensionReason: "griefing", suspendedAt: new Date() } });
			return player;
		}

		async function timedOutPlayer(role: UserRole = UserRole.User) {
			const player = await createUser({ role });
			await prisma.user.update({ where: { id: player.id }, data: { timeoutUntil: new Date(Date.now() + DAY_MS), suspendedAt: new Date() } });
			return player;
		}

		const lift = (userId: unknown, staffDiscordId: unknown, note?: unknown) => botPost("/bot/lift-suspension", { userId, staffDiscordId, ...(note === undefined ? {} : { note }) });
		const forbidden = (error: string) => ({ error, status: 403 });

		it("lifts a ban: one unban log row with the Discord mark, the pixels come back, the player is told", async () => {
			const player = await createUser();
			await paintPixels({ userId: player.id, tileX: 310, tileY: 310, pixels: [{ x: 1, y: 1 }, { x: 2, y: 1 }, { x: 3, y: 1 }] });
			await userService.ban(player.id, true, BanReason.Griefing, false, mod.user.id);
			await waitFor(async () => (await prisma.pixel.count({ where: { paintedBy: player.id } })) === 0, { label: "ban wipe" });

			const res = await lift(player.id, mod.discordId, "  Checked on Discord.  ");
			expect(res.status).toBe(200);
			expect(res.body).toEqual({ success: true, lifted: "ban", appealId: null, staff: { id: mod.user.id, name: "bot_mod" } });
			expect(await stored(player.id)).toMatchObject({ banned: false, suspensionReason: null });
			await waitFor(async () => (await prisma.pixel.count({ where: { paintedBy: player.id } })) === 3, { label: "unban restore" });

			const logs = await prisma.moderationLog.findMany({ where: { action: "unban", targetUserId: player.id } });
			expect(logs).toHaveLength(1);
			expect(logs[0]!.actorId).toBe(mod.user.id);
			expect(JSON.parse(logs[0]!.details)).toEqual({ reason: null, viaIpCascade: false, via: "discord", note: "Checked on Discord." });
			const notification = await waitFor(() => prisma.notification.findFirst({ where: { userId: player.id, title: "Suspension lifted" } }));
			expect(notification).toMatchObject({ icon: "info", sendingUserId: mod.user.id, message: "Your ban has been lifted. Welcome back! Moderator note: Checked on Discord." });
		});

		it("accepts the user id as a string and cuts the note to 1000 characters", async () => {
			const player = await bannedPlayer();
			const res = await lift(String(player.id), mod.discordId, "n".repeat(1200));
			expect(res.status).toBe(200);
			const log = await waitForLog("unban", { targetUserId: player.id });
			expect(JSON.parse(log.details).note).toBe("n".repeat(1000));
		});

		it("lifts a timeout with a remove-timeout log row", async () => {
			const player = await timedOutPlayer();
			const res = await lift(player.id, mod.discordId);
			expect(res.status).toBe(200);
			expect(res.body).toEqual({ success: true, lifted: "timeout", appealId: null, staff: { id: mod.user.id, name: "bot_mod" } });
			expect((await stored(player.id)).timeoutUntil.getTime()).toBeLessThanOrEqual(Date.now());
			const log = await waitForLog("remove-timeout", { targetUserId: player.id });
			expect(log.actorId).toBe(mod.user.id);
			expect(JSON.parse(log.details)).toEqual({ via: "discord" });
			const notification = await waitFor(() => prisma.notification.findFirst({ where: { userId: player.id, title: "Suspension lifted" } }));
			expect(notification!.message).toBe("Your timeout has been lifted. Welcome back!");
			expect(await prisma.moderationLog.count({ where: { targetUserId: player.id } })).toBe(1);
		});

		it("lifts only the ban of a player who is banned and timed out", async () => {
			const player = await bannedPlayer();
			await prisma.user.update({ where: { id: player.id }, data: { timeoutUntil: new Date(Date.now() + DAY_MS) } });
			const res = await lift(player.id, mod.discordId);
			expect(res.body.lifted).toBe("ban");
			const after = await stored(player.id);
			expect(after.banned).toBe(false);
			expect(after.timeoutUntil.getTime()).toBeGreaterThan(Date.now());
		});

		it("decides a pending appeal as approved, like the site does", async () => {
			const player = await bannedPlayer();
			const appeal = await prisma.appeal.create({
				data: { userId: player.id, suspension: "ban", suspensionReason: "griefing", message: "Please let me back in, it will not happen again." }
			});
			const res = await lift(player.id, mod.discordId, "Second chance.");
			expect(res.status).toBe(200);
			expect(res.body).toEqual({ success: true, lifted: "ban", appealId: appeal.id, staff: { id: mod.user.id, name: "bot_mod" } });
			const row = await prisma.appeal.findUniqueOrThrow({ where: { id: appeal.id } });
			expect(row).toMatchObject({ status: "approved", reviewedById: mod.user.id, reviewNote: "Second chance." });
			expect(row.reviewedAt).toBeInstanceOf(Date);
			expect((await stored(player.id)).banned).toBe(false);
			const notification = await waitFor(() => prisma.notification.findFirst({ where: { userId: player.id, title: "Appeal approved" } }));
			expect(notification).toMatchObject({
				icon: "info",
				sendingUserId: mod.user.id,
				message: "Your appeal has been approved and your suspension lifted. Welcome back! Moderator note: Second chance."
			});
			const log = await waitForLog("appeal-approve", { targetUserId: player.id });
			expect(log.actorId).toBe(mod.user.id);
			expect(JSON.parse(log.details)).toEqual({ appealId: appeal.id, suspension: "ban", reviewNote: "Second chance.", via: "discord" });
			await waitForLog("unban", { targetUserId: player.id });
			// One notice, not two.
			expect(await prisma.notification.count({ where: { userId: player.id, title: "Suspension lifted" } })).toBe(0);
		});

		it("approves a pending timeout appeal", async () => {
			const player = await timedOutPlayer();
			const appeal = await prisma.appeal.create({
				data: { userId: player.id, suspension: "timeout", message: "Please let me back in, it will not happen again." }
			});
			const res = await lift(player.id, admin.discordId);
			expect(res.body).toEqual({ success: true, lifted: "timeout", appealId: appeal.id, staff: { id: admin.user.id, name: "bot_admin" } });
			expect((await prisma.appeal.findUniqueOrThrow({ where: { id: appeal.id } })).status).toBe("approved");
			expect((await stored(player.id)).timeoutUntil.getTime()).toBeLessThanOrEqual(Date.now());
		});

		it("leaves an appeal about an earlier suspension alone and lifts directly", async () => {
			const player = await bannedPlayer();
			const appeal = await prisma.appeal.create({
				data: { userId: player.id, suspension: "ban", message: "Please let me back in, it will not happen again.", createdAt: new Date(Date.now() - DAY_MS) }
			});
			const res = await lift(player.id, mod.discordId);
			expect(res.body).toMatchObject({ success: true, lifted: "ban", appealId: null });
			expect((await prisma.appeal.findUniqueOrThrow({ where: { id: appeal.id } })).status).toBe("pending");
		});

		it("answers 409 for a player who is not suspended", async () => {
			const player = await createUser();
			const res = await lift(player.id, mod.discordId);
			expect(res.status).toBe(409);
			expect(res.body).toEqual({ error: "This player is not suspended", status: 409 });
		});

		it("answers 403 for a Discord account that no site account has", async () => {
			const player = await bannedPlayer();
			const res = await lift(player.id, discordId());
			expect(res.status).toBe(403);
			expect(res.body).toEqual(forbidden("Link your staff account to Discord first"));
			expect((await stored(player.id)).banned).toBe(true);
		});

		it("answers 403 for a linked account that is not staff, or is suspended or disabled staff", async () => {
			const player = await bannedPlayer();
			const plain = await linkedStaff(UserRole.User, "bot_plain_user");
			expect((await lift(player.id, plain.discordId)).body).toEqual(forbidden("Forbidden"));

			const bannedMod = await linkedStaff(UserRole.Moderator, "bot_banned_mod");
			await prisma.user.update({ where: { id: bannedMod.user.id }, data: { banned: true } });
			expect((await lift(player.id, bannedMod.discordId)).body).toEqual(forbidden("Forbidden"));
			// Their own suspension is out of reach as well.
			expect((await lift(bannedMod.user.id, bannedMod.discordId)).body).toEqual(forbidden("Forbidden"));

			const timedOutMod = await linkedStaff(UserRole.Moderator, "bot_timed_mod");
			await prisma.user.update({ where: { id: timedOutMod.user.id }, data: { timeoutUntil: new Date(Date.now() + DAY_MS) } });
			expect((await lift(player.id, timedOutMod.discordId)).body).toEqual(forbidden("Forbidden"));

			const disabled = await linkedStaff(UserRole.Disabled, "bot_disabled");
			expect((await lift(player.id, disabled.discordId)).body).toEqual(forbidden("Forbidden"));
			expect((await stored(player.id)).banned).toBe(true);
		});

		it("nobody lifts their own suspension", async () => {
			const res = await lift(mod.user.id, mod.discordId);
			expect(res.status).toBe(403);
			expect(res.body).toEqual(forbidden("You cannot lift your own suspension"));
		});

		it("a ban an admin issued needs an admin", async () => {
			const player = await createUser();
			await userService.ban(player.id, true, BanReason.Griefing, false, admin.user.id);
			const refused = await lift(player.id, mod.discordId);
			expect(refused.status).toBe(403);
			expect(refused.body).toEqual(forbidden("Only admins can resolve the appeal of a ban an admin issued"));
			expect((await stored(player.id)).banned).toBe(true);

			const res = await lift(player.id, admin.discordId);
			expect(res.status).toBe(200);
			expect(res.body.staff).toEqual({ id: admin.user.id, name: "bot_admin" });
			expect((await stored(player.id)).banned).toBe(false);
		});

		it("a staff member's suspension needs an admin", async () => {
			const target = await timedOutPlayer(UserRole.Moderator);
			const refused = await lift(target.id, mod.discordId);
			expect(refused.status).toBe(403);
			expect(refused.body).toEqual(forbidden("Only admins can resolve the appeal of a staff member"));
			expect((await lift(target.id, admin.discordId)).status).toBe(200);
		});

		it("only the owner acts on the owner", async () => {
			const owner = await linkedStaff(UserRole.Owner, "bot_owner");
			// Owners cannot be suspended by the site; the row is set by hand.
			await prisma.user.update({ where: { id: owner.user.id }, data: { timeoutUntil: new Date(Date.now() + DAY_MS) } });
			for (const staff of [mod, admin]) {
				const res = await lift(owner.user.id, staff.discordId);
				expect(res.status).toBe(403);
				expect(res.body).toEqual(forbidden("The owner cannot be changed by other staff"));
			}
			expect((await stored(owner.user.id)).timeoutUntil.getTime()).toBeGreaterThan(Date.now());
			await prisma.user.update({ where: { id: owner.user.id }, data: { timeoutUntil: new Date() } });

			// The owner may lift an admin-issued ban and a staff member's timeout.
			const target = await timedOutPlayer(UserRole.Admin);
			expect((await lift(target.id, owner.discordId)).status).toBe(200);
		});

		it("answers 404 for an unknown player and 400 for a bad body", async () => {
			const unknown = await lift(987_654_321, mod.discordId);
			expect(unknown.status).toBe(404);
			expect(unknown.body).toEqual({ error: "User not found", status: 404 });
			for (const [userId, staffDiscordId] of [[0, mod.discordId], ["abc", mod.discordId], [undefined, mod.discordId], [5, "123"], [5, undefined], [{ id: 5 }, mod.discordId]]) {
				const res = await lift(userId, staffDiscordId);
				expect(res.status).toBe(400);
				expect(res.body).toEqual({ error: "Bad Request", status: 400 });
			}
		});
	});

	describe("GET /bot/events", () => {
		let adminAgent: TestAgent;

		interface BotEvent {
			id: number;
			title: string;
			type: string;
			endedAt: string | null;
			// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the shape depends on the event type
			play: any;
			// eslint-disable-next-line @typescript-eslint/no-explicit-any -- checked field by field
			result: any;
		}

		async function events(days?: number | string): Promise<BotEvent[]> {
			const res = await botGet(days === undefined ? "/bot/events" : `/bot/events?days=${days}`);
			expect(res.status).toBe(200);
			expect(Math.abs(Date.parse(res.body.now) - Date.now())).toBeLessThan(60_000);
			return res.body.events as BotEvent[];
		}

		function classic(input: { title: string; startsAt?: Date; endsAt?: Date; endedAt?: Date | null; payouts?: unknown }) {
			return prisma.gameEvent.create({
				data: {
					title: input.title,
					message: "Paint together",
					tiles: JSON.stringify([{ x: 10, y: 10 }]),
					locationLat: 1.5,
					locationLng: 2.5,
					rewardDroplets: 1000,
					startsAt: input.startsAt ?? new Date(Date.now() - HOUR),
					endsAt: input.endsAt ?? new Date(Date.now() + HOUR),
					endedAt: input.endedAt ?? null,
					payouts: input.payouts === undefined ? null : JSON.stringify(input.payouts),
					createdBy: 1
				}
			});
		}

		beforeAll(async () => {
			adminAgent = (await staffAgent(UserRole.Admin, { name: "bot_evt_admin" })).agent;
		});

		beforeEach(async () => {
			await prisma.gameEventAward.deleteMany();
			await prisma.gameEventMember.deleteMany();
			await prisma.gameEvent.deleteMany();
			invalidateEventCache();
			resetEventScans();
		});

		it("lists running events and those that ended in the window, newest start first", async () => {
			const running = await classic({ title: "Running", startsAt: new Date(Date.now() - 2 * HOUR) });
			const ended = await classic({
				title: "Ended", startsAt: new Date(Date.now() - 3 * DAY_MS), endsAt: new Date(Date.now() - 2 * DAY_MS), endedAt: new Date(Date.now() - 2 * DAY_MS),
				payouts: { totalPixels: 0, participants: [] }
			});
			// Ended early: the planned end is still ahead.
			const early = await classic({ title: "Ended early", startsAt: new Date(Date.now() - HOUR), endedAt: new Date(Date.now() - 60_000), payouts: { totalPixels: 0, participants: [], noRewards: true } });
			const old = await classic({
				title: "Old", startsAt: new Date(Date.now() - 12 * DAY_MS), endsAt: new Date(Date.now() - 10 * DAY_MS), endedAt: new Date(Date.now() - 10 * DAY_MS),
				payouts: { totalPixels: 0, participants: [] }
			});
			// A long event that was ended early, long ago.
			await classic({ title: "Long gone", startsAt: new Date(Date.now() - 80 * DAY_MS), endsAt: new Date(Date.now() + 80 * DAY_MS), endedAt: new Date(Date.now() - 60 * DAY_MS) });
			await classic({ title: "Not started", startsAt: new Date(Date.now() + HOUR), endsAt: new Date(Date.now() + 2 * HOUR) });

			const week = await events();
			expect(week.map(e => e.title)).toEqual(["Ended early", "Running", "Ended"]);
			expect(week.map(e => e.id)).toEqual([early.id, running.id, ended.id]);
			expect(week[1]).toEqual({
				id: running.id,
				title: "Running",
				message: "Paint together",
				type: "classic",
				rewardDroplets: 1000,
				lowerCooldown: false,
				cooldownMs: 2000,
				startsAt: running.startsAt.toISOString(),
				endsAt: running.endsAt.toISOString(),
				endedAt: null,
				tiles: [{ x: 10, y: 10 }],
				activeTiles: [],
				paintColors: null,
				locationLat: 1.5,
				locationLng: 2.5,
				templateCode: null,
				play: null,
				timelapse: false,
				result: null
			});
			expect(week[0]!.result).toEqual({ totalPixels: 0, noRewards: true, participantCount: 0, participants: [], clash: null, winnerUserIds: [] });
			expect(week[2]!.result.noRewards).toBe(false);
			expect(week[2]!.endedAt).toBe(ended.endedAt!.toISOString());

			expect((await events(1)).map(e => e.title)).toEqual(["Ended early", "Running"]);
			expect((await events(30)).map(e => e.id)).toEqual([early.id, running.id, ended.id, old.id]);
			// Out of range or unreadable: clamped, or the default.
			expect((await events(0)).map(e => e.title)).toEqual(["Ended early", "Running"]);
			expect((await events(999)).map(e => e.id)).toEqual([early.id, running.id, ended.id, old.id]);
			expect((await events("abc")).map(e => e.title)).toEqual(["Ended early", "Running", "Ended"]);
		});

		it("answers at most 50 events", async () => {
			const base = Date.now() - HOUR;
			await prisma.gameEvent.createMany({
				data: Array.from({ length: 53 }, (_, i) => ({ title: `bulk ${i}`, tiles: "[]", locationLat: 0, locationLng: 0, startsAt: new Date(base + i * 1000), endsAt: new Date(Date.now() + HOUR), createdBy: 1 }))
			});
			const list = await events();
			expect(list).toHaveLength(50);
			expect(list[0]!.title).toBe("bulk 52");
		});

		it("gives the first 100 participants in payout order, each with the linked Discord id", async () => {
			const linked = await createUser({ name: "bot_evt_linked" });
			const unlinked = await createUser({ name: "bot_evt_unlinked" });
			const id = discordId();
			await prisma.user.update({ where: { id: linked.id }, data: { discordUserId: id } });
			const filler = Array.from({ length: 118 }, (_, i) => ({ userId: 900_000 + i, name: `gone${i}`, pixels: 1, percent: 0.1, droplets: 1 }));
			const participants = [
				{ userId: unlinked.id, name: "bot_evt_unlinked", pixels: 600, percent: 60, droplets: 600 },
				{ userId: linked.id, name: "bot_evt_linked", pixels: 400, percent: 40, droplets: 400 },
				...filler
			];
			const event = await classic({ title: "Paid", endedAt: new Date(), payouts: { totalPixels: 1118, participants } });
			const [got] = await events();
			expect(got!.id).toBe(event.id);
			expect(got!.result.totalPixels).toBe(1118);
			expect(got!.result.participantCount).toBe(120);
			expect(got!.result.participants).toHaveLength(100);
			expect(got!.result.participants.slice(0, 3)).toEqual([
				{ userId: unlinked.id, name: "bot_evt_unlinked", pixels: 600, percent: 60, droplets: 600, discordUserId: null },
				{ userId: linked.id, name: "bot_evt_linked", pixels: 400, percent: 40, droplets: 400, discordUserId: id },
				{ userId: 900_000, name: "gone0", pixels: 1, percent: 0.1, droplets: 1, discordUserId: null }
			]);
			expect(got!.result.clash).toBeNull();
			expect(got!.result.winnerUserIds).toEqual([]);
		});

		it("names the winning teams and players of a colour clash", async () => {
			const tile = { x: 322, y: 300 };
			const created = await adminAgent.post("/admin/game-events")
				.send({ type: "clash", title: "Clash", tiles: [tile], endsAt: new Date(Date.now() + HOUR).toISOString(), rewardDroplets: 0, lowerCooldown: false, config: { teams: [{ colorId: 7 }, { colorId: 12 }], prize: 500, participation: 50, minPixels: 2 } });
			expect(created.body.success).toBe(true);
			const eventId = created.body.id as number;
			const w1 = await createUser({ name: "bot_cl_w1" });
			const w2 = await createUser({ name: "bot_cl_w2" });
			const l1 = await createUser({ name: "bot_cl_l1" });
			const w1Discord = discordId();
			await prisma.user.update({ where: { id: w1.id }, data: { discordUserId: w1Discord } });
			await prisma.gameEventMember.createMany({ data: [
				{ eventId, userId: w1.id, team: 0 }, { eventId, userId: w2.id, team: 0 }, { eventId, userId: l1.id, team: 1 }
			] });
			const px = (userId: number, colorId: number, xs: number[], y: number) => paintPixels({ userId, tileX: tile.x, tileY: tile.y, pixels: xs.map(x => ({ x, y, colorId })) });
			await px(w1.id, 7, [0, 1, 2], 0);
			await px(w2.id, 7, [3], 0); // below the minimum: no prize
			await px(l1.id, 12, [0, 1], 1);

			const [running] = await events();
			expect(running).toMatchObject({ id: eventId, type: "clash", endedAt: null, result: null });
			expect(running!.play.teams.map((t: { colorId: number }) => t.colorId)).toEqual([7, 12]);

			expect((await adminAgent.post(`/admin/game-events/${eventId}/end`)).body).toEqual({ success: true });
			const [ended] = await events();
			expect(ended!.endedAt).toEqual(expect.any(String));
			expect(ended!.result.clash).toEqual({ scores: [4, 2], winners: [0], teams: [{ name: "Team 1", colorId: 7, colors: [7] }, { name: "Team 2", colorId: 12, colors: [12] }] });
			expect(ended!.result.winnerUserIds).toEqual([w1.id]);
			expect(ended!.result.noRewards).toBe(false);
			expect(ended!.result.participantCount).toBe(3);
			expect(ended!.result.participants[0]).toEqual({ userId: w1.id, name: "bot_cl_w1", pixels: 3, percent: 50, droplets: 500, discordUserId: w1Discord });
			expect(ended!.result.participants.map((p: { name: string; droplets: number }) => [p.name, p.droplets])).toEqual([["bot_cl_w1", 500], ["bot_cl_l1", 50], ["bot_cl_w2", 0]]);
		});

		it("names every tied team, and nobody when no team scored", async () => {
			const ended = { startsAt: new Date(Date.now() - HOUR), endsAt: new Date(Date.now() - 60_000), endedAt: new Date(), tiles: "[]", locationLat: 0, locationLng: 0, createdBy: 1, type: "clash", payouts: JSON.stringify({ totalPixels: 0, participants: [] }) };
			const config = JSON.stringify({ teams: [{ colorId: 7 }, { colorId: 12 }, { colorId: 19 }], prize: 10, participation: 0, minPixels: 0 });
			const tie = await prisma.gameEvent.create({ data: { ...ended, title: "Tie", config, state: JSON.stringify({ scores: [5, 5, 1], sizes: [1, 1, 1] }) } });
			const none = await prisma.gameEvent.create({ data: { ...ended, title: "Nobody", config, state: JSON.stringify({ scores: [0, 0, 0], sizes: [0, 0, 0] }) } });
			const list = await events();
			expect(list.find(e => e.id === tie.id)!.result.clash).toEqual({ scores: [5, 5, 1], winners: [0, 1], teams: [{ name: "Team 1", colorId: 7, colors: [7] }, { name: "Team 2", colorId: 12, colors: [12] }, { name: "Team 3", colorId: 19, colors: [19] }] });
			expect(list.find(e => e.id === none.id)!.result.clash).toEqual({ scores: [0, 0, 0], winners: [], teams: [{ name: "Team 1", colorId: 7, colors: [7] }, { name: "Team 2", colorId: 12, colors: [12] }, { name: "Team 3", colorId: 19, colors: [19] }] });
		});

		it("never tells where a treasure is", async () => {
			const created = await adminAgent.post("/admin/game-events")
				.send({
					type: "treasure", title: "Hunt", endsAt: new Date(Date.now() + HOUR).toISOString(), rewardDroplets: 0, lowerCooldown: false,
					config: { spots: [{ tileX: 1777, tileY: 1888, x: 613, y: 787, radius: 2, clue: "Under the old bridge", winners: 1, droplets: 300 }] }
				});
			expect(created.body.success).toBe(true);
			const check = (event: BotEvent | undefined) => {
				expect(event!.id).toBe(created.body.id);
				expect(event!.play.spots).toEqual([{ clue: "Under the old bridge", winners: 1, droplets: 300, found: false, winnerNames: [], location: null }]);
				const text = JSON.stringify(event);
				for (const secret of ["1777", "1888", "\"x\":613", "\"y\":787", "tileX", "\"config\"", "\"state\"", "radius"]) {
					expect(text).not.toContain(secret);
				}
			};
			const [running] = await events();
			check(running);
			expect(running).toMatchObject({ type: "treasure", tiles: [], result: null });

			// Ended with the spot unfound: still secret.
			expect((await adminAgent.post(`/admin/game-events/${created.body.id}/end`)).body).toEqual({ success: true });
			const [ended] = await events();
			check(ended);
			expect(ended!.result).toMatchObject({ participantCount: 0, clash: null, winnerUserIds: [] });
		});
	});
});
