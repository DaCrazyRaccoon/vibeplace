import { beforeEach, describe, expect, it } from "vitest";
import { agent } from "../helpers/app.js";
import { encodePng } from "../helpers/png.js";
import { withRateLimit } from "../auth/helpers.js";
import { RESTORE_RUN_LIMIT } from "../../src/routes/template-restore.js";
import { pixelService } from "../../src/services/pixel.js";
import { MAX_ROLLBACK_PIXELS, restoreBatch } from "../../src/services/pixel-moderation.js";
import {
	MAX_TEMPLATE_RESTORE_PIXELS, restoreFromTemplate, TemplateRestoreBusyError, TemplateRestoreTooLargeError
} from "../../src/services/template-restore.js";
import { COLOR_PALETTE } from "../../src/utils/colors.js";
import { createUser, paintPixels, prisma, setupDb, staffAgent, UserRole, waitForLog } from "./helpers.js";

/**
 * Restore from template (services/template-restore.ts,
 * routes/template-restore.ts): moderators and up repaint an area from one of
 * their own account templates.
 */

const TILE = { tileX: 710, tileY: 310 };
const GX = TILE.tileX * 1000 + 10;
const GY = TILE.tileY * 1000 + 10;
const PREVIEW = "/moderator/template-restore/preview";
const RUN = "/moderator/template-restore";

/** Colour ids of the 4 x 2 template; 0 is a see-through pixel. */
const PICTURE = [
	[5, 7, 0, 1],
	[5, 5, 7, 1]
];

function picture(rows: number[][]): Buffer {
	const rgba = new Uint8Array(rows.length * rows[0]!.length * 4);
	rows.flat()
		.forEach((id, i) => {
			if (id !== 0) rgba.set([...COLOR_PALETTE[id]!.rgb, 255], i * 4);
		});
	return encodePng(rgba, rows[0]!.length, rows.length);
}

async function saveTemplate(userId: number, over: Record<string, unknown> = {}) {
	return prisma.userTemplate.create({
		data: {
			userId,
			name: "Castle",
			imageMime: "image/png",
			image: new Uint8Array(picture(PICTURE)),
			imageHash: "0".repeat(64),
			naturalW: 4,
			naturalH: 2,
			gx: GX,
			gy: GY,
			w: 4,
			h: 2,
			opacity: 0.7,
			visible: true,
			locked: true,
			aspectLock: true,
			// A hidden colour is restored all the same: the picture is the source.
			disabled: "5",
			...over
		}
	});
}

async function livePixels() {
	const rows = await prisma.pixel.findMany({ where: TILE, orderBy: [{ y: "asc" }, { x: "asc" }] });
	return rows.map(row => `${row.x},${row.y}:${row.colorId}:${row.paintedBy}`);
}

