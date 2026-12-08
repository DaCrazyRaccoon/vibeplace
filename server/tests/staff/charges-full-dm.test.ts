import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { agent } from "../helpers/app.js";
import { invalidateEventCache } from "../../src/services/game-event.js";
import { createPainter, nextTile, NO_RECHARGE_COOLDOWN_MS, paint, type Painter } from "../paint/helpers.js";
import { liveProbe, prisma, setupDb, UserRole } from "./helpers.js";

/**
 * The opt-in "charges are full" Discord DM: the player's switch
 * (POST /me/charges-full-dm) and the outside bot's claim route
 * (POST /bot/charges-full/claim, services/charges-full.ts).
 */

const KEY = "test-bot-key-0123456789-abcdefghijklmnop";
/** One charge per millisecond: a painter is full again at once. */
const FAST_MS = 1;

let nextDiscordId = 200_000_000_000_000_000n;
function discordId(): string {
	nextDiscordId += 1n;
	return String(nextDiscordId);
}

async function claim(body: unknown = {}, key: string | null = KEY) {
	const req = (await agent()).post("/bot/charges-full/claim");
	return (key === null ? req : req.set("Authorization", `Bearer ${key}`)).send(body as object);
}

/** The players of one claim, by user id. */
async function claimedIds(): Promise<number[]> {
	const res = await claim();
	expect(res.status).toBe(200);
	return (res.body.players as { userId: number }[]).map(player => player.userId);
}

const stored = (id: number) => prisma.user.findUniqueOrThrow({ where: { id } });
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function linkedPainter(options: Parameters<typeof createPainter>[0] = {}): Promise<Painter & { discordId: string }> {
	const painter = await createPainter(options);
	const id = discordId();
	await prisma.user.update({ where: { id: painter.user.id }, data: { discordUserId: id } });
	return { ...painter, discordId: id };
}

/** A linked painter with the switch on (through the route). */
async function optedIn(options: Parameters<typeof createPainter>[0] = {}) {
	const painter = await linkedPainter(options);
	const res = await painter.agent.post("/me/charges-full-dm")
		.send({ enabled: true });
	expect(res.status).toBe(200);
	return painter;
}

/** Paints one pixel through the real route, then lets the charges refill at once. */
async function paintAndRefill(painter: Painter) {
	// Not the same millisecond as the switch or the last claim.
	await pause(5);
	const res = await paint(painter.agent, nextTile(), [5], [1, 1]);
	expect(res.status).toBe(200);
	await prisma.user.update({ where: { id: painter.user.id }, data: { chargesCooldownMs: FAST_MS } });
	await pause(20);
}

