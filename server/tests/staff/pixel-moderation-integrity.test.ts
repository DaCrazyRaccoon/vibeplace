import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
	enqueueBackgroundOp,
	restoreBatch,
	restoreUserPixels,
	wipeAreaPixels,
	wipeUserPixels
} from "../../src/services/pixel-moderation.js";
import { PixelService } from "../../src/services/pixel.js";
import { createUser, paintPixels, prisma, setupDb, UserRole, waitFor } from "./helpers.js";

/*
 * Batch 4 (audit B-6, B-15, B-23 and the excludeUserIds option): the
 * counters of wipes and restores stay exact, and every wipe or restore of
 * one painter runs alone.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const NO_RECHARGE_COOLDOWN_MS = 1_000_000_000;

type TransactionBody = (tx: unknown) => Promise<unknown>;

/**
 * Holds the first interactive transaction after its body ran and before it
 * commits. `arrived` resolves at that point; `release()` lets it commit.
 * Array-form transactions and later transactions pass straight through.
 */
function holdFirstInteractiveTransaction() {
	const original = prisma.$transaction.bind(prisma) as unknown as (arg: unknown, options?: unknown) => Promise<unknown>;
	let reached: () => void = () => {};
	const arrived = new Promise<void>(resolve => {
		reached = resolve;
	});
	let release: () => void = () => {};
	const gate = new Promise<void>(resolve => {
		release = resolve;
	});
	let held = false;
	const spy = vi.spyOn(prisma as unknown as Record<string, (...args: unknown[]) => unknown>, "$transaction").mockImplementation((arg: unknown, options?: unknown) => {
		if (typeof arg !== "function" || held) return original(arg, options);
		held = true;
		return original(async (tx: unknown) => {
			const result = await (arg as TransactionBody)(tx);
			reached();
			await gate;
			return result;
		}, options);
	});
	return { spy, arrived, release };
}

function within<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
	return Promise.race([
		promise,
		new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`${label}: not reached within ${ms} ms`)), ms))
	]);
}

async function pixelsPainted(userId: number): Promise<number> {
	return (await prisma.user.findUniqueOrThrow({ where: { id: userId } })).pixelsPainted;
}

