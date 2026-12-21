import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { takeSnapshot } from "../../src/services/archive.js";
import { resetGriefHeatmapCache } from "../../src/services/grief-heatmap.js";
import { PixelService } from "../../src/services/pixel.js";
import { rateLimiter } from "../../src/services/rate-limiter.js";
import { RESTORE_RUN_LIMIT, RESTORE_RUN_WINDOW_MS } from "../../src/routes/template-restore.js";
import { UserRole } from "../../src/types/index.js";
import { loggedIn } from "../auth/helpers.js";
import { createUser, ensureRegion, ensureSystemUsers, prisma, resetDb } from "../helpers/db.js";
import { ensureTileRow } from "../paint/helpers.js";
import { withRateLimit } from "../auth/helpers.js";
import { staffAgent } from "./helpers.js";

describe("restore requests", () => {
	let dir: string;
	let snapshotId: string;
	const savedDir = process.env["ARCHIVE_DIR"];
	// Tile 400/400 holds a 3×1 line of colour 5 in the snapshot; then a griefer paints it over.
	const x0 = 400 * 1000 + 10;
	const y0 = 400 * 1000 + 20;

	beforeAll(async () => {
		dir = await fs.mkdtemp(path.join(os.tmpdir(), "openplace-restore-request-"));
		process.env["ARCHIVE_DIR"] = dir;
		await resetDb();
		await ensureSystemUsers();
		await ensureRegion();
		const artist = await createUser();
		await ensureTileRow(400, 400);
		await prisma.pixel.createMany({
			data: [0, 1, 2].map(i => ({ season: 0, tileX: 400, tileY: 400, x: 10 + i, y: 20, colorId: 5, paintedBy: artist.id }))
		});
		const service = new PixelService(prisma);
		await service.updatePixelTile(400, 400);
		snapshotId = (await takeSnapshot(prisma, { now: new Date(Date.now() - 60 * 60_000) })).id;
		const griefer = await createUser();
		await prisma.pixel.updateMany({ where: { tileX: 400, tileY: 400 }, data: { colorId: 9, paintedBy: griefer.id } });
		await service.updatePixelTile(400, 400);
	});

	afterAll(async () => {
		if (savedDir === undefined) delete process.env["ARCHIVE_DIR"];
		else process.env["ARCHIVE_DIR"] = savedDir;
		await fs.rm(dir, { recursive: true, force: true });
	});

	it("files a request, and staff paint the snapshot back", async () => {
		const player = await loggedIn();
		const filed = await player.agent.post("/restore-requests")
			.send({ x0, y0, x1: x0 + 2, y1: y0, snapshotId, notes: "Our flag was griefed" });
		expect(filed.status)
			.toBe(200);

		const mod = await staffAgent(UserRole.Moderator);
		const list = await mod.agent.get("/moderator/restore-requests");
		expect(list.body.requests)
			.toHaveLength(1);
		expect(list.body.requests[0])
			.toMatchObject({ id: filed.body.id, userName: player.user.name, notes: "Our flag was griefed", status: "open" });
		expect((await mod.agent.get("/moderator/restore-requests/count")).body)
			.toEqual({ count: 1 });
		const image = await mod.agent.get(`/moderator/restore-requests/${filed.body.id}/image`);
		expect(image.headers["content-type"])
			.toBe("image/png");

		const preview = await mod.agent.post(`/moderator/restore-requests/${filed.body.id}/preview`);
		expect(preview.body)
			.toMatchObject({ toRestore: 3 });
		const run = await mod.agent.post(`/moderator/restore-requests/${filed.body.id}/restore`)
			.send({ confirmCount: 3 });
		expect(run.status)
			.toBe(200);
		const colours = await prisma.pixel.findMany({ where: { tileX: 400, tileY: 400 }, select: { colorId: true } });
		expect(colours.map(pixel => pixel.colorId))
			.toEqual([5, 5, 5]);

		const done = await prisma.restoreRequest.findUnique({ where: { id: filed.body.id } });
		expect(done)
			.toMatchObject({ status: "restored", resolvedBy: mod.user.id, restored: 3 });
		const notice = await prisma.notification.findFirst({ where: { userId: player.user.id, title: "Restore request" } });
		expect(notice?.message)
			.toContain("3 pixels");
		// A handled request cannot be run again.
		expect((await mod.agent.post(`/moderator/restore-requests/${filed.body.id}/dismiss`)).status)
			.toBe(400);
	});

	it("refuses a day without a picture, and players cannot see the staff list", async () => {
		const player = await loggedIn();
		const res = await player.agent.post("/restore-requests")
			.send({ x0, y0, x1: x0 + 2, y1: y0, snapshotId: "20200101-0000" });
		expect(res.status)
			.toBe(400);
		expect(res.body.error)
			.toBe("That day has no saved picture of the canvas");
		expect((await player.agent.get("/moderator/restore-requests")).status)
			.toBe(403);
	});

	it("dismisses a request and tells the player", async () => {
		const player = await loggedIn();
		const filed = await player.agent.post("/restore-requests")
			.send({ x0, y0, x1: x0, y1: y0, snapshotId });
		const mod = await staffAgent(UserRole.Moderator);
		expect((await mod.agent.post(`/moderator/restore-requests/${filed.body.id}/dismiss`)).status)
			.toBe(200);
		const notice = await prisma.notification.findFirst({ where: { userId: player.user.id, title: "Restore request" } });
		expect(notice?.message)
			.toContain("left it as it is");
	});

	it("counts a moderator's runs towards the template restore limit", async () => {
		await withRateLimit(async () => {
			const spend = (userId: number) => {
				for (let i = 0; i < RESTORE_RUN_LIMIT; i++) rateLimiter.checkRateLimit(String(userId), RESTORE_RUN_LIMIT, RESTORE_RUN_WINDOW_MS, "template-restore");
			};
			const mod = await staffAgent(UserRole.Moderator);
			spend(mod.user.id);
			expect((await mod.agent.post("/moderator/restore-requests/999999/restore")).status)
				.toBe(429);
			// Admins have no limit: this one gets as far as the missing request.
			const admin = await staffAgent(UserRole.Admin);
			spend(admin.user.id);
			expect((await admin.agent.post("/moderator/restore-requests/999999/restore")).status)
				.toBe(400);
		});
	});

	it("counts this week's requests on the staff grief heat, weighted by tile", async () => {
		resetGriefHeatmapCache();
		const mod = await staffAgent(UserRole.Moderator);
		const res = await mod.agent.get("/moderator/grief-heatmap");
		expect(res.status)
			.toBe(200);
		expect(res.body)
			.toMatchObject({ window: "grief", cellSize: 1000 });
		// The two requests filed above, both on tile 400/400, two points each.
		expect(res.body.cells)
			.toContainEqual([400, 400, 4]);
		expect((await (await loggedIn()).agent.get("/moderator/grief-heatmap")).status)
			.toBe(403);
	});
});
