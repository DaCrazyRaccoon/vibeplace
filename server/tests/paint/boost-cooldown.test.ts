import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

// The boost settings are read once, when config/cooldown.ts loads.
vi.hoisted(() => {
	process.env["QUIET_BOOST_PLAYERS"] = "11";
	process.env["QUIET_BOOST_FACTOR"] = "0.5";
	process.env["STREAK_BOOST_PERCENT"] = "5";
	process.env["STREAK_BOOST_MAX_DAYS"] = "6";
	process.env["BOOST_FLOOR_MS"] = "1000";
});

import { ensureRegion, ensureSystemUsers, prisma, resetDb } from "../helpers/db.js";
import { createPainter, nextTile, paint } from "./helpers.js";
import { currentQuietFactor, setQuietFactor } from "../../src/config/cooldown.js";
import { refreshQuietBoost } from "../../src/services/quiet-boost.js";
import { dayKey, previousDay } from "../../src/services/streak.js";

const STORED_MS = 20_000;

/** A painter with no charges whose last recharge was `secondsAgo` ago. */
async function emptyPainter(secondsAgo: number) {
	return createPainter({ currentCharges: 0, maxCharges: 30, chargesCooldownMs: STORED_MS, chargesLastUpdatedAt: new Date(Date.now() - secondsAgo * 1000) });
}

describe("quiet-server and streak boosts", () => {
	beforeAll(async () => {
		await resetDb();
		await ensureSystemUsers();
		await ensureRegion();
	});

	afterEach(() => {
		setQuietFactor(1);
	});

	it("the plain interval stands while nothing boosts it", async () => {
		const { agent } = await emptyPainter(10);
		const me = await agent.get("/me");
		expect(me.body.charges.cooldownMs)
			.toBe(STORED_MS);
		expect(me.body.charges.boosts)
			.toEqual({ baseMs: STORED_MS, quietPercent: 0, streakPercent: 0, streakDays: 0, streakStepPercent: 5, streakMaxDays: 6 });
		expect((await paint(agent, nextTile(), [5], [1, 1])).status)
			.toBe(403);
	});

	it("an empty server halves the interval in GET /me and in the paint path", async () => {
		await refreshQuietBoost(prisma);
		expect(currentQuietFactor())
			.toBe(0.5);
		// 10 s at 10 s a charge: one charge, none at the stored 20 s.
		const { agent } = await emptyPainter(10.5);
		const me = await agent.get("/me");
		expect(me.body.charges.cooldownMs)
			.toBe(10_000);
		expect(me.body.charges.boosts)
			.toMatchObject({ baseMs: STORED_MS, quietPercent: 50, streakPercent: 0 });
		const res = await paint(agent, nextTile(), [5], [1, 1]);
		expect(res.status, res.text)
			.toBe(200);
	});

	it("a live streak takes its share off, and a broken one does not", async () => {
		const live = await emptyPainter(15);
		await prisma.userStreak.create({ data: { userId: live.user.id, current: 9, best: 9, lastDay: previousDay(dayKey()) } });
		const me = await live.agent.get("/me");
		// 6 days count: 20 s x 0.7.
		expect(me.body.charges.cooldownMs)
			.toBe(14_000);
		expect(me.body.charges.boosts)
			.toMatchObject({ quietPercent: 0, streakPercent: 30, streakDays: 9 });
		// 15 s: one charge at 14 s, none at 20 s.
		const res = await paint(live.agent, nextTile(), [5], [1, 1]);
		expect(res.status, res.text)
			.toBe(200);

		const broken = await emptyPainter(15);
		await prisma.userStreak.create({ data: { userId: broken.user.id, current: 9, best: 9, lastDay: previousDay(previousDay(dayKey())) } });
		expect((await broken.agent.get("/me")).body.charges.cooldownMs)
			.toBe(STORED_MS);
		expect((await paint(broken.agent, nextTile(), [5], [1, 1])).status)
			.toBe(403);
	});

	it("stores the charges at the old interval before the multiplier changes", async () => {
		// 100 s at the plain 20 s: 5 charges. The boost that starts now must not turn them into 10.
		const { agent, user } = await emptyPainter(100);
		await refreshQuietBoost(prisma);
		expect(currentQuietFactor())
			.toBe(0.5);
		const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
		expect(row.currentCharges)
			.toBeGreaterThanOrEqual(5);
		expect(row.currentCharges)
			.toBeLessThan(5.5);
		expect(Date.now() - row.chargesLastUpdatedAt.getTime())
			.toBeLessThan(5000);
		const me = await agent.get("/me");
		expect(me.body.charges.count)
			.toBeLessThan(6);
		expect(me.body.charges.cooldownMs)
			.toBe(10_000);
	});
});