describe("restore from template", () => {
	let griefer: Awaited<ReturnType<typeof createUser>>;
	let artist: Awaited<ReturnType<typeof createUser>>;

	beforeEach(async () => {
		await setupDb();
		griefer = await createUser({ pixelsPainted: 50 });
		artist = await createUser();
		// Right colours (artist), wrong colours, an erased spot and a pixel under the see-through one (griefer).
		await paintPixels({ userId: artist.id, ...TILE, pixels: [{ x: 10, y: 10, colorId: 5 }, { x: 11, y: 11, colorId: 5 }] });
		await paintPixels({
			userId: griefer.id, ...TILE, pixels: [
				{ x: 11, y: 10, colorId: 5 },
				{ x: 12, y: 10, colorId: 9 },
				{ x: 10, y: 11, colorId: 0 },
				{ x: 12, y: 11, colorId: 3 }
			]
		});
	});

	describe("who may use it", () => {
		it("refuses a visitor and a player, lets a moderator in", async () => {
			for (const path of [PREVIEW, RUN]) {
				const visitor = await (await agent()).post(path)
					.send({ templateId: 1 });
				expect(visitor.status, path).toBe(401);
				const { agent: player, user } = await staffAgent(UserRole.User);
				const template = await saveTemplate(user.id);
				const res = await player.post(path)
					.send({ templateId: template.id });
				expect(res.status, path).toBe(403);
			}
			expect(await prisma.deletedPixel.count()).toBe(0);
			const { agent: moderator, user } = await staffAgent(UserRole.Moderator);
			const template = await saveTemplate(user.id);
			const ok = await moderator.post(PREVIEW)
				.send({ templateId: template.id });
			expect(ok.status).toBe(200);
		});

		it("refuses banned staff", async () => {
			const { agent: moderator, user } = await staffAgent(UserRole.Moderator);
			const template = await saveTemplate(user.id);
			await prisma.user.update({ where: { id: user.id }, data: { timeoutUntil: new Date(Date.now() + 3_600_000) } });
			const res = await moderator.post(RUN)
				.send({ templateId: template.id });
			expect(res.status).toBe(403);
			expect(await prisma.deletedPixel.count()).toBe(0);
		});

		it("takes only the caller's own template", async () => {
			const { user: other } = await staffAgent(UserRole.Admin);
			const theirs = await saveTemplate(other.id);
			const { agent: moderator } = await staffAgent(UserRole.Moderator);
			const before = await livePixels();
			for (const path of [PREVIEW, RUN]) {
				const res = await moderator.post(path)
					.send({ templateId: theirs.id });
				expect(res.status, path).toBe(404);
				for (const templateId of ["1", 0, 1.5, null]) {
					const bad = await moderator.post(path)
						.send({ templateId });
					expect(bad.status, `${path} ${String(templateId)}`).toBe(400);
				}
			}
			expect(await livePixels()).toEqual(before);
		});
	});

	describe("the preview", () => {
		it("counts wrong and empty spots and changes nothing", async () => {
			const { agent: moderator, user } = await staffAgent(UserRole.Moderator);
			const template = await saveTemplate(user.id);
			const before = await livePixels();
			const res = await moderator.post(PREVIEW)
				.send({ templateId: template.id });
			expect(res.status).toBe(200);
			expect(res.body).toEqual({ total: 7, wrong: 2, missing: 3, toRestore: 5, kept: 0, cap: MAX_ROLLBACK_PIXELS, overCap: false });
			expect(MAX_TEMPLATE_RESTORE_PIXELS).toBe(250_000);
			expect(await livePixels()).toEqual(before);
		});

		it("refuses a template placed at another size than its picture", async () => {
			const { agent: moderator, user } = await staffAgent(UserRole.Moderator);
			const template = await saveTemplate(user.id, { w: 8, h: 4 });
			for (const path of [PREVIEW, RUN]) {
				const res = await moderator.post(path)
					.send({ templateId: template.id });
				expect(res.status, path).toBe(400);
			}
			expect(await prisma.deletedPixel.count()).toBe(0);
		});
	});

	describe("the restore", () => {
		it("writes the template colours, leaves right and see-through pixels alone, and pays nobody", async () => {
			const { agent: moderator, user } = await staffAgent(UserRole.Moderator);
			const template = await saveTemplate(user.id);
			const res = await moderator.post(RUN)
				.send({ templateId: template.id, confirmCount: 5 });
			expect(res.status).toBe(200);
			expect(res.body).toMatchObject({ restored: 5, replaced: 3, kept: 0 });
			expect(typeof res.body.batchId).toBe("string");
			expect(await livePixels()).toEqual([
				`10,10:5:${artist.id}`, `11,10:7:${user.id}`, `12,10:9:${griefer.id}`, `13,10:1:${user.id}`,
				`10,11:5:${user.id}`, `11,11:5:${artist.id}`, `12,11:7:${user.id}`, `13,11:1:${user.id}`
			]);

			// The staff member gains nothing and spends nothing.
			const after = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
			expect([after.pixelsPainted, after.level, after.droplets, after.currentCharges])
				.toEqual([user.pixelsPainted, user.level, user.droplets, user.currentCharges]);
			expect(await prisma.paintEvent.count()).toBe(0);
			expect(await prisma.userRegionStats.count({ where: { userId: user.id } })).toBe(0);
			// The replaced pixels leave their painter's count, as in an area wipe.
			expect((await prisma.user.findUniqueOrThrow({ where: { id: griefer.id } })).pixelsPainted).toBe(47);

			// One bin batch holds what was there.
			const bin = await prisma.deletedPixel.findMany({ orderBy: [{ y: "asc" }, { x: "asc" }] });
			expect(bin.map(row => [row.x, row.y, row.colorId, row.paintedBy, row.batchId, row.cause, row.deletedBy])).toEqual([
				[11, 10, 5, griefer.id, res.body.batchId, "template-restore", user.id],
				[10, 11, 0, griefer.id, res.body.batchId, "template-restore", user.id],
				[12, 11, 3, griefer.id, res.body.batchId, "template-restore", user.id]
			]);

			const log = await waitForLog("template-restore", { actorId: user.id });
			expect(JSON.parse(log.details)).toMatchObject({
				templateId: template.id, templateName: "Castle",
				x0: GX, y0: GY, x1: GX + 3, y1: GY + 1,
				total: 7, wrong: 2, missing: 3, restored: 5, replaced: 3, batchId: res.body.batchId
			});
			expect(log.image).not.toBeNull();

			// The tile picture has the new colours: nothing is left to restore.
			const again = await moderator.post(PREVIEW)
				.send({ templateId: template.id });
			expect(again.body).toMatchObject({ total: 7, wrong: 0, missing: 0, toRestore: 0 });
			const none = await moderator.post(RUN)
				.send({ templateId: template.id });
			expect(none.body).toEqual({ restored: 0, replaced: 0, kept: 0, batchId: null });
			expect(await prisma.moderationLog.count({ where: { action: "template-restore" } })).toBe(1);
		});

		it("shows a written pixel as painted by Admin, and the staff member's own paint as theirs", async () => {
			const { agent: moderator, user } = await staffAgent(UserRole.Moderator);
			const template = await saveTemplate(user.id);
			await moderator.post(RUN)
				.send({ templateId: template.id, confirmCount: 5 });
			await paintPixels({ userId: user.id, ...TILE, pixels: [{ x: 20, y: 20, colorId: 4 }] });

			const written = await pixelService.getPixelInfo({ season: 0, ...TILE, x: 11, y: 10 });
			expect(written.paintedBy).toEqual([{ id: -2, name: "Admin", paintedAt: expect.any(Date) }]);
			const own = await pixelService.getPixelInfo({ season: 0, ...TILE, x: 20, y: 20 });
			expect(own.paintedBy).toMatchObject([{ id: user.id }]);
			const kept = await pixelService.getPixelInfo({ season: 0, ...TILE, x: 10, y: 10 });
			expect(kept.paintedBy).toMatchObject([{ id: artist.id }]);

			// Rectangle mode: the same answer per cell.
			const area = await pixelService.getPixelInfo({ season: 0, ...TILE, x0: 10, y0: 10, x1: 11, y1: 10 });
			expect((area.paintedBy as { id: number }[]).map(entry => entry.id)).toEqual([artist.id, -2]);
		});

		it("is undone by a restore of its bin batch", async () => {
			const { agent: moderator, user } = await staffAgent(UserRole.Moderator);
			const template = await saveTemplate(user.id);
			const before = await livePixels();
			const res = await moderator.post(RUN)
				.send({ templateId: template.id });
			// A player paints over one restored pixel: the undo keeps the newer pixel.
			await prisma.pixel.updateMany({ where: { ...TILE, x: 13, y: 11 }, data: { colorId: 8, paintedBy: artist.id, paintedAt: new Date() } });
			const undo = await moderator.post("/moderator/pixels/restore")
				.send({ batchId: res.body.batchId });
			expect(undo.status).toBe(200);
			expect(undo.body).toMatchObject({ restored: 3, skipped: 0 });
			expect(await livePixels()).toEqual([...before, `13,11:8:${artist.id}`]);
			expect((await prisma.user.findUniqueOrThrow({ where: { id: griefer.id } })).pixelsPainted).toBe(50);
			expect(await prisma.deletionBatch.count()).toBe(0);
			// The undo's audit entry and tile redraws run after the answer: let them end before the next reset.
			await waitForLog("restore-batch", { actorId: user.id });
			await new Promise(resolve => setTimeout(resolve, 500));
		});

		it("answers 409 with the new numbers when the canvas moved since the preview", async () => {
			const { agent: moderator, user } = await staffAgent(UserRole.Moderator);
			const template = await saveTemplate(user.id);
			const before = await livePixels();
			const res = await moderator.post(RUN)
				.send({ templateId: template.id, confirmCount: 100 });
			expect(res.status).toBe(409);
			expect(res.body).toMatchObject({ status: 409, total: 7, wrong: 2, missing: 3, toRestore: 5, overCap: false });
			expect(await livePixels()).toEqual(before);
			const bad = await moderator.post(RUN)
				.send({ templateId: template.id, confirmCount: -1 });
			expect(bad.status).toBe(400);
		});

		it("refuses more pixels than the cap and changes nothing", async () => {
			// The real cap is too large to seed: the same check with a cap of 4.
			const moderator = await createUser({ role: UserRole.Moderator });
			const template = await saveTemplate(moderator.id);
			const before = await livePixels();
			const actor = { id: moderator.id, role: UserRole.Moderator };
			const error = await restoreFromTemplate(prisma, template, actor, { cap: 4 })
				.catch((caught: unknown) => caught);
			expect(error).toBeInstanceOf(TemplateRestoreTooLargeError);
			expect((error as TemplateRestoreTooLargeError).preview).toMatchObject({ toRestore: 5, cap: 4, overCap: true });
			expect(await livePixels()).toEqual(before);
			expect(await prisma.deletionBatch.count()).toBe(0);
			expect((await restoreFromTemplate(prisma, template, actor, { cap: 5 })).restored).toBe(5);
		});

		it("runs one restore at a time per staff member", async () => {
			const moderator = await createUser({ role: UserRole.Moderator });
			const template = await saveTemplate(moderator.id);
			const actor = { id: moderator.id, role: UserRole.Moderator };
			const [first, second] = await Promise.allSettled([restoreFromTemplate(prisma, template, actor), restoreFromTemplate(prisma, template, actor)]);
			expect(first.status).toBe("fulfilled");
			expect(second).toMatchObject({ status: "rejected" });
			expect((second as PromiseRejectedResult).reason).toBeInstanceOf(TemplateRestoreBusyError);
		});

		it("limits a moderator's runs per hour, not an admin's", async () => {
			await withRateLimit(async () => {
				const { agent: moderator, user } = await staffAgent(UserRole.Moderator);
				const template = await saveTemplate(user.id, { gx: GX + 500 });
				for (let i = 0; i < RESTORE_RUN_LIMIT; i++) {
					await prisma.pixel.deleteMany({ where: { paintedBy: user.id } });
					await pixelService.updatePixelTile(TILE.tileX, TILE.tileY);
					const res = await moderator.post(RUN)
						.send({ templateId: template.id });
					expect(res.status, `run ${i}`).toBe(200);
				}
				const refused = await moderator.post(RUN)
					.send({ templateId: template.id });
				expect(refused.status).toBe(429);
			});
		}, 60_000);

		it("keeps the pixels of staff a moderator may not act on, and lets the owner overwrite them", async () => {
			const { agent: owner, user: ownerUser } = await staffAgent(UserRole.Owner);
			await paintPixels({ userId: ownerUser.id, ...TILE, pixels: [{ x: 13, y: 10, colorId: 9 }] });
			const { agent: moderator, user } = await staffAgent(UserRole.Moderator);
			const template = await saveTemplate(user.id);
			const preview = await moderator.post(PREVIEW)
				.send({ templateId: template.id });
			expect(preview.body).toMatchObject({ wrong: 2, missing: 2, toRestore: 4, kept: 1 });
			const res = await moderator.post(RUN)
				.send({ templateId: template.id });
			expect(res.body).toMatchObject({ restored: 4, kept: 1 });
			expect(await livePixels()).toContain(`13,10:9:${ownerUser.id}`);

			const own = await saveTemplate(ownerUser.id);
			const byOwner = await owner.post(RUN)
				.send({ templateId: own.id });
			expect(byOwner.body).toMatchObject({ restored: 1, replaced: 1, kept: 0 });
			expect(await livePixels()).toContain(`13,10:1:${ownerUser.id}`);
		});

		it("works across a tile border", async () => {
			const moderator = await createUser({ role: UserRole.Moderator });
			const template = await saveTemplate(moderator.id, { gx: TILE.tileX * 1000 + 998 });
			const result = await restoreFromTemplate(prisma, template, { id: moderator.id, role: UserRole.Moderator });
			expect(result).toMatchObject({ restored: 7, replaced: 0, batchId: null });
			expect(await prisma.pixel.count({ where: { tileX: TILE.tileX + 1, tileY: TILE.tileY, paintedBy: moderator.id } })).toBe(3);
			// Only empty spots were filled: there is no bin batch, the log entry names the run.
			expect(await prisma.deletionBatch.count()).toBe(0);
			const log = await waitForLog("template-restore", { actorId: moderator.id });
			expect(JSON.parse(log.details)).toMatchObject({ restored: 7, replaced: 0, batchId: null });
		});
	});
});
