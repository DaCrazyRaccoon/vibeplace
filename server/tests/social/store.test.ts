import { beforeAll, describe, expect, it, vi } from "vitest";
import { agent } from "../helpers/app.js";
import { ensureRegion, ensureSystemUsers, prisma, resetDb } from "../helpers/db.js";
import { WplaceBitMap } from "../../src/utils/bitmap.js";
import { invalidateEventCache } from "../../src/services/game-event.js";
import { signedIn } from "./helpers.js";

beforeAll(async () => {
	await resetDb();
	await ensureSystemUsers();
	await ensureRegion();
});

const BAD = { error: "Bad Request", status: 400 };

async function flagsOf(userId: number): Promise<WplaceBitMap> {
	const row = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
	return row.flagsBitmap
		? WplaceBitMap.fromBase64(Buffer.from(row.flagsBitmap).toString("base64"))
		: new WplaceBitMap();
}

describe("POST /purchase — request validation", () => {
	it("answers 401 without a session", async () => {
		const res = await (await agent()).post("/purchase").send({ product: { id: 70 } });
		expect(res.status).toBe(401);
	});

	it("answers 400 Bad Request when product or product.id is missing", async () => {
		const { agent: a } = await signedIn({ droplets: 10_000 });
		for (const body of [{}, { product: null }, { product: {} }, { product: "70" }, { product: 70 }]) {
			const res = await a.post("/purchase").send(body);
			expect(res.status).toBe(400);
			expect(res.body).toEqual(BAD);
		}
	});

	it("answers 400 Bad Request for a non-positive-integer product id", async () => {
		const { agent: a } = await signedIn({ droplets: 10_000 });
		for (const id of ["abc", -1, 1.5, "1e1000"]) {
			const res = await a.post("/purchase").send({ product: { id } });
			expect(res.status).toBe(400);
			expect(res.body).toEqual(BAD);
		}
	});

	it("answers 400 Invalid item for an unknown product id", async () => {
		const { agent: a } = await signedIn({ droplets: 10_000 });
		const res = await a.post("/purchase").send({ product: { id: 99 } });
		expect(res.status).toBe(400);
		expect(res.body).toEqual({ error: "Invalid item", status: 400 });
	});

	it("accepts the product id as a numeric string", async () => {
		const { user, agent: a } = await signedIn({ droplets: 500 });
		const res = await a.post("/purchase").send({ product: { id: "70" } });
		expect(res.status).toBe(200);
		const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
		expect(row.droplets).toBe(0);
	});

	it("answers 400 Bad Request for an invalid amount (string, 0, fraction, negative)", async () => {
		const { user, agent: a } = await signedIn({ droplets: 10_000 });
		for (const amount of ["2", 0, 1.5, -1]) {
			const res = await a.post("/purchase").send({ product: { id: 70, amount } });
			expect(res.status).toBe(400);
			expect(res.body).toEqual(BAD);
		}
		const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
		expect(row.droplets).toBe(10_000);
	});

	it("treats a null amount as 1", async () => {
		const { user, agent: a } = await signedIn({ droplets: 600 });
		const res = await a.post("/purchase").send({ product: { id: 70, amount: null } });
		expect(res.status).toBe(200);
		const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
		expect(row.droplets).toBe(100);
	});

	it("answers 403 Forbidden and changes nothing when droplets are insufficient", async () => {
		const { user, agent: a } = await signedIn({ droplets: 499 });
		const res = await a.post("/purchase").send({ product: { id: 70 } });
		expect(res.status).toBe(403);
		expect(res.body).toEqual({ error: "Forbidden", status: 403 });
		const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
		expect(row.droplets).toBe(499);
		expect(row.maxCharges).toBe(30);
	});

	it("checks the total (price × amount) against the balance", async () => {
		const { agent: a } = await signedIn({ droplets: 999 });
		const res = await a.post("/purchase").send({ product: { id: 70, amount: 2 } });
		expect(res.status).toBe(403);
	});

	it("accepts a text/plain body that carries JSON (the frontend never sets a JSON content type)", async () => {
		const { user, agent: a } = await signedIn({ droplets: 500 });
		const res = await a.post("/purchase")
			.set("Content-Type", "text/plain")
			.send(JSON.stringify({ product: { id: 70 } }));
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ success: true });
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).droplets).toBe(0);
	});

	it("only one of several concurrent purchases succeeds on one balance (Batch 3, BUG-4/D25)", async () => {
		const { user, agent: a } = await signedIn({ droplets: 500 });
		const results = await Promise.all(Array.from({ length: 5 }, () => a.post("/purchase").send({ product: { id: 70 } })));
		const statuses = results.map(r => r.status).sort();
		expect(statuses).toEqual([200, 403, 403, 403, 403]);
		const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
		expect(row.droplets).toBe(0);
		expect(row.maxCharges).toBe(35);
	});

	it("an unexpected error during a purchase answers 500, not 403 (Batch 3, BUG-34j)", async () => {
		const { user, agent: a } = await signedIn({ droplets: 500 });
		const spy = vi.spyOn(prisma, "$transaction").mockRejectedValueOnce(new Error("db down"));
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		try {
			const res = await a.post("/purchase").send({ product: { id: 70 } });
			expect(res.status).toBe(500);
			expect(res.body).toEqual({ error: "Internal Server Error", status: 500 });
		} finally {
			spy.mockRestore();
			errorSpy.mockRestore();
		}
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).droplets).toBe(500);
	});
});

