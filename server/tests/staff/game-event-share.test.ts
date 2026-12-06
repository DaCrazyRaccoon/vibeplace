import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { gunzipSync } from "node:zlib";
import sharp from "sharp";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type TestAgent from "supertest/lib/agent.js";
import { buildShare, MAX_SHARE_PIXELS, shareBounds, shareKey } from "../../src/services/event-share.js";
import { packTarget } from "../../src/services/game-event.js";
import { clearSystemNotifications, prisma, setupDb, staffAgent, UserRole } from "./helpers.js";

/**
 * Template share codes made by the server (services/event-share.ts): with
 * TEMPLATE_SHARE_KEY set, a new event with a template gets its codes from
 * the share service without the admin's browser. A local server stands in
 * for the share service.
 */

const SIZE = 1000;
const KEY = "k".repeat(40);

function grid(pixels: [x: number, y: number, colorId: number][]): Uint8Array {
	const cells = new Uint8Array(SIZE * SIZE);
	for (const [x, y, colorId] of pixels) cells[y * SIZE + x] = colorId;
	return cells;
}

function upload(admin: TestAgent, uploadId: string, stop: number, tile: { x: number; y: number }, pixels: [number, number, number][]) {
	return admin.post(`/admin/game-events/targets?uploadId=${uploadId}&stop=${stop}&tileX=${tile.x}&tileY=${tile.y}`)
		.set("Content-Type", "application/octet-stream")
		.send(packTarget(grid(pixels)));
}

interface Stored { key: string | undefined; name: string; p: [number, number]; w: number; h: number; identity: string }

function decode(payload: string): { n: string; d: string; r: string; w: number; h: number; p: [number, number] } {
	const match = /^OPTT1G\.([\w-]+)$/.exec(payload)!;
	return JSON.parse(gunzipSync(Buffer.from(match[1]!, "base64url"))
		.toString("utf8"));
}

