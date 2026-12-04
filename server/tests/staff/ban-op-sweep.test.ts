import { beforeAll, describe, expect, it } from "vitest";
import { enqueueBackgroundOp, resumeInterruptedBanOps, wipeUserPixels } from "../../src/services/pixel-moderation.js";
import { createUser, paintPixels, prisma, setupDb, UserRole } from "./helpers.js";

/*
 * Batch 4 (audit B-7): ban wipes and unban restores live in an in-memory
 * queue, so a restart loses the ones still queued. The boot sweep finds
 * them from the data and queues them again.
 */

async function banLog(targetUserId: number, actorId: number, createdAt = new Date()) {
	return prisma.moderationLog.create({ data: { actorId, action: "ban", targetUserId, details: "{}", createdAt } });
}

describe("boot sweep of interrupted ban operations (Batch 4, B-7)", () => {
	// One clean database for the file: every test leaves no candidate behind
	// (the sweep sees the whole database).
	beforeAll(async () => {
		await setupDb();
	});

	it("restores the ban batch of a player whose unban restore was lost", async () => {
		const user = await createUser({ name: "sw_unbanned", pixelsPainted: 2 });
		await paintPixels({ userId: user.id, tileX: 1200, tileY: 1200, pixels: [{ x: 1, y: 1 }, { x: 2, y: 1 }] });
		await wipeUserPixels(prisma, { userId: user.id, deletedBy: 0, cause: "ban" });
		// The unban happened, but the restore never ran (restart).
		expect(await prisma.pixel.count({ where: { paintedBy: user.id } })).toBe(0);

		expect(await resumeInterruptedBanOps(prisma)).toEqual({ restores: 1, wipes: 0 });
		expect(await prisma.pixel.count({ where: { paintedBy: user.id } })).toBe(2);
		expect(await prisma.deletedPixel.count({ where: { paintedBy: user.id } })).toBe(0);
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).pixelsPainted).toBe(2);
		// Nothing is left for a second boot.
		expect(await resumeInterruptedBanOps(prisma)).toEqual({ restores: 0, wipes: 0 });
	});

	it("resumes the ban wipe of a banned player who still holds pixels painted before the ban", async () => {
		const staff = await createUser({ name: "sw_staff", role: UserRole.Moderator });
		const user = await createUser({ name: "sw_banned", pixelsPainted: 3, banned: true });
		await paintPixels({ userId: user.id, tileX: 1201, tileY: 1200, paintedAt: new Date(Date.now() - 60_000), pixels: [{ x: 1, y: 1 }, { x: 2, y: 1 }, { x: 3, y: 1 }] });
		await banLog(user.id, staff.id);

		expect(await resumeInterruptedBanOps(prisma)).toEqual({ restores: 0, wipes: 1 });
		expect(await prisma.pixel.count({ where: { paintedBy: user.id } })).toBe(0);
		const binned = await prisma.deletedPixel.findMany({ where: { paintedBy: user.id } });
		expect(binned).toHaveLength(3);
		expect(binned.every(row => row.cause === "ban" && row.deletedBy === staff.id)).toBe(true);
		expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).pixelsPainted).toBe(0);
	});

	it("never touches a ban without an audit entry (from before the patch) or a ban settled by a later wipe, restore or unban", async () => {
		const legacy = await createUser({ name: "sw_legacy", banned: true });
		await paintPixels({ userId: legacy.id, tileX: 1202, tileY: 1200, paintedAt: new Date(Date.now() - 60_000), pixels: [{ x: 1, y: 1 }] });

		const restoredByAdmin = await createUser({ name: "sw_admin_restored", banned: true });
		await paintPixels({ userId: restoredByAdmin.id, tileX: 1202, tileY: 1200, paintedAt: new Date(Date.now() - 60_000), pixels: [{ x: 2, y: 1 }] });
		await banLog(restoredByAdmin.id, 0, new Date(Date.now() - 30_000));
		await prisma.moderationLog.create({ data: { actorId: 0, action: "restore-user", targetUserId: restoredByAdmin.id, details: "{}" } });

		const wipedThenPainted = await createUser({ name: "sw_wiped", banned: true });
		await banLog(wipedThenPainted.id, 0, new Date(Date.now() - 30_000));
		await prisma.moderationLog.create({ data: { actorId: 0, action: "wipe-user", targetUserId: wipedThenPainted.id, details: "{}" } });
		await paintPixels({ userId: wipedThenPainted.id, tileX: 1202, tileY: 1200, paintedAt: new Date(Date.now() - 60_000), pixels: [{ x: 3, y: 1 }] });

		// Pixels painted only after the ban are no sign of a lost wipe.
		const paintedAfter = await createUser({ name: "sw_after", banned: true });
		await banLog(paintedAfter.id, 0, new Date(Date.now() - 60_000));
		await paintPixels({ userId: paintedAfter.id, tileX: 1202, tileY: 1200, paintedAt: new Date(), pixels: [{ x: 4, y: 1 }] });

		expect(await resumeInterruptedBanOps(prisma)).toEqual({ restores: 0, wipes: 0 });
		for (const user of [legacy, restoredByAdmin, wipedThenPainted, paintedAfter]) {
			expect(await prisma.pixel.count({ where: { paintedBy: user.id } })).toBe(1);
		}
	});

	it("uses the latest ban of a player who was banned, unbanned and banned again", async () => {
		const user = await createUser({ name: "sw_reban", banned: true });
		await paintPixels({ userId: user.id, tileX: 1203, tileY: 1200, paintedAt: new Date(Date.now() - 60_000), pixels: [{ x: 1, y: 1 }] });
		await banLog(user.id, 0, new Date(Date.now() - 50_000));
		await prisma.moderationLog.create({ data: { actorId: 0, action: "unban", targetUserId: user.id, details: "{}", createdAt: new Date(Date.now() - 40_000) } });
		await banLog(user.id, 0, new Date(Date.now() - 30_000));
		expect(await resumeInterruptedBanOps(prisma)).toEqual({ restores: 0, wipes: 1 });
		expect(await prisma.pixel.count({ where: { paintedBy: user.id } })).toBe(0);
	});

	it("checks the ban state again when the queued operation runs", async () => {
		const user = await createUser({ name: "sw_rebanned_meanwhile", pixelsPainted: 1 });
		await paintPixels({ userId: user.id, tileX: 1204, tileY: 1200, pixels: [{ x: 1, y: 1 }] });
		await wipeUserPixels(prisma, { userId: user.id, deletedBy: 0, cause: "ban" });
		// Something else holds the queue; the player is banned again before the restore runs.
		let release: () => void = () => {};
		const blocker = enqueueBackgroundOp("test blocker", () => new Promise<void>(resolve => {
			release = resolve;
		}));
		const sweeping = resumeInterruptedBanOps(prisma);
		await new Promise(resolve => setTimeout(resolve, 500));
		await prisma.user.update({ where: { id: user.id }, data: { banned: true } });
		release();
		await blocker;
		expect(await sweeping).toEqual({ restores: 1, wipes: 0 });
		expect(await prisma.pixel.count({ where: { paintedBy: user.id } })).toBe(0);
		expect(await prisma.deletedPixel.count({ where: { paintedBy: user.id } })).toBe(1);
	});

	it("queues at most `limit` players of each kind per boot", async () => {
		for (const name of ["sw_limit_a", "sw_limit_b"]) {
			const user = await createUser({ name, banned: true });
			await paintPixels({ userId: user.id, tileX: 1205, tileY: 1200, paintedAt: new Date(Date.now() - 60_000), pixels: [{ x: name.endsWith("a") ? 1 : 2, y: 1 }] });
			await banLog(user.id, 0);
		}
		expect(await resumeInterruptedBanOps(prisma, 1)).toEqual({ restores: 0, wipes: 1 });
		expect(await resumeInterruptedBanOps(prisma, 1)).toEqual({ restores: 0, wipes: 1 });
		expect(await resumeInterruptedBanOps(prisma, 1)).toEqual({ restores: 0, wipes: 0 });
	});
});