describe("POST /purchase — product 70 (+5 max charges, 500 droplets)", () => {
	it("deducts 500 and raises maxCharges by 5", async () => {
		const { user, agent: a } = await signedIn({ droplets: 1200, maxCharges: 30, currentCharges: 30 });
		const res = await a.post("/purchase").send({ product: { id: 70 } });
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ success: true });
		const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
		expect(row.droplets).toBe(700);
		expect(row.maxCharges).toBe(35);
		expect(row.currentCharges).toBe(30);
	});

	it("scales with amount", async () => {
		const { user, agent: a } = await signedIn({ droplets: 1500, maxCharges: 30 });
		const res = await a.post("/purchase").send({ product: { id: 70, amount: 3 } });
		expect(res.status).toBe(200);
		const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
		expect(row.droplets).toBe(0);
		expect(row.maxCharges).toBe(45);
	});
});

describe("POST /purchase — product 80 (+30 paint charges, 500 droplets)", () => {
	it("adds 30 charges on top of a full bar (may exceed maxCharges) and stamps chargesLastUpdatedAt", async () => {
		const { user, agent: a } = await signedIn({ droplets: 500, maxCharges: 30, currentCharges: 30 });
		const before = Date.now();
		const res = await a.post("/purchase").send({ product: { id: 80 } });
		expect(res.status).toBe(200);
		const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
		expect(row.droplets).toBe(0);
		expect(row.currentCharges).toBe(60);
		expect(row.maxCharges).toBe(30);
		expect(row.chargesLastUpdatedAt.getTime()).toBeGreaterThanOrEqual(before - 1000);
	});

	it("applies the pending recharge first when the bar is not full", async () => {
		const { user, agent: a } = await signedIn({ droplets: 500, maxCharges: 30, currentCharges: 10 });
		// 150 s at a 30 s cooldown = 5 charges regenerated.
		await prisma.user.update({
			where: { id: user.id },
			data: { chargesCooldownMs: 30_000, chargesLastUpdatedAt: new Date(Date.now() - 150_000) }
		});
		const res = await a.post("/purchase").send({ product: { id: 80 } });
		expect(res.status).toBe(200);
		const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
		expect(row.currentCharges).toBeGreaterThanOrEqual(45);
		expect(row.currentCharges).toBeLessThan(45.5);
	});

	it("scales with amount", async () => {
		const { user, agent: a } = await signedIn({ droplets: 1000, maxCharges: 30, currentCharges: 30 });
		const res = await a.post("/purchase").send({ product: { id: 80, amount: 2 } });
		expect(res.status).toBe(200);
		const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
		expect(row.currentCharges).toBe(90);
		expect(row.droplets).toBe(0);
	});

	it("recharges at the event cooldown while a lower-cooldown event runs (Batch 4, B-17)", async () => {
		const event = await prisma.gameEvent.create({
			data: { title: "Fast", tiles: "[]", locationLat: 0, locationLng: 0, lowerCooldown: true, startsAt: new Date(Date.now() - 60_000), endsAt: new Date(Date.now() + 3_600_000), createdBy: 1 }
		});
		invalidateEventCache();
		try {
			const { user, agent: a } = await signedIn({ droplets: 500, maxCharges: 30, currentCharges: 10 });
			// 10 s at the 2 s event cooldown = 5 charges (the 30 s cooldown gives 0.33).
			await prisma.user.update({
				where: { id: user.id },
				data: { chargesCooldownMs: 30_000, chargesLastUpdatedAt: new Date(Date.now() - 10_000) }
			});
			expect((await a.post("/purchase").send({ product: { id: 80 } })).status).toBe(200);
			const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
			expect(row.currentCharges).toBeGreaterThanOrEqual(45);
			expect(row.currentCharges).toBeLessThan(45.5);
		} finally {
			await prisma.gameEvent.delete({ where: { id: event.id } });
			invalidateEventCache();
		}
	});
});

