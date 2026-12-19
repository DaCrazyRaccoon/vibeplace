import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { agent } from "../helpers/app.js";
import { ensureRegion, ensureSystemUsers, prisma, resetDb } from "../helpers/db.js";
import { solidPng } from "../helpers/png.js";
import { ACTIVITY_KEEP_ROWS, logActivity, pruneActivity } from "../../src/services/alliance-activity.js";
import { resetHqPixelCache, resetPublicHqCache } from "../../src/services/alliance-additions.js";
import { ALLIANCE_LEVELS, allianceLevel, discountedCost, levelDiscount } from "../../src/services/alliance-levels.js";
import {
	CHAT_KEEP,
	CHAT_PAGE,
	CHAT_RATE_LIMIT,
	clearContributionCache,
	REQUEST_MAX_OPEN,
	resetPublicAllianceCache,
	resetRequestNotices
} from "../../src/services/alliance-social.js";
import { buildLinkPreview } from "../../src/services/link-preview.js";
import { UserService } from "../../src/services/user.js";
import { dayBucket } from "../../src/utils/day-bucket.js";
import { addMembers, createAllianceVia, inviteFor, joinVia, signedIn } from "./helpers.js";

const FORBIDDEN = { error: "Forbidden", status: 403 };
const DAY_MS = 24 * 60 * 60 * 1000;
const PRIVATE_KEYS = ["email", "emailHash", "passwordHash", "lastIP", "registrationIP", "recoveryCodeHash", "recoveryCodeEnc", "banned", "role", "discord", "discordUserId", "droplets"];

/** Every key of a JSON answer, at any depth. */
function keysDeep(value: unknown, found = new Set<string>()): Set<string> {
	if (Array.isArray(value)) {
		for (const item of value) keysDeep(item, found);
	} else if (value && typeof value === "object") {
		for (const [key, item] of Object.entries(value)) {
			found.add(key);
			keysDeep(item, found);
		}
	}
	return found;
}

function expectNoPrivateKeys(body: unknown): void {
	const keys = keysDeep(body);
	for (const key of PRIVATE_KEYS) expect(keys.has(key), key)
		.toBe(false);
}

async function allianceWithMember() {
	const leader = await signedIn();
	const allianceId = await createAllianceVia(leader.agent);
	const member = await signedIn();
	await joinVia(member.agent, await inviteFor(leader.agent));
	return { leader, member, allianceId };
}

async function fund(allianceId: number, treasury: number): Promise<void> {
	await prisma.allianceExtra.upsert({ where: { allianceId }, create: { allianceId, treasury }, update: { treasury } });
}

/** Waits for work a route starts without waiting for it (notices, level announcements). */
async function until<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
	for (let i = 0; i < 50; i++) {
		const value = await read();
		if (done(value)) return value;
		await new Promise(resolve => setTimeout(resolve, 40));
	}
	return await read();
}

const notices = (userId: number, title: string) => prisma.notification.findMany({ where: { userId, title } });
const kinds = async (allianceId: number) => (await prisma.allianceActivity.findMany({ where: { allianceId }, orderBy: { id: "asc" } })).map(row => row.kind);

beforeAll(async () => {
	await resetDb();
	await ensureSystemUsers();
	await ensureRegion();
});

beforeEach(() => {
	resetPublicHqCache();
	resetHqPixelCache();
	resetPublicAllianceCache();
	clearContributionCache();
	resetRequestNotices();
});

describe("alliance social: who may do what", () => {
	const routes: [("get" | "post" | "put" | "delete"), string, object?][] = [
		["get", "/alliance/chat"],
		["post", "/alliance/chat", { body: "hello" }],
		["delete", "/alliance/chat/1"],
		["get", "/alliance/activity"],
		["get", "/alliance/contributions"],
		["get", "/alliance/invite"],
		["put", "/alliance/invite", { expiresInDays: 1 }],
		["post", "/alliance/invite/regenerate", {}],
		["get", "/alliance/requests"],
		["post", "/alliance/requests/approve", { userId: 1 }],
		["post", "/alliance/requests/decline", { userId: 1 }],
		["put", "/alliance/requests/settings", { acceptRequests: false }],
		["get", "/alliance/template/placement"],
		["put", "/alliance/template/hidden", { hidden: true }]
	];
	const leaderOnly = new Set(["/alliance/invite", "/alliance/invite/regenerate", "/alliance/requests", "/alliance/requests/approve", "/alliance/requests/decline", "/alliance/requests/settings"]);

	it("answers 401 without a session, also on the player's join-request routes", async () => {
		const anonymous = await agent();
		for (const [method, path, body] of [...routes, ["get", "/alliance/requests/mine"], ["post", "/alliances/1/requests", {}], ["delete", "/alliances/1/requests"]] as typeof routes) {
			const res = await anonymous[method](path)
				.send(body);
			expect(res.status, `${method} ${path}`)
				.toBe(401);
		}
	});

	it("answers 403 to a player in no alliance", async () => {
		const loner = await signedIn();
		for (const [method, path, body] of routes) {
			const res = await loner.agent[method](path)
				.send(body);
			expect(res.status, `${method} ${path}`)
				.toBe(403);
			expect(res.body, `${method} ${path}`)
				.toEqual(FORBIDDEN);
		}
	});

	it("keeps the invite link and the join requests for leaders", async () => {
		const { member } = await allianceWithMember();
		for (const [method, path, body] of routes.filter(route => leaderOnly.has(route[1]))) {
			const res = await member.agent[method](path)
				.send(body);
			expect(res.status, `${method} ${path}`)
				.toBe(403);
		}
	});
});

