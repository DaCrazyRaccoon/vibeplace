import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { agent } from "../helpers/app.js";
import { chatReportNotes } from "../../src/services/alliance-social.js";
import { FEED_SETTLE_MS } from "../../src/services/bot-alerts.js";
import { resetDigestCache } from "../../src/services/digest.js";
import { resetMaintenanceCache } from "../../src/services/maintenance.js";
import { detectRaids } from "../../src/services/raid.js";
import { BOT_STAFF_LIMITS, TIMEOUT_MINUTES } from "../../src/routes/bot-staff.js";
import { clearSystemNotifications, createTicket, createUser, DAY_MS, findLog, paintPixels, prisma, setupDb, staffAgent, UserRole, waitForLog } from "./helpers.js";
import { maySeeWrapped } from "../../src/services/wrapped.js";

/**
 * Staff features of the outside Discord bot (routes/bot-staff.ts) and the
 * maintenance banner (routes/maintenance.ts). The security model is tested
 * for every route: the key, the linked staff account behind
 * `actorDiscordId`, its role, the staff protections and the input bounds.
 */

const KEY = "test-bot-key-0123456789-abcdefghijklmnop";
const NOT_FOUND = { error: "Not Found", status: 404 };
const UNAUTHORIZED = { error: "Unauthorized", status: 401 };
const FORBIDDEN = { error: "Forbidden", status: 403 };
const NOT_LINKED = { error: "Link your staff account to Discord first", status: 403 };
const ADMINS_ONLY = { error: "Only admins can do this", status: 403 };
const UNKNOWN_UUID = "00000000-0000-4000-8000-000000000000";
/** Old enough for the feeds, which leave rows of the last seconds for the next poll. */
const settledAt = (secondsAgo = 60) => new Date(Date.now() - secondsAgo * 1000);

let nextDiscordId = 200_000_000_000_000_000n;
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

/** An account of `role` that is linked to a Discord account. */
async function linked(role: UserRole, input: Parameters<typeof createUser>[0] = {}) {
	const user = await createUser({ ...input, role });
	const id = discordId();
	await prisma.user.update({ where: { id: user.id }, data: { discordUserId: id } });
	return { user, discordId: id };
}

type Linked = Awaited<ReturnType<typeof linked>>;

const TILE = { tileX: 710, tileY: 310 };
const X0 = TILE.tileX * 1000;
const Y0 = TILE.tileY * 1000;
const T = (minute: number) => new Date(Date.UTC(2026, 10, 1, 12, minute));
const WINDOW = { from: T(10).toISOString(), to: T(20).toISOString() };
const AREA = { x0: X0 + 10, y0: Y0 + 10, x1: X0 + 19, y1: Y0 + 19 };

/** Every route that changes something, with a body that is valid apart from the actor. */
function writeRoutes(target: { userId: number; ticketId: string }): { path: string; body: Record<string, unknown>; admin: boolean }[] {
	return [
		{ path: `/bot/reports/${target.ticketId}/claim`, body: {}, admin: false },
		{ path: `/bot/reports/${target.ticketId}/dismiss`, body: {}, admin: false },
		{ path: `/bot/users/${target.userId}/timeout`, body: { reason: "griefing" }, admin: false },
		{ path: "/bot/rollback/preview", body: { area: AREA, ...WINDOW }, admin: true },
		{ path: "/bot/rollback", body: { area: AREA, ...WINDOW }, admin: true },
		{ path: `/bot/rollback/${UNKNOWN_UUID}/undo`, body: {}, admin: true },
		{ path: "/bot/announcements", body: { title: "News", message: "Hello" }, admin: true },
		{ path: "/bot/maintenance", body: { on: true }, admin: true }
	];
}

const READ_ROUTES = ["/bot/recap/1", "/bot/users/1/cooldown", "/bot/reports", `/bot/reports/${UNKNOWN_UUID}`, "/bot/alerts", "/bot/digest"];