describe("POST /purchase — product 100 (paid colour, 2000 droplets)", () => {
	it("unlocks the variant bit (variant - 32) and keeps earlier colours", async () => {
		const { user, agent: a } = await signedIn({ droplets: 4000 });
		const res = await a.post("/purchase").send({ product: { id: 100, variant: 40 } });
		expect(res.status).toBe(200);
		let row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
		expect(row.extraColorsBitmap).toBe(1 << 8);
		expect(row.droplets).toBe(2000);
		const res2 = await a.post("/purchase").send({ product: { id: 100, variant: "63" } });
		expect(res2.status).toBe(200);
		row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
		expect(row.extraColorsBitmap).toBe((1 << 8) | (1 << 31));
		expect(row.droplets).toBe(0);
	});

	it("answers 400 for a free colour, an unknown colour or a non-numeric variant, and deducts nothing", async () => {
		const { user, agent: a } = await signedIn({ droplets: 2000 });
		for (const [variant, body] of [
			[31, { error: "This colour is free and needs no purchase", status: 400 }],
			[64, { error: "Unknown colour", status: 400 }],
			["abc", BAD],
			[40.5, BAD]
		] as const) {
			const res = await a.post("/purchase").send({ product: { id: 100, variant } });
			expect(res.status).toBe(400);
			expect(res.body).toEqual(body);
		}
		const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
		expect(row.droplets).toBe(2000);
		expect(row.extraColorsBitmap).toBe(0);
	});

	it("without a variant it answers 400 and charges nothing (Batch 3, BUG-26)", async () => {
		const { user, agent: a } = await signedIn({ droplets: 2000 });
		const res = await a.post("/purchase").send({ product: { id: 100 } });
		expect(res.status).toBe(400);
		expect(res.body).toEqual({ error: "Bad Request", status: 400 });
		const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
		expect(row.droplets).toBe(2000);
		expect(row.extraColorsBitmap).toBe(0);
	});

	it("variant 0 answers 400 and charges nothing", async () => {
		const { user, agent: a } = await signedIn({ droplets: 2000 });
		const res = await a.post("/purchase").send({ product: { id: 100, variant: 0 } });
		expect(res.status).toBe(400);
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).droplets).toBe(2000);
	});

	it("re-buying an owned colour answers 409 and charges nothing (Batch 4, B-18, owner decision Q8l)", async () => {
		const { user, agent: a } = await signedIn({ droplets: 4000 });
		await a.post("/purchase").send({ product: { id: 100, variant: 32 } });
		const res = await a.post("/purchase").send({ product: { id: 100, variant: 32 } });
		expect(res.status).toBe(409);
		expect(res.body).toEqual({ error: "Already owned", status: 409 });
		const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
		expect(row.droplets).toBe(2000);
		expect(row.extraColorsBitmap).toBe(1);
	});

	it("re-buying the owned colour of variant 63 (the sign bit) answers 409 too (Batch 4, B-18)", async () => {
		const { user, agent: a } = await signedIn({ droplets: 4000 });
		expect((await a.post("/purchase").send({ product: { id: 100, variant: 63 } })).status).toBe(200);
		expect((await a.post("/purchase").send({ product: { id: 100, variant: 63 } })).status).toBe(409);
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).droplets).toBe(2000);
	});

	it("an amount above 1 buys the colour once and charges once (Batch 4, B-18)", async () => {
		const { user, agent: a } = await signedIn({ droplets: 5000 });
		const res = await a.post("/purchase").send({ product: { id: 100, variant: 33, amount: 2 } });
		expect(res.status).toBe(200);
		const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
		expect(row.droplets).toBe(3000);
		expect(row.extraColorsBitmap).toBe(1 << 1);
	});
});