describe("alliance chat", () => {
	it("members post and read; the page is oldest first and carries no private field", async () => {
		const { leader, member } = await allianceWithMember();
		const first = await leader.agent.post("/alliance/chat")
			.send({ body: "  hello there  " });
		expect(first.status)
			.toBe(200);
		expect(first.body.message)
			.toMatchObject({ userId: leader.user.id, name: leader.user.name, body: "hello there" });
		await member.agent.post("/alliance/chat")
			.send({ body: "hi <b>&</b>" });
		const page = await member.agent.get("/alliance/chat");
		expect(page.status)
			.toBe(200);
		expect(page.body.messages.map((m: { body: string }) => m.body))
			.toEqual(["hello there", "hi <b>&</b>"]);
		expect(page.body)
			.toMatchObject({ hasMore: false, canModerate: false });
		expect(Object.keys(page.body.messages[0])
			.sort())
			.toEqual(["body", "createdAt", "id", "name", "userId"]);
		expectNoPrivateKeys(page.body);
		expect((await leader.agent.get("/alliance/chat")).body.canModerate)
			.toBe(true);
		expect((await leader.agent.get("/alliance")).body.chatLatestId)
			.toBe(page.body.messages[1].id);
	});

	it("pages 50 messages with `before`", async () => {
		const { leader, allianceId } = await allianceWithMember();
		await prisma.allianceMessage.createMany({ data: Array.from({ length: CHAT_PAGE + 5 }, (_, i) => ({ allianceId, userId: leader.user.id, body: `m${i}` })) });
		const newest = await leader.agent.get("/alliance/chat");
		expect(newest.body.messages)
			.toHaveLength(CHAT_PAGE);
		expect(newest.body.hasMore)
			.toBe(true);
		expect(newest.body.messages.at(-1).body)
			.toBe(`m${CHAT_PAGE + 4}`);
		const older = await leader.agent.get(`/alliance/chat?before=${newest.body.messages[0].id}`);
		expect(older.body.messages.map((m: { body: string }) => m.body))
			.toEqual(["m0", "m1", "m2", "m3", "m4"]);
		expect(older.body.hasMore)
			.toBe(false);
		expect((await leader.agent.get("/alliance/chat?before=abc")).status)
			.toBe(400);
	});

	it("refuses empty, long, control-character and offensive text with 400", async () => {
		const { member, allianceId } = await allianceWithMember();
		for (const body of ["", "   ", "x".repeat(301), "line\nbreak", "bell\u0007", 5, undefined]) {
			const res = await member.agent.post("/alliance/chat")
				.send({ body });
			expect(res.status, JSON.stringify(body))
				.toBe(400);
		}
		const rude = await member.agent.post("/alliance/chat")
			.send({ body: "you are a fucking idiot" });
		expect(rude.status)
			.toBe(400);
		expect(rude.body)
			.toEqual({ error: "The text contains offensive words", status: 400 });
		expect(await prisma.allianceMessage.count({ where: { allianceId } }))
			.toBe(0);
		expect((await member.agent.post("/alliance/chat")
			.send({ body: "y".repeat(300) })).status)
			.toBe(200);
	});

	it("a banned or timed-out account cannot post, and still reads", async () => {
		const { member, allianceId } = await allianceWithMember();
		await prisma.user.update({ where: { id: member.user.id }, data: { timeoutUntil: new Date(Date.now() + DAY_MS) } });
		const timedOut = await member.agent.post("/alliance/chat")
			.send({ body: "let me in" });
		expect(timedOut.status)
			.toBe(403);
		expect(timedOut.body.error)
			.toBe("Suspended accounts cannot post in the chat");
		await prisma.user.update({ where: { id: member.user.id }, data: { timeoutUntil: new Date(0), banned: true } });
		expect((await member.agent.post("/alliance/chat")
			.send({ body: "let me in" })).status)
			.toBe(403);
		expect(await prisma.allianceMessage.count({ where: { allianceId } }))
			.toBe(0);
		expect((await member.agent.get("/alliance/chat")).status)
			.toBe(200);
	});

	it("the author and a leader delete a message; another member does not", async () => {
		const { leader, member } = await allianceWithMember();
		const other = await signedIn();
		await joinVia(other.agent, await inviteFor(leader.agent));
		const mine = (await member.agent.post("/alliance/chat")
			.send({ body: "one" })).body.message.id as number;
		const second = (await member.agent.post("/alliance/chat")
			.send({ body: "two" })).body.message.id as number;
		expect((await other.agent.delete(`/alliance/chat/${mine}`)).status)
			.toBe(403);
		expect((await member.agent.delete(`/alliance/chat/${mine}`)).status)
			.toBe(200);
		expect((await leader.agent.delete(`/alliance/chat/${second}`)).status)
			.toBe(200);
		expect((await leader.agent.delete(`/alliance/chat/${second}`)).status)
			.toBe(404);
		expect((await leader.agent.delete("/alliance/chat/abc")).status)
			.toBe(400);
		expect((await member.agent.get("/alliance/chat")).body.messages)
			.toEqual([]);
		expect((await prisma.allianceMessage.findUniqueOrThrow({ where: { id: second } })).deletedBy)
			.toBe(leader.user.id);
	});

	it("a message of another alliance cannot be deleted or read", async () => {
		const a = await allianceWithMember();
		const b = await allianceWithMember();
		const id = (await a.member.agent.post("/alliance/chat")
			.send({ body: "ours" })).body.message.id as number;
		expect((await b.leader.agent.delete(`/alliance/chat/${id}`)).status)
			.toBe(404);
		expect((await b.leader.agent.get("/alliance/chat")).body.messages)
			.toEqual([]);
	});

	it("keeps the newest 500 messages of an alliance", async () => {
		const { leader, allianceId } = await allianceWithMember();
		await prisma.allianceMessage.createMany({ data: Array.from({ length: CHAT_KEEP + 4 }, (_, i) => ({ allianceId, userId: leader.user.id, body: `old${i}` })) });
		await leader.agent.post("/alliance/chat")
			.send({ body: "newest" });
		expect(await prisma.allianceMessage.count({ where: { allianceId } }))
			.toBe(CHAT_KEEP);
		const oldest = await prisma.allianceMessage.findFirst({ where: { allianceId }, orderBy: { id: "asc" } });
		expect(oldest?.body)
			.toBe("old5");
	});

	it("limits an account to 5 messages in 10 seconds", async () => {
		const { member } = await allianceWithMember();
		process.env["ENABLE_RATE_LIMIT"] = "true";
		try {
			for (let i = 0; i < CHAT_RATE_LIMIT; i++) {
				expect((await member.agent.post("/alliance/chat")
					.send({ body: `m${i}` })).status)
					.toBe(200);
			}
			const refused = await member.agent.post("/alliance/chat")
				.send({ body: "one more" });
			expect(refused.status)
				.toBe(429);
			expect(refused.body.status)
				.toBe(429);
		} finally {
			process.env["ENABLE_RATE_LIMIT"] = "false";
		}
	});

	it("a player who leaves no longer reads the chat; the last member out and a deleted account remove rows", async () => {
		const { leader, member, allianceId } = await allianceWithMember();
		await member.agent.post("/alliance/chat")
			.send({ body: "from the member" });
		await leader.agent.post("/alliance/chat")
			.send({ body: "from the leader" });
		await member.agent.post("/alliance/leave");
		expect((await member.agent.get("/alliance/chat")).status)
			.toBe(403);
		expect(await prisma.allianceMessage.count({ where: { allianceId } }))
			.toBe(2);
		await new UserService(prisma)
			.deleteAccount(member.user.id);
		expect(await prisma.allianceMessage.count({ where: { allianceId } }))
			.toBe(1);
		await leader.agent.post("/alliance/leave");
		expect(await prisma.alliance.findUnique({ where: { id: allianceId } }))
			.toBeNull();
		expect(await prisma.allianceMessage.count({ where: { allianceId } }))
			.toBe(0);
		expect(await prisma.allianceActivity.count({ where: { allianceId } }))
			.toBe(0);
	});
});