describe("charges-full Discord DM", () => {
	beforeAll(async () => {
		await setupDb();
		invalidateEventCache();
	});

	beforeEach(async () => {
		process.env["BOT_API_KEY"] = KEY;
		// Each test claims for its own players only.
		await prisma.user.updateMany({ where: { chargesFullDm: true }, data: { chargesFullDm: false } });
	});

	afterAll(() => {
		process.env["BOT_API_KEY"] = "";
	});

	describe("POST /me/charges-full-dm", () => {
		it("is off by default and needs a session and a boolean", async () => {
			const { agent: a, user } = await linkedPainter();
			expect((await a.get("/me")).body.chargesFullDm).toBe(false);
			expect(await stored(user.id)).toMatchObject({ chargesFullDm: false, chargesFullNotifiedAt: null });
			expect((await (await agent()).post("/me/charges-full-dm")
				.send({ enabled: true })).status).toBe(401);
			for (const body of [{}, { enabled: "yes" }, { enabled: 1 }]) {
				expect((await a.post("/me/charges-full-dm")
					.send(body)).status).toBe(400);
			}
			expect((await stored(user.id)).chargesFullDm).toBe(false);
		});

		it("turns on for a linked account, stamps the time, and turns off again", async () => {
			const { agent: a, user } = await linkedPainter();
			const before = Date.now();
			const on = await a.post("/me/charges-full-dm")
				.send({ enabled: true });
			expect(on.status).toBe(200);
			expect(on.body).toEqual({ success: true, chargesFullDm: true });
			expect((await a.get("/me")).body.chargesFullDm).toBe(true);
			const row = await stored(user.id);
			expect(row.chargesFullDm).toBe(true);
			expect(row.chargesFullNotifiedAt!.getTime()).toBeGreaterThanOrEqual(before - 1000);

			const off = await a.post("/me/charges-full-dm")
				.send({ enabled: false });
			expect(off.body).toEqual({ success: true, chargesFullDm: false });
			expect((await a.get("/me")).body.chargesFullDm).toBe(false);
		});

		it("refuses to turn on without a Discord link, or with the bot feature off", async () => {
			const unlinked = await createPainter();
			const res = await unlinked.agent.post("/me/charges-full-dm")
				.send({ enabled: true });
			expect(res.status).toBe(400);
			expect(res.body).toEqual({ error: "Link your Discord account first", status: 400 });
			expect((await stored(unlinked.user.id)).chargesFullDm).toBe(false);
			// Off is always allowed.
			expect((await unlinked.agent.post("/me/charges-full-dm")
				.send({ enabled: false })).status).toBe(200);

			const linked = await linkedPainter();
			process.env["BOT_API_KEY"] = "";
			const off = await linked.agent.post("/me/charges-full-dm")
				.send({ enabled: true });
			expect(off.status).toBe(503);
			expect(off.body).toEqual({ error: "Discord linking is not configured", status: 503 });
			expect((await stored(linked.user.id)).chargesFullDm).toBe(false);
		});

		it("is switched off by the player's unlink and by the bot's unlink", async () => {
			const first = await optedIn();
			expect((await first.agent.post("/discord/unlink")).status).toBe(200);
			expect(await stored(first.user.id)).toMatchObject({ chargesFullDm: false, discordUserId: null });

			const second = await optedIn();
			const res = await (await agent()).post("/bot/unlink")
				.set("Authorization", `Bearer ${KEY}`)
				.send({ discordUserId: second.discordId });
			expect(res.status).toBe(200);
			expect(await stored(second.user.id)).toMatchObject({ chargesFullDm: false, discordUserId: null });
		});
	});

	describe("POST /bot/charges-full/claim", () => {
		it("is behind the bot key and checks the limit", async () => {
			expect((await claim({}, null)).status).toBe(401);
			expect((await claim({}, "wrong")).status).toBe(401);
			process.env["BOT_API_KEY"] = "";
			expect((await claim()).status).toBe(404);
			process.env["BOT_API_KEY"] = KEY;
			for (const limit of [0, -1, 1.5, "10"]) {
				expect((await claim({ limit })).status).toBe(400);
			}
			const ok = await claim({ limit: 5000 });
			expect(ok.status).toBe(200);
			expect(ok.body).toEqual({ players: [] });
		});

		it("returns a full player once, and again only after they paint and refill", async () => {
			const painter = await optedIn({ nickname: "Nick", maxCharges: 30, currentCharges: 30 });
			// Full, but nothing was spent since the switch went on.
			expect(await claimedIds()).toEqual([]);

			await paintAndRefill(painter);
			const res = await claim();
			expect(res.status).toBe(200);
			expect(res.body).toEqual({
				players: [{ userId: painter.user.id, discordUserId: painter.discordId, name: "Nick", charges: 30, maxCharges: 30 }]
			});
			expect(await claimedIds()).toEqual([]);
			expect(await claimedIds()).toEqual([]);

			await paintAndRefill(painter);
			expect(await claimedIds()).toEqual([painter.user.id]);
			expect(await claimedIds()).toEqual([]);
		});

		it("honours the limit and keeps the rest for the next call", async () => {
			const a = await optedIn();
			const b = await optedIn();
			await paintAndRefill(a);
			await paintAndRefill(b);
			const first = await claim({ limit: 1 });
			expect(first.body.players).toHaveLength(1);
			const second = await claim({ limit: 1 });
			expect(second.body.players).toHaveLength(1);
			expect([first.body.players[0].userId, second.body.players[0].userId].sort()).toEqual([a.user.id, b.user.id].sort());
			expect(await claimedIds()).toEqual([]);
		});

		it("counts the refill under way when the switch goes on, once", async () => {
			const painter = await linkedPainter({ maxCharges: 30, currentCharges: 30 });
			expect((await paint(painter.agent, nextTile(), [5], [1, 1])).status).toBe(200);
			expect((await painter.agent.post("/me/charges-full-dm")
				.send({ enabled: true })).status).toBe(200);
			expect((await stored(painter.user.id)).chargesFullNotifiedAt).toBeNull();
			expect(await claimedIds()).toEqual([]);

			await prisma.user.update({ where: { id: painter.user.id }, data: { chargesCooldownMs: FAST_MS } });
			await pause(20);
			expect(await claimedIds()).toEqual([painter.user.id]);
			expect(await claimedIds()).toEqual([]);
		});

		it("leaves out a player who is not yet full", async () => {
			const painter = await optedIn();
			await pause(5);
			expect((await paint(painter.agent, nextTile(), [5], [1, 1])).status).toBe(200);
			expect((await stored(painter.user.id)).chargesCooldownMs).toBe(NO_RECHARGE_COOLDOWN_MS);
			expect(await claimedIds()).toEqual([]);
		});

		it("leaves out a player with the switch off, unlinked, banned, timed out or of a blocked role", async () => {
			const off = await linkedPainter();
			await paintAndRefill(off);

			const unlinked = await optedIn();
			await paintAndRefill(unlinked);
			// The link is gone but the switch is still set (a row an older path could leave).
			await prisma.user.update({ where: { id: unlinked.user.id }, data: { discordUserId: null } });

			const banned = await optedIn();
			await paintAndRefill(banned);
			await prisma.user.update({ where: { id: banned.user.id }, data: { banned: true } });

			const timedOut = await optedIn();
			await paintAndRefill(timedOut);
			await prisma.user.update({ where: { id: timedOut.user.id }, data: { timeoutUntil: new Date(Date.now() + 60_000) } });

			const disabled = await optedIn();
			await paintAndRefill(disabled);
			await prisma.user.update({ where: { id: disabled.user.id }, data: { role: UserRole.Disabled } });

			expect(await claimedIds()).toEqual([]);

			// The same player is returned once the ban is lifted.
			await prisma.user.update({ where: { id: banned.user.id }, data: { banned: false } });
			expect(await claimedIds()).toEqual([banned.user.id]);
		});

		it("gives no DM for charges bought above the maximum", async () => {
			const painter = await optedIn({ maxCharges: 30, currentCharges: 60 });
			await paintAndRefill(painter);
			expect((await stored(painter.user.id)).currentCharges).toBe(59);
			expect(await claimedIds()).toEqual([]);
		});

		it("waits while the player has the site open", async () => {
			const painter = await optedIn();
			await paintAndRefill(painter);
			const probe = liveProbe(painter.user.id);
			try {
				expect(await claimedIds()).toEqual([]);
			} finally {
				probe.close();
			}
			expect(await claimedIds()).toEqual([painter.user.id]);
		});
	});
});
