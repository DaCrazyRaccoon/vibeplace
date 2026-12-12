import { beforeAll, describe, expect, it } from "vitest";
import type TestAgent from "supertest/lib/agent.js";
import { agent } from "../helpers/app.js";
import { wipeAreaPixels, wipeUserPixels } from "../../src/services/pixel-moderation.js";
import { createUser, isPng, paintPixels, pngSize, prisma, setupDb, staffAgent, UserRole, waitFor, waitForLog } from "./helpers.js";

const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/;

function uint32s(buffer: Buffer): number[] {
	const out: number[] = [];
	for (let i = 0; i < buffer.length; i += 4) out.push(buffer.readUInt32LE(i));
	return out;
}

describe("routes/moderator — pixel tools", () => {
	let mod: TestAgent;
	let modUser: Awaited<ReturnType<typeof createUser>>;
	let admin: TestAgent;
	let player: TestAgent;

	beforeAll(async () => {
		await setupDb();
		({ agent: mod, user: modUser } = await staffAgent(UserRole.Moderator, { name: "px_mod" }));
		({ agent: admin } = await staffAgent(UserRole.Admin, { name: "px_admin" }));
		({ agent: player } = await staffAgent(UserRole.User, { name: "px_player" }));
	});

	describe("GET /moderator/pixel-area/:season/:tileX/:tileY", () => {
		let painter: Awaited<ReturnType<typeof createUser>>;
		let banned: Awaited<ReturnType<typeof createUser>>;

		beforeAll(async () => {
			painter = await createUser({ name: "px_painter" });
			banned = await createUser({ name: "px_banned", banned: true });
			await paintPixels({ userId: painter.id, tileX: 100, tileY: 100, pixels: [{ x: 10, y: 10 }, { x: 11, y: 11 }] });
			await paintPixels({ userId: banned.id, tileX: 100, tileY: 100, pixels: [{ x: 11, y: 10 }] });
		});

		it("is staff-only", async () => {
			expect((await (await agent()).get("/moderator/pixel-area/s0/100/100?x0=10&y0=10&x1=11&y1=11")).status).toBe(401);
			expect((await player.get("/moderator/pixel-area/s0/100/100?x0=10&y0=10&x1=11&y1=11")).status).toBe(403);
		});

		it("validates the rectangle, season and coordinates", async () => {
			expect((await mod.get("/moderator/pixel-area/s0/100/100?x0=10&y0=10&x1=5&y1=11")).body).toEqual({ error: "Bad Request", status: 400 });
			expect((await mod.get("/moderator/pixel-area/s0/100/100?x0=10&y0=12&x1=11&y1=11")).body).toEqual({ error: "Bad Request", status: 400 });
			expect((await mod.get("/moderator/pixel-area/s1/100/100?x0=10&y0=10&x1=11&y1=11")).body).toEqual({ error: "Bad Request", status: 400 });
			expect((await mod.get("/moderator/pixel-area/s0/100/100?x0=10&y0=10&x1=1000&y1=11")).body).toEqual({ error: "Bad Request", status: 400 });
			expect((await mod.get("/moderator/pixel-area/s0/100/100?x0=-1&y0=10&x1=11&y1=11")).body).toEqual({ error: "Bad Request", status: 400 });
			expect((await mod.get("/moderator/pixel-area/s0/abc/100?x0=10&y0=10&x1=11&y1=11")).body).toEqual({ error: "Bad Request", status: 400 });
			expect((await mod.get("/moderator/pixel-area/s0/100/100")).body).toEqual({ error: "Bad Request", status: 400 });
		});

		it("answers the painter ids as little-endian uint32s in row-major order (0 = empty, banned painters included)", async () => {
			const res = await mod.get("/moderator/pixel-area/s0/100/100?x0=10&y0=10&x1=11&y1=11").buffer(true)
				.parse((response, callback) => {
					const chunks: Buffer[] = [];
					response.on("data", (chunk: Buffer) => chunks.push(chunk));
					response.on("end", () => callback(null, Buffer.concat(chunks)));
				});
			expect(res.status).toBe(200);
			expect(res.headers["content-type"]).toBe("application/octet-stream");
			expect(uint32s(res.body as Buffer)).toEqual([painter.id, banned.id, 0, painter.id]);
		});
	});

	describe("POST /moderator/pixels/clear-area", () => {
		it("is staff-only", async () => {
			expect((await player.post("/moderator/pixels/clear-area").send({ x0: 0, y0: 0, x1: 1, y1: 1 })).status).toBe(403);
		});

		it("validates the rectangle with the service messages", async () => {
			expect((await mod.post("/moderator/pixels/clear-area").send({})).body).toEqual({ error: "Coordinates out of range", status: 400 });
			expect((await mod.post("/moderator/pixels/clear-area").send({ x0: 5, y0: 0, x1: 1, y1: 1 })).body).toEqual({ error: "Rectangle corners are inverted", status: 400 });
			expect((await mod.post("/moderator/pixels/clear-area").send({ x0: 0, y0: 0, x1: 1000, y1: 999 })).body).toEqual({ error: "Area too large (max 1000000 pixels)", status: 400 });
			expect((await mod.post("/moderator/pixels/clear-area").send({ x0: "0", y0: "0", x1: "1.5", y1: "1" })).body).toEqual({ error: "Coordinates out of range", status: 400 });
		});

		it("validates userIds when given", async () => {
			for (const userIds of [[], "5", [0], [-1], [1.5], ["1"], Array.from({ length: 101 }, (_, i) => i + 1)]) {
				const res = await mod.post("/moderator/pixels/clear-area").send({ x0: 0, y0: 0, x1: 1, y1: 1, userIds });
				expect(res.body).toEqual({ error: "Bad userIds", status: 400 });
			}
		});

		it("moves the rectangle's pixels into the bin and answers the batch summary", async () => {
			const a = await createUser({ name: "px_clear_a" });
			const b = await createUser({ name: "px_clear_b" });
			await paintPixels({ userId: a.id, tileX: 200, tileY: 200, pixels: [{ x: 1, y: 1 }, { x: 2, y: 1 }] });
			await paintPixels({ userId: b.id, tileX: 200, tileY: 200, pixels: [{ x: 3, y: 1 }] });
			const res = await mod.post("/moderator/pixels/clear-area").send({ x0: "200001", y0: 200_001, x1: 200_003, y1: 200_001, userIds: [a.id], season: "abc" });
			expect(res.status).toBe(200);
			expect(res.body).toEqual({ cleared: 2, batchId: expect.stringMatching(UUID), tiles: 1 });
			expect(await prisma.pixel.count({ where: { tileX: 200, tileY: 200 } })).toBe(1);
			expect(await prisma.deletedPixel.count({ where: { batchId: res.body.batchId, cause: "area-wipe", deletedBy: modUser.id } })).toBe(2);
			await waitForLog("area-wipe", { targetUserId: a.id });
		});

		it("scopes the clear to the requested season (nothing lives in season 1, so nothing moves — but a batch is still logged)", async () => {
			const user = await createUser({ name: "px_clear_season" });
			await paintPixels({ userId: user.id, tileX: 201, tileY: 200, pixels: [{ x: 1, y: 1 }] });
			const res = await mod.post("/moderator/pixels/clear-area").send({ x0: 201_000, y0: 200_000, x1: 201_005, y1: 200_005, season: 1 });
			expect(res.body).toEqual({ cleared: 0, batchId: expect.stringMatching(UUID), tiles: 0 });
			expect(await prisma.pixel.count({ where: { paintedBy: user.id } })).toBe(1);
			const log = await waitFor(() => prisma.moderationLog.findFirst({ where: { action: "area-wipe", details: { contains: res.body.batchId } } }));
			expect(JSON.parse(log.details)).toMatchObject({ deleted: 0, tiles: 0 });
		});
	});

	describe("POST /moderator/pixels/area-painters", () => {
		it("validates the rectangle", async () => {
			expect((await mod.post("/moderator/pixels/area-painters").send({ x0: 1, y0: 1, x1: 0, y1: 1 })).body).toEqual({ error: "Rectangle corners are inverted", status: 400 });
		});

		it("lists painters with counts, names and ban state", async () => {
			const a = await createUser({ name: "px_ap_a" });
			const b = await createUser({ name: "px_ap_b", banned: true });
			await paintPixels({ userId: a.id, tileX: 300, tileY: 300, pixels: [{ x: 1, y: 1 }] });
			await paintPixels({ userId: b.id, tileX: 300, tileY: 300, pixels: [{ x: 2, y: 1 }, { x: 3, y: 1 }] });
			const res = await mod.post("/moderator/pixels/area-painters").send({ x0: 300_000, y0: 300_000, x1: 300_010, y1: 300_010 });
			expect(res.body).toEqual({ painters: [
				{ userId: b.id, name: "px_ap_b", banned: true, count: 2 },
				{ userId: a.id, name: "px_ap_a", banned: false, count: 1 }
			] });
		});
	});

	describe("POST /moderator/pixels/area-pixels", () => {
		const area = { x0: 310_999, y0: 310_000, x1: 311_001, y1: 310_001 };

		it("is staff-only", async () => {
			expect((await (await agent()).post("/moderator/pixels/area-pixels").send({ ...area, userIds: [1] })).status).toBe(401);
			expect((await player.post("/moderator/pixels/area-pixels").send({ ...area, userIds: [1] })).status).toBe(403);
		});

		it("validates the rectangle and the user ids", async () => {
			expect((await mod.post("/moderator/pixels/area-pixels").send({ x0: 1, y0: 1, x1: 0, y1: 1, userIds: [1] })).body)
				.toEqual({ error: "Rectangle corners are inverted", status: 400 });
			expect((await mod.post("/moderator/pixels/area-pixels").send({ x0: 0, y0: 0, x1: 4000, y1: 10, userIds: [1] })).status).toBe(400);
			const tooMany = Array.from({ length: 1001 }, (_, i) => i + 1);
			for (const userIds of [undefined, [], "7", [0], [1.5], ["7"], [-3], tooMany]) {
				expect((await mod.post("/moderator/pixels/area-pixels").send({ ...area, userIds })).body).toEqual({ error: "Bad userIds", status: 400 });
			}
		});

		it("answers the asked painters' pixels across a tile seam", async () => {
			const a = await createUser({ name: "px_apx_a" });
			const b = await createUser({ name: "px_apx_b" });
			await paintPixels({ userId: a.id, tileX: 310, tileY: 310, pixels: [{ x: 999, y: 0 }, { x: 998, y: 0 }] });
			await paintPixels({ userId: a.id, tileX: 311, tileY: 310, pixels: [{ x: 1, y: 1 }] });
			await paintPixels({ userId: b.id, tileX: 311, tileY: 310, pixels: [{ x: 0, y: 0 }] });
			const res = await mod.post("/moderator/pixels/area-pixels").send({ ...area, userIds: [a.id] });
			expect(res.status).toBe(200);
			expect(res.body).toEqual({ painters: [{ userId: a.id, xy: [0, 0, 2, 1] }], count: 2, truncated: false });
		});
	});

	describe("POST /moderator/pixels/wipe-user", () => {
		it("validates userId and answers 404 for unknown users", async () => {
			for (const body of [{}, { userId: 0 }, { userId: "abc" }]) {
				expect((await mod.post("/moderator/pixels/wipe-user").send(body)).body).toEqual({ error: "Bad Request", status: 400 });
			}
			expect((await mod.post("/moderator/pixels/wipe-user").send({ userId: 999_999 })).body).toEqual({ error: "User not found", status: 404 });
		});

		it("lets only admins wipe staff pixels", async () => {
			const staff = await createUser({ role: UserRole.Moderator });
			await paintPixels({ userId: staff.id, tileX: 400, tileY: 400, pixels: [{ x: 1, y: 1 }] });
			expect((await mod.post("/moderator/pixels/wipe-user").send({ userId: staff.id })).body).toEqual({ error: "Only admins can wipe staff pixels", status: 403 });
			const res = await admin.post("/moderator/pixels/wipe-user").send({ userId: staff.id });
			expect(res.body).toEqual({ deleted: 1, batchId: expect.stringMatching(UUID), tiles: 1 });
			await waitForLog("wipe-user", { targetUserId: staff.id });
		});

		it("wipes a player's pixels and reports progress under the client opId", async () => {
			const target = await createUser({ name: "px_wipe_target" });
			await paintPixels({ userId: target.id, tileX: 401, tileY: 400, pixels: [{ x: 1, y: 1 }, { x: 2, y: 1 }, { x: 3, y: 1 }] });
			const res = await mod.post("/moderator/pixels/wipe-user").send({ userId: String(target.id), opId: "wipe-route-op-01" });
			expect(res.status).toBe(200);
			expect(res.body).toEqual({ deleted: 3, batchId: expect.stringMatching(UUID), tiles: 1 });
			expect((await mod.get("/moderator/pixels/progress?opId=wipe-route-op-01")).body).toEqual({ done: 3, total: 3, finished: true });
			const rows = await prisma.deletedPixel.findMany({ where: { batchId: res.body.batchId } });
			expect(rows).toHaveLength(3);
			expect(rows.every(r => r.cause === "user-wipe" && r.deletedBy === modUser.id)).toBe(true);
			await waitForLog("wipe-user", { targetUserId: target.id });
		});
	});

	describe("GET /moderator/pixels/deletions", () => {
		it("lists recent batches with the appeal window, optionally for one user", async () => {
			await prisma.deletedPixel.deleteMany();
			const a = await createUser({ name: "px_del_a" });
			const b = await createUser({ name: "px_del_b" });
			await paintPixels({ userId: a.id, tileX: 500, tileY: 500, pixels: [{ x: 1, y: 1 }] });
			await paintPixels({ userId: b.id, tileX: 500, tileY: 500, pixels: [{ x: 2, y: 1 }] });
			const first = await wipeUserPixels(prisma, { userId: a.id, deletedBy: modUser.id, cause: "user-wipe" });
			await waitForLog("wipe-user", { targetUserId: a.id });
			const second = await wipeUserPixels(prisma, { userId: b.id, deletedBy: modUser.id, cause: "user-wipe" });
			await waitForLog("wipe-user", { targetUserId: b.id });
			await prisma.deletedPixel.updateMany({ where: { batchId: first.batchId }, data: { deletedAt: new Date("2026-09-01T00:00:00Z") } });
			await prisma.deletedPixel.updateMany({ where: { batchId: second.batchId }, data: { deletedAt: new Date("2026-09-02T00:00:00Z") } });
			const res = await mod.get("/moderator/pixels/deletions");
			expect(res.status).toBe(200);
			expect(res.body.appealDays).toBe(90);
			expect(res.body.batches.map((x: { batchId: string }) => x.batchId)).toEqual([second.batchId, first.batchId]);
			expect(res.body.batches[1]).toMatchObject({
				batchId: first.batchId,
				cause: "user-wipe",
				count: 1,
				deletedBy: modUser.id,
				deletedByName: "px_mod",
				owners: [{ id: a.id, name: "px_del_a", count: 1 }],
				ownerCount: 1,
				bbox: { minX: 500_001, minY: 500_001, maxX: 500_001, maxY: 500_001 }
			});
			const mine = await mod.get(`/moderator/pixels/deletions?userId=${a.id}`);
			expect(mine.body.batches.map((x: { batchId: string }) => x.batchId)).toEqual([first.batchId]);
			expect((await mod.get("/moderator/pixels/deletions?userId=abc")).body.batches).toHaveLength(2);
		});
	});

	describe("GET /moderator/pixels/batch-preview", () => {
		it("validates the batch id", async () => {
			expect((await mod.get("/moderator/pixels/batch-preview")).body).toEqual({ error: "Bad Request", status: 400 });
			expect((await mod.get("/moderator/pixels/batch-preview?batchId=")).status).toBe(400);
			expect((await mod.get(`/moderator/pixels/batch-preview?batchId=${"x".repeat(65)}`)).status).toBe(400);
		});

		it("answers 404 for an unknown batch", async () => {
			expect((await mod.get("/moderator/pixels/batch-preview?batchId=nope")).body).toEqual({ error: "No preview available", status: 404 });
		});

		it("renders the batch as a cached PNG", async () => {
			const user = await createUser({ name: "px_preview" });
			await paintPixels({ userId: user.id, tileX: 600, tileY: 600, pixels: [{ x: 1, y: 1, colorId: 7 }, { x: 2, y: 1, colorId: 7 }] });
			const wiped = await wipeAreaPixels(prisma, { season: 0, x0: 600_001, y0: 600_001, x1: 600_002, y1: 600_001, deletedBy: modUser.id });
			await waitFor(() => prisma.moderationLog.findFirst({ where: { action: "area-wipe", details: { contains: wiped.batchId } } }));
			const res = await mod.get(`/moderator/pixels/batch-preview?batchId=${wiped.batchId}`).buffer(true)
				.parse((response, callback) => {
					const chunks: Buffer[] = [];
					response.on("data", (chunk: Buffer) => chunks.push(chunk));
					response.on("end", () => callback(null, Buffer.concat(chunks)));
				});
			expect(res.status).toBe(200);
			expect(res.headers["content-type"]).toBe("image/png");
			expect(res.headers["cache-control"]).toBe("private, max-age=300");
			expect(isPng(res.body as Buffer)).toBe(true);
			expect(pngSize(res.body as Buffer)).toEqual({ width: 256, height: 128 });
		});
	});

	describe("POST /moderator/pixels/restore", () => {
		it("validates the batch id", async () => {
			for (const body of [{}, { batchId: "" }, { batchId: 5 }, { batchId: "x".repeat(65) }]) {
				expect((await mod.post("/moderator/pixels/restore").send(body)).body).toEqual({ error: "Bad Request", status: 400 });
			}
		});

		it("answers zeros for an unknown batch", async () => {
			expect((await mod.post("/moderator/pixels/restore").send({ batchId: "unknown" })).body).toEqual({ restored: 0, skipped: 0, tiles: 0 });
		});

		it("restores a batch and reports progress under the opId", async () => {
			const user = await createUser({ name: "px_restore" });
			await paintPixels({ userId: user.id, tileX: 700, tileY: 700, pixels: [{ x: 1, y: 1 }, { x: 2, y: 1 }] });
			const wiped = await wipeUserPixels(prisma, { userId: user.id, deletedBy: modUser.id, cause: "user-wipe" });
			await waitForLog("wipe-user", { targetUserId: user.id });
			const res = await mod.post("/moderator/pixels/restore").send({ batchId: wiped.batchId, opId: "restore-route-op1" });
			expect(res.body).toEqual({ restored: 2, skipped: 0, tiles: 1 });
			expect((await mod.get("/moderator/pixels/progress?opId=restore-route-op1")).body).toEqual({ done: 2, total: 2, finished: true });
			expect(await prisma.pixel.count({ where: { paintedBy: user.id } })).toBe(2);
			const log = await waitForLog("restore-batch", { actorId: modUser.id });
			expect(JSON.parse(log.details)).toMatchObject({ batchId: wiped.batchId, restored: 2 });
		});
	});

	describe("GET /moderator/pixels/progress", () => {
		it("rejects malformed op ids", async () => {
			for (const query of ["", "?opId=short", `?opId=${"a".repeat(65)}`, "?opId=has%20space1", "?opId=under_score1"]) {
				expect((await mod.get(`/moderator/pixels/progress${query}`)).body).toEqual({ error: "Bad Request", status: 400 });
			}
		});

		it("answers zeros for an unknown op id", async () => {
			expect((await mod.get("/moderator/pixels/progress?opId=never-seen-op-id")).body).toEqual({ done: 0, total: 0, finished: false });
		});

		it("is staff-only", async () => {
			expect((await player.get("/moderator/pixels/progress?opId=never-seen-op-id")).status).toBe(403);
		});
	});

	describe("POST /moderator/pixels/restore-user", () => {
		it("validates userId", async () => {
			for (const body of [{}, { userId: 0 }, { userId: "x" }]) {
				expect((await mod.post("/moderator/pixels/restore-user").send(body)).body).toEqual({ error: "Bad Request", status: 400 });
			}
		});

		it("restores ban and user-wipe batches only (area wipes stay deleted)", async () => {
			const user = await createUser({ name: "px_restore_user" });
			await paintPixels({ userId: user.id, tileX: 800, tileY: 800, pixels: [{ x: 1, y: 1 }] });
			await wipeAreaPixels(prisma, { season: 0, x0: 800_001, y0: 800_001, x1: 800_001, y1: 800_001, deletedBy: modUser.id });
			await paintPixels({ userId: user.id, tileX: 801, tileY: 800, pixels: [{ x: 1, y: 1 }] });
			await wipeUserPixels(prisma, { userId: user.id, deletedBy: modUser.id, cause: "user-wipe" });
			await waitForLog("wipe-user", { targetUserId: user.id });
			await paintPixels({ userId: user.id, tileX: 802, tileY: 800, pixels: [{ x: 1, y: 1 }, { x: 2, y: 1 }] });
			const banBatch = await wipeUserPixels(prisma, { userId: user.id, deletedBy: 0, cause: "ban" });
			await waitFor(() => prisma.moderationLog.findFirst({ where: { action: "wipe-user", details: { contains: banBatch.batchId } } }));
			const res = await mod.post("/moderator/pixels/restore-user").send({ userId: user.id, opId: "restore-user-rt-1" });
			expect(res.status).toBe(200);
			expect(res.body).toEqual({ restored: 3, skipped: 0, tiles: 2 });
			expect((await mod.get("/moderator/pixels/progress?opId=restore-user-rt-1")).body).toEqual({ done: 3, total: 3, finished: true });
			expect(await prisma.deletedPixel.count({ where: { paintedBy: user.id } })).toBe(1);
			expect((await prisma.deletedPixel.findFirst({ where: { paintedBy: user.id } }))!.cause).toBe("area-wipe");
			const log = await waitForLog("restore-user", { targetUserId: user.id });
			expect(log.actorId).toBe(modUser.id);
			expect(JSON.parse(log.details)).toEqual({ causes: ["ban", "user-wipe"], restored: 3, skipped: 0, tiles: 2, batches: 2 });
		});

		it("answers zeros when nothing is in the bin for the user", async () => {
			const user = await createUser();
			expect((await mod.post("/moderator/pixels/restore-user").send({ userId: user.id })).body).toEqual({ restored: 0, skipped: 0, tiles: 0 });
		});
	});
});