describe("alliance activity feed", () => {
	it("records join, promote, remove, restore and leave with the acting leader", async () => {
		const { leader, member, allianceId } = await allianceWithMember();
		const second = await signedIn();
		await joinVia(second.agent, await inviteFor(leader.agent));
		await leader.agent.post("/alliance/give-admin")
			.send({ promotedUserId: second.user.id });
		await leader.agent.post("/alliance/ban")
			.send({ bannedUserId: member.user.id });
		await leader.agent.post("/alliance/unban")
			.send({ unbannedUserId: member.user.id });
		await second.agent.post("/alliance/leave");
		expect(await kinds(allianceId))
			.toEqual(["join", "join", "promoted", "removed", "restored", "leave"]);

		const feed = await leader.agent.get("/alliance/activity");
		expect(feed.status)
			.toBe(200);
		expect(feed.body.hasMore)
			.toBe(false);
		expect(feed.body.entries.map((entry: { kind: string }) => entry.kind))
			.toEqual(["leave", "restored", "removed", "promoted", "join", "join"]);
		expect(feed.body.entries[2])
			.toMatchObject({ kind: "removed", userId: member.user.id, name: member.user.name, byId: leader.user.id, byName: leader.user.name, data: {} });
		expectNoPrivateKeys(feed.body);
		// The removed player is out: the feed is for members.
		expect((await member.agent.get("/alliance/activity")).status)
			.toBe(403);
	});

	it("records a treasury purchase with its price", async () => {
		const { leader, allianceId } = await allianceWithMember();
		await fund(allianceId, 20_000);
		const avatar = await leader.agent.put("/alliance/avatar")
			.send({
				image: `data:image/png;base64,${solidPng(4, 4, [255, 0, 0, 255])
					.toString("base64")}` 
			});
		expect(avatar.status)
			.toBe(200);
		const feed = await leader.agent.get("/alliance/activity");
		expect(feed.body.entries[0])
			.toMatchObject({ kind: "treasury", userId: leader.user.id, data: { kind: "avatar", amount: 5000 } });
	});

	it("pages with `before` and keeps 500 rows or 90 days", async () => {
		const { leader, allianceId } = await allianceWithMember();
		await prisma.allianceActivity.deleteMany({ where: { allianceId } });
		await prisma.allianceActivity.createMany({ data: Array.from({ length: 60 }, () => ({ allianceId, kind: "join", userId: leader.user.id })) });
		const first = await leader.agent.get("/alliance/activity");
		expect(first.body.entries)
			.toHaveLength(50);
		expect(first.body.hasMore)
			.toBe(true);
		const rest = await leader.agent.get(`/alliance/activity?before=${first.body.entries.at(-1).id}`);
		expect(rest.body.entries)
			.toHaveLength(10);
		expect(rest.body.hasMore)
			.toBe(false);

		await prisma.allianceActivity.createMany({ data: Array.from({ length: ACTIVITY_KEEP_ROWS }, () => ({ allianceId, kind: "leave", userId: leader.user.id })) });
		await prisma.allianceActivity.create({ data: { allianceId, kind: "join", userId: leader.user.id, createdAt: new Date(Date.now() - 91 * DAY_MS) } });
		// The row from 91 days ago is never shown, pruned or not.
		const shown = await leader.agent.get("/alliance/activity");
		expect(shown.body.entries.every((entry: { createdAt: string }) => Date.now() - Date.parse(entry.createdAt) < 90 * DAY_MS))
			.toBe(true);
		// 561 rows: the 61 past the newest 500, and the old one among those 500.
		expect(await pruneActivity(prisma, allianceId))
			.toBe(62);
		expect(await prisma.allianceActivity.count({ where: { allianceId } }))
			.toBe(ACTIVITY_KEEP_ROWS - 1);
		await logActivity(prisma, allianceId, "join", null, { note: "x" });
		expect(await prisma.allianceActivity.count({ where: { allianceId } }))
			.toBeLessThanOrEqual(ACTIVITY_KEEP_ROWS + 1);
	});
});

