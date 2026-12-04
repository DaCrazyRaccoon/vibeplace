import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ensureRegion, ensureSystemUsers, prisma, resetDb } from "../helpers/db.js";
import { holdCalls } from "../helpers/race.js";
import { pixelService } from "../../src/services/pixel.js";
import { createPainter, getUser, nextTile, paint } from "./helpers.js";

/*
 * Parallel paints on one charge balance (audit T-4). The charge check runs
 * under a row lock inside the paint transaction (FOR UPDATE on the User
 * row), so paints that together cost more than the balance cannot both pass.
 */

function row(count: number, y: number): { colors: number[]; coords: number[] } {
	return {
		colors: Array.from({ length: count }, () => 5),
		coords: Array.from({ length: count }, (_, i) => [i, y]).flat()
	};
}

describe("parallel paints on one balance", () => {
	beforeAll(async () => {
		await resetDb();
		await ensureSystemUsers();
		await ensureRegion();
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("two paints that both passed the pre-check and reached the charge step together: exactly one is charged", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		const tile = nextTile();
		const { user, agent: a } = await createPainter({ currentCharges: 30, maxCharges: 30 });
		// Both requests are held just before the locked charge read, so each
		// one read the full balance of 30 before either was charged.
		const { gate } = holdCalls(pixelService as unknown as Record<string, unknown>, "chargeForPaint");
		const first = row(20, 0);
		const second = row(20, 1);
		const results = await Promise.all([
			paint(a, tile, first.colors, first.coords),
			paint(a, tile, second.colors, second.coords)
		]);
		expect(gate.arrived).toBe(2);
		expect(results.map(r => r.status).sort()).toEqual([200, 403]);
		expect(results.find(r => r.status === 403)!.body).toEqual({ error: "attempted to paint more pixels than there was charges.", status: 403 });
		const after = await getUser(user.id);
		// A recharge sliver of ~1e-8 can accrue between the two paints.
		expect(after.currentCharges).toBeCloseTo(10, 5);
		expect(after.pixelsPainted).toBe(20);
		expect(await prisma.pixel.count({ where: { paintedBy: user.id } })).toBe(20);
		expect(await prisma.pixel.count({ where: { tileX: tile.x, tileY: tile.y } })).toBe(20);
	});

	it("a burst of paints never overspends: charges stay >= 0 and the counters match the stored pixels", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		const tile = nextTile();
		const { user, agent: a } = await createPainter({ currentCharges: 30, maxCharges: 30 });
		const results = await Promise.all(Array.from({ length: 5 }, (_, i) => {
			const body = row(10, i);
			return paint(a, tile, body.colors, body.coords);
		}));
		const statuses = results.map(r => r.status).sort();
		expect(statuses).toEqual([200, 200, 200, 403, 403]);
		const after = await getUser(user.id);
		expect(after.currentCharges).toBeGreaterThanOrEqual(0);
		expect(after.currentCharges).toBeCloseTo(0, 5);
		expect(after.pixelsPainted).toBe(30);
		expect(await prisma.pixel.count({ where: { paintedBy: user.id } })).toBe(30);
	});

	it("paints of two players on the same pixels: every paint is charged once and the pixel keeps one owner", async () => {
		const tile = nextTile();
		const alice = await createPainter({ currentCharges: 30, maxCharges: 30 });
		const bob = await createPainter({ currentCharges: 30, maxCharges: 30 });
		const body = row(5, 0);
		const results = await Promise.all([
			paint(alice.agent, tile, body.colors, body.coords),
			paint(bob.agent, tile, body.colors, body.coords)
		]);
		expect(results.map(r => r.status)).toEqual([200, 200]);
		expect((await getUser(alice.user.id)).currentCharges).toBeCloseTo(25, 5);
		expect((await getUser(bob.user.id)).currentCharges).toBeCloseTo(25, 5);
		const pixels = await prisma.pixel.findMany({ where: { tileX: tile.x, tileY: tile.y } });
		expect(pixels).toHaveLength(5);
		// One writer wins per coordinate; the table never holds two rows for one pixel.
		expect(new Set(pixels.map(p => `${p.x},${p.y}`)).size).toBe(5);
	});
});