describe("POST /purchase — product 110 (flag, 20000 droplets)", () => {
	it("sets the flag bit and keeps previously bought flags", async () => {
		const { user, agent: a } = await signedIn({ droplets: 40_000 });
		const res = await a.post("/purchase").send({ product: { id: 110, variant: 5 } });
		expect(res.status).toBe(200);
		let flags = await flagsOf(user.id);
		expect(flags.get(5)).toBe(true);
		expect(flags.get(4)).toBe(false);
		const res2 = await a.post("/purchase").send({ product: { id: 110, variant: 251 } });
		expect(res2.status).toBe(200);
		flags = await flagsOf(user.id);
		expect(flags.get(5)).toBe(true);
		expect(flags.get(251)).toBe(true);
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).droplets).toBe(0);
	});

	it("answers 400 Bad Request for a variant outside 1..251 and deducts nothing", async () => {
		const { user, agent: a } = await signedIn({ droplets: 20_000 });
		for (const variant of [252, -1, "x", 2.5]) {
			const res = await a.post("/purchase").send({ product: { id: 110, variant } });
			expect(res.status).toBe(400);
			expect(res.body).toEqual(BAD);
		}
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).droplets).toBe(20_000);
	});

	it("variant 0 or a missing variant answers 400 and charges nothing (Batch 3, BUG-26)", async () => {
		const { user, agent: a } = await signedIn({ droplets: 40_000 });
		expect((await a.post("/purchase").send({ product: { id: 110, variant: 0 } })).status).toBe(400);
		expect((await a.post("/purchase").send({ product: { id: 110 } })).status).toBe(400);
		const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
		expect(row.droplets).toBe(40_000);
		expect(row.flagsBitmap).toBeNull();
	});

	it("re-buying an owned flag answers 409 and charges nothing, even on a double click (Batch 4, B-18, owner decision Q8l)", async () => {
		const { user, agent: a } = await signedIn({ droplets: 60_000 });
		const results = await Promise.all([1, 2].map(() => a.post("/purchase").send({ product: { id: 110, variant: 7 } })));
		expect(results.map(r => r.status).sort()).toEqual([200, 409]);
		expect(results.find(r => r.status === 409)!.body).toEqual({ error: "Already owned", status: 409 });
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).droplets).toBe(40_000);
		expect((await flagsOf(user.id)).get(7)).toBe(true);
	});

	it("an amount above 1 buys the flag once and charges 20000 once (Batch 4, B-18)", async () => {
		const { user, agent: a } = await signedIn({ droplets: 40_000 });
		const res = await a.post("/purchase").send({ product: { id: 110, variant: 8, amount: 2 } });
		expect(res.status).toBe(200);
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).droplets).toBe(20_000);
	});

	it("answers 403 when the balance is below 20000", async () => {
		const { agent: a } = await signedIn({ droplets: 19_999 });
		const res = await a.post("/purchase").send({ product: { id: 110, variant: 1 } });
		expect(res.status).toBe(403);
	});
});