describe("alliance levels", () => {
	it("derives the level from lifetime pixels and caps the discount at 40%", () => {
		expect(ALLIANCE_LEVELS)
			.toEqual([0, 10_000, 50_000, 150_000, 400_000, 1_000_000, 2_500_000, 5_000_000, 10_000_000, 25_000_000]);
		expect([0, 9999, 10_000, 49_999, 50_000, 24_999_999, 25_000_000, 2_000_000_000].map(pixels => allianceLevel(pixels)))
			.toEqual([1, 1, 2, 2, 3, 9, 10, 10]);
		expect([1, 2, 3, 8, 9, 10].map(level => levelDiscount(level)))
			.toEqual([0, 5, 10, 35, 40, 40]);
		expect(discountedCost(5000, 1))
			.toBe(5000);
		expect(discountedCost(5000, 3))
			.toBe(4500);
		expect(discountedCost(10_000, 10))
			.toBe(6000);
	});

	it("GET /alliance sends the level, the next threshold and the discounted prices", async () => {
		const { member, allianceId } = await allianceWithMember();
		await prisma.alliance.update({ where: { id: allianceId }, data: { pixelsPainted: 60_000 } });
		const res = await member.agent.get("/alliance");
		expect(res.body)
			.toMatchObject({
				level: 3,
				levelStart: 50_000,
				nextLevelAt: 150_000,
				discountPercent: 10,
				costs: { avatar: 4500, banner: 9000, hqShow: 9000, hqMove: 4500 },
				baseCosts: { avatar: 5000, banner: 10_000, hqShow: 10_000, hqMove: 5000 }
			});
		expect(res.body.levels)
			.toHaveLength(10);
		// Members do not get the count of open requests.
		expect("requests" in res.body)
			.toBe(false);
	});

	it("the server charges the discounted price, and refuses below it", async () => {
		const { leader, allianceId } = await allianceWithMember();
		await prisma.alliance.update({ where: { id: allianceId }, data: { pixelsPainted: 60_000 } });
		const image = `data:image/png;base64,${solidPng(4, 4, [0, 255, 0, 255])
			.toString("base64")}`;
		await fund(allianceId, 4499);
		const poor = await leader.agent.put("/alliance/avatar")
			.send({ image });
		expect(poor.status)
			.toBe(403);
		expect(poor.body.error)
			.toBe("The treasury needs 4500 droplets to set the avatar");
		await fund(allianceId, 4500);
		const paid = await leader.agent.put("/alliance/avatar")
			.send({ image });
		expect(paid.status)
			.toBe(200);
		expect(paid.body.treasury)
			.toBe(0);
		const ledger = await prisma.allianceLedger.findFirst({ where: { allianceId, kind: "avatar" } });
		expect(ledger?.amount)
			.toBe(-4500);
	});

	it("announces a reached level once: one activity row, one notice per leader", async () => {
		const { leader, member, allianceId } = await allianceWithMember();
		await prisma.alliance.update({ where: { id: allianceId }, data: { pixelsPainted: 12_000 } });
		await Promise.all([leader.agent.get("/alliance"), member.agent.get("/alliance"), member.agent.get("/alliance/progress")]);
		const rows = await until(() => prisma.allianceActivity.findMany({ where: { allianceId, kind: "level" } }), found => found.length > 0);
		expect(rows)
			.toHaveLength(1);
		expect(JSON.parse(rows[0]!.data))
			.toEqual({ level: 2 });
		expect(await until(() => notices(leader.user.id, "Alliance level 2"), found => found.length > 0))
			.toHaveLength(1);
		await leader.agent.get("/alliance");
		await new Promise(resolve => setTimeout(resolve, 150));
		expect(await prisma.allianceActivity.count({ where: { allianceId, kind: "level" } }))
			.toBe(1);
		expect(await notices(member.user.id, "Alliance level 2"))
			.toHaveLength(0);
		expect((await prisma.allianceExtra.findUnique({ where: { allianceId } }))?.levelSeen)
			.toBe(2);
	});
});