describe("pixel moderation integrity (Batch 4)", () => {
	let mod: Awaited<ReturnType<typeof createUser>>;

	beforeAll(async () => {
		await setupDb();
		mod = await createUser({ name: "pi_mod", role: UserRole.Moderator });
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	describe("exact counters across wipe and restore (B-6)", () => {
		it("three parallel restores of one batch put it back and credit it once", async () => {
			const user = await createUser({ name: "pi_parallel", pixelsPainted: 5 });
			await paintPixels({ userId: user.id, tileX: 1100, tileY: 1100, pixels: [1, 2, 3, 4, 5].map(x => ({ x, y: 1 })) });
			const { batchId } = await wipeUserPixels(prisma, { userId: user.id, deletedBy: mod.id, cause: "user-wipe" });
			expect(await pixelsPainted(user.id)).toBe(0);

			const results = await Promise.all([
				restoreBatch(prisma, batchId, mod.id),
				restoreBatch(prisma, batchId, mod.id),
				restoreUserPixels(prisma, { userId: user.id, causes: ["user-wipe"], actorId: mod.id })
			]);
			expect(results.reduce((sum, r) => sum + r.restored, 0)).toBe(5);
			expect(results.reduce((sum, r) => sum + r.skipped, 0)).toBe(0);
			expect(await pixelsPainted(user.id)).toBe(5);
			expect(await prisma.pixel.count({ where: { paintedBy: user.id } })).toBe(5);
			expect(await prisma.deletedPixel.count({ where: { batchId } })).toBe(0);
		});

		it("a queued unban restore and a staff restore-all of the same ban batch credit it once", async () => {
			const user = await createUser({ name: "pi_unban_race", pixelsPainted: 3 });
			await paintPixels({ userId: user.id, tileX: 1101, tileY: 1100, pixels: [{ x: 1, y: 1 }, { x: 2, y: 1 }, { x: 3, y: 1 }] });
			await wipeUserPixels(prisma, { userId: user.id, deletedBy: 0, cause: "ban" });
			await Promise.all([
				enqueueBackgroundOp("test unban-restore", () => restoreUserPixels(prisma, { userId: user.id, causes: ["ban"] })),
				restoreUserPixels(prisma, { userId: user.id, causes: ["ban", "user-wipe"], actorId: mod.id })
			]);
			expect(await pixelsPainted(user.id)).toBe(3);
			expect(await prisma.pixel.count({ where: { paintedBy: user.id } })).toBe(3);
		});

		it("a wipe of a player waits for a running restore of that player", async () => {
			const user = await createUser({ name: "pi_serial", pixelsPainted: 4 });
			await paintPixels({ userId: user.id, tileX: 1102, tileY: 1100, pixels: [{ x: 1, y: 1 }, { x: 2, y: 1 }] });
			await wipeUserPixels(prisma, { userId: user.id, deletedBy: mod.id, cause: "user-wipe" });
			await paintPixels({ userId: user.id, tileX: 1102, tileY: 1100, pixels: [{ x: 5, y: 5 }, { x: 6, y: 5 }] });

			const { spy, arrived, release } = holdFirstInteractiveTransaction();
			const restoring = restoreUserPixels(prisma, { userId: user.id, causes: ["user-wipe"], actorId: mod.id });
			await within(arrived, 5000, "the restore's first chunk");
			const wiping = wipeUserPixels(prisma, { userId: user.id, deletedBy: mod.id, cause: "user-wipe" });
			await new Promise(resolve => setTimeout(resolve, 300));
			// The wipe has not opened a chunk transaction: it waits for the user's lock.
			expect(spy).toHaveBeenCalledTimes(1);
			expect(await prisma.deletionBatch.count({ where: { deletedBy: mod.id, count: 0 } })).toBe(0);
			release();
			const restored = await restoring;
			const wiped = await wiping;
			expect(restored.restored).toBe(2);
			// The wipe ran after the restore, so it took the restored pixels too.
			expect(wiped.deleted).toBe(4);
			expect(await pixelsPainted(user.id)).toBe(0);
		});

		it("writes the batch summary row before the first chunk moves", async () => {
			const staff = await createUser({ name: "pi_first_staff", role: UserRole.Moderator });
			const user = await createUser({ name: "pi_first", pixelsPainted: 2 });
			await paintPixels({ userId: user.id, tileX: 1103, tileY: 1100, pixels: [{ x: 1, y: 1 }, { x: 2, y: 1 }] });
			const { arrived, release } = holdFirstInteractiveTransaction();
			const wiping = wipeUserPixels(prisma, { userId: user.id, deletedBy: staff.id, cause: "user-wipe" });
			try {
				await within(arrived, 5000, "the wipe's first chunk");
				const summary = await prisma.deletionBatch.findFirstOrThrow({ where: { deletedBy: staff.id } });
				expect(summary).toMatchObject({ cause: "user-wipe", count: 0 });
				// The chunk has not committed yet: its rows and its debit are not visible.
				expect(await prisma.deletedPixel.count({ where: { batchId: summary.id } })).toBe(0);
				expect(await pixelsPainted(user.id)).toBe(2);
			} finally {
				release();
			}
			const result = await wiping;
			expect(await prisma.deletionBatch.findUniqueOrThrow({ where: { id: result.batchId } })).toMatchObject({ count: 2, minX: 1_103_001, maxX: 1_103_002 });
			expect(await pixelsPainted(user.id)).toBe(0);
		});

		it("a failed debit rolls its chunk back: no pixel sits in the bin without its debit", async () => {
			const user = await createUser({ name: "pi_rollback", pixelsPainted: 3 });
			await paintPixels({ userId: user.id, tileX: 1104, tileY: 1100, pixels: [{ x: 1, y: 1 }, { x: 2, y: 1 }, { x: 3, y: 1 }] });
			await prisma.$executeRawUnsafe("DROP TRIGGER IF EXISTS pi_fail_debit");
			await prisma.$executeRawUnsafe(`CREATE TRIGGER pi_fail_debit BEFORE UPDATE ON User FOR EACH ROW BEGIN
				IF NEW.id = ${user.id} AND NEW.pixelsPainted < OLD.pixelsPainted THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'debit refused'; END IF;
			END`);
			try {
				await expect(wipeUserPixels(prisma, { userId: user.id, deletedBy: mod.id, cause: "user-wipe" })).rejects.toThrow(/debit refused/);
				expect(await prisma.pixel.count({ where: { paintedBy: user.id } })).toBe(3);
				expect(await prisma.deletedPixel.count({ where: { paintedBy: user.id } })).toBe(0);
				expect(await pixelsPainted(user.id)).toBe(3);
			} finally {
				await prisma.$executeRawUnsafe("DROP TRIGGER IF EXISTS pi_fail_debit");
			}
			// The empty summary row of the failed wipe is gone; a new wipe works.
			expect(await prisma.deletionBatch.count({ where: { count: 0 } })).toBe(0);
			expect((await wipeUserPixels(prisma, { userId: user.id, deletedBy: mod.id, cause: "user-wipe" })).deleted).toBe(3);
			expect(await pixelsPainted(user.id)).toBe(0);
		});

		it("restores and debits the alliance and the day stats per chunk", async () => {
			const alliance = await prisma.alliance.create({ data: { name: "PI Alliance", pixelsPainted: 10 } });
			const user = await createUser({ name: "pi_stats", pixelsPainted: 10 });
			await prisma.user.update({ where: { id: user.id }, data: { allianceId: alliance.id } });
			const paintedAt = new Date("2026-09-10T12:00:00.000Z");
			await paintPixels({ userId: user.id, tileX: 1105, tileY: 1100, paintedAt, regionCityId: 1, regionCountryId: 1, pixels: [{ x: 1, y: 1 }, { x: 2, y: 1 }] });
			const day = new Date("2026-09-10T00:00:00.000Z");
			await prisma.userRegionStats.create({ data: { userId: user.id, regionCityId: 1, regionCountryId: 1, allianceId: alliance.id, timePeriod: day, pixelsPainted: 10 } });
			const { batchId } = await wipeUserPixels(prisma, { userId: user.id, deletedBy: mod.id, cause: "user-wipe" });
			expect((await prisma.alliance.findUniqueOrThrow({ where: { id: alliance.id } })).pixelsPainted).toBe(8);
			expect((await prisma.userRegionStats.findFirstOrThrow({ where: { userId: user.id } })).pixelsPainted).toBe(8);
			await restoreBatch(prisma, batchId, mod.id);
			expect((await prisma.alliance.findUniqueOrThrow({ where: { id: alliance.id } })).pixelsPainted).toBe(10);
			expect((await prisma.userRegionStats.findFirstOrThrow({ where: { userId: user.id } })).pixelsPainted).toBe(10);
			expect(await pixelsPainted(user.id)).toBe(10);
		});
	});

	describe("no second level reward after a restore (B-15)", () => {
		it("a restore raises the stored level, so the next paint pays nothing for levels the player had before the wipe", async () => {
			const service = new PixelService(prisma);
			const created = await createUser({ name: "pi_levels", currentCharges: 200, maxCharges: 200, droplets: 0 });
			await prisma.user.update({ where: { id: created.id }, data: { chargesCooldownMs: NO_RECHARGE_COOLDOWN_MS } });
			const account = { userId: created.id, ip: "127.0.0.1" };
			const colors = Array.from({ length: 90 }, () => 1);
			const coords = Array.from({ length: 90 }, (_, i) => [i, 0]).flat();
			expect(await service.paintPixels(account, { tileX: 1110, tileY: 1100, colors, coords })).toEqual({ painted: 90 });
			let row = await prisma.user.findUniqueOrThrow({ where: { id: created.id } });
			expect(Math.floor(row.level)).toBe(3);
			expect(row).toMatchObject({ droplets: 90 + 500, maxCharges: 204 });

			await wipeUserPixels(prisma, { userId: created.id, deletedBy: mod.id, cause: "user-wipe" });
			// A paint after the wipe lowers the stored level (no reward, audit D31).
			await service.paintPixels(account, { tileX: 1111, tileY: 1100, colors: [1], coords: [0, 0] });
			row = await prisma.user.findUniqueOrThrow({ where: { id: created.id } });
			expect(Math.floor(row.level)).toBe(1);

			expect((await restoreUserPixels(prisma, { userId: created.id, causes: ["user-wipe"], actorId: mod.id })).restored).toBe(90);
			row = await prisma.user.findUniqueOrThrow({ where: { id: created.id } });
			expect(row.pixelsPainted).toBe(91);
			expect(row.level).toBeCloseTo((91 / 30) ** 0.65 + 1, 10);
			const before = { droplets: row.droplets, maxCharges: row.maxCharges };

			await service.paintPixels(account, { tileX: 1111, tileY: 1100, colors: [1], coords: [1, 0] });
			row = await prisma.user.findUniqueOrThrow({ where: { id: created.id } });
			expect(row.droplets).toBe(before.droplets + 1);
			expect(row.maxCharges).toBe(before.maxCharges);
			expect(row.level).toBeCloseTo((92 / 30) ** 0.65 + 1, 10);
		});

		it("a restore never lowers a stored level that is above the restored count's level", async () => {
			const user = await createUser({ name: "pi_level_keep", pixelsPainted: 2 });
			await prisma.user.update({ where: { id: user.id }, data: { level: 7.5 } });
			await paintPixels({ userId: user.id, tileX: 1112, tileY: 1100, pixels: [{ x: 1, y: 1 }, { x: 2, y: 1 }] });
			const { batchId } = await wipeUserPixels(prisma, { userId: user.id, deletedBy: mod.id, cause: "user-wipe" });
			await restoreBatch(prisma, batchId, mod.id);
			expect(await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).toMatchObject({ pixelsPainted: 2, level: 7.5 });
		});
	});

	describe("one cutoff per restore (B-23)", () => {
		it("judges expiry by the restore's own clock for every statement", async () => {
			const user = await createUser({ name: "pi_cutoff" });
			await paintPixels({ userId: user.id, tileX: 1113, tileY: 1100, pixels: [{ x: 1, y: 1 }] });
			const { batchId } = await wipeUserPixels(prisma, { userId: user.id, deletedBy: mod.id, cause: "user-wipe" });
			const realNow = Date.now();
			await prisma.deletedPixel.updateMany({ where: { batchId }, data: { expiresAt: new Date(realNow + 60 * 60 * 1000) } });
			// The restore runs "two hours later" on the app clock: the row has
			// expired for it, whatever NOW(3) says on the server.
			vi.useFakeTimers({ toFake: ["Date"] });
			try {
				vi.setSystemTime(new Date(realNow + 2 * 60 * 60 * 1000));
				expect(await restoreBatch(prisma, batchId, mod.id)).toEqual({ restored: 0, skipped: 0, tiles: 0 });
			} finally {
				vi.useRealTimers();
			}
			expect(await prisma.deletedPixel.count({ where: { batchId } })).toBe(1);
			expect(await prisma.pixel.count({ where: { paintedBy: user.id } })).toBe(0);
			// On the real clock the row is still inside its window.
			expect((await restoreBatch(prisma, batchId, mod.id)).restored).toBe(1);
		});
	});

	describe("wipeAreaPixels excludeUserIds", () => {
		it("keeps the excluded painters' pixels inside the move itself and reports how many stayed", async () => {
			const staff = await createUser({ name: "pi_area_staff", role: UserRole.Admin, pixelsPainted: 2 });
			const player = await createUser({ name: "pi_area_player", pixelsPainted: 2 });
			await paintPixels({ userId: staff.id, tileX: 1120, tileY: 1100, pixels: [{ x: 1, y: 1 }, { x: 2, y: 1 }] });
			await paintPixels({ userId: player.id, tileX: 1120, tileY: 1100, pixels: [{ x: 3, y: 1 }] });
			await paintPixels({ userId: player.id, tileX: 1121, tileY: 1100, pixels: [{ x: 0, y: 1 }] });
			const result = await wipeAreaPixels(prisma, { season: 0, x0: 1_120_000, y0: 1_100_000, x1: 1_121_005, y1: 1_100_005, deletedBy: mod.id, excludeUserIds: [staff.id] });
			expect(result).toEqual({ deleted: 2, batchId: expect.any(String), tiles: 2, kept: 2 });
			expect(await prisma.pixel.count({ where: { paintedBy: staff.id } })).toBe(2);
			expect(await prisma.pixel.count({ where: { paintedBy: player.id } })).toBe(0);
			expect(await pixelsPainted(staff.id)).toBe(2);
			expect(await pixelsPainted(player.id)).toBe(0);
			const log = await waitFor(() => prisma.moderationLog.findFirst({ where: { action: "area-wipe", details: { contains: result.batchId } } }));
			expect(JSON.parse(log.details)).toMatchObject({ excludeUserIds: [staff.id], kept: 2, deleted: 2 });
		});

		it("moves nothing and keeps no summary row when only excluded painters are in the area", async () => {
			const staff = await createUser({ name: "pi_area_staff_only", role: UserRole.Moderator });
			await paintPixels({ userId: staff.id, tileX: 1122, tileY: 1100, pixels: [{ x: 1, y: 1 }] });
			const result = await wipeAreaPixels(prisma, { season: 0, x0: 1_122_000, y0: 1_100_000, x1: 1_122_005, y1: 1_100_005, deletedBy: mod.id, excludeUserIds: [staff.id] });
			expect(result).toMatchObject({ deleted: 0, tiles: 0, kept: 1 });
			expect(await prisma.deletionBatch.findUnique({ where: { id: result.batchId } })).toBeNull();
			expect(await prisma.pixel.count({ where: { paintedBy: staff.id } })).toBe(1);
		});

		it("without the option the result has no kept field (unchanged shape)", async () => {
			const result = await wipeAreaPixels(prisma, { season: 0, x0: 1_123_000, y0: 1_100_000, x1: 1_123_001, y1: 1_100_001, deletedBy: mod.id });
			expect(result).toEqual({ deleted: 0, batchId: expect.any(String), tiles: 0 });
		});
	});

	describe("bin expiry of the wiped rows", () => {
		it("stamps the batch expiry PIXEL_APPEAL_DAYS after the cutoff on the summary row too", async () => {
			const user = await createUser({ name: "pi_expiry" });
			await paintPixels({ userId: user.id, tileX: 1124, tileY: 1100, pixels: [{ x: 1, y: 1 }] });
			const { batchId } = await wipeUserPixels(prisma, { userId: user.id, deletedBy: mod.id, cause: "user-wipe" });
			const summary = await prisma.deletionBatch.findUniqueOrThrow({ where: { id: batchId } });
			const row = await prisma.deletedPixel.findFirstOrThrow({ where: { batchId } });
			expect(summary.deletedAt.getTime()).toBe(row.deletedAt.getTime());
			expect(summary.expiresAt.getTime()).toBe(row.expiresAt.getTime());
			expect(summary.expiresAt.getTime() - summary.deletedAt.getTime()).toBe(90 * DAY_MS);
		});
	});
});
