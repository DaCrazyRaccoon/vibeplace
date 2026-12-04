import { beforeAll, describe, expect, it } from "vitest";
import { Prisma, type PrismaClient } from "@prisma/client";
import sharp from "sharp";
import { listModLogs, logModAction, renderBinPreview } from "../../src/services/moderation-log.js";
import { createUser, isPng, pngSize, prisma, setupDb } from "./helpers.js";

describe("services/moderation-log", () => {
	beforeAll(async () => {
		await setupDb();
	});

	describe("logModAction", () => {
		it("writes a row with JSON details and a null target/image by default", async () => {
			await logModAction(prisma, { actorId: 42, action: "notify" });
			const row = await prisma.moderationLog.findFirst({ where: { actorId: 42, action: "notify" } });
			expect(row).not.toBeNull();
			expect(row!.targetUserId).toBeNull();
			expect(row!.details).toBe("{}");
			expect(row!.image).toBeNull();
			expect(row!.createdAt).toBeInstanceOf(Date);
		});

		it("stores target, details and the image bytes", async () => {
			const image = Buffer.from([1, 2, 3, 4]);
			await logModAction(prisma, {
				actorId: 7,
				action: "wipe-user",
				targetUserId: 99,
				details: { cause: "ban", deleted: 3, nested: { ok: true } },
				image
			});
			const row = await prisma.moderationLog.findFirst({ where: { actorId: 7, action: "wipe-user" } });
			expect(row!.targetUserId).toBe(99);
			expect(JSON.parse(row!.details)).toEqual({ cause: "ban", deleted: 3, nested: { ok: true } });
			expect(Buffer.from(row!.image!)).toEqual(image);
		});

		it("treats an explicit null target like an absent one", async () => {
			await logModAction(prisma, { actorId: 8, action: "purge", targetUserId: null, details: { purged: 1 } });
			const row = await prisma.moderationLog.findFirst({ where: { actorId: 8, action: "purge" } });
			expect(row!.targetUserId).toBeNull();
		});

		it("accepts actorId 0 for automatic/system actions", async () => {
			await logModAction(prisma, { actorId: 0, action: "event-payout", details: { eventId: 1 } });
			const row = await prisma.moderationLog.findFirst({ where: { actorId: 0, action: "event-payout" } });
			expect(row).not.toBeNull();
		});

		it("never throws when the write fails (best-effort)", async () => {
			const broken = {
				moderationLog: { create: async () => { throw new Error("db down"); } }
			} as unknown as PrismaClient;
			await expect(logModAction(broken, { actorId: 1, action: "ban" })).resolves.toBeUndefined();
		});
	});

	describe("renderBinPreview", () => {
		async function binRows(batchId: string, rows: { tileX: number; tileY: number; x: number; y: number; colorId: number }[]) {
			await prisma.deletedPixel.createMany({
				data: rows.map(r => ({
					batchId,
					season: 0,
					tileX: r.tileX,
					tileY: r.tileY,
					x: r.x,
					y: r.y,
					colorId: r.colorId,
					paintedBy: 1,
					paintedAt: new Date("2026-09-01T10:00:00Z"),
					deletedBy: 1,
					cause: "user-wipe",
					expiresAt: new Date("2026-12-01T10:00:00Z")
				}))
			});
		}

		it("returns null when the selection is empty", async () => {
			expect(await renderBinPreview(prisma, Prisma.sql`batchId = ${"nothing-here"}`)).toBeNull();
		});

		it("renders a PNG upscaled so the longest edge is at most 256 (integer scale)", async () => {
			await binRows("preview-2x1", [
				{ tileX: 5, tileY: 5, x: 10, y: 10, colorId: 7 },
				{ tileX: 5, tileY: 5, x: 11, y: 10, colorId: 12 }
			]);
			const png = await renderBinPreview(prisma, Prisma.sql`batchId = ${"preview-2x1"}`);
			expect(png).not.toBeNull();
			expect(isPng(png!)).toBe(true);
			// 2 x 1 world pixels → scale floor(256 / 2) = 128 → 256 x 128.
			expect(pngSize(png!)).toEqual({ width: 256, height: 128 });
			const raw = await sharp(png!).ensureAlpha()
				.raw()
				.toBuffer();
			// First pixel = colour 7 (237,28,36); the pixel at x=128 = colour 12 (14,185,104).
			expect([...raw.subarray(0, 4)]).toEqual([237, 28, 36, 255]);
			expect([...raw.subarray(128 * 4, 128 * 4 + 4)]).toEqual([14, 185, 104, 255]);
		});

		it("spans tiles using global coordinates", async () => {
			await binRows("preview-cross-tile", [
				{ tileX: 5, tileY: 6, x: 999, y: 0, colorId: 1 },
				{ tileX: 6, tileY: 6, x: 0, y: 0, colorId: 1 }
			]);
			const png = await renderBinPreview(prisma, Prisma.sql`batchId = ${"preview-cross-tile"}`);
			expect(pngSize(png!)).toEqual({ width: 256, height: 128 });
		});

		it("leaves colour 0 (transparent) and unknown colour ids unpainted but inside the bounding box", async () => {
			await binRows("preview-transparent", [
				{ tileX: 7, tileY: 7, x: 0, y: 0, colorId: 0 },
				{ tileX: 7, tileY: 7, x: 1, y: 0, colorId: 200 },
				{ tileX: 7, tileY: 7, x: 0, y: 1, colorId: 5 }
			]);
			const png = await renderBinPreview(prisma, Prisma.sql`batchId = ${"preview-transparent"}`);
			expect(pngSize(png!)).toEqual({ width: 256, height: 256 });
			const raw = await sharp(png!).ensureAlpha()
				.raw()
				.toBuffer();
			expect(raw[3]).toBe(0);
			expect(raw[128 * 4 + 3]).toBe(0);
			expect([...raw.subarray(128 * 256 * 4, 128 * 256 * 4 + 4)]).toEqual([255, 255, 255, 255]);
		});

		it("returns null when the selection is wider than 512 world pixels", async () => {
			await binRows("preview-too-wide", [
				{ tileX: 8, tileY: 8, x: 0, y: 0, colorId: 1 },
				{ tileX: 8, tileY: 8, x: 512, y: 0, colorId: 1 }
			]);
			expect(await renderBinPreview(prisma, Prisma.sql`batchId = ${"preview-too-wide"}`)).toBeNull();
		});

		it("renders exactly 512 world pixels at scale 1", async () => {
			await binRows("preview-max", [
				{ tileX: 9, tileY: 9, x: 0, y: 0, colorId: 1 },
				{ tileX: 9, tileY: 9, x: 511, y: 0, colorId: 1 }
			]);
			const png = await renderBinPreview(prisma, Prisma.sql`batchId = ${"preview-max"}`);
			expect(pngSize(png!)).toEqual({ width: 512, height: 1 });
		});

		it("returns null (never throws) when the query fails", async () => {
			expect(await renderBinPreview(prisma, Prisma.sql`no_such_column = 1`)).toBeNull();
		});
	});

	describe("listModLogs", () => {
		let actor: Awaited<ReturnType<typeof createUser>>;
		let target: Awaited<ReturnType<typeof createUser>>;
		let nicknamed: Awaited<ReturnType<typeof createUser>>;
		const ids: number[] = [];

		beforeAll(async () => {
			await prisma.moderationLog.deleteMany();
			actor = await createUser({ name: "log_actor" });
			target = await createUser({ name: "log_target" });
			nicknamed = await createUser({ name: "log_nick" });
			await prisma.user.update({ where: { id: nicknamed.id }, data: { nickname: "Nicky" } });
			const base = new Date("2026-09-01T00:00:00Z").getTime();
			const rows = [
				{ actorId: actor.id, action: "ban", targetUserId: target.id, details: JSON.stringify({ reason: "griefing" }), image: null },
				{ actorId: actor.id, action: "unban", targetUserId: target.id, details: JSON.stringify({}), image: null },
				{ actorId: nicknamed.id, action: "wipe-user", targetUserId: target.id, details: JSON.stringify({ deleted: 3 }), image: new Uint8Array([1, 2, 3]) },
				{ actorId: 0, action: "purge", targetUserId: null, details: JSON.stringify({ purged: 9 }), image: null },
				{ actorId: actor.id, action: "notify", targetUserId: 123_456, details: "not json", image: null },
				{ actorId: actor.id, action: "ban", targetUserId: nicknamed.id, details: JSON.stringify({ reason: "bot" }), image: null }
			];
			for (const [index, row] of rows.entries()) {
				const created = await prisma.moderationLog.create({ data: { ...row, createdAt: new Date(base + index * 60_000) } });
				ids.push(created.id);
			}
		});

		it("lists newest first with resolved names, hasImage and parsed details", async () => {
			const result = await listModLogs(prisma);
			expect(result.pagination).toEqual({ page: 1, limit: 25, total: 6, totalPages: 1 });
			expect(result.logs.map(l => l.id)).toEqual([...ids].reverse());
			const [newest] = result.logs;
			expect(newest).toEqual({
				id: ids[5],
				actorId: actor.id,
				actorName: "log_actor",
				action: "ban",
				targetUserId: nicknamed.id,
				targetName: "Nicky",
				details: { reason: "bot" },
				hasImage: false,
				createdAt: new Date("2026-09-01T00:05:00Z")
			});
			const wipe = result.logs.find(l => l.action === "wipe-user")!;
			expect(wipe.actorName).toBe("Nicky");
			expect(wipe.hasImage).toBe(true);
			expect(wipe.targetName).toBe("log_target");
		});

		it("gives system actions (actorId 0) a null actorName", async () => {
			const result = await listModLogs(prisma, { action: "purge" });
			expect(result.logs).toHaveLength(1);
			expect(result.logs[0]!.actorId).toBe(0);
			expect(result.logs[0]!.actorName).toBeNull();
			expect(result.logs[0]!.targetUserId).toBeNull();
			expect(result.logs[0]!.targetName).toBeNull();
		});

		it("falls back to { raw } for details that are not JSON and null for unknown targets", async () => {
			const result = await listModLogs(prisma, { action: "notify" });
			expect(result.logs[0]!.details).toEqual({ raw: "not json" });
			expect(result.logs[0]!.targetUserId).toBe(123_456);
			expect(result.logs[0]!.targetName).toBeNull();
		});

		it("filters by action, actorId and targetUserId", async () => {
			expect((await listModLogs(prisma, { action: "ban" })).pagination.total).toBe(2);
			expect((await listModLogs(prisma, { actorId: nicknamed.id })).logs.map(l => l.action)).toEqual(["wipe-user"]);
			expect((await listModLogs(prisma, { targetUserId: target.id })).pagination.total).toBe(3);
			expect((await listModLogs(prisma, { action: "ban", targetUserId: target.id })).pagination.total).toBe(1);
		});

		it("ignores an actorId filter of 0 (falsy) — system rows cannot be isolated that way", async () => {
			expect((await listModLogs(prisma, { actorId: 0 })).pagination.total).toBe(6);
		});

		it("pages with skip/take and computes totalPages", async () => {
			const page1 = await listModLogs(prisma, { page: 1, limit: 4 });
			const page2 = await listModLogs(prisma, { page: 2, limit: 4 });
			expect(page1.pagination).toEqual({ page: 1, limit: 4, total: 6, totalPages: 2 });
			expect(page1.logs).toHaveLength(4);
			expect(page2.logs).toHaveLength(2);
			expect(page2.logs.map(l => l.id)).toEqual([ids[1], ids[0]]);
		});

		it("clamps limit to 1..100 and page to >= 1", async () => {
			expect((await listModLogs(prisma, { limit: 500 })).pagination.limit).toBe(100);
			expect((await listModLogs(prisma, { limit: 0 })).pagination.limit).toBe(1);
			expect((await listModLogs(prisma, { limit: -3 })).pagination.limit).toBe(1);
			expect((await listModLogs(prisma, { page: 0 })).pagination.page).toBe(1);
			expect((await listModLogs(prisma, { page: -1 })).pagination.page).toBe(1);
		});

		it("reports totalPages 1 for an empty result", async () => {
			const result = await listModLogs(prisma, { action: "no-such-action" });
			expect(result.logs).toEqual([]);
			expect(result.pagination).toEqual({ page: 1, limit: 25, total: 0, totalPages: 1 });
		});
	});
});