describe("member contributions", () => {
	it("lists pixels of the week and droplets given, with role and join date, sorted either way", async () => {
		const { leader, member, allianceId } = await allianceWithMember();
		await prisma.user.update({ where: { id: member.user.id }, data: { droplets: 500 } });
		await member.agent.post("/alliance/treasury/donate")
			.send({ amount: 300 });
		await member.agent.post("/alliance/treasury/donate")
			.send({ amount: 100 });
		const stats = (userId: number, pixels: number, day: Date) => prisma.userRegionStats.create({ data: { userId, regionCityId: 0, regionCountryId: 0, allianceId, timePeriod: day, pixelsPainted: pixels } });
		await stats(leader.user.id, 70, dayBucket());
		await stats(leader.user.id, 5, new Date(dayBucket()
			.getTime() - 2 * DAY_MS));
		await stats(leader.user.id, 1000, new Date(dayBucket()
			.getTime() - 30 * DAY_MS));
		await stats(member.user.id, 20, dayBucket());

		const byWeek = await member.agent.get("/alliance/contributions");
		expect(byWeek.status)
			.toBe(200);
		expect(byWeek.body.sort)
			.toBe("week");
		expect(byWeek.body.members)
			.toEqual([
				{ userId: leader.user.id, name: leader.user.name, role: "admin", joinedAt: expect.any(String), weekPixels: 75, donated: 0 },
				{ userId: member.user.id, name: member.user.name, role: "member", joinedAt: expect.any(String), weekPixels: 20, donated: 400 }
			]);
		expectNoPrivateKeys({ members: byWeek.body.members.map(({ role: _role, ...rest }: { role: string }) => rest) });
		const byGifts = await member.agent.get("/alliance/contributions?sort=donated");
		expect(byGifts.body.sort)
			.toBe("donated");
		expect(byGifts.body.members.map((row: { userId: number }) => row.userId))
			.toEqual([member.user.id, leader.user.id]);
	});

	it("sends 100 members at most", async () => {
		const { leader, allianceId } = await allianceWithMember();
		await addMembers(allianceId, 110);
		const res = await leader.agent.get("/alliance/contributions");
		expect(res.body.members)
			.toHaveLength(100);
	});
});

describe("invite link", () => {
	it("shows the link with its uses; the legacy list still answers the same code", async () => {
		const { leader, member } = await allianceWithMember();
		const invite = await leader.agent.get("/alliance/invite");
		expect(invite.status)
			.toBe(200);
		expect(invite.body)
			.toEqual({ code: await inviteFor(leader.agent), createdAt: expect.any(String), expiresAt: null, maxUses: null, uses: 1 });
		expect((await member.agent.get("/alliance/invite")).status)
			.toBe(403);
	});

	it("regenerating makes the old code stop working", async () => {
		const { leader } = await allianceWithMember();
		const old = await inviteFor(leader.agent);
		const fresh = await leader.agent.post("/alliance/invite/regenerate")
			.send({ maxUses: 10, expiresInDays: 7 });
		expect(fresh.status)
			.toBe(200);
		expect(fresh.body.code).not.toBe(old);
		expect(fresh.body)
			.toMatchObject({ maxUses: 10, uses: 0 });
		expect(Date.parse(fresh.body.expiresAt) - Date.now())
			.toBeGreaterThan(6.9 * DAY_MS);
		const late = await signedIn();
		expect((await late.agent.post(`/alliance/join/${old}`)).status)
			.toBe(404);
		expect((await late.agent.post(`/alliance/join/${fresh.body.code}`)).status)
			.toBe(200);
		expect((await leader.agent.get("/alliance/invite")).body.uses)
			.toBe(1);
		expect(await inviteFor(leader.agent))
			.toBe(fresh.body.code);
	});

	it("validates the limits", async () => {
		const { leader } = await allianceWithMember();
		for (const body of [{ expiresInDays: 2 }, { maxUses: 5 }, { expiresInDays: "1" }, { maxUses: -1 }]) {
			expect((await leader.agent.put("/alliance/invite")
				.send(body)).status, JSON.stringify(body))
				.toBe(400);
			expect((await leader.agent.post("/alliance/invite/regenerate")
				.send(body)).status, JSON.stringify(body))
				.toBe(400);
		}
		const set = await leader.agent.put("/alliance/invite")
			.send({ expiresInDays: 1, maxUses: 50 });
		expect(set.body)
			.toMatchObject({ maxUses: 50, uses: 1 });
		const cleared = await leader.agent.put("/alliance/invite")
			.send({});
		expect(cleared.body)
			.toMatchObject({ maxUses: null, expiresAt: null, uses: 1 });
	});

	it("an expired link answers 410 with its own text", async () => {
		const { leader } = await allianceWithMember();
		const code = await inviteFor(leader.agent);
		await prisma.allianceInvite.update({ where: { id: code }, data: { expiresAt: new Date(Date.now() - 1000) } });
		const late = await signedIn();
		const res = await late.agent.post(`/alliance/join/${code}`);
		expect(res.status)
			.toBe(410);
		expect(res.body)
			.toEqual({ error: "This invite link has expired", status: 410 });
		expect((await prisma.user.findUniqueOrThrow({ where: { id: late.user.id } })).allianceId)
			.toBeNull();
	});

	it("a link with one use lets one of two players in at the same moment", async () => {
		const leader = await signedIn();
		const allianceId = await createAllianceVia(leader.agent);
		const fresh = await leader.agent.post("/alliance/invite/regenerate")
			.send({ maxUses: 1 });
		const [a, b] = [await signedIn(), await signedIn()];
		const answers = await Promise.all([a, b].map(player => player.agent.post(`/alliance/join/${fresh.body.code}`)));
		expect(answers.map(res => res.status)
			.sort())
			.toEqual([200, 410]);
		expect(answers.find(res => res.status === 410)!.body.error)
			.toBe("This invite link has no uses left");
		expect(await prisma.user.count({ where: { allianceId } }))
			.toBe(2);
		expect((await prisma.allianceInvite.findUniqueOrThrow({ where: { id: fresh.body.code } })).uses)
			.toBe(1);
		// A member who opens the used-up link again is still told they are in.
		const again = answers[0]!.status === 200 ? a : b;
		expect((await again.agent.post(`/alliance/join/${fresh.body.code}`)).status)
			.toBe(200);
	});
});

