import { beforeEach, describe, expect, it } from "vitest";
import { agent } from "../helpers/app.js";
import { MAX_ROLLBACK_PIXELS, restoreBatch, RollbackTooLargeError, rollbackArea } from "../../src/services/pixel-moderation.js";
import { createUser, paintPixels, prisma, setupDb, staffAgent, UserRole, waitForLog } from "./helpers.js";

/**
 * Area rollback (services/pixel-moderation.ts, routes/rollback.ts): admins
 * and the owner remove what was painted in a rectangle during a time window.
 */

const TILE = { tileX: 700, tileY: 300 };
const X0 = TILE.tileX * 1000;
const Y0 = TILE.tileY * 1000;
const T = (minute: number) => new Date(Date.UTC(2026, 10, 1, 12, minute));
const RECT = { x0: X0 + 10, y0: Y0 + 10, x1: X0 + 19, y1: Y0 + 19 };
const WINDOW = { from: T(10).toISOString(), to: T(20).toISOString() };

async function livePixels() {
	const rows = await prisma.pixel.findMany({ where: TILE, orderBy: [{ x: "asc" }, { y: "asc" }] });
	return rows.map(row => `${row.x},${row.y}:${row.paintedBy}`);
}

describe("area rollback", () => {
	let griefer: Awaited<ReturnType<typeof createUser>>;
	let artist: Awaited<ReturnType<typeof createUser>>;

	beforeEach(async () => {
		await setupDb();
		griefer = await createUser();
		artist = await createUser();
		// Before the window, in the window (both players), after it, and outside the rectangle.
		await paintPixels({ userId: artist.id, ...TILE, paintedAt: T(5), pixels: [{ x: 10, y: 10 }] });
		await paintPixels({ userId: griefer.id, ...TILE, paintedAt: T(12), pixels: [{ x: 11, y: 10 }, { x: 12, y: 10, colorId: 0 }] });
		await paintPixels({ userId: artist.id, ...TILE, paintedAt: T(15), pixels: [{ x: 13, y: 10 }] });
		await paintPixels({ userId: griefer.id, ...TILE, paintedAt: T(25), pixels: [{ x: 14, y: 10 }] });
		await paintPixels({ userId: griefer.id, ...TILE, paintedAt: T(12), pixels: [{ x: 30, y: 30 }] });
	});

	describe("who may use it", () => {
		it("refuses a visitor, a player and a moderator, and changes nothing", async () => {
			const before = await livePixels();
			for (const path of ["/admin/pixels/rollback/preview", "/admin/pixels/rollback"]) {
				const visitor = await (await agent()).post(path)
					.send({ ...RECT, ...WINDOW });
				expect(visitor.status, path).toBe(401);
				for (const role of [UserRole.User, UserRole.Moderator]) {
					const { agent: a } = await staffAgent(role);
					const res = await a.post(path)
						.send({ ...RECT, ...WINDOW });
					expect(res.status, `${role} ${path}`).toBe(403);
				}
			}
			expect(await livePixels()).toEqual(before);
			expect(await prisma.deletedPixel.count()).toBe(0);
		});
	});

	describe("the preview", () => {
		it("counts the pixels painted in the window and changes nothing", async () => {
			const { agent: admin } = await staffAgent(UserRole.Admin);
			const before = await livePixels();
			const res = await admin.post("/admin/pixels/rollback/preview")
				.send({ ...RECT, ...WINDOW });
			expect(res.status).toBe(200);
			expect(res.body).toEqual({ painted: 3, painters: 2, kept: 0, max: MAX_ROLLBACK_PIXELS });
			const one = await admin.post("/admin/pixels/rollback/preview")
				.send({ ...RECT, ...WINDOW, userId: griefer.id });
			expect(one.body).toMatchObject({ painted: 2, painters: 1 });
			expect(await livePixels()).toEqual(before);
		});

		it("refuses a bad rectangle, a bad window and a bad player id", async () => {
			const { agent: admin } = await staffAgent(UserRole.Admin);
			const bad = [
				{ ...WINDOW, x0: 0, y0: 0, x1: 5000, y1: 5000 },
				{ ...WINDOW, x0: 20, y0: 0, x1: 10, y1: 5 },
				{ ...RECT, from: "soon", to: WINDOW.to },
				{ ...RECT, from: WINDOW.to, to: WINDOW.from },
				{ ...RECT, from: new Date(Date.now() + 3_600_000).toISOString(), to: new Date(Date.now() + 7_200_000).toISOString() },
				{ ...RECT, ...WINDOW, userId: "7" },
				{ ...RECT }
			];
			for (const body of bad) {
				for (const path of ["/admin/pixels/rollback/preview", "/admin/pixels/rollback"]) {
					const res = await admin.post(path)
						.send(body);
					expect(res.status, JSON.stringify(body)).toBe(400);
				}
			}
			expect(await prisma.deletedPixel.count()).toBe(0);
		});
	});

	describe("the rollback", () => {
		it("moves the pixels of the window to one bin batch and writes an audit entry", async () => {
			const { agent: admin, user } = await staffAgent(UserRole.Admin);
			const res = await admin.post("/admin/pixels/rollback")
				.send({ ...RECT, ...WINDOW });
			expect(res.status).toBe(200);
			expect(res.body).toMatchObject({ removed: 3, kept: 0 });
			expect(typeof res.body.batchId).toBe("string");
			expect(await livePixels()).toEqual([`10,10:${artist.id}`, `14,10:${griefer.id}`, `30,30:${griefer.id}`]);

			const bin = await prisma.deletedPixel.findMany({ orderBy: { x: "asc" } });
			expect(bin.map(row => [row.x, row.batchId, row.cause, row.deletedBy])).toEqual(
				[11, 12, 13].map(x => [x, res.body.batchId, "area-wipe", user.id])
			);
			const log = await waitForLog("area-rollback", { actorId: user.id });
			expect(JSON.parse(log.details)).toMatchObject({ ...RECT, ...WINDOW, removed: 3, batchId: res.body.batchId });
			expect(log.image).not.toBeNull();
			// One entry: the plain area-wipe entry is not written too.
			expect(await prisma.moderationLog.count({ where: { action: "area-wipe" } })).toBe(0);
		});

		it("takes only one player's pixels when asked", async () => {
			const { agent: admin, user } = await staffAgent(UserRole.Admin);
			const res = await admin.post("/admin/pixels/rollback")
				.send({ ...RECT, ...WINDOW, userId: griefer.id });
			expect(res.body).toMatchObject({ removed: 2 });
			expect(await livePixels()).toEqual([`10,10:${artist.id}`, `13,10:${artist.id}`, `14,10:${griefer.id}`, `30,30:${griefer.id}`]);
			const log = await waitForLog("area-rollback", { actorId: user.id });
			expect(log.targetUserId).toBe(griefer.id);
		});

		it("is undone by a restore of its bin batch", async () => {
			const { agent: admin } = await staffAgent(UserRole.Admin);
			const before = await livePixels();
			const res = await admin.post("/admin/pixels/rollback")
				.send({ ...RECT, ...WINDOW });
			const restored = await restoreBatch(prisma, res.body.batchId);
			expect(restored).toMatchObject({ restored: 3, skipped: 0 });
			expect(await livePixels()).toEqual(before);
			const pixel = await prisma.pixel.findFirstOrThrow({ where: { ...TILE, x: 12, y: 10 } });
			expect([pixel.colorId, pixel.paintedAt.toISOString()]).toEqual([0, T(12).toISOString()]);
		});

		it("answers with zero and no batch when nothing was painted in the window", async () => {
			const { agent: admin } = await staffAgent(UserRole.Admin);
			const res = await admin.post("/admin/pixels/rollback")
				.send({ ...RECT, from: T(40).toISOString(), to: T(50).toISOString() });
			expect(res.body).toEqual({ removed: 0, batchId: null, kept: 0 });
			expect(await prisma.moderationLog.count({ where: { action: "area-rollback" } })).toBe(0);
			expect(await prisma.deletionBatch.count()).toBe(0);
		});

		it("keeps the owner's pixels from an admin and lets the owner take them", async () => {
			const { agent: owner, user: ownerUser } = await staffAgent(UserRole.Owner);
			await paintPixels({ userId: ownerUser.id, ...TILE, paintedAt: T(13), pixels: [{ x: 15, y: 10 }] });
			const { agent: admin } = await staffAgent(UserRole.Admin);

			const preview = await admin.post("/admin/pixels/rollback/preview")
				.send({ ...RECT, ...WINDOW });
			expect(preview.body).toMatchObject({ painted: 3, kept: 1 });
			const targeted = await admin.post("/admin/pixels/rollback")
				.send({ ...RECT, ...WINDOW, userId: ownerUser.id });
			expect(targeted.status).toBe(403);
			const res = await admin.post("/admin/pixels/rollback")
				.send({ ...RECT, ...WINDOW });
			expect(res.body).toMatchObject({ removed: 3, kept: 1 });
			expect(await livePixels()).toContain(`15,10:${ownerUser.id}`);

			const own = await owner.post("/admin/pixels/rollback")
				.send({ ...RECT, ...WINDOW });
			expect(own.body).toMatchObject({ removed: 1, kept: 0 });
			expect(await livePixels()).not.toContain(`15,10:${ownerUser.id}`);
		});

		it("works across a tile border", async () => {
			await paintPixels({ userId: griefer.id, tileX: TILE.tileX + 1, tileY: TILE.tileY, paintedAt: T(12), pixels: [{ x: 0, y: 10 }, { x: 5, y: 10 }] });
			await paintPixels({ userId: griefer.id, ...TILE, paintedAt: T(12), pixels: [{ x: 999, y: 10 }] });
			const result = await rollbackArea(prisma, {
				season: 0, x0: X0 + 999, y0: Y0 + 10, x1: X0 + 1000, y1: Y0 + 10, from: T(10), to: T(20), actorId: griefer.id
			});
			expect(result.removed).toBe(2);
			expect(await prisma.pixel.count({ where: { tileX: TILE.tileX + 1, tileY: TILE.tileY } })).toBe(1);
		});

		it("refuses more pixels than the cap and changes nothing", async () => {
			// The real cap is too large to seed: the same check with a cap of 2.
			const before = await livePixels();
			const input = { season: 0, ...RECT, from: T(10), to: T(20), actorId: griefer.id };
			const error = await rollbackArea(prisma, input, 2)
				.catch((caught: unknown) => caught);
			expect(error).toBeInstanceOf(RollbackTooLargeError);
			expect((error as RollbackTooLargeError).message).toBe("Too many pixels (3; max 2)");
			expect(await livePixels()).toEqual(before);
			expect(await prisma.deletedPixel.count()).toBe(0);
			expect((await rollbackArea(prisma, input, 3)).removed).toBe(3);
			expect(MAX_ROLLBACK_PIXELS).toBeLessThanOrEqual(1_000_000);
		});
	});
});
