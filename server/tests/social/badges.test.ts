import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { agent } from "../helpers/app.js";
import { login } from "../helpers/session.js";
import { badgeFields, milestoneFor, MILESTONES, resetBadgeCache, topPainterId } from "../../src/services/badges.js";
import { createUser, paintPixels, prisma, setupDb, UserRole } from "../staff/helpers.js";

/**
 * Milestone badges and the top painter badge (services/badges.ts): the
 * fields on the site's player cards and the Discord bot's GET /bot/badges.
 */

const KEY = "test-bot-key-0123456789-abcdefghijklmnop";
let nextDiscordId = 200_000_000_000_000_000n;

async function player(pixelsPainted: number, extra: { role?: UserRole; banned?: boolean; linked?: boolean } = {}) {
	const user = await createUser({ pixelsPainted, role: extra.role, banned: extra.banned });
	let discordUserId: string | null = null;
	if (extra.linked) {
		nextDiscordId += 1n;
		discordUserId = String(nextDiscordId);
		await prisma.user.update({ where: { id: user.id }, data: { discordUserId } });
	}
	return { ...user, discordUserId };
}

async function botGet(url: string, key: string | null = KEY) {
	const req = (await agent()).get(url);
	return key === null ? req : req.set("Authorization", `Bearer ${key}`);
}