describe("join requests", () => {
	const ask = (player: Awaited<ReturnType<typeof signedIn>>, allianceId: number, message?: unknown) => player.agent.post(`/alliances/${allianceId}/requests`)
		.send(message === undefined ? {} : { message });

	it("a player asks, the leader approves, the player is a member and both are told", async () => {
		const { leader, allianceId } = await allianceWithMember();
		const player = await signedIn();
		const asked = await ask(player, allianceId, "  I paint at night  ");
		expect(asked.status)
			.toBe(200);
		expect((await ask(player, allianceId)).status)
			.toBe(409);
		expect((await player.agent.get("/alliance/requests/mine")).body)
			.toEqual({
				requests: [{ allianceId, name: expect.any(String), message: "I paint at night", createdAt: expect.any(String) }],
				max: REQUEST_MAX_OPEN
			});
		expect(await until(() => notices(leader.user.id, "New join request"), found => found.length > 0))
			.toHaveLength(1);
		expect((await leader.agent.get("/alliance")).body.requests)
			.toBe(1);

		const list = await leader.agent.get("/alliance/requests");
		expect(list.body)
			.toEqual({
				acceptRequests: true,
				requests: [{ userId: player.user.id, name: player.user.name, pixelsPainted: 0, message: "I paint at night", createdAt: expect.any(String) }]
			});
		expectNoPrivateKeys(list.body);

		const approved = await leader.agent.post("/alliance/requests/approve")
			.send({ userId: player.user.id });
		expect(approved.status)
			.toBe(200);
		const row = await prisma.user.findUniqueOrThrow({ where: { id: player.user.id } });
		expect(row)
			.toMatchObject({ allianceId, allianceRole: "member" });
		expect(row.allianceJoinedAt).not.toBeNull();
		expect(await prisma.allianceJoinRequest.count({ where: { userId: player.user.id } }))
			.toBe(0);
		expect(await until(() => notices(player.user.id, "Join request approved"), found => found.length > 0))
			.toHaveLength(1);
		expect((await kinds(allianceId)).at(-1))
			.toBe("request-approved");
		expect((await leader.agent.post("/alliance/requests/approve")
			.send({ userId: player.user.id })).status)
			.toBe(404);
	});

	it("tells the leaders of one requester once, also after a withdrawal and a new request", async () => {
		const { leader, allianceId } = await allianceWithMember();
		const player = await signedIn();
		await ask(player, allianceId);
		expect((await player.agent.delete(`/alliances/${allianceId}/requests`)).status)
			.toBe(200);
		expect((await player.agent.delete(`/alliances/${allianceId}/requests`)).status)
			.toBe(404);
		await ask(player, allianceId);
		await new Promise(resolve => setTimeout(resolve, 200));
		expect(await notices(leader.user.id, "New join request"))
			.toHaveLength(1);
	});

	it("a declined player is told and may ask again", async () => {
		const { leader, member, allianceId } = await allianceWithMember();
		const player = await signedIn();
		await ask(player, allianceId);
		expect((await member.agent.post("/alliance/requests/decline")
			.send({ userId: player.user.id })).status)
			.toBe(403);
		expect((await leader.agent.post("/alliance/requests/decline")
			.send({ userId: player.user.id })).status)
			.toBe(200);
		expect((await leader.agent.post("/alliance/requests/decline")
			.send({ userId: player.user.id })).status)
			.toBe(404);
		expect((await leader.agent.post("/alliance/requests/decline")
			.send({ userId: "x" })).status)
			.toBe(400);
		expect(await until(() => notices(player.user.id, "Join request declined"), found => found.length > 0))
			.toHaveLength(1);
		expect((await prisma.user.findUniqueOrThrow({ where: { id: player.user.id } })).allianceId)
			.toBeNull();
		expect((await ask(player, allianceId)).status)
			.toBe(200);
	});

	it("refuses a member of an alliance, a removed player, a suspended account, bad text and a missing alliance", async () => {
		const { leader, member, allianceId } = await allianceWithMember();
		const other = await allianceWithMember();
		expect((await ask(member, other.allianceId)).status)
			.toBe(409);

		await leader.agent.post("/alliance/ban")
			.send({ bannedUserId: member.user.id });
		const removed = await ask(member, allianceId);
		expect(removed.status)
			.toBe(403);
		expect(removed.body.error)
			.toBe("You cannot ask to join this alliance");

		const player = await signedIn();
		expect((await ask(player, 999_999)).status)
			.toBe(404);
		expect((await player.agent.post("/alliances/abc/requests")).status)
			.toBe(400);
		expect((await ask(player, allianceId, "x".repeat(201))).status)
			.toBe(400);
		expect((await ask(player, allianceId, "fucking let me in")).status)
			.toBe(400);
		expect((await ask(player, allianceId, 7)).status)
			.toBe(400);
		await prisma.user.update({ where: { id: player.user.id }, data: { banned: true } });
		expect((await ask(player, allianceId)).status)
			.toBe(403);
		expect(await prisma.allianceJoinRequest.count({ where: { allianceId } }))
			.toBe(0);
	});

	it("a leader turns requests off; open ones stay and can be answered", async () => {
		const { leader, allianceId } = await allianceWithMember();
		const early = await signedIn();
		await ask(early, allianceId);
		expect((await leader.agent.put("/alliance/requests/settings")
			.send({ acceptRequests: "no" })).status)
			.toBe(400);
		const off = await leader.agent.put("/alliance/requests/settings")
			.send({ acceptRequests: false });
		expect(off.body)
			.toEqual({ success: true, acceptRequests: false });
		const late = await signedIn();
		const refused = await ask(late, allianceId);
		expect(refused.status)
			.toBe(403);
		expect(refused.body.error)
			.toBe("This alliance does not accept join requests");
		expect((await leader.agent.get("/alliance")).body.acceptRequests)
			.toBe(false);
		expect((await leader.agent.get("/alliance/requests")).body.requests)
			.toHaveLength(1);
		expect((await agent()).get(`/alliances/${allianceId}`)
			.then(res => res.body.acceptRequests)).resolves.toBe(false);
	});

	it("a player has 3 open requests at most, also when four arrive at once", async () => {
		const alliances = await Promise.all(Array.from({ length: 5 }, async () => (await allianceWithMember()).allianceId));
		const player = await signedIn();
		const answers = await Promise.all(alliances.slice(0, 4)
			.map(id => ask(player, id)));
		expect(answers.map(res => res.status)
			.sort())
			.toEqual([200, 200, 200, 409]);
		const fifth = await ask(player, alliances[4]!);
		expect(fifth.status)
			.toBe(409);
		expect(fifth.body.error)
			.toBe("You have 3 open join requests. Withdraw one first");
		expect(await prisma.allianceJoinRequest.count({ where: { userId: player.user.id } }))
			.toBe(REQUEST_MAX_OPEN);
	});

	it("joining anywhere removes the player's other requests; a late approval fails cleanly", async () => {
		const a = await allianceWithMember();
		const b = await allianceWithMember();
		const player = await signedIn();
		await ask(player, a.allianceId);
		await ask(player, b.allianceId);
		await joinVia(player.agent, await inviteFor(b.leader.agent));
		expect(await prisma.allianceJoinRequest.count({ where: { userId: player.user.id } }))
			.toBe(0);
		expect((await a.leader.agent.post("/alliance/requests/approve")
			.send({ userId: player.user.id })).status)
			.toBe(404);

		// A request that outlived the join (written straight to the table): 409, and it goes.
		await prisma.allianceJoinRequest.create({ data: { allianceId: a.allianceId, userId: player.user.id } });
		const late = await a.leader.agent.post("/alliance/requests/approve")
			.send({ userId: player.user.id });
		expect(late.status)
			.toBe(409);
		expect(late.body.error)
			.toBe("This player joined another alliance");
		expect(await prisma.allianceJoinRequest.count({ where: { userId: player.user.id } }))
			.toBe(0);
		expect((await prisma.user.findUniqueOrThrow({ where: { id: player.user.id } })).allianceId)
			.toBe(b.allianceId);
	});

	it("two leaders approving at once let the player in once", async () => {
		const { leader, member, allianceId } = await allianceWithMember();
		await leader.agent.post("/alliance/give-admin")
			.send({ promotedUserId: member.user.id });
		const player = await signedIn();
		await ask(player, allianceId);
		const answers = await Promise.all([leader, member].map(who => who.agent.post("/alliance/requests/approve")
			.send({ userId: player.user.id })));
		expect(answers.map(res => res.status)
			.sort())
			.toEqual([200, 404]);
		expect(await prisma.allianceActivity.count({ where: { allianceId, kind: "request-approved" } }))
			.toBe(1);
	});

	it("an alliance that is gone takes its requests along", async () => {
		const leader = await signedIn();
		const allianceId = await createAllianceVia(leader.agent);
		const player = await signedIn();
		await ask(player, allianceId);
		await leader.agent.post("/alliance/leave");
		expect(await prisma.allianceJoinRequest.count({ where: { allianceId } }))
			.toBe(0);
		expect((await player.agent.get("/alliance/requests/mine")).body.requests)
			.toEqual([]);
	});
});