describe("POST /flag/equip/:id", () => {
	it("answers 401 without a session", async () => {
		expect((await (await agent()).post("/flag/equip/1")).status).toBe(401);
	});

	it("answers 400 Bad Request for a non-numeric, negative or > 251 id", async () => {
		const { agent: a } = await signedIn();
		for (const id of ["abc", "-1", "252"]) {
			const res = await a.post(`/flag/equip/${id}`);
			expect(res.status).toBe(400);
			expect(res.body).toEqual(BAD);
		}
	});

	it("answers 403 Forbidden when the flag is not owned", async () => {
		const { user, agent: a } = await signedIn();
		const res = await a.post("/flag/equip/3");
		expect(res.status).toBe(403);
		expect(res.body).toEqual({ error: "Forbidden", status: 403 });
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).equippedFlag).toBe(0);
	});

	it("equips an owned flag", async () => {
		const { user, agent: a } = await signedIn({ droplets: 20_000 });
		await a.post("/purchase").send({ product: { id: 110, variant: 9 } });
		const res = await a.post("/flag/equip/9");
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ success: true });
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).equippedFlag).toBe(9);
	});

	it("parses a leading integer from the id (5abc equips flag 5)", async () => {
		const { user, agent: a } = await signedIn({ droplets: 20_000 });
		await a.post("/purchase").send({ product: { id: 110, variant: 5 } });
		const res = await a.post("/flag/equip/5abc");
		expect(res.status).toBe(200);
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).equippedFlag).toBe(5);
	});

	it("id 0 unequips when a flag is equipped, and answers 403 when nothing is equipped", async () => {
		const { user, agent: a } = await signedIn();
		await prisma.user.update({ where: { id: user.id }, data: { equippedFlag: 4 } });
		const res = await a.post("/flag/equip/0");
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ success: true });
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).equippedFlag).toBe(0);
		const again = await a.post("/flag/equip/0");
		expect(again.status).toBe(403);
		expect(again.body).toEqual({ error: "Forbidden", status: 403 });
	});
});

describe("POST /purchase — product id and amount type edges", () => {
	it("answers 400 Bad Request for product id 0 (falsy) and Invalid item for id true (Number(true) is 1)", async () => {
		const { agent: a } = await signedIn({ droplets: 10_000 });
		const zero = await a.post("/purchase").send({ product: { id: 0 } });
		expect(zero.status).toBe(400);
		expect(zero.body).toEqual(BAD);
		const bool = await a.post("/purchase").send({ product: { id: true } });
		expect(bool.status).toBe(400);
		expect(bool.body).toEqual({ error: "Invalid item", status: 400 });
	});

	it("answers 400 Bad Request for a product id with trailing text ('70abc' is NaN)", async () => {
		const { user, agent: a } = await signedIn({ droplets: 10_000 });
		const res = await a.post("/purchase").send({ product: { id: "70abc" } });
		expect(res.status).toBe(400);
		expect(res.body).toEqual(BAD);
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).droplets).toBe(10_000);
	});

	it("answers 400 Bad Request for a boolean amount and deducts nothing", async () => {
		const { user, agent: a } = await signedIn({ droplets: 10_000 });
		const res = await a.post("/purchase").send({ product: { id: 70, amount: true } });
		expect(res.status).toBe(400);
		expect(res.body).toEqual(BAD);
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).droplets).toBe(10_000);
	});

	it("spends the exact balance down to 0 (droplets >= total passes)", async () => {
		const { user, agent: a } = await signedIn({ droplets: 1000 });
		const res = await a.post("/purchase").send({ product: { id: 80, amount: 2 } });
		expect(res.status).toBe(200);
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).droplets).toBe(0);
	});
});