describe("badges", () => {
	beforeEach(async () => {
		process.env["BOT_API_KEY"] = KEY;
		await setupDb();
		resetBadgeCache();
	});

	afterAll(() => {
		process.env["BOT_API_KEY"] = "";
	});

	describe("the ladder", () => {
		it("rises and goes far above the top player of today", () => {
			expect([...MILESTONES].sort((a, b) => a - b)).toEqual([...MILESTONES]);
			expect(new Set(MILESTONES).size).toBe(MILESTONES.length);
			expect(MILESTONES[0]).toBe(1_000);
			expect(MILESTONES.at(-1)).toBe(100_000_000);
		});

		it("gives the highest milestone reached", () => {
			expect(milestoneFor(0)).toBeNull();
			expect(milestoneFor(999)).toBeNull();
			expect(milestoneFor(1_000)).toBe(1_000);
			expect(milestoneFor(499_999)).toBe(100_000);
			expect(milestoneFor(11_780_000)).toBe(10_000_000);
			expect(milestoneFor(2_000_000_000)).toBe(100_000_000);
		});

		it("leaves out the fields a player has not earned", () => {
			expect(badgeFields(5, 10, 7)).toEqual({});
			expect(badgeFields(5, 10_000, 7)).toEqual({ milestone: 10_000 });
			expect(badgeFields(7, 10, 7)).toEqual({ topPainter: true });
			expect(badgeFields(7, 10, null)).toEqual({});
		});
	});

	describe("the top painter", () => {
		it("is the head of the all-time board: staff included, the lower id on a tie", async () => {
			expect(await topPainterId()).toBeNull();
			const first = await player(5_000, { role: UserRole.Moderator });
			await player(5_000);
			await player(0);
			resetBadgeCache();
			expect(await topPainterId()).toBe(first.id);
			const admin = await player(9_000_000, { role: UserRole.Admin });
			resetBadgeCache();
			expect(await topPainterId())
				.toBe(admin.id);
		});

		it("is kept for a minute", async () => {
			const first = await player(5_000);
			expect(await topPainterId()).toBe(first.id);
			await player(6_000);
			expect(await topPainterId()).toBe(first.id);
			expect(await topPainterId(Date.now() + 61_000)).not.toBe(first.id);
		});
	});

	describe("player cards", () => {
		it("GET /me carries the player's own badges", async () => {
			const top = await player(2_600_000);
			const small = await player(500);
			const a = await agent();
			await login(a, top.name, top.password);
			const mine = (await a.get("/me")).body;
			expect(mine.milestone).toBe(2_500_000);
			expect(mine.topPainter).toBe(true);

			const b = await agent();
			await login(b, small.name, small.password);
			const theirs = (await b.get("/me")).body;
			expect(theirs).not.toHaveProperty("milestone");
			expect(theirs).not.toHaveProperty("topPainter");
		});

		it("the all-time player board carries the badges of each row", async () => {
			const top = await player(1_200_000);
			const second = await player(10_500);
			const third = await player(40);
			const res = await (await agent()).get("/leaderboard/player/all-time");
			expect(res.status).toBe(200);
			const byId = new Map((res.body as { id: number }[]).map(row => [row.id, row]));
			expect(byId.get(top.id)).toMatchObject({ milestone: 1_000_000, topPainter: true });
			expect(byId.get(second.id)).toMatchObject({ milestone: 10_000 });
			expect(byId.get(second.id)).not.toHaveProperty("topPainter");
			expect(byId.get(third.id)).not.toHaveProperty("milestone");
		});

		it("the painter of a pixel carries badges; a suspended painter does not", async () => {
			const top = await player(100_000);
			const banned = await player(900_000, { banned: true });
			await paintPixels({ userId: top.id, tileX: 3, tileY: 4, pixels: [{ x: 1, y: 1 }] });
			await paintPixels({ userId: banned.id, tileX: 3, tileY: 4, pixels: [{ x: 2, y: 2 }] });
			const anon = await agent();
			const mine = await anon.get("/s0/pixel/3/4")
				.query({ x: 1, y: 1 });
			expect(mine.body.paintedBy).toMatchObject({ id: top.id, milestone: 100_000 });
			const theirs = await anon.get("/s0/pixel/3/4")
				.query({ x: 2, y: 2 });
			expect(theirs.body.paintedBy.id).toBe(-1);
			expect(theirs.body.paintedBy).not.toHaveProperty("milestone");
			expect(theirs.body.paintedBy).not.toHaveProperty("topPainter");
		});
	});

	describe("GET /bot/badges", () => {
		it("needs the bot key", async () => {
			expect((await botGet("/bot/badges", null)).status).toBe(401);
			expect((await botGet("/bot/badges", "wrong-key-0123456789-abcdefghijklmnopq")).status).toBe(401);
			expect((await botGet("/bot/badges/200000000000000001", null)).status).toBe(401);
			process.env["BOT_API_KEY"] = "";
			expect((await botGet("/bot/badges")).status).toBe(404);
		});

		it("lists the ladder, the top painter and the linked players with a milestone", async () => {
			const top = await player(11_780_000);
			const linked = await player(520_000, { linked: true });
			await player(999, { linked: true });
			await player(50_000);
			await player(70_000, { linked: true, banned: true });
			await player(70_000, { linked: true, role: UserRole.Disabled });
			const staff = await player(30_000, { linked: true, role: UserRole.Moderator });

			const res = await botGet("/bot/badges");
			expect(res.status).toBe(200);
			expect(res.body.milestones).toEqual([...MILESTONES]);
			expect(res.body.topPainter).toEqual({ userId: top.id, name: top.name, pixelsPainted: 11_780_000, discordUserId: null });
			expect(res.body.players).toEqual([
				{ userId: linked.id, discordUserId: linked.discordUserId, pixelsPainted: 520_000, milestone: 500_000 },
				{ userId: staff.id, discordUserId: staff.discordUserId, pixelsPainted: 30_000, milestone: 10_000 }
			]);
			expect(res.body.next).toBeNull();
			expect(typeof res.body.now).toBe("string");
		});

		it("answers null for the top painter when nobody painted", async () => {
			const res = await botGet("/bot/badges");
			expect(res.body.topPainter).toBeNull();
			expect(res.body.players).toEqual([]);
		});

		it("pages by user id", async () => {
			const a = await player(1_000, { linked: true });
			const b = await player(2_000, { linked: true });
			const c = await player(3_000, { linked: true });
			const first = await botGet("/bot/badges?limit=2");
			expect(first.body.players.map((p: { userId: number }) => p.userId)).toEqual([a.id, b.id]);
			expect(first.body.next).toBe(b.id);
			const second = await botGet(`/bot/badges?limit=2&after=${first.body.next}`);
			expect(second.body.players.map((p: { userId: number }) => p.userId)).toEqual([c.id]);
			expect(second.body.next).toBeNull();
		});

		it("refuses a bad page", async () => {
			expect((await botGet("/bot/badges?limit=0")).status).toBe(400);
			expect((await botGet("/bot/badges?limit=1001")).status).toBe(400);
			expect((await botGet("/bot/badges?after=x")).status).toBe(400);
		});

		it("answers for one linked player", async () => {
			const top = await player(2_500_000, { linked: true });
			const small = await player(10, { linked: true });
			const banned = await player(5_000, { linked: true, banned: true });
			expect((await botGet(`/bot/badges/${top.discordUserId}`)).body).toEqual({
				userId: top.id, discordUserId: top.discordUserId, pixelsPainted: 2_500_000, milestone: 2_500_000, topPainter: true
			});
			expect((await botGet(`/bot/badges/${small.discordUserId}`)).body).toEqual({
				userId: small.id, discordUserId: small.discordUserId, pixelsPainted: 10, milestone: null, topPainter: false
			});
			expect((await botGet(`/bot/badges/${banned.discordUserId}`)).status).toBe(404);
			expect((await botGet("/bot/badges/299999999999999999")).status).toBe(404);
			expect((await botGet("/bot/badges/abc")).status).toBe(400);
		});
	});
});