describe("public alliance page", () => {
	it("answers without a session with public fields only", async () => {
		const { leader, member, allianceId } = await allianceWithMember();
		await prisma.alliance.update({ where: { id: allianceId }, data: { pixelsPainted: 60_000, hqLatitude: 10, hqLongitude: 20 } });
		// 900 lifetime pixels, of which 120 were painted in this alliance.
		await prisma.user.update({ where: { id: member.user.id }, data: { pixelsPainted: 900, nickname: "Shown Name" } });
		const timePeriod = new Date("2026-09-01T00:00:00.000Z");
		await prisma.userRegionStats.createMany({
			data: [
				{ userId: member.user.id, regionCityId: 1, regionCountryId: 1, allianceId, timePeriod, pixelsPainted: 100 },
				{ userId: member.user.id, regionCityId: 2, regionCountryId: 1, allianceId, timePeriod, pixelsPainted: 20 },
				{ userId: member.user.id, regionCityId: 1, regionCountryId: 1, allianceId: 0, timePeriod, pixelsPainted: 780 }
			]
		});
		await fund(allianceId, 777);
		const res = await (await agent()).get(`/alliances/${allianceId}`);
		expect(res.status)
			.toBe(200);
		expect(res.headers["cache-control"])
			.toBe("public, max-age=60");
		expect(res.body)
			.toEqual({
				id: allianceId,
				name: expect.any(String),
				description: "",
				avatarHash: null,
				bannerHash: null,
				level: 3,
				members: 2,
				pixelsPainted: 60_000,
				rank: 1,
				createdAt: expect.any(String),
				// Not paid to be shown on the map: the place stays private.
				hq: null,
				acceptRequests: true,
				topMembers: [
					{ id: member.user.id, name: "Shown Name", pixelsPainted: 120 },
					{ id: leader.user.id, name: leader.user.name, pixelsPainted: 0 }
				],
				regions: []
			});
		expectNoPrivateKeys(res.body);
		expect(JSON.stringify(res.body)).not.toContain("777");
	});

	it("shows the headquarters only when it is public, and ten members at most", async () => {
		const { allianceId } = await allianceWithMember();
		await prisma.alliance.update({ where: { id: allianceId }, data: { hqLatitude: 10, hqLongitude: 20 } });
		await prisma.allianceExtra.upsert({ where: { allianceId }, create: { allianceId, hqPublic: true }, update: { hqPublic: true } });
		await addMembers(allianceId, 15);
		const res = await (await agent()).get(`/alliances/${allianceId}`);
		expect(res.body.hq)
			.toEqual({ latitude: 10, longitude: 20 });
		expect(res.body.topMembers)
			.toHaveLength(10);
		expect(res.body.members)
			.toBe(17);
	});

	it("answers 404 for an unknown or malformed id", async () => {
		const anonymous = await agent();
		for (const id of ["999999", "0", "abc", "1e3", "-1"]) {
			expect((await anonymous.get(`/alliances/${id}`)).status, id)
				.toBe(404);
		}
		// The headquarters list keeps its address.
		expect((await anonymous.get("/alliances/hq")).status)
			.toBe(200);
	});

	it("has a link preview with public fields", async () => {
		const { allianceId } = await allianceWithMember();
		const name = (await prisma.alliance.findUniqueOrThrow({ where: { id: allianceId } })).name;
		const preview = await buildLinkPreview(prisma, "https://example.org", `/alliance/${allianceId}`, new URLSearchParams());
		expect(preview)
			.toMatchObject({ title: name, url: `https://example.org/alliance/${allianceId}`, image: null });
		expect(preview.description)
			.toContain("2 members");
	});
});