describe("event share codes made by the server", () => {
	let admin: TestAgent;
	let service: Server;
	let stored: Stored[];
	let refuse = false;

	beforeAll(async () => {
		await setupDb();
		({ agent: admin } = await staffAgent(UserRole.Admin, { name: "share_admin" }));
		service = createServer((req, res) => {
			const chunks: Buffer[] = [];
			req.on("data", chunk => chunks.push(chunk as Buffer));
			req.on("end", () => {
				const body = JSON.parse(Buffer.concat(chunks)
					.toString("utf8")) as { payload: string; identity: string };
				const data = decode(body.payload);
				res.setHeader("content-type", "application/json");
				if (refuse || req.headers["x-share-key"] !== KEY) {
					res.statusCode = 403;
					return res.end(JSON.stringify({ error: "Share key is not valid." }));
				}
				stored.push({ key: req.headers["x-share-key"] as string, name: data.n, p: data.p, w: data.w, h: data.h, identity: body.identity });
				res.statusCode = 201;
				return res.end(JSON.stringify({ code: `SHARE${String(stored.length)
					.padStart(5, "0")}`, reused: false }));
			});
		});
		await new Promise<void>(resolve => service.listen(0, "127.0.0.1", resolve));
		process.env["TEMPLATE_SHARE_ORIGIN"] = `http://127.0.0.1:${(service.address() as AddressInfo).port}`;
	});

	afterEach(() => {
		delete process.env["TEMPLATE_SHARE_KEY"];
		refuse = false;
	});

	afterAll(async () => {
		delete process.env["TEMPLATE_SHARE_ORIGIN"];
		await new Promise(resolve => service.close(resolve));
	});

	const endsAt = () => new Date(Date.now() + 3_600_000)
		.toISOString();

	it("builds the share the template tool reads: the image, its place and a stable identity", async () => {
		const tiles = [{ tileX: 3, tileY: 4, grid: grid([[998, 10, 7]]) }, { tileX: 4, tileY: 4, grid: grid([[1, 12, 5]]) }];
		expect(shareBounds(tiles)).toEqual({ gx: 3998, gy: 4010, w: 4, h: 3 });
		const share = (await buildShare("Party", tiles))!;
		const data = decode(share.payload);
		expect(data).toMatchObject({ v: 3, n: "Party", w: 4, h: 3, o: 0.7, a: true, x: [], p: [3998, 4010] });
		const image = await sharp(Buffer.from(data.d.split(",")[1]!, "base64"))
			.raw()
			.toBuffer({ resolveWithObject: true });
		expect([image.info.width, image.info.height]).toEqual([4, 3]);
		// Top-left is the red pixel; the rest of the first row has no target.
		expect([...image.data.subarray(0, 8)]).toEqual([237, 28, 36, 255, 0, 0, 0, 0]);
		expect(data.r.startsWith("data:image/png;base64,")).toBe(true);
		expect(share.identity).toMatch(/^[\w-]{43}$/);
		expect((await buildShare("Other name", tiles))!.identity).toBe(share.identity);
		expect(await buildShare("Empty", [{ tileX: 0, tileY: 0, grid: grid([]) }])).toBeNull();
		// Two pixels 5 tiles apart in both directions: too large for a code.
		expect(5001 * 5001).toBeGreaterThan(MAX_SHARE_PIXELS);
		expect(await buildShare("Wide", [{ tileX: 0, tileY: 0, grid: grid([[0, 0, 5]]) }, { tileX: 5, tileY: 5, grid: grid([[0, 0, 5]]) }])).toBeNull();
	});

	it("needs a key of at least 32 characters; without one the browser makes the codes", async () => {
		expect(shareKey()).toBeNull();
		process.env["TEMPLATE_SHARE_KEY"] = "too-short";
		expect(shareKey()).toBeNull();
		expect((await admin.get("/admin/game-events")).body.shareCodes).toBe("browser");
		stored = [];
		const uploadId = randomUUID();
		await upload(admin, uploadId, 0, { x: 300, y: 300 }, [[0, 0, 12]]);
		const created = await admin.post("/admin/game-events")
			.send({ type: "mosaic", title: "No key", endsAt: endsAt(), rewardDroplets: 0, lowerCooldown: false, uploadId, config: { milestones: [] } });
		expect(created.body).toEqual({ success: true, id: created.body.id });
		expect(stored).toEqual([]);
		process.env["TEMPLATE_SHARE_KEY"] = KEY;
		expect((await admin.get("/admin/game-events")).body.shareCodes).toBe("server");
	});

	it("gives a tile build one code per tile from the first open tile on: the open tile's before it answers, the rest after", async () => {
		process.env["TEMPLATE_SHARE_KEY"] = KEY;
		await clearSystemNotifications();
		stored = [];
		const tiles = [{ x: 310, y: 300 }, { x: 311, y: 300 }, { x: 312, y: 300 }];
		// The first tile is already painted: no code is made for it.
		await prisma.tile.create({ data: { season: 0, x: 310, y: 300 } });
		const painter = (await staffAgent(UserRole.User, { name: "share_painter" })).user;
		await prisma.pixel.create({ data: { season: 0, tileX: 310, tileY: 300, x: 5, y: 5, colorId: 12, paintedBy: painter.id } });
		const uploadId = randomUUID();
		for (const [stop, tile] of tiles.entries()) await upload(admin, uploadId, stop, tile, [[5, 5, 12]]);
		const created = await admin.post("/admin/game-events")
			.send({ type: "tilebuild", title: "Keyed build", endsAt: endsAt(), rewardDroplets: 0, lowerCooldown: false, uploadId, config: { stops: tiles.map(() => ({ reward: 10 })), completePercent: 100 } });
		expect(created.body).toEqual({ success: true, id: created.body.id, shareCodes: { made: 1, wanted: 1 } });
		const readStops = async () => (JSON.parse((await prisma.gameEvent.findUniqueOrThrow({ where: { id: created.body.id } })).config!) as { stops: { templateCode: string | null }[] }).stops;
		// The open tile's code is there with the answer; the later tile's follows.
		expect((await readStops())[1]!.templateCode).toBe("SHARE00001");
		await expect.poll(async () => (await readStops())[2]!.templateCode, { timeout: 10_000 })
			.toBe("SHARE00002");
		const stops = await readStops();
		expect(stops[0]!.templateCode).toBeNull();
		expect(stops[1]!.templateCode).toMatch(/^SHARE0000[12]$/);
		expect(stops[2]!.templateCode).toMatch(/^SHARE0000[12]$/);
		expect(stops[1]!.templateCode).not.toBe(stops[2]!.templateCode);
		expect(stored.map(s => s.name)
			.sort()).toEqual(["Keyed build: 2", "Keyed build: 3"]);
		expect(stored.find(s => s.name === "Keyed build: 2")).toMatchObject({ key: KEY, p: [311_005, 300_005], w: 1, h: 1 });
		const notice = await prisma.systemNotification.findFirstOrThrow({ where: { eventId: created.body.id } });
		expect(notice.templateCode).toBe(stops[1]!.templateCode);
		await admin.post(`/admin/game-events/${created.body.id}/end`)
			.send({ rewards: false });
	});

	it("puts a mosaic's code on the event, keeps codes the request brought, and starts without one when the service refuses", async () => {
		process.env["TEMPLATE_SHARE_KEY"] = KEY;
		stored = [];
		const mosaic = async (title: string, tile: { x: number; y: number }) => {
			const uploadId = randomUUID();
			await upload(admin, uploadId, 0, tile, [[1, 1, 12], [3, 2, 12]]);
			return admin.post("/admin/game-events")
				.send({ type: "mosaic", title, endsAt: endsAt(), rewardDroplets: 0, lowerCooldown: false, uploadId, config: { milestones: [] } });
		};
		const made = await mosaic("Keyed mosaic", { x: 320, y: 300 });
		expect(made.body.shareCodes).toEqual({ made: 1, wanted: 1 });
		expect((await prisma.gameEvent.findUniqueOrThrow({ where: { id: made.body.id } })).templateCode).toBe("SHARE00001");
		expect(stored[0]).toMatchObject({ name: "Keyed mosaic", p: [320_001, 300_001], w: 3, h: 2 });
		expect((await prisma.systemNotification.findFirstOrThrow({ where: { eventId: made.body.id } })).templateCode).toBe("SHARE00001");

		const uploadId = randomUUID();
		await upload(admin, uploadId, 0, { x: 321, y: 300 }, [[0, 0, 12]]);
		const brought = await admin.post("/admin/game-events")
			.send({ type: "tour", title: "Own code", endsAt: endsAt(), rewardDroplets: 0, lowerCooldown: false, uploadId, config: { stops: [{ reward: 0, templateCode: "ABC123XYZ0" }] } });
		expect(brought.body.shareCodes).toEqual({ made: 0, wanted: 0 });
		expect(stored).toHaveLength(1);

		refuse = true;
		const refused = await mosaic("Refused mosaic", { x: 322, y: 300 });
		expect(refused.body).toMatchObject({ success: true, shareCodes: { made: 0, wanted: 1 } });
		expect((await prisma.gameEvent.findUniqueOrThrow({ where: { id: refused.body.id } })).templateCode).toBeNull();
		for (const id of [made.body.id, brought.body.id, refused.body.id]) {
			await admin.post(`/admin/game-events/${id}/end`)
				.send({ rewards: false });
		}
	});
});