describe("Discord bot staff routes", () => {
	let owner: Linked;
	let admin: Linked;
	let mod: Linked;
	let player: Awaited<ReturnType<typeof createUser>>;
	let reporter: Awaited<ReturnType<typeof createUser>>;

	beforeAll(async () => {
		await setupDb();
	});

	beforeEach(async () => {
		process.env["BOT_API_KEY"] = KEY;
		process.env["ANTIBOT_ENABLED"] = "";
		await setupDb();
		resetMaintenanceCache();
		resetDigestCache();
		owner = await linked(UserRole.Owner);
		admin = await linked(UserRole.Admin);
		mod = await linked(UserRole.Moderator);
		player = await createUser();
		reporter = await createUser();
	});

	afterAll(() => {
		process.env["BOT_API_KEY"] = "";
		process.env["ANTIBOT_ENABLED"] = "";
	});

	/* ---------------------------------------------------------------- */

	describe("the key", () => {
		it("answers 404 on every route without a configured key", async () => {
			process.env["BOT_API_KEY"] = "";
			const ticket = await createTicket({ userId: reporter.id, reportedUserId: player.id });
			for (const path of READ_ROUTES) {
				const res = await botGet(path);
				expect(res.status, path).toBe(404);
				expect(res.body, path).toEqual(NOT_FOUND);
			}
			for (const route of writeRoutes({ userId: player.id, ticketId: ticket.id })) {
				const res = await botPost(route.path, { ...route.body, actorDiscordId: owner.discordId });
				expect(res.status, route.path).toBe(404);
				expect(res.body, route.path).toEqual(NOT_FOUND);
			}
			expect((await prisma.ticket.findUniqueOrThrow({ where: { id: ticket.id } })).resolution).toBeNull();
		});

		it("answers 401 without the key or with a wrong one, and changes nothing", async () => {
			const ticket = await createTicket({ userId: reporter.id, reportedUserId: player.id });
			for (const key of [null, "wrong-key-0123456789-abcdefghijklmnopq"]) {
				for (const path of READ_ROUTES) {
					const res = await botGet(path, key);
					expect(res.status, path).toBe(401);
					expect(res.body, path).toEqual(UNAUTHORIZED);
				}
				for (const route of writeRoutes({ userId: player.id, ticketId: ticket.id })) {
					const res = await botPost(route.path, { ...route.body, actorDiscordId: owner.discordId }, key);
					expect(res.status, route.path).toBe(401);
					expect(res.body, route.path).toEqual(UNAUTHORIZED);
				}
			}
			expect((await prisma.ticket.findUniqueOrThrow({ where: { id: ticket.id } })).resolution).toBeNull();
			expect(await prisma.moderationLog.count()).toBe(0);
			expect(await prisma.systemNotification.count()).toBe(0);
		});

		it("answers 404 to a request that came through Cloudflare, whatever key it has", async () => {
			const res = await (await agent()).post("/bot/maintenance")
				.set("Authorization", `Bearer ${KEY}`)
				.set("cf-ray", "abc")
				.send({ actorDiscordId: owner.discordId, on: true });
			expect(res.status).toBe(404);
			expect((await (await agent()).get("/maintenance")).body.on).toBe(false);
		});
	});

	/* ---------------------------------------------------------------- */

	describe("the actor", () => {
		it("refuses every write route without a valid actorDiscordId (400)", async () => {
			const ticket = await createTicket({ userId: reporter.id, reportedUserId: player.id });
			for (const route of writeRoutes({ userId: player.id, ticketId: ticket.id })) {
				for (const actorDiscordId of [undefined, "", "123", 123_456_789_012_345_678, "12345678901234567x", { $gt: "" }]) {
					const res = await botPost(route.path, { ...route.body, actorDiscordId });
					expect(res.status, `${route.path} ${JSON.stringify(actorDiscordId)}`).toBe(400);
				}
			}
		});

		it("refuses a Discord account no site account is linked to (403)", async () => {
			const ticket = await createTicket({ userId: reporter.id, reportedUserId: player.id });
			for (const route of writeRoutes({ userId: player.id, ticketId: ticket.id })) {
				const res = await botPost(route.path, { ...route.body, actorDiscordId: discordId() });
				expect(res.status, route.path).toBe(403);
				expect(res.body, route.path).toEqual(NOT_LINKED);
			}
		});

		it("refuses a linked player, whatever role the bot claims (403)", async () => {
			const ticket = await createTicket({ userId: reporter.id, reportedUserId: player.id });
			const plain = await linked(UserRole.User);
			for (const route of writeRoutes({ userId: player.id, ticketId: ticket.id })) {
				const res = await botPost(route.path, { ...route.body, actorDiscordId: plain.discordId, role: "owner", actorRole: "admin", isAdmin: true });
				expect(res.status, route.path).toBe(403);
				expect(res.body, route.path).toEqual(FORBIDDEN);
			}
			expect((await prisma.ticket.findUniqueOrThrow({ where: { id: ticket.id } })).resolution).toBeNull();
			expect(await prisma.moderationLog.count()).toBe(0);
		});

		it("refuses staff who are banned or timed out, and deleted or disabled accounts (403)", async () => {
			const ticket = await createTicket({ userId: reporter.id, reportedUserId: player.id });
			const banned = await linked(UserRole.Moderator);
			await prisma.user.update({ where: { id: banned.user.id }, data: { banned: true } });
			const timedOut = await linked(UserRole.Moderator);
			await prisma.user.update({ where: { id: timedOut.user.id }, data: { timeoutUntil: new Date(Date.now() + DAY_MS) } });
			const deleted = await linked(UserRole.Deleted);
			for (const actor of [banned, timedOut, deleted]) {
				for (const route of writeRoutes({ userId: player.id, ticketId: ticket.id })) {
					const res = await botPost(route.path, { ...route.body, actorDiscordId: actor.discordId });
					expect(res.body, `${actor.user.role} ${route.path}`).toEqual(FORBIDDEN);
				}
			}
		});

		it("refuses a moderator on every admin route (403) and changes nothing", async () => {
			const ticket = await createTicket({ userId: reporter.id, reportedUserId: player.id });
			await paintPixels({ userId: player.id, ...TILE, paintedAt: T(12), pixels: [{ x: 11, y: 11 }] });
			for (const route of writeRoutes({ userId: player.id, ticketId: ticket.id }).filter(r => r.admin)) {
				const res = await botPost(route.path, { ...route.body, actorDiscordId: mod.discordId });
				expect(res.status, route.path).toBe(403);
				expect(res.body, route.path).toEqual(ADMINS_ONLY);
			}
			expect(await prisma.pixel.count()).toBe(1);
			expect(await prisma.systemNotification.count()).toBe(0);
			expect((await (await agent()).get("/maintenance")).body.on).toBe(false);
		});

		it("limits writes per staff account when rate limiting is on (429)", async () => {
			process.env["ENABLE_RATE_LIMIT"] = "true";
			try {
				const limit = BOT_STAFF_LIMITS.maintenance.max;
				for (let i = 0; i < limit; i++) {
					expect((await botPost("/bot/maintenance", { actorDiscordId: admin.discordId, on: false })).status).toBe(200);
				}
				const over = await botPost("/bot/maintenance", { actorDiscordId: admin.discordId, on: true });
				expect(over.status).toBe(429);
				expect(over.body).toEqual({ error: "Too Many Requests", status: 429 });
				// Another staff member has their own count.
				expect((await botPost("/bot/maintenance", { actorDiscordId: owner.discordId, on: false })).status).toBe(200);
			} finally {
				process.env["ENABLE_RATE_LIMIT"] = "false";
			}
		});
	});

	/* ---------------------------------------------------------------- */

	describe("GET /bot/users/:userId/cooldown", () => {
		it("answers the interval GET /me reports, 404 for an unknown or deleted player, 400 for a bad id", async () => {
			const { agent: session, user } = await staffAgent(UserRole.Admin);
			const me = await session.get("/me");
			const res = await botGet(`/bot/users/${user.id}/cooldown`);
			expect(res.status).toBe(200);
			expect(res.body).toEqual({ cooldownMs: me.body.charges.cooldownMs });
			expect((await botGet("/bot/users/999999/cooldown")).body).toEqual({ error: "User not found", status: 404 });
			const gone = await createUser({ role: UserRole.Deleted });
			expect((await botGet(`/bot/users/${gone.id}/cooldown`)).status).toBe(404);
			expect((await botGet("/bot/users/abc/cooldown")).status).toBe(400);
		});
	});

	describe("GET /bot/recap/:userId", () => {
		it("serves the owner's wrap-up, the JSON of GET /me/wrapped", async () => {
			const { agent: session, user } = await staffAgent(UserRole.Owner);
			const site = await session.get("/me/wrapped?year=2026");
			expect(site.status).toBe(200);
			const res = await botGet(`/bot/recap/${user.id}?year=2026`);
			expect(res.status).toBe(200);
			expect(res.body).toEqual(site.body);
			expect(res.body).toMatchObject({ year: 2026, name: user.name, pixels: 0, days: [], rank: null });
		});

		it("answers other players by the audience switch, 404 for an unknown or deleted one, 400 for a bad year or id", async () => {
			for (const user of [player, admin.user, mod.user]) {
				const res = await botGet(`/bot/recap/${user.id}`);
				if (maySeeWrapped(user.role)) {
					expect(res.status).toBe(200);
					continue;
				}
				expect(res.status).toBe(403);
				expect(res.body).toEqual({ error: "The recap is not open to this player yet", status: 403 });
			}
			expect((await botGet("/bot/recap/999999")).body).toEqual({ error: "User not found", status: 404 });
			const gone = await createUser({ role: UserRole.Deleted });
			expect((await botGet(`/bot/recap/${gone.id}`)).status).toBe(404);
			for (const path of [`/bot/recap/${owner.user.id}?year=1999`, `/bot/recap/${owner.user.id}?year=abcd`, `/bot/recap/${owner.user.id}?year=2999`, "/bot/recap/0", "/bot/recap/abc", "/bot/recap/1e3"]) {
				expect((await botGet(path)).status, path).toBe(400);
			}
		});
	});

	/* ---------------------------------------------------------------- */

	describe("reports", () => {
		const chatNotes = chatReportNotes({ messageId: 41, allianceId: 7, allianceName: "Pixel Pals", body: "you are all <@&1> losers", notes: "rude" });

		it("lists the open reports oldest first, with the chat message of a chat report and no picture, address or email", async () => {
			await prisma.user.update({ where: { id: player.id }, data: { nickname: "Griefy", registrationIP: "203.0.113.9", lastIP: "203.0.113.10", email: "enc:v1:secret" } });
			const second = await createTicket({ userId: reporter.id, reportedUserId: player.id, notes: chatNotes, reason: "hate-speech", latitude: 0, longitude: 0, createdAt: settledAt(100) });
			const first = await createTicket({ userId: reporter.id, reportedUserId: player.id, notes: "he covers my art", image: Buffer.from("not really a jpeg"), createdAt: settledAt(200) });
			await createTicket({ userId: reporter.id, reportedUserId: player.id, resolution: "ignore", createdAt: settledAt(150) });
			const tooNew = await createTicket({ userId: reporter.id, reportedUserId: player.id, createdAt: new Date(Date.now() - FEED_SETTLE_MS + 2000) });

			const res = await botGet("/bot/reports");
			expect(res.status).toBe(200);
			expect(res.body.reports.map((r: { id: string }) => r.id)).toEqual([first.id, second.id]);
			expect(res.body.next).toBe(second.id);
			expect(res.body.more).toBe(false);
			expect(res.body.reports[0]).toEqual({
				id: first.id,
				kind: "player",
				reason: "griefing",
				notes: "he covers my art",
				reported: { id: player.id, name: "Griefy" },
				reporter: { id: reporter.id, name: reporter.name },
				place: { latitude: 48.85, longitude: 2.35, zoom: 12, url: "http://localhost:3010/?lat=48.85000&lng=2.35000&zoom=12.00" },
				chat: null,
				hasImage: true,
				staffUrl: "http://localhost:3010/moderation",
				createdAt: first.createdAt.toISOString(),
				state: "open",
				claimedBy: null,
				resolvedBy: null,
				resolvedAt: null
			});
			expect(res.body.reports[1]).toMatchObject({
				kind: "alliance_chat",
				reason: "hate-speech",
				notes: "rude",
				place: null,
				chat: { messageId: 41, allianceId: 7, allianceName: "Pixel Pals", message: "you are all <@&1> losers" },
				hasImage: false
			});
			const text = JSON.stringify(res.body);
			for (const secret of ["203.0.113", "enc:v1", "passwordHash", "registrationIP", "lastIP", "not really a jpeg"]) {
				expect(text, secret).not.toContain(secret);
			}

			// The young report comes with a later poll, after the cursor.
			await prisma.ticket.update({ where: { id: tooNew.id }, data: { createdAt: settledAt(30) } });
			const later = await botGet(`/bot/reports?after=${second.id}`);
			expect(later.body.reports.map((r: { id: string }) => r.id)).toEqual([tooNew.id]);
			const again = await botGet(`/bot/reports?after=${tooNew.id}`);
			expect(again.body).toMatchObject({ reports: [], next: tooNew.id, more: false });
		});

		it("pages with limit and after, and starts from now on request", async () => {
			const ids: string[] = [];
			const shared = settledAt(500);
			for (let i = 0; i < 5; i++) {
				// Two share one time: the id breaks the tie.
				ids.push((await createTicket({ userId: reporter.id, reportedUserId: player.id, createdAt: i < 2 ? shared : settledAt(400 - i) })).id);
			}
			const order = [...ids.slice(0, 2).sort(), ...ids.slice(2)];
			const seen: string[] = [];
			let after: string | null = null;
			for (let round = 0; round < 4; round++) {
				const res = await botGet(`/bot/reports?limit=2${after ? `&after=${after}` : ""}`);
				expect(res.status).toBe(200);
				seen.push(...res.body.reports.map((r: { id: string }) => r.id));
				after = res.body.next;
				if (!res.body.more) break;
			}
			expect(seen).toEqual(order);

			const now = await botGet("/bot/reports?after=now");
			expect(now.body).toMatchObject({ reports: [], next: order.at(-1), more: false });
		});

		it("refuses a bad limit or cursor (400)", async () => {
			for (const query of ["limit=0", "limit=51", "limit=abc", "limit=-1", "limit=1.5", "after=1", "after=%27%20OR%201=1", `after=${UNKNOWN_UUID}`]) {
				expect((await botGet(`/bot/reports?${query}`)).status, query).toBe(400);
			}
			expect((await botGet("/bot/reports/not-a-uuid")).status).toBe(400);
			expect((await botGet(`/bot/reports/${UNKNOWN_UUID}`)).body).toEqual({ error: "Ticket not found", status: 404 });
		});

		it("claims a report for the first staff member and says so to the next", async () => {
			const ticket = await createTicket({ userId: reporter.id, reportedUserId: player.id, createdAt: settledAt() });
			const res = await botPost(`/bot/reports/${ticket.id}/claim`, { actorDiscordId: mod.discordId });
			expect(res.status).toBe(200);
			expect(res.body.report).toMatchObject({ id: ticket.id, state: "open", claimedBy: { id: mod.user.id, name: mod.user.name, discordUserId: mod.discordId } });
			const log = await findLog("ticket-claim", { actorId: mod.user.id, targetUserId: player.id });
			expect(JSON.parse(log!.details)).toEqual({ ticketId: ticket.id, via: "discord" });

			// Again by the same member: the same answer, no second row.
			expect((await botPost(`/bot/reports/${ticket.id}/claim`, { actorDiscordId: mod.discordId })).status).toBe(200);
			expect(await prisma.moderationLog.count({ where: { action: "ticket-claim" } })).toBe(1);

			const other = await botPost(`/bot/reports/${ticket.id}/claim`, { actorDiscordId: admin.discordId });
			expect(other.status).toBe(409);
			expect(other.body).toMatchObject({ error: "Already claimed", status: 409, claimedBy: { id: mod.user.id } });

			// The claim shows in the feed and on the card, and does not lock the report.
			expect((await botGet(`/bot/reports/${ticket.id}`)).body.claimedBy.id).toBe(mod.user.id);
			expect((await botGet("/bot/reports")).body.reports[0].claimedBy.id).toBe(mod.user.id);
			expect((await prisma.ticket.findUniqueOrThrow({ where: { id: ticket.id } })).resolution).toBeNull();

			expect((await botPost(`/bot/reports/${UNKNOWN_UUID}/claim`, { actorDiscordId: mod.discordId })).status).toBe(404);
			expect((await botPost("/bot/reports/x/claim", { actorDiscordId: mod.discordId })).status).toBe(400);
		});

		it("dismisses a report as the website's ignore does, once", async () => {
			const ticket = await createTicket({ userId: reporter.id, reportedUserId: player.id, createdAt: settledAt() });
			const res = await botPost(`/bot/reports/${ticket.id}/dismiss`, { actorDiscordId: mod.discordId });
			expect(res.status).toBe(200);
			expect(res.body.report).toMatchObject({ id: ticket.id, state: "dismissed", resolvedBy: { id: mod.user.id, name: mod.user.name } });
			const stored = await prisma.ticket.findUniqueOrThrow({ where: { id: ticket.id } });
			expect(stored).toMatchObject({ resolution: "ignore", moderatorUserId: mod.user.id });
			const log = await findLog("ticket-ignore", { actorId: mod.user.id, targetUserId: player.id });
			expect(JSON.parse(log!.details)).toMatchObject({ ticketId: ticket.id });
			// The player is untouched.
			const target = await prisma.user.findUniqueOrThrow({ where: { id: player.id } });
			expect(target.banned).toBe(false);
			expect(target.timeoutUntil.getTime()).toBeLessThanOrEqual(Date.now());

			const twice = await botPost(`/bot/reports/${ticket.id}/dismiss`, { actorDiscordId: admin.discordId });
			expect(twice.body).toEqual({ error: "Ticket already resolved", status: 409 });
			expect((await botPost(`/bot/reports/${ticket.id}/claim`, { actorDiscordId: admin.discordId })).status).toBe(409);
			expect((await botPost(`/bot/reports/${UNKNOWN_UUID}/dismiss`, { actorDiscordId: mod.discordId })).body).toEqual({ error: "Ticket not found", status: 404 });
			// Gone from the feed, still readable by id.
			expect((await botGet("/bot/reports")).body.reports).toEqual([]);
			expect((await botGet(`/bot/reports/${ticket.id}`)).body.state).toBe("dismissed");
		});
	});

	/* ---------------------------------------------------------------- */

	describe("POST /bot/users/:id/timeout", () => {
		const until = async (id: number) => (await prisma.user.findUniqueOrThrow({ where: { id } })).timeoutUntil.getTime();

		it("times a player out for three days as the moderator, and logs it under that account", async () => {
			const res = await botPost(`/bot/users/${player.id}/timeout`, { actorDiscordId: mod.discordId, minutes: TIMEOUT_MINUTES, reason: "hate-speech" });
			expect(res.status).toBe(200);
			expect(res.body).toMatchObject({ success: true, userId: player.id, minutes: 4320, report: null });
			const expected = Date.now() + 3 * DAY_MS;
			expect(Math.abs(await until(player.id) - expected)).toBeLessThan(2 * 60 * 60 * 1000);
			expect(Date.parse(res.body.timeoutUntil)).toBe(await until(player.id));
			const log = await waitForLog("timeout", { actorId: mod.user.id, targetUserId: player.id });
			expect(JSON.parse(log.details)).toEqual({ reason: "hate-speech", days: 3, via: "discord" });
		});

		it("resolves the report it was pressed on as a timeout", async () => {
			const ticket = await createTicket({ userId: reporter.id, reportedUserId: player.id, createdAt: settledAt() });
			const res = await botPost(`/bot/users/${player.id}/timeout`, { actorDiscordId: mod.discordId, reason: "hate-speech", reportId: ticket.id });
			expect(res.status).toBe(200);
			expect(res.body.report).toMatchObject({ id: ticket.id, state: "timeout", resolvedBy: { id: mod.user.id } });
			expect(await until(player.id)).toBeGreaterThan(Date.now() + 2 * DAY_MS);
			expect(await findLog("ticket-timeout", { actorId: mod.user.id, targetUserId: player.id })).not.toBeNull();
			// The reporter hears about it, as on the website.
			expect(await prisma.notification.count({ where: { userId: reporter.id, title: "Update on your report" } })).toBe(1);

			const twice = await botPost(`/bot/users/${player.id}/timeout`, { actorDiscordId: mod.discordId, reason: "hate-speech", reportId: ticket.id });
			expect(twice.body).toEqual({ error: "Ticket already resolved", status: 409 });
		});

		it("protects staff: nobody times out an admin or the owner, and a moderator needs an admin", async () => {
			const otherMod = await createUser({ role: UserRole.Moderator });
			const cases: [Linked, number, string][] = [
				[mod, admin.user.id, "Administrators cannot be banned or timed out"],
				[admin, owner.user.id, "Administrators cannot be banned or timed out"],
				[owner, admin.user.id, "Administrators cannot be banned or timed out"],
				[mod, otherMod.id, "Only admins can punish staff"],
				[mod, mod.user.id, "Only admins can punish staff"]
			];
			for (const [actor, targetId, error] of cases) {
				const before = await until(targetId);
				const res = await botPost(`/bot/users/${targetId}/timeout`, { actorDiscordId: actor.discordId, reason: "griefing" });
				expect(res.body, `${actor.user.role} -> ${targetId}`).toEqual({ error, status: 403 });
				expect(await until(targetId)).toBe(before);
			}
			// A report about staff does not get around it.
			const ticket = await createTicket({ userId: reporter.id, reportedUserId: otherMod.id });
			const viaReport = await botPost(`/bot/users/${otherMod.id}/timeout`, { actorDiscordId: mod.discordId, reason: "griefing", reportId: ticket.id });
			expect(viaReport.status).toBe(403);
			expect((await prisma.ticket.findUniqueOrThrow({ where: { id: ticket.id } })).resolution).toBeNull();
			// An admin may.
			expect((await botPost(`/bot/users/${otherMod.id}/timeout`, { actorDiscordId: admin.discordId, reason: "griefing" })).status).toBe(200);
		});

		it("checks its input", async () => {
			const body = { actorDiscordId: mod.discordId, reason: "griefing" };
			const wrongLength = await botPost(`/bot/users/${player.id}/timeout`, { ...body, minutes: 60 });
			expect(wrongLength.body).toEqual({ error: "The site has one timeout length: 4320 minutes (3 days)", status: 400, allowedMinutes: [4320] });
			for (const minutes of [0, -4320, "4320", 4320.5, 1e9]) {
				expect((await botPost(`/bot/users/${player.id}/timeout`, { ...body, minutes })).status, String(minutes)).toBe(400);
			}
			for (const reason of [undefined, "", "because", "ip-list", 5, null]) {
				expect((await botPost(`/bot/users/${player.id}/timeout`, { ...body, reason })).body, String(reason)).toEqual({ error: "Invalid reason", status: 400 });
			}
			expect((await botPost(`/bot/users/${player.id}/timeout`, { ...body, reportId: "nope" })).status).toBe(400);
			expect((await botPost(`/bot/users/${player.id}/timeout`, { ...body, reportId: UNKNOWN_UUID })).body).toEqual({ error: "Ticket not found", status: 404 });
			const about = await createTicket({ userId: player.id, reportedUserId: reporter.id });
			expect((await botPost(`/bot/users/${player.id}/timeout`, { ...body, reportId: about.id })).body).toEqual({ error: "This report is about another player", status: 400 });
			expect((await botPost("/bot/users/999999/timeout", body)).body).toEqual({ error: "User not found", status: 404 });
			for (const id of ["0", "abc", "-1", "12345678901"]) {
				expect((await botPost(`/bot/users/${id}/timeout`, body)).status, id).toBe(400);
			}
			expect(await until(player.id)).toBeLessThanOrEqual(Date.now());
		});
	});

	/* ---------------------------------------------------------------- */

	describe("GET /bot/alerts", () => {
		async function start(): Promise<string> {
			const res = await botGet("/bot/alerts");
			expect(res.status).toBe(200);
			expect(res.body.items).toEqual([]);
			return res.body.cursor as string;
		}

		it("starts at now, then gives each new alert once", async () => {
			// Before the first call: never replayed.
			await prisma.botFlag.create({ data: { userId: player.id, kind: "cadence", details: "{}", createdAt: settledAt() } });
			let cursor = await start();
			expect(cursor).toMatch(/^\d+\.\d+\.\d+$/);
			expect((await botGet(`/bot/alerts?after=${cursor}`)).body).toMatchObject({ items: [], cursor, more: false });

			await prisma.user.update({ where: { id: player.id }, data: { nickname: "Clicky" } });
			const flag = await prisma.botFlag.create({
				data: { userId: player.id, kind: "ring", hits: 3, details: JSON.stringify({ partners: [reporter.id], handoffs: 12, sharedDeviceHandoffs: 4, hours: 24 }), createdAt: settledAt() }
			});
			const young = await prisma.botFlag.create({ data: { userId: reporter.id, kind: "probe", details: JSON.stringify({ probesToday: 6 }) } });

			const res = await botGet(`/bot/alerts?after=${cursor}`);
			expect(res.body.items).toEqual([{
				kind: "antibot",
				id: `antibot-${flag.id}`,
				createdAt: flag.createdAt.toISOString(),
				player: { id: player.id, name: "Clicky" },
				detector: "ring",
				hits: 3,
				summary: "Takes turns on one tile with 1 other account(s) from one address or device: 12 handoffs in 24 h.",
				partnerIds: [reporter.id]
			}]);
			cursor = res.body.cursor;
			expect((await botGet(`/bot/alerts?after=${cursor}`)).body.items).toEqual([]);

			// The flag of the last seconds comes once it has settled.
			await prisma.botFlag.update({ where: { id: young.id }, data: { createdAt: settledAt() } });
			const next = await botGet(`/bot/alerts?after=${cursor}`);
			expect(next.body.items.map((item: { id: string }) => item.id)).toEqual([`antibot-${young.id}`]);
			expect((await botGet(`/bot/alerts?after=${next.body.cursor}`)).body.items).toEqual([]);
		});

		it("reports a new account on the address of a banned or timed-out account, without the address", async () => {
			const banned = await createUser({ banned: true });
			await prisma.user.update({ where: { id: banned.id }, data: { lastIP: "198.51.100.7", registrationIP: "198.51.100.1", nickname: "Banned Bob" } });
			const timedOut = await createUser();
			await prisma.user.update({ where: { id: timedOut.id }, data: { registrationIP: "198.51.100.7", timeoutUntil: new Date(Date.now() + DAY_MS) } });
			const clean = await createUser();
			await prisma.user.update({ where: { id: clean.id }, data: { registrationIP: "198.51.100.7" } });
			const cursor = await start();

			const fresh = await createUser();
			await prisma.user.update({ where: { id: fresh.id }, data: { registrationIP: "198.51.100.7", createdAt: settledAt(), email: "enc:v1:secret" } });
			const elsewhere = await createUser();
			await prisma.user.update({ where: { id: elsewhere.id }, data: { registrationIP: "198.51.100.99", createdAt: settledAt() } });
			const noAddress = await createUser();
			await prisma.user.update({ where: { id: noAddress.id }, data: { createdAt: settledAt() } });

			const res = await botGet(`/bot/alerts?after=${cursor}`);
			expect(res.body.items).toEqual([{
				kind: "same_address",
				id: `same_address-${fresh.id}`,
				createdAt: expect.any(String),
				player: { id: fresh.id, name: fresh.name },
				matches: [{ id: banned.id, name: "Banned Bob", state: "banned" }, { id: timedOut.id, name: timedOut.name, state: "timeout" }],
				matchCount: 2
			}]);
			const text = JSON.stringify(res.body);
			for (const secret of ["198.51.100", "enc:v1", "registrationIP", "lastIP", "email", "deviceId", "ipKey"]) {
				expect(text, secret).not.toContain(secret);
			}
			// The cursor is past all three new accounts: none comes again.
			expect(res.body.cursor.split(".")[1]).toBe(String(noAddress.id));
			expect((await botGet(`/bot/alerts?after=${res.body.cursor}`)).body.items).toEqual([]);
		});

		it("refuses a bad cursor or limit (400)", async () => {
			for (const query of ["after=1", "after=1.2", "after=a.b.c", "after=1.2.3.4", "after=-1.0.0", "after=0.0.0&limit=0", "after=0.0.0&limit=201", "after=0.0.0&limit=x"]) {
				expect((await botGet(`/bot/alerts?${query}`)).status, query).toBe(400);
			}
			expect((await botGet("/bot/alerts?after=0.0.0&limit=200")).status).toBe(200);
		});

		describe("raid alerts", () => {
			const NOW = Date.UTC(2026, 10, 20, 12, 0, 0);
			const minutesAgo = (minutes: number) => new Date(NOW - minutes * 60_000);

			/** `accounts` accounts paint `pixels` pixels in all on one tile, `minutes` ago. */
			async function burst(tile: { tileX: number; tileY: number }, accounts: number, pixels: number, minutes: number, box = { minX: 100, minY: 200, maxX: 180, maxY: 260 }) {
				await prisma.paintEvent.createMany({
					data: Array.from({ length: accounts }, (_, i) => ({
						userId: 5000 + i, createdAt: minutesAgo(minutes), ...tile, pixels: Math.ceil(pixels / accounts), ...box
					}))
				});
			}

			beforeEach(() => {
				process.env["ANTIBOT_ENABLED"] = "1";
			});

			afterAll(() => {
				for (const key of ["RAID_ALERTS", "RAID_MIN_PIXELS", "RAID_MIN_ACCOUNTS", "RAID_FACTOR", "RAID_COOLDOWN_MINUTES", "RAID_WINDOW_MINUTES"]) process.env[key] = "";
			});

			it("flags a tile many accounts change fast, once per cooldown, and serves it on the feed", async () => {
				const cursor = await start();
				const tile = { tileX: 900, tileY: 400 };
				await burst(tile, 8, 3200, 4);
				// Too few accounts, and too few pixels: quiet.
				await burst({ tileX: 901, tileY: 400 }, 7, 9000, 4);
				await burst({ tileX: 902, tileY: 400 }, 20, 2000, 4);
				// Outside the window.
				await burst({ tileX: 903, tileY: 400 }, 20, 9000, 30);

				const found = await detectRaids(prisma, NOW);
				expect(found).toHaveLength(1);
				expect(found[0]).toMatchObject({ ...tile, x0: 100, y0: 200, x1: 180, y1: 260, pixels: 3200, accounts: 8, windowMinutes: 10, usualPixels: 0 });
				const log = await findLog("raid-alert");
				expect(log).toMatchObject({ actorId: 0, targetUserId: null });
				// Nothing else happened: an alert only informs.
				expect(await prisma.user.count({ where: { banned: true } })).toBe(0);
				expect(await prisma.botFlag.count()).toBe(0);

				// The next runs inside the cooldown stay quiet; after it the tile may alert again.
				expect(await detectRaids(prisma, NOW)).toEqual([]);
				await prisma.moderationLog.updateMany({ where: { action: "raid-alert" }, data: { createdAt: settledAt() } });
				expect(await prisma.moderationLog.count({ where: { action: "raid-alert" } })).toBe(1);

				const res = await botGet(`/bot/alerts?after=${cursor}`);
				expect(res.body.items).toEqual([{
					kind: "raid",
					id: `raid-${log!.id}`,
					createdAt: expect.any(String),
					tile: { x: 900, y: 400 },
					bounds: { x0: 100, y0: 200, x1: 180, y1: 260 },
					area: { x0: 900_100, y0: 400_200, x1: 900_180, y1: 400_260 },
					url: expect.stringMatching(/^http:\/\/localhost:3010\/\?lat=-?\d+\.\d{5}&lng=-?\d+\.\d{5}&zoom=\d+\.\d{2}$/),
					pixels: 3200,
					accounts: 8,
					windowMinutes: 10,
					usualPixels: 0,
					from: minutesAgo(10).toISOString(),
					to: new Date(NOW).toISOString()
				}]);
				expect((await botGet(`/bot/alerts?after=${res.body.cursor}`)).body.items).toEqual([]);
				// The area is a valid rollback area as it is.
				const preview = await botPost("/bot/rollback/preview", { actorDiscordId: admin.discordId, area: res.body.items[0].area, from: res.body.items[0].from, to: res.body.items[0].to });
				expect(preview.status).toBe(200);
			});

			it("stays quiet for a tile that is always that busy, for an event's tile, and when switched off", async () => {
				const busy = { tileX: 910, tileY: 410 };
				// 24 hours of the same pace before the window: 3200 pixels every 10 minutes.
				for (let hour = 1; hour <= 24; hour++) await burst(busy, 8, 3200 * 6, hour * 60);
				await burst(busy, 8, 3200, 4);
				expect(await detectRaids(prisma, NOW)).toEqual([]);

				const eventTile = { tileX: 920, tileY: 420 };
				await burst(eventTile, 10, 5000, 4);
				await prisma.gameEvent.create({
					data: { title: "Clash", tiles: JSON.stringify([{ x: 920, y: 420 }]), locationLat: 0, locationLng: 0, startsAt: minutesAgo(60), endsAt: new Date(NOW + 60 * 60_000), createdBy: admin.user.id }
				});
				expect(await detectRaids(prisma, NOW)).toEqual([]);

				const plain = { tileX: 930, tileY: 430 };
				await burst(plain, 10, 5000, 4);
				process.env["RAID_ALERTS"] = "false";
				expect(await detectRaids(prisma, NOW)).toEqual([]);
				process.env["RAID_ALERTS"] = "";
				process.env["ANTIBOT_ENABLED"] = "";
				expect(await detectRaids(prisma, NOW)).toEqual([]);
				process.env["ANTIBOT_ENABLED"] = "1";
				expect((await detectRaids(prisma, NOW)).map(alert => alert.tileX)).toEqual([930]);
			});

			it("reads its thresholds from the environment", async () => {
				await burst({ tileX: 940, tileY: 440 }, 3, 300, 4);
				expect(await detectRaids(prisma, NOW)).toEqual([]);
				process.env["RAID_MIN_PIXELS"] = "300";
				process.env["RAID_MIN_ACCOUNTS"] = "3";
				expect(await detectRaids(prisma, NOW)).toHaveLength(1);
			});
		});
	});

	/* ---------------------------------------------------------------- */

	describe("rollback", () => {
		let griefer: Awaited<ReturnType<typeof createUser>>;
		let artist: Awaited<ReturnType<typeof createUser>>;
		const live = async () => (await prisma.pixel.findMany({ where: TILE, orderBy: [{ x: "asc" }, { y: "asc" }] })).map(row => `${row.x},${row.y}:${row.paintedBy}`);

		beforeEach(async () => {
			griefer = await createUser();
			artist = await createUser();
			await paintPixels({ userId: artist.id, ...TILE, paintedAt: T(5), pixels: [{ x: 10, y: 10 }] });
			await paintPixels({ userId: griefer.id, ...TILE, paintedAt: T(12), pixels: [{ x: 11, y: 10 }, { x: 12, y: 14 }] });
			await paintPixels({ userId: artist.id, ...TILE, paintedAt: T(15), pixels: [{ x: 13, y: 10 }] });
			await paintPixels({ userId: griefer.id, ...TILE, paintedAt: T(25), pixels: [{ x: 14, y: 10 }] });
			await paintPixels({ userId: griefer.id, ...TILE, paintedAt: T(12), pixels: [{ x: 30, y: 30 }] });
		});

		it("previews an area: the counts and the box, and nothing changes", async () => {
			const before = await live();
			const res = await botPost("/bot/rollback/preview", { actorDiscordId: admin.discordId, area: AREA, ...WINDOW });
			expect(res.status).toBe(200);
			expect(res.body).toEqual({
				painted: 3, painters: 2, kept: 0, max: 250_000, tooMany: false,
				bounds: { x0: X0 + 11, y0: Y0 + 10, x1: X0 + 13, y1: Y0 + 14 },
				target: "area", userId: null, area: AREA, ...WINDOW
			});
			expect(await live()).toEqual(before);
			expect(await prisma.deletedPixel.count()).toBe(0);
			expect(await prisma.moderationLog.count()).toBe(0);
		});

		it("previews a player alone: the box around that player's pixels of the window", async () => {
			const res = await botPost("/bot/rollback/preview", { actorDiscordId: admin.discordId, userId: griefer.id, ...WINDOW });
			expect(res.status).toBe(200);
			const box = { x0: X0 + 11, y0: Y0 + 10, x1: X0 + 30, y1: Y0 + 30 };
			expect(res.body).toEqual({ painted: 3, painters: 1, kept: 0, max: 250_000, tooMany: false, bounds: box, target: "player", userId: griefer.id, area: box, ...WINDOW });

			const none = await botPost("/bot/rollback/preview", { actorDiscordId: admin.discordId, userId: reporter.id, ...WINDOW });
			expect(none.body).toMatchObject({ painted: 0, bounds: null, target: "player" });
		});

		it("rolls a player back as the admin, logs it under that account, and undoes it", async () => {
			const res = await botPost("/bot/rollback", { actorDiscordId: admin.discordId, userId: griefer.id, ...WINDOW });
			expect(res.status).toBe(200);
			expect(res.body).toMatchObject({ removed: 3, kept: 0, target: "player", userId: griefer.id, by: { id: admin.user.id, name: admin.user.name } });
			expect(res.body.batchId).toMatch(/^[\da-f-]{36}$/);
			expect(await live()).toEqual([`10,10:${artist.id}`, `13,10:${artist.id}`, `14,10:${griefer.id}`]);
			const log = await waitForLog("area-rollback", { actorId: admin.user.id, targetUserId: griefer.id });
			expect(JSON.parse(log.details)).toMatchObject({ removed: 3, batchId: res.body.batchId, userId: griefer.id });

			// A moderator cannot undo it; the admin can.
			const refused = await botPost(`/bot/rollback/${res.body.batchId}/undo`, { actorDiscordId: mod.discordId });
			expect(refused.body).toEqual(ADMINS_ONLY);
			const undo = await botPost(`/bot/rollback/${res.body.batchId}/undo`, { actorDiscordId: admin.discordId });
			expect(undo.status).toBe(200);
			expect(undo.body).toMatchObject({ restored: 3, skipped: 0, batchId: res.body.batchId, by: { id: admin.user.id } });
			expect(await live()).toHaveLength(6);
			expect(await waitForLog("restore-batch", { actorId: admin.user.id })).not.toBeNull();
		});

		it("rolls an area back and keeps the owner's pixels for an admin", async () => {
			await paintPixels({ userId: owner.user.id, ...TILE, paintedAt: T(13), pixels: [{ x: 15, y: 15 }] });
			const preview = await botPost("/bot/rollback/preview", { actorDiscordId: admin.discordId, area: AREA, ...WINDOW });
			expect(preview.body).toMatchObject({ painted: 3, kept: 1 });
			const res = await botPost("/bot/rollback", { actorDiscordId: admin.discordId, area: AREA, ...WINDOW });
			expect(res.body).toMatchObject({ removed: 3, kept: 1, target: "area" });
			expect(await live()).toContain(`15,15:${owner.user.id}`);

			// The owner's own pixels: only the owner.
			for (const body of [{ userId: owner.user.id, ...WINDOW }, { userId: owner.user.id, area: AREA, ...WINDOW }]) {
				for (const path of ["/bot/rollback/preview", "/bot/rollback"]) {
					const refused = await botPost(path, { actorDiscordId: admin.discordId, ...body });
					expect(refused.body, path).toEqual({ error: "The owner cannot be changed by other staff", status: 403 });
				}
			}
			expect(await live()).toContain(`15,15:${owner.user.id}`);
			const byOwner = await botPost("/bot/rollback", { actorDiscordId: owner.discordId, userId: owner.user.id, ...WINDOW });
			expect(byOwner.body).toMatchObject({ removed: 1 });
		});

		it("keeps the website's limits", async () => {
			const body = { actorDiscordId: admin.discordId };
			const cases: [Record<string, unknown>, string][] = [
				[{ ...WINDOW }, "Give an area, a userId, or both"],
				[{ area: AREA }, "Bad time window"],
				[{ area: AREA, from: WINDOW.to, to: WINDOW.from }, "The window must end after it starts"],
				[{ area: AREA, from: new Date(Date.now() + DAY_MS).toISOString(), to: new Date(Date.now() + 2 * DAY_MS).toISOString() }, "The window starts in the future"],
				[{ area: { x0: 0, y0: 0, x1: 1000, y1: 1000 }, ...WINDOW }, "Area too large (max 1000000 pixels)"],
				[{ area: { x0: 0, y0: 0, x1: 4500, y1: 10 }, ...WINDOW }, "Area spans too many tiles (5 × 1; max 4 × 4 tiles)"],
				[{ area: { x0: 20, y0: 0, x1: 10, y1: 10 }, ...WINDOW }, "Rectangle corners are inverted"],
				[{ area: { x0: -1, y0: 0, x1: 10, y1: 10 }, ...WINDOW }, "Coordinates out of range"],
				[{ area: { x0: 0, y0: 0, x1: 2_048_000, y1: 10 }, ...WINDOW }, "Coordinates out of range"],
				[{ area: { x0: 0.5, y0: 0, x1: 10, y1: 10 }, ...WINDOW }, "Coordinates out of range"],
				[{ area: { x0: "0; DROP TABLE Pixel", y0: 0, x1: 10, y1: 10 }, ...WINDOW }, "Coordinates out of range"],
				[{ area: "everything", ...WINDOW }, "Bad area"],
				[{ area: AREA, ...WINDOW, userId: "7" }, "Bad userId"],
				[{ area: AREA, ...WINDOW, userId: -3 }, "Bad userId"],
				[{ userId: 1.5, ...WINDOW }, "Bad userId"],
				[{ area: AREA, ...WINDOW, season: 1 }, "Bad season"]
			];
			const before = await live();
			for (const [extra, error] of cases) {
				for (const path of ["/bot/rollback/preview", "/bot/rollback"]) {
					const res = await botPost(path, { ...body, ...extra });
					expect(res.body, `${path} ${JSON.stringify(extra)}`).toEqual({ error, status: 400 });
				}
			}
			expect((await botPost("/bot/rollback", { ...body, userId: 999_999, ...WINDOW })).body).toEqual({ error: "User not found", status: 404 });

			// A player whose pixels of the window are spread over more than the area limits.
			await paintPixels({ userId: griefer.id, tileX: TILE.tileX + 6, tileY: TILE.tileY, paintedAt: T(12), pixels: [{ x: 1, y: 1 }] });
			const wide = await botPost("/bot/rollback", { ...body, userId: griefer.id, ...WINDOW });
			expect(wide.status).toBe(400);
			expect(wide.body.error).toContain("spread too wide");
			expect(wide.body).toMatchObject({ painted: 4, bounds: { x0: X0 + 11, x1: (TILE.tileX + 6) * 1000 + 1 } });
			expect(await live()).toEqual(before);
			expect(await prisma.deletedPixel.count()).toBe(0);
		});

		it("undoes only the batch of an area tool", async () => {
			const body = { actorDiscordId: admin.discordId };
			expect((await botPost(`/bot/rollback/${UNKNOWN_UUID}/undo`, body)).body).toEqual({ error: "No rollback has this batch", status: 404 });
			expect((await botPost("/bot/rollback/nope/undo", body)).status).toBe(400);
			const banBatch = "11111111-1111-4111-8111-111111111111";
			await prisma.deletionBatch.create({ data: { id: banBatch, cause: "ban", deletedBy: 0, deletedAt: new Date(), expiresAt: new Date(Date.now() + DAY_MS), count: 1 } });
			expect((await botPost(`/bot/rollback/${banBatch}/undo`, body)).status).toBe(404);
		});
	});

	/* ---------------------------------------------------------------- */

	describe("POST /bot/announcements", () => {
		beforeEach(clearSystemNotifications);

		it("creates the announcement as the admin and returns it", async () => {
			const res = await botPost("/bot/announcements", { actorDiscordId: admin.discordId, title: "  Server move  ", message: "We move on **Friday**.", icon: "maintenance" });
			expect(res.status).toBe(200);
			const row = await prisma.systemNotification.findFirstOrThrow();
			expect(res.body).toEqual({
				id: row.id, icon: "maintenance", title: "Server move", message: "We move on **Friday**.",
				createdAt: row.createdAt.toISOString(), by: { id: admin.user.id, name: admin.user.name }
			});
			expect(row).toMatchObject({ icon: "maintenance", title: "Server move", message: "We move on **Friday**." });
			const log = await waitForLog("notify", { actorId: admin.user.id });
			expect(JSON.parse(log.details)).toEqual({ target: "all", icon: "maintenance", title: "Server move", via: "discord" });
			// Every player gets it, as from the admin page.
			const { agent: session } = await staffAgent(UserRole.User);
			expect((await session.get("/notification/count")).body.count).toBe(1);
		});

		it("uses the info icon by default and keeps the admin page's limits", async () => {
			const body = { actorDiscordId: admin.discordId, title: "News", message: "Hello" };
			expect((await botPost("/bot/announcements", body)).body.icon).toBe("info");
			const bad: Record<string, unknown>[] = [
				{ title: "" }, { title: "   " }, { title: "x".repeat(121) }, { title: 5 }, { title: undefined },
				{ message: "" }, { message: "x".repeat(4001) }, { message: ["a"] },
				{ icon: "event" }, { icon: "<script>" }, { icon: 1 }
			];
			for (const extra of bad) {
				const res = await botPost("/bot/announcements", { ...body, ...extra });
				expect(res.body, JSON.stringify(extra).slice(0, 40)).toEqual({ error: "Bad Request", status: 400, limits: { title: 120, message: 4000 } });
			}
			expect((await botPost("/bot/announcements", { ...body, endsAt: new Date(Date.now() + DAY_MS).toISOString() })).body)
				.toEqual({ error: "Announcements have no end time on this site", status: 400 });
			expect((await botPost("/bot/announcements", { ...body, title: "x".repeat(120), message: "x".repeat(4000) })).status).toBe(200);
			expect(await prisma.systemNotification.count()).toBe(2);
		});
	});

	/* ---------------------------------------------------------------- */

	describe("GET /bot/digest", () => {
		it("counts one UTC day", async () => {
			const day = new Date(Math.floor(Date.now() / DAY_MS) * DAY_MS - DAY_MS);
			const at = (hour: number) => new Date(day.getTime() + hour * 60 * 60 * 1000);
			const date = day.toISOString().slice(0, 10);
			const newcomer = await createUser();
			await prisma.user.update({ where: { id: newcomer.id }, data: { createdAt: at(3), nickname: "Newbie" } });
			await prisma.user.updateMany({ where: { id: { not: newcomer.id } }, data: { createdAt: new Date(day.getTime() - 5 * DAY_MS) } });
			await prisma.userRegionStats.createMany({
				data: [
					{ userId: newcomer.id, regionCityId: 1, regionCountryId: 1, timePeriod: day, pixelsPainted: 40 },
					{ userId: newcomer.id, regionCityId: 2, regionCountryId: 1, timePeriod: day, pixelsPainted: 25 },
					{ userId: player.id, regionCityId: 1, regionCountryId: 1, timePeriod: day, pixelsPainted: 50 },
					{ userId: reporter.id, regionCityId: 1, regionCountryId: 1, timePeriod: day, pixelsPainted: 0 },
					// Another day.
					{ userId: player.id, regionCityId: 1, regionCountryId: 1, timePeriod: new Date(day.getTime() - DAY_MS), pixelsPainted: 900 }
				]
			});
			await createTicket({ userId: reporter.id, reportedUserId: player.id, createdAt: at(4) });
			const closed = await createTicket({ userId: reporter.id, reportedUserId: player.id, resolution: "ignore", createdAt: new Date(day.getTime() - DAY_MS) });
			await prisma.$executeRaw`UPDATE Ticket SET updatedAt = ${at(6)} WHERE id = ${closed.id}`;
			await createTicket({ userId: reporter.id, reportedUserId: player.id, createdAt: new Date(day.getTime() - 3 * DAY_MS) });
			const event = { tiles: "[]", locationLat: 0, locationLng: 0, createdBy: admin.user.id };
			const started = await prisma.gameEvent.create({ data: { ...event, title: "Mosaic night", type: "mosaic", startsAt: at(8), endsAt: at(40) } });
			const ended = await prisma.gameEvent.create({ data: { ...event, title: "Old clash", type: "clash", startsAt: new Date(day.getTime() - 2 * DAY_MS), endsAt: at(9), endedAt: at(9) } });

			const res = await botGet(`/bot/digest?date=${date}`);
			expect(res.status).toBe(200);
			expect(res.body).toEqual({
				date,
				from: day.toISOString(),
				to: new Date(day.getTime() + DAY_MS).toISOString(),
				complete: true,
				newPlayers: 1,
				pixelsPainted: 115,
				activePainters: 2,
				topPainter: { id: newcomer.id, name: "Newbie", pixels: 65 },
				reports: { opened: 1, closed: 1, openNow: 2 },
				linkRequestsWaiting: null,
				events: { started: [{ id: started.id, title: "Mosaic night", type: "mosaic" }], ended: [{ id: ended.id, title: "Old clash", type: "clash" }] }
			});
			// Yesterday is the default.
			expect((await botGet("/bot/digest")).body).toEqual(res.body);

			// The link form's waiting line shows only while the form is on.
			process.env["LINK_FORM_ENABLED"] = "1";
			resetDigestCache();
			await prisma.linkRequest.create({ data: { userId: player.id, answers: "[]" } });
			expect((await botGet(`/bot/digest?date=${date}`)).body.linkRequestsWaiting).toBe(1);
			process.env["LINK_FORM_ENABLED"] = "";
		});

		it("serves an empty day and the running day, and refuses other dates (400)", async () => {
			const today = new Date().toISOString().slice(0, 10);
			const running = await botGet(`/bot/digest?date=${today}`);
			expect(running.body).toMatchObject({ date: today, complete: false, pixelsPainted: 0, activePainters: 0, topPainter: null, events: { started: [], ended: [] } });
			const tomorrow = new Date(Date.now() + DAY_MS).toISOString().slice(0, 10);
			for (const date of [tomorrow, "2020-01-01", "2026-02-30", "2026-13-01", "yesterday", "2026-1-1", "20260101"]) {
				expect((await botGet(`/bot/digest?date=${date}`)).status, date).toBe(400);
			}
		});
	});

	/* ---------------------------------------------------------------- */

	describe("maintenance banner", () => {
		const OFF = { on: false, message: null, endsAt: null, updatedAt: null };
		const publicState = async () => (await (await agent()).get("/maintenance")).body;

		it("is off until an admin switches it on, and anyone can read it", async () => {
			const first = await (await agent()).get("/maintenance");
			expect(first.status).toBe(200);
			expect(first.body).toEqual(OFF);
			expect(first.headers["cache-control"]).toBe("no-store");

			const endsAt = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
			const res = await botPost("/bot/maintenance", { actorDiscordId: admin.discordId, on: true, message: "  Moving to a new\nserver. ", endsAt });
			expect(res.status).toBe(200);
			expect(res.body).toEqual({ on: true, message: "Moving to a new server.", endsAt, updatedAt: expect.any(String), by: { id: admin.user.id, name: admin.user.name } });
			const state = await publicState();
			expect(state).toEqual({ on: true, message: "Moving to a new server.", endsAt, updatedAt: res.body.updatedAt });
			// Nothing about who switched it reaches the public answer.
			expect(JSON.stringify(state)).not.toContain(admin.user.name);
			const log = await findLog("maintenance", { actorId: admin.user.id });
			expect(JSON.parse(log!.details)).toEqual({ on: true, message: "Moving to a new server.", endsAt, via: "discord" });

			// It survives a restart: a fresh process reads the same state.
			resetMaintenanceCache();
			expect(await publicState()).toEqual(state);

			const off = await botPost("/bot/maintenance", { actorDiscordId: owner.discordId, on: false, message: "ignored" });
			expect(off.body).toMatchObject({ on: false, message: null, endsAt: null });
			resetMaintenanceCache();
			expect(await publicState()).toMatchObject({ on: false, message: null, endsAt: null });
		});

		it("does not block painting or any other route", async () => {
			await botPost("/bot/maintenance", { actorDiscordId: admin.discordId, on: true });
			expect((await publicState()).on).toBe(true);
			const { agent: session } = await staffAgent(UserRole.User);
			expect((await session.get("/me")).status).toBe(200);
			expect((await (await agent()).get("/health")).status).toBe(200);
		});

		it("checks its input", async () => {
			const body = { actorDiscordId: admin.discordId };
			const cases: [Record<string, unknown>, string][] = [
				[{}, "on must be true or false"],
				[{ on: "true" }, "on must be true or false"],
				[{ on: 1 }, "on must be true or false"],
				[{ on: true, message: 5 }, "message must be text"],
				[{ on: true, message: "x".repeat(161) }, "message must be at most 160 characters on one line"],
				[{ on: true, endsAt: "soon" }, "endsAt must be an ISO-8601 time"],
				[{ on: true, endsAt: 1_800_000_000_000 }, "endsAt must be an ISO-8601 time"],
				[{ on: true, endsAt: new Date(Date.now() - 1000).toISOString() }, "endsAt must be in the future"],
				[{ on: true, endsAt: new Date(Date.now() + 31 * DAY_MS).toISOString() }, "endsAt must be within 30 days"]
			];
			for (const [extra, error] of cases) {
				expect((await botPost("/bot/maintenance", { ...body, ...extra })).body, JSON.stringify(extra).slice(0, 40)).toEqual({ error, status: 400 });
			}
			expect(await publicState()).toEqual(OFF);
			expect((await botPost("/bot/maintenance", { ...body, on: true, message: "x".repeat(160) })).status).toBe(200);
			expect((await botPost("/bot/maintenance", { ...body, on: true, message: "   " })).body.message).toBeNull();
		});

		it("has the same switch on the website for admins only", async () => {
			const visitor = await (await agent()).post("/admin/maintenance").send({ on: true });
			expect(visitor.status).toBe(401);
			for (const role of [UserRole.User, UserRole.Moderator]) {
				const { agent: session } = await staffAgent(role);
				expect((await session.post("/admin/maintenance").send({ on: true })).body).toEqual(FORBIDDEN);
			}
			expect(await publicState()).toEqual(OFF);

			const { agent: session, user } = await staffAgent(UserRole.Admin);
			expect((await session.post("/admin/maintenance").send({ on: "yes" })).status).toBe(400);
			const res = await session.post("/admin/maintenance").send({ on: true, message: "Back soon" });
			expect(res.status).toBe(200);
			expect(res.body).toEqual({ on: true, message: "Back soon", endsAt: null, updatedAt: expect.any(String) });
			expect(await publicState()).toEqual(res.body);
			expect(JSON.parse((await findLog("maintenance", { actorId: user.id }))!.details)).toEqual({ on: true, message: "Back soon", endsAt: null });
		});
	});
});