describe("alliance template on the member's map", () => {
	it("sends the placement and remembers the member's choice to hide it until they leave", async () => {
		const { leader, member, allianceId } = await allianceWithMember();
		expect((await member.agent.get("/alliance/template/placement")).body)
			.toEqual({ template: null, hidden: false });
		const png = solidPng(2, 2, [255, 0, 0, 255]);
		await prisma.allianceTemplate.create({
			data: { allianceId, name: "Flag", imageMime: "image/png", image: new Uint8Array(png), imageHash: "a".repeat(64), naturalW: 2, naturalH: 2, gx: 5, gy: 6, w: 2, h: 2, setByUserId: leader.user.id }
		});
		const placed = await member.agent.get("/alliance/template/placement");
		expect(placed.body)
			.toEqual({
				template: { name: "Flag", gx: 5, gy: 6, w: 2, h: 2, naturalW: 2, naturalH: 2, imageHash: "a".repeat(64), imageMime: "image/png", setAt: expect.any(String) },
				hidden: false
			});
		expect((await member.agent.put("/alliance/template/hidden")
			.send({ hidden: "yes" })).status)
			.toBe(400);
		expect((await member.agent.put("/alliance/template/hidden")
			.send({ hidden: true })).body)
			.toEqual({ success: true, hidden: true });
		expect((await member.agent.get("/alliance/template/placement")).body.hidden)
			.toBe(true);
		expect((await leader.agent.get("/alliance/template/placement")).body.hidden)
			.toBe(false);

		// Removing the template writes the feed row; leaving forgets the choice.
		expect((await leader.agent.delete("/alliance/template")).status)
			.toBe(200);
		expect((await kinds(allianceId)).at(-1))
			.toBe("template-removed");
		await member.agent.post("/alliance/leave");
		expect(await prisma.allianceMemberPref.count({ where: { userId: member.user.id } }))
			.toBe(0);
	});
});
