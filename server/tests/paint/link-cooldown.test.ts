import { beforeAll, describe, expect, it, vi } from "vitest";

// The verified intervals are read once, when config/cooldown.ts loads.
vi.hoisted(() => {
	process.env["EMAIL_VERIFIED_COOLDOWN_MS"] = "1000";
});

import { ensureRegion, ensureSystemUsers, prisma, resetDb } from "../helpers/db.js";
import { createPainter, nextTile, paint } from "./helpers.js";
import { accountCooldownMs } from "../../src/config/cooldown.js";

const STORED_MS = 1_000_000;

/** A painter with no charges whose last recharge was 10 s ago: 10 charges at the email interval, none at the stored one. */
async function emptyPainter() {
	return createPainter({ currentCharges: 0, maxCharges: 30, chargesCooldownMs: STORED_MS, chargesLastUpdatedAt: new Date(Date.now() - 10_000) });
}

describe("cooldown tier of a form link", () => {
	beforeAll(async () => {
		await resetDb();
		await ensureSystemUsers();
		await ensureRegion();
	});

	it("is the email interval in the decision", () => {
		expect(accountCooldownMs(STORED_MS, false, false))
			.toBe(STORED_MS);
		expect(accountCooldownMs(STORED_MS, true, false))
			.toBe(1000);
	});

	it("an unlinked account keeps its stored interval", async () => {
		const { agent: a } = await emptyPainter();
		expect((await a.get("/me")).body.charges)
			.toMatchObject({ cooldownMs: STORED_MS });
		expect((await paint(a, nextTile(), [5], [1, 1])).status)
			.toBe(403);
	});

	it("a form link recharges like a verified email in GET /me and in the paint path", async () => {
		const form = await emptyPainter();
		await prisma.userLink.create({ data: { userId: form.user.id } });
		const me = await form.agent.get("/me");
		expect(me.body.charges.cooldownMs)
			.toBe(1000);
		expect(me.body.charges.count)
			.toBeGreaterThanOrEqual(10);
		const res = await paint(form.agent, nextTile(), [5, 5, 5], [1, 1, 2, 2, 3, 3]);
		expect(res.status, res.text)
			.toBe(200);

		const email = await emptyPainter();
		await prisma.user.update({ where: { id: email.user.id }, data: { emailVerified: true } });
		expect((await email.agent.get("/me")).body.charges.cooldownMs)
			.toBe(1000);
	});
});
