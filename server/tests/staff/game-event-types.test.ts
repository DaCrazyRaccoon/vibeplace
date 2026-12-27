import { randomUUID } from "node:crypto";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import type TestAgent from "supertest/lib/agent.js";
import { agent } from "../helpers/app.js";
import { login } from "../helpers/session.js";
import { achievementProgress } from "../../src/services/achievements.js";
import {
	advanceEvents,
	checkTargetUpload,
	HILL_MAX_STEP_MS,
	hillShares,
	hillStep,
	invalidateEventCache,
	packTarget,
	resetEventScans,
	settleDueEvents
} from "../../src/services/game-event.js";
import { CLASH_PRESETS, paintColorsOf, percentOf, validateEventConfig, worldPixelToLatLng } from "../../src/services/game-event-types.js";
import { createPainter, paint } from "../paint/helpers.js";
import { clearSystemNotifications, createUser, paintPixels, prisma, setupDb, staffAgent, UserRole } from "./helpers.js";

/**
 * Event types (services/game-event-types.ts): creation from the admin route,
 * play, and above all who is paid what, once.
 */

const HOUR = 60 * 60 * 1000;
const SIZE = 1000;

/** A deflated tile template with the given target pixels. */
function template(pixels: [x: number, y: number, colorId: number][]): Buffer {
	const grid = new Uint8Array(SIZE * SIZE);
	for (const [x, y, colorId] of pixels) grid[y * SIZE + x] = colorId;
	return packTarget(grid);
}

function upload(admin: TestAgent, uploadId: string, stop: number, tile: { x: number; y: number }, body: Buffer) {
	return admin.post(`/admin/game-events/targets?uploadId=${uploadId}&stop=${stop}&tileX=${tile.x}&tileY=${tile.y}`)
		.set("Content-Type", "application/octet-stream")
		.send(body);
}

const endsAt = () => new Date(Date.now() + HOUR)
	.toISOString();

async function droplets(userId: number): Promise<number> {
	return (await prisma.user.findUniqueOrThrow({ where: { id: userId } })).droplets;
}

async function eventRow(id: number) {
	const row = await prisma.gameEvent.findUniqueOrThrow({ where: { id } });
	return { ...row, state: row.state ? JSON.parse(row.state) : null, config: row.config ? JSON.parse(row.config) : null, payouts: row.payouts ? JSON.parse(row.payouts) : null };
}

interface ActiveView {
	id: number;
	type: string;
	tiles: { x: number; y: number }[];
	activeTiles: { x: number; y: number }[];
	templateCode: string | null;
	// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the shape depends on the event type
	play: any;
}

async function activeEvent(id: number) {
	invalidateEventCache();
	const res = await (await agent()).get("/event/active");
	return (res.body.events as ActiveView[]).find(e => e.id === id);
}

/** One sweep, as the 30 s timer runs it (scans re-read: the tests insert pixel rows directly). */
async function sweep() {
	resetEventScans();
	invalidateEventCache();
	await advanceEvents(prisma);
	await settleDueEvents(prisma);
	invalidateEventCache();
}

describe("event types", () => {
	let admin: TestAgent;
	let adminId: number;

	beforeAll(async () => {
		await setupDb();
		const staff = await staffAgent(UserRole.Admin, { name: "evt_admin" });
		admin = staff.agent;
		adminId = staff.user.id;
	});

	afterEach(async () => {
		// No event of one test may still run in the next.
		await prisma.gameEvent.updateMany({ where: { endedAt: null }, data: { endedAt: new Date() } });
		invalidateEventCache();
		resetEventScans();
	});

	describe("settings", () => {
		it("accepts each type's settings and names what is wrong", () => {
			expect(validateEventConfig("classic", { anything: 1 }))
				.toEqual({ config: null });
			expect(validateEventConfig("mosaic", { milestones: [{ percent: 50, droplets: 10 }, { percent: 25, droplets: 5 }], minPixels: 3 }))
				.toEqual({ config: { milestones: [{ percent: 25, droplets: 5 }, { percent: 50, droplets: 10 }], minPixels: 3 } });
			expect(validateEventConfig("mosaic", { milestones: [{ percent: 50, droplets: 1 }, { percent: 50, droplets: 2 }] }))
				.toEqual({ error: "Two milestones have the same percent" });
			expect(validateEventConfig("mosaic", { milestones: [{ percent: 101, droplets: 1 }] }))
				.toHaveProperty("error");
			expect(validateEventConfig("clash", { teams: [{ colorId: 7 }], prize: 1 }))
				.toHaveProperty("error");
			expect(validateEventConfig("clash", { teams: [{ colorId: 7 }, { colorId: 7 }], prize: 1 }))
				.toEqual({ error: "Two teams have the same colour" });
			expect(validateEventConfig("clash", { teams: [{ colorId: 7 }, { colorId: 0 }], prize: 1 }))
				.toEqual({ error: "A team colour is not in the palette" });
			expect(validateEventConfig("clash", { teams: [{ colorId: 7 }, { colorId: 40 }], prize: 5 }))
				.toEqual({ config: { teams: [{ colorId: 7, colors: [7] }, { colorId: 40, colors: [40] }], prize: 5, participation: 0, minPixels: 1 } });
			// Named palettes: three colours per team, the main colour first in line for badges.
			expect(validateEventConfig("clash", { teams: [{ preset: "red" }, { preset: "indigo" }], prize: 5 }))
				.toEqual({
					config: {
						teams: [{ colorId: 7, colors: [6, 7, 33], name: "Red" }, { colorId: 21, colors: [21, 22, 46], name: "Indigo" }], prize: 5, participation: 0, minPixels: 1
					} 
				});
			expect(validateEventConfig("clash", { teams: [{ preset: "red" }, { preset: "nope" }], prize: 5 }))
				.toEqual({ error: "A team palette is not known" });
			expect(validateEventConfig("clash", { teams: [{ preset: "red" }, { preset: "red" }], prize: 5 }))
				.toEqual({ error: "Two teams have the same colour" });
			// No colour in two teams, also across a palette and a single colour.
			expect(validateEventConfig("clash", { teams: [{ preset: "red" }, { colorId: 33 }], prize: 5 }))
				.toEqual({ error: "Two teams have the same colour" });
			expect(validateEventConfig("clash", { teams: [{ colors: [7, 8] }, { colors: [9, 8] }], prize: 5 }))
				.toEqual({ error: "Two teams have the same colour" });
			expect(validateEventConfig("clash", { teams: [{ colors: [7, 7] }, { colors: [9] }], prize: 5 }))
				.toEqual({ error: "Two teams have the same colour" });
			expect(validateEventConfig("clash", { teams: [{ colors: [] }, { colors: [9] }], prize: 5 }))
				.toEqual({ error: "A team has between 1 and 3 colours" });
			expect(validateEventConfig("clash", { teams: [{ colors: [1, 2, 3, 4] }, { colors: [9] }], prize: 5 }))
				.toEqual({ error: "A team has between 1 and 3 colours" });
			expect(validateEventConfig("clash", { teams: [{ colors: [1, 0] }, { colors: [9] }], prize: 5 }))
				.toEqual({ error: "A team colour is not in the palette" });
			expect(validateEventConfig("clash", { teams: [{ colors: [5, 8], colorId: 8, name: "  Ink  " }, { colors: [9] }], prize: 5 }))
				.toMatchObject({ config: { teams: [{ colorId: 8, colors: [5, 8], name: "Ink" }, { colorId: 9, colors: [9] }] } });
			// Every preset is three palette colours, and no colour is in two presets.
			const presetColors = CLASH_PRESETS.flatMap(preset => preset.colors);
			expect(CLASH_PRESETS.map(preset => preset.name))
				.toEqual(["Red", "Yellow", "Green", "Teal", "Blue", "Indigo", "Purple", "Pink", "Brown", "Gray"]);
			expect(new Set(presetColors).size)
				.toBe(30);
			expect(CLASH_PRESETS.every(preset => preset.colors.includes(preset.colorId)))
				.toBe(true);
			expect(validateEventConfig("clash", {
				teams: CLASH_PRESETS.slice(0, 8)
					.map(preset => ({ preset: preset.key })), prize: 1 
			}))
				.toHaveProperty("config");
			expect(validateEventConfig("treasure", { spots: [] }))
				.toHaveProperty("error");
			expect(validateEventConfig("treasure", { spots: [{ tileX: 1, tileY: 1, x: 1, y: 1, clue: " ", droplets: 5 }] }))
				.toEqual({ error: "Each treasure spot needs a clue" });
			expect(validateEventConfig("treasure", { spots: [{ tileX: 1, tileY: 1, x: 1000, y: 1, clue: "a", droplets: 5 }] }))
				.toHaveProperty("error");
			expect(validateEventConfig("tour", { stops: [] }))
				.toHaveProperty("error");
			expect(validateEventConfig("tilebuild", { stops: [{ reward: 5, templateCode: "ABC123XYZ0" }] }))
				.toHaveProperty("config.stops.0.templateCode", "ABC123XYZ0");
			expect(validateEventConfig("tilebuild", { stops: [{ reward: 5, templateCode: "no!" }] }))
				.toHaveProperty("error");
			expect(validateEventConfig("tour", { stops: [{ reward: 5, templateCode: "ABC123XYZ0", title: " Paris " }] }))
				.toEqual({ config: { stops: [{ title: "Paris", templateCode: "ABC123XYZ0", reward: 5, tiles: [], lat: 0, lng: 0 }], completePercent: 95 } });
		});

		it("rounds progress down, so 100 means every pixel", () => {
			expect(percentOf(999, 1000))
				.toBe(99.9);
			expect(percentOf(9999, 10_000))
				.toBe(99.9);
			expect(percentOf(10, 10))
				.toBe(100);
			expect(percentOf(0, 0))
				.toBe(0);
		});

		it("refuses an unknown type, a typed event without its template, and bad settings", async () => {
			const base = { title: "Bad", endsAt: endsAt(), rewardDroplets: 0, lowerCooldown: false };
			expect((await admin.post("/admin/game-events")
				.send({ ...base, type: "raid", tiles: [{ x: 1, y: 1 }] })).body.error)
				.toBe("Unknown event type");
			expect((await admin.post("/admin/game-events")
				.send({ ...base, type: "mosaic", config: { milestones: [] } })).body.error)
				.toBe("Upload the template first");
			expect((await admin.post("/admin/game-events")
				.send({ ...base, type: "mosaic", config: { milestones: [] }, uploadId: randomUUID() })).body.error)
				.toBe("Every stop needs a template");
			expect((await admin.post("/admin/game-events")
				.send({ ...base, type: "clash", tiles: [{ x: 1, y: 1 }], config: { teams: [{ colorId: 7 }], prize: 1 } })).status)
				.toBe(400);
			expect((await admin.post("/admin/game-events")
				.send({ ...base, type: "clash", config: { teams: [{ colorId: 7 }, { colorId: 8 }], prize: 1 } })).body.error)
				.toBe("Pick between 1 and 100 valid tiles");
			expect(await prisma.gameEvent.count({ where: { title: "Bad" } }))
				.toBe(0);
		});
	});

	describe("template upload", () => {
		it("is for admins only and takes nothing but a tile template", async () => {
			const id = randomUUID();
			const good = template([[1, 1, 5]]);
			expect((await upload(await agent(), id, 0, { x: 5, y: 5 }, good)).status)
				.toBe(401);
			const { agent: mod } = await staffAgent(UserRole.Moderator);
			expect((await upload(mod, id, 0, { x: 5, y: 5 }, good)).status)
				.toBe(403);
			expect((await upload(admin, "not-a-uuid", 0, { x: 5, y: 5 }, good)).status)
				.toBe(400);
			expect((await upload(admin, id, 0, { x: 2048, y: 5 }, good)).status)
				.toBe(400);
			expect((await upload(admin, id, 0, { x: 5, y: 5 }, Buffer.from("hello"))).body.error)
				.toBe("That is not a tile template");
			expect((await upload(admin, id, 0, { x: 5, y: 5 }, packTarget(new Uint8Array(10)))).status)
				.toBe(400);
			expect((await upload(admin, id, 0, { x: 5, y: 5 }, template([[1, 1, 200]]))).status)
				.toBe(400);
			expect((await upload(admin, id, 0, { x: 5, y: 5 }, template([]))).body.error)
				.toBe("This tile's template is empty");
			expect(await prisma.gameEventTarget.count({ where: { uploadId: id } }))
				.toBe(0);
			const ok = await upload(admin, id, 0, { x: 5, y: 5 }, template([[1, 1, 5], [2, 1, 40]]));
			expect(ok.body)
				.toEqual({ success: true, total: 2 });
			// The same tile again replaces the first upload.
			expect((await upload(admin, id, 0, { x: 5, y: 5 }, good)).body.total)
				.toBe(1);
			expect(await prisma.gameEventTarget.count({ where: { uploadId: id } }))
				.toBe(1);
		});

		it("counts target pixels and refuses a grid of the wrong size", () => {
			expect(checkTargetUpload(template([[0, 0, 1], [999, 999, 63]])))
				.toEqual({ total: 2 });
			expect(checkTargetUpload(packTarget(new Uint8Array(SIZE * SIZE + 1))))
				.toBeNull();
			expect(checkTargetUpload(new Uint8Array([1, 2, 3])))
				.toBeNull();
		});

		it("drops uploads that no event took within a day", async () => {
			const id = randomUUID();
			await upload(admin, id, 0, { x: 6, y: 6 }, template([[1, 1, 5]]));
			await upload(admin, randomUUID(), 0, { x: 6, y: 6 }, template([[1, 1, 5]]));
			await prisma.gameEventTarget.updateMany({ where: { uploadId: id }, data: { createdAt: new Date(Date.now() - 25 * HOUR) } });
			await advanceEvents(prisma);
			expect(await prisma.gameEventTarget.count({ where: { uploadId: id } }))
				.toBe(0);
			expect(await prisma.gameEventTarget.count({ where: { eventId: null } }))
				.toBeGreaterThan(0);
		});
	});

	describe("mosaic", () => {
		it("pays each milestone once to everyone holding the minimum, then splits the final pool by correct pixels", async () => {
			await clearSystemNotifications();
			const tile = { x: 200, y: 200 };
			const a = await createUser({ name: "mo_a" });
			const b = await createUser({ name: "mo_b" });
			const c = await createUser({ name: "mo_c" });
			const early = await createUser({ name: "mo_early" });
			// Ten target pixels in a row, colour 7. One is already right before the event.
			await paintPixels({ userId: early.id, tileX: tile.x, tileY: tile.y, paintedAt: new Date(Date.now() - HOUR), pixels: [{ x: 0, y: 0, colorId: 7 }] });
			const uploadId = randomUUID();
			await upload(admin, uploadId, 0, tile, template(Array.from({ length: 10 }, (_, x) => [x, 0, 7] as [number, number, number])));
			const created = await admin.post("/admin/game-events")
				.send({
					type: "mosaic", title: "Mosaic", endsAt: endsAt(), rewardDroplets: 90, lowerCooldown: false, uploadId,
					config: { milestones: [{ percent: 50, droplets: 100 }, { percent: 100, droplets: 200 }], minPixels: 2 }
				});
			expect(created.body.success)
				.toBe(true);
			// The event's place is the middle of the picture (pixels 0 to 9 of the first row), not of the tile.
			const placed = await prisma.gameEvent.findUniqueOrThrow({ where: { id: created.body.id } });
			const middle = worldPixelToLatLng(200_005, 200_000.5);
			expect(placed.locationLat)
				.toBeCloseTo(middle.lat, 6);
			expect(placed.locationLng)
				.toBeCloseTo(middle.lng, 6);
			const id = created.body.id as number;
			expect((await eventRow(id)).tiles)
				.toBe(JSON.stringify([tile]));
			expect(await prisma.gameEventTarget.count({ where: { eventId: id } }))
				.toBe(1);
			const notice = await prisma.systemNotification.findFirst({ where: { title: "Event started: Mosaic" } });
			expect(notice)
				.toMatchObject({ eventId: id });
			expect(notice!.message)
				.toContain("- 50%: 100 droplets");

			// 1 early + a 3 + b 1 = 5 of 10; c paints the wrong colour.
			await paintPixels({ userId: a.id, tileX: tile.x, tileY: tile.y, pixels: [1, 2, 3].map(x => ({ x, y: 0, colorId: 7 })) });
			await paintPixels({ userId: b.id, tileX: tile.x, tileY: tile.y, pixels: [{ x: 4, y: 0, colorId: 7 }] });
			await paintPixels({ userId: c.id, tileX: tile.x, tileY: tile.y, pixels: [{ x: 5, y: 0, colorId: 8 }, { x: 6, y: 5, colorId: 7 }] });
			await sweep();
			expect((await eventRow(id)).state)
				.toEqual({ correct: 5, total: 10, percent: 50, hit: [0] });
			expect(await droplets(a.id))
				.toBe(100);
			expect(await droplets(b.id))
				.toBe(0);
			expect(await droplets(early.id))
				.toBe(0);
			expect(await prisma.notification.count({ where: { userId: a.id, title: "Milestone reached: Mosaic" } }))
				.toBe(1);

			// A second sweep pays nothing again.
			await sweep();
			expect(await droplets(a.id))
				.toBe(100);

			const view = await activeEvent(id);
			expect(view!.type)
				.toBe("mosaic");
			expect(view!.play)
				.toMatchObject({ percent: 50, correct: 5, total: 10, minPixels: 2, milestones: [{ percent: 50, droplets: 100, reached: true }, { percent: 100, droplets: 200, reached: false }] });
			expect(view!.activeTiles)
				.toEqual([tile]);

			// a fixes c's pixel and paints the rest: 100 %. b now holds 2.
			await prisma.pixel.deleteMany({ where: { tileX: tile.x, tileY: tile.y, x: 5 } });
			await paintPixels({ userId: a.id, tileX: tile.x, tileY: tile.y, pixels: [5, 6, 7, 8].map(x => ({ x, y: 0, colorId: 7 })) });
			await paintPixels({ userId: b.id, tileX: tile.x, tileY: tile.y, pixels: [{ x: 9, y: 0, colorId: 7 }] });
			await sweep();
			expect((await eventRow(id)).state)
				.toMatchObject({ percent: 100, hit: [0, 1] });
			expect(await droplets(a.id))
				.toBe(300);
			// b reached the minimum only now: the 100 % milestone, not the 50 % one.
			expect(await droplets(b.id))
				.toBe(200);

			expect((await admin.post(`/admin/game-events/${id}/end`)).body.success)
				.toBe(true);
			const ended = await eventRow(id);
			expect(ended.endedAt)
				.toBeInstanceOf(Date);
			// Pool 90 over 9 event pixels (the early one earns nothing): a 7, b 2.
			expect(await droplets(a.id))
				.toBe(370);
			expect(await droplets(b.id))
				.toBe(220);
			expect(ended.payouts)
				.toEqual({
					totalPixels: 9,
					participants: [
						{ userId: a.id, name: "mo_a", pixels: 7, percent: 77.8, droplets: 370 },
						{ userId: b.id, name: "mo_b", pixels: 2, percent: 22.2, droplets: 220 }
					]
				});
			const personal = await prisma.notification.findFirst({ where: { userId: a.id, title: "Event ended: Mosaic" } });
			expect(personal!.message.split("\n\n")[0])
				.toBe("The event \"Mosaic\" is over. You earned **370 droplets** in this event. Thanks for playing!");
			// Settling again pays nothing.
			await prisma.gameEvent.update({ where: { id }, data: { endedAt: null } });
			await settleDueEvents(prisma);
			expect(await droplets(a.id))
				.toBe(370);
			expect(await droplets(b.id))
				.toBe(220);
		});
	});

	describe("tile build and tour", () => {
		it("ends a mosaic as soon as every template pixel is right, and not before", async () => {
			const tile = { x: 211, y: 211 };
			const painter = await createUser({ name: "mo_done" });
			const uploadId = randomUUID();
			await upload(admin, uploadId, 0, tile, template([[0, 0, 7], [1, 0, 7], [2, 0, 7]]));
			const created = await admin.post("/admin/game-events")
				.send({
					type: "mosaic", title: "Quick mosaic", endsAt: endsAt(), rewardDroplets: 30, lowerCooldown: false, uploadId,
					config: { milestones: [{ percent: 50, droplets: 10 }], minPixels: 1 }
				});
			const id = created.body.id as number;
			await paintPixels({ userId: painter.id, tileX: tile.x, tileY: tile.y, pixels: [0, 1].map(x => ({ x, y: 0, colorId: 7 })) });
			await sweep();
			expect((await eventRow(id)).endedAt)
				.toBeNull();
			await paintPixels({ userId: painter.id, tileX: tile.x, tileY: tile.y, pixels: [{ x: 2, y: 0, colorId: 7 }] });
			// One sweep pays the milestone, the next sees the finished picture and ends it.
			await sweep();
			await sweep();
			const ended = await eventRow(id);
			expect(ended.endedAt)
				.toBeInstanceOf(Date);
			expect(ended.state)
				.toMatchObject({ correct: 3, total: 3, percent: 100, hit: [0] });
		});

		it("opens one tile at a time, pays each tile's pool by correct pixels and the bonus when all are done", async () => {
			await clearSystemNotifications();
			const tiles = [{ x: 210, y: 200 }, { x: 211, y: 200 }];
			const a = await createUser({ name: "tb_a" });
			const b = await createUser({ name: "tb_b" });
			const uploadId = randomUUID();
			const four = Array.from({ length: 4 }, (_, x) => [x, 0, 12] as [number, number, number]);
			await upload(admin, uploadId, 0, tiles[0]!, template(four));
			await upload(admin, uploadId, 1, tiles[1]!, template(four));
			const created = await admin.post("/admin/game-events")
				.send({
					type: "tilebuild", title: "Build", endsAt: endsAt(), rewardDroplets: 50, lowerCooldown: false, uploadId,
					config: { stops: [{ reward: 100 }, { reward: 100 }], completePercent: 75 }
				});
			const id = created.body.id as number;
			expect(created.body.success)
				.toBe(true);
			expect((await eventRow(id)).config.stops.map((s: { tiles: unknown }) => s.tiles))
				.toEqual([[tiles[0]], [tiles[1]]]);

			// The template of the open tile is served, the next one is not.
			const anyone = await agent();
			const open = await anyone.get(`/event/${id}/template/0/${tiles[0]!.x}/${tiles[0]!.y}`);
			expect(open.status)
				.toBe(200);
			expect(open.headers["content-type"])
				.toBe("image/png");
			expect((await anyone.get(`/event/${id}/template/1/${tiles[1]!.x}/${tiles[1]!.y}`)).status)
				.toBe(404);
			expect((await anyone.get(`/event/${id}/template/0/${tiles[1]!.x}/${tiles[1]!.y}`)).status)
				.toBe(404);

			const started = await prisma.systemNotification.findFirstOrThrow({ where: { eventId: id } });
			expect(started.message.endsWith("\n\n**Open now** Tile 1 of 2"))
				.toBe(true);
			await prisma.systemNotificationRead.create({ data: { systemNotificationId: started.id, userId: a.id } });

			let view = await activeEvent(id);
			expect(view!.tiles)
				.toEqual(tiles);
			expect(view!.activeTiles)
				.toEqual([tiles[0]]);
			expect(view!.play)
				.toMatchObject({ stop: 0, stops: 2, percent: 0, total: 4, completePercent: 75, doneTiles: [] });

			// A pixel in the locked tile does not count early.
			await paintPixels({ userId: a.id, tileX: tiles[0]!.x, tileY: tiles[0]!.y, pixels: [{ x: 0, y: 0, colorId: 12 }, { x: 1, y: 0, colorId: 12 }] });
			await sweep();
			expect((await eventRow(id)).state)
				.toEqual({ stop: 0, correct: 2, total: 4, percent: 50 });
			expect(await droplets(a.id))
				.toBe(0);

			await paintPixels({ userId: b.id, tileX: tiles[0]!.x, tileY: tiles[0]!.y, pixels: [{ x: 2, y: 0, colorId: 12 }] });
			await sweep();
			// 3 of 4 = 75 %: tile 1 is done. Pool 100: a 2/3, b 1/3.
			expect((await eventRow(id)).state)
				.toEqual({ stop: 1, correct: 0, total: 4, percent: 0 });
			expect(await droplets(a.id))
				.toBe(66);
			expect(await droplets(b.id))
				.toBe(33);
			// No new broadcast per tile: the start notice moves to the open tile and is unread again.
			expect(await prisma.systemNotification.count({ where: { title: "Next tile unlocked: Build" } }))
				.toBe(0);
			const moved = await prisma.systemNotification.findMany({ where: { eventId: id } });
			expect(moved)
				.toHaveLength(1);
			expect(moved[0]!.title)
				.toBe("Event started: Build");
			expect(moved[0]!.message.endsWith("\n\n**Open now** Tile 2 of 2"))
				.toBe(true);
			expect(moved[0]!.message).not.toContain("Tile 1 of 2");
			// It counts as new, back for whoever dismissed it, and says what changed.
			expect(moved[0]!.updateNote)
				.toBe("Tile 2 of 2 is open");
			expect(Date.now() - moved[0]!.createdAt.getTime())
				.toBeLessThan(60_000);
			expect(await prisma.systemNotificationHidden.count({ where: { systemNotificationId: moved[0]!.id } }))
				.toBe(0);
			const second = (await eventRow(id)).config.stops[1];
			expect({ lat: moved[0]!.locationLat, lng: moved[0]!.locationLng })
				.toEqual({ lat: second.lat, lng: second.lng });
			expect(await prisma.systemNotificationRead.count({ where: { systemNotificationId: moved[0]!.id } }))
				.toBe(0);
			expect((await prisma.notification.findFirst({ where: { userId: b.id, title: "Tile complete: Build" } }))!.message)
				.toBe("Tile 1 of 2 of \"Build\" is complete. You placed 1 pixel(s) of it and earned **33 droplets**.");
			view = await activeEvent(id);
			expect(view!.activeTiles)
				.toEqual([tiles[1]]);
			expect(view!.play)
				.toMatchObject({ stop: 1, doneTiles: [tiles[0]] });
			expect((await anyone.get(`/event/${id}/template/1/${tiles[1]!.x}/${tiles[1]!.y}`)).status)
				.toBe(200);

			// The last tile ends the event in the same sweep; bonus 50 over 6 pixels: a 5, b 1.
			await paintPixels({ userId: a.id, tileX: tiles[1]!.x, tileY: tiles[1]!.y, pixels: [0, 1, 2].map(x => ({ x, y: 0, colorId: 12 })) });
			await sweep();
			const ended = await eventRow(id);
			expect(ended.endedAt)
				.toBeInstanceOf(Date);
			expect(ended.state.stop)
				.toBe(2);
			expect(await droplets(a.id))
				.toBe(66 + 100 + 41);
			expect(await droplets(b.id))
				.toBe(33 + 8);
			expect(ended.payouts.participants)
				.toEqual([
					{ userId: a.id, name: "tb_a", pixels: 5, percent: 83.3, droplets: 207 },
					{ userId: b.id, name: "tb_b", pixels: 1, percent: 16.7, droplets: 41 }
				]);
			expect(await prisma.gameEventAward.count({ where: { eventId: id } }))
				.toBe(5);
			// The event is over: its notices leave every inbox, the result stays.
			expect(await prisma.systemNotification.count({ where: { eventId: id } }))
				.toBe(0);
			expect(await prisma.systemNotification.count({ where: { title: "Event ended: Build" } }))
				.toBe(1);
		});

		it("starts at the first tile that is not painted yet, with that tile's place and share code in the notice", async () => {
			await clearSystemNotifications();
			const tiles = [{ x: 250, y: 200 }, { x: 251, y: 200 }, { x: 252, y: 200 }];
			const early = await createUser({ name: "tb_early" });
			const four = Array.from({ length: 4 }, (_, x) => [x, 0, 12] as [number, number, number]);
			// Tile 1 is fully painted and tile 2 is at the completion percent before the event exists.
			await paintPixels({ userId: early.id, tileX: tiles[0]!.x, tileY: tiles[0]!.y, pixels: [0, 1, 2, 3].map(x => ({ x, y: 0, colorId: 12 })) });
			await paintPixels({ userId: early.id, tileX: tiles[1]!.x, tileY: tiles[1]!.y, pixels: [0, 1, 2].map(x => ({ x, y: 0, colorId: 12 })) });
			const uploadId = randomUUID();
			for (const [stop, tile] of tiles.entries()) await upload(admin, uploadId, stop, tile, template(four));
			const body = {
				type: "tilebuild", title: "Late build", endsAt: endsAt(), rewardDroplets: 0, lowerCooldown: false, uploadId,
				config: { stops: tiles.map(() => ({ reward: 100, templateCode: "ABC123XYZ0" })), completePercent: 75 }
			};
			const created = await admin.post("/admin/game-events")
				.send(body);
			expect(created.body.success)
				.toBe(true);
			const id = created.body.id as number;
			const row = await eventRow(id);
			expect(row.state)
				.toEqual({ stop: 2, correct: 0, total: 4, percent: 0 });
			const view = await activeEvent(id);
			expect(view!.activeTiles)
				.toEqual([tiles[2]]);
			expect(view!.templateCode)
				.toBe("ABC123XYZ0");
			const notice = await prisma.systemNotification.findFirstOrThrow({ where: { eventId: id } });
			expect(notice.templateCode)
				.toBe("ABC123XYZ0");
			expect({ lat: notice.locationLat, lng: notice.locationLng })
				.toEqual({ lat: row.config.stops[2].lat, lng: row.config.stops[2].lng });
			// Nobody is paid or told about the tiles that were skipped.
			expect(await droplets(early.id))
				.toBe(0);
			expect(await prisma.systemNotification.count({ where: { title: "Next tile unlocked: Late build" } }))
				.toBe(0);
			expect(await prisma.gameEventAward.count({ where: { eventId: id } }))
				.toBe(0);

			// An edit keeps the code on the start notice.
			expect((await admin.post(`/admin/game-events/${id}/edit`)
				.send({ title: "Later build" })).body.success)
				.toBe(true);
			expect((await prisma.systemNotification.findFirstOrThrow({ where: { eventId: id } })).templateCode)
				.toBe("ABC123XYZ0");
			await admin.post(`/admin/game-events/${id}/end`)
				.send({ rewards: false });

			// With every tile painted there is nothing to start; the upload stays usable.
			await paintPixels({ userId: early.id, tileX: tiles[2]!.x, tileY: tiles[2]!.y, pixels: [0, 1, 2].map(x => ({ x, y: 0, colorId: 12 })) });
			const again = randomUUID();
			for (const [stop, tile] of tiles.entries()) await upload(admin, again, stop, tile, template(four));
			const refused = await admin.post("/admin/game-events")
				.send({ ...body, uploadId: again });
			expect(refused.body)
				.toEqual({ error: "This template is already painted on the canvas", status: 400 });
			expect(await prisma.gameEvent.count({ where: { title: "Late build", endedAt: null } }))
				.toBe(0);
			expect(await prisma.gameEventTarget.count({ where: { uploadId: again, eventId: null } }))
				.toBe(3);
		});

		it("a tour shows only the stops reached, keeps each stop's code, and pays no bonus when it ends unfinished", async () => {
			const stops = [{ x: 215, y: 200 }, { x: 900, y: 700 }];
			const a = await createUser({ name: "to_a" });
			const uploadId = randomUUID();
			await upload(admin, uploadId, 0, stops[0]!, template([[0, 0, 5], [1, 0, 5]]));
			await upload(admin, uploadId, 1, stops[1]!, template([[0, 0, 5]]));
			const created = await admin.post("/admin/game-events")
				.send({
					type: "tour", title: "Tour", endsAt: endsAt(), rewardDroplets: 1000, lowerCooldown: false, uploadId,
					config: { stops: [{ title: "First", reward: 10, templateCode: "AAAAAA1111" }, { title: "Second", reward: 10 }], completePercent: 100 }
				});
			const id = created.body.id as number;
			let view = await activeEvent(id);
			expect(view!.tiles)
				.toEqual([stops[0]]);
			expect(view!.templateCode)
				.toBe("AAAAAA1111");
			expect(view!.play)
				.toMatchObject({ stop: 0, stops: 2, stopTitle: "First", stopReward: 10 });
			expect(JSON.stringify(view)).not.toContain("900");

			await paintPixels({ userId: a.id, tileX: stops[0]!.x, tileY: stops[0]!.y, pixels: [{ x: 0, y: 0 }, { x: 1, y: 0 }] });
			await sweep();
			expect(await droplets(a.id))
				.toBe(10);
			view = await activeEvent(id);
			expect(view!.tiles)
				.toEqual(stops);
			expect(view!.activeTiles)
				.toEqual([stops[1]]);
			expect(view!.templateCode)
				.toBeNull();
			expect(view!.play)
				.toMatchObject({ stop: 1, stopTitle: "Second" });

			// Ended by the admin with stop 2 open: no bonus.
			await admin.post(`/admin/game-events/${id}/end`);
			expect(await droplets(a.id))
				.toBe(10);
			expect((await eventRow(id)).payouts.participants)
				.toEqual([{ userId: a.id, name: "to_a", pixels: 2, percent: 100, droplets: 10 }]);
		});
	});

	describe("colour clash", () => {
		async function createClash(tile: { x: number; y: number }, config: Record<string, unknown>, title = "Clash") {
			const created = await admin.post("/admin/game-events")
				.send({ type: "clash", title, tiles: [tile], endsAt: endsAt(), rewardDroplets: 0, lowerCooldown: false, config });
			expect(created.body.success)
				.toBe(true);
			return created.body.id as number;
		}

		it("keeps team sizes within one of each other and gives the same team on a second join", async () => {
			const id = await createClash({ x: 219, y: 200 }, { teams: [{ colorId: 7 }, { colorId: 12 }, { colorId: 19 }], prize: 10 });
			const teams: number[] = [];
			for (let i = 0; i < 7; i++) {
				const player = await createPainter({ name: `cl_bal_${i}` });
				const joined = await player.agent.post(`/event/${id}/join`);
				expect(joined.body.success)
					.toBe(true);
				expect([7, 12, 19][joined.body.team])
					.toBe(joined.body.teamColorId);
				teams.push(joined.body.team);
				const sizes = [0, 1, 2].map(team => teams.filter(t => t === team).length);
				expect(Math.max(...sizes) - Math.min(...sizes))
					.toBeLessThanOrEqual(1);
				if (i === 0) {
					expect((await player.agent.post(`/event/${id}/join`)).body.team)
						.toBe(joined.body.team);
					expect((await player.agent.get("/event/mine")).body.events)
						.toEqual([{ id, team: joined.body.team, teamColorId: joined.body.teamColorId, teamColors: [joined.body.teamColorId], teamName: `Team ${joined.body.team + 1}`, droplets: 0 }]);
					expect(joined.body.teamColors)
						.toEqual([joined.body.teamColorId]);
				}
			}
			expect(await prisma.gameEventMember.count({ where: { eventId: id } }))
				.toBe(7);
			expect((await eventRow(id)).state.sizes.toSorted())
				.toEqual([2, 2, 3]);
			expect((await (await agent()).post(`/event/${id}/join`)).status)
				.toBe(401);
			const banned = await createPainter({ name: "cl_banned" });
			await prisma.user.update({ where: { id: banned.user.id }, data: { banned: true } });
			expect((await banned.agent.post(`/event/${id}/join`)).status)
				.toBe(403);
		});

		it("lets a member paint only the team colour in the area, a premium colour included", async () => {
			const tile = { x: 220, y: 200 };
			// Colour 40 is a paid colour nobody here owns.
			const id = await createClash(tile, { teams: [{ colorId: 40 }, { colorId: 41 }], prize: 10 });
			const outsider = await createPainter({ name: "cl_out" });
			const refused = await paint(outsider.agent, tile, [5], [1, 1]);
			expect(refused.status)
				.toBe(400);
			expect(refused.body.error)
				.toBe("Join the colour clash to paint in its area.");
			const member = await createPainter({ name: "cl_in" });
			const joined = await member.agent.post(`/event/${id}/join`);
			const mine = joined.body.teamColorId as number;
			const wrong = await paint(member.agent, tile, [5], [1, 1]);
			expect(wrong.body.error)
				.toBe("Only your team colours can be painted in the colour clash area.");
			expect((await paint(member.agent, tile, [mine === 40 ? 41 : 40], [1, 1])).status)
				.toBe(400);
			expect((await paint(member.agent, tile, [mine], [1, 1])).status)
				.toBe(200);
			expect(await prisma.pixel.count({ where: { tileX: tile.x, tileY: tile.y, colorId: mine } }))
				.toBe(1);
			// Outside the area the paid colour is still not theirs.
			expect((await paint(member.agent, { x: 221, y: 200 }, [mine], [1, 1])).status)
				.toBe(403);
			expect((await prisma.user.findUniqueOrThrow({ where: { id: member.user.id } })).extraColorsBitmap)
				.toBe(0);
			// Admins clean up with any colour.
			const staff = await createPainter({ name: "cl_staff", role: UserRole.Admin });
			expect((await paint(staff.agent, tile, [5], [2, 2])).status)
				.toBe(200);
		});

		it("pays the prize to qualifying winners and the participation amount to qualifying losers", async () => {
			const tile = { x: 222, y: 200 };
			const id = await createClash(tile, { teams: [{ colorId: 7 }, { colorId: 12 }], prize: 500, participation: 50, minPixels: 2 }, "Clash pay");
			const w1 = await createUser({ name: "cl_w1" });
			const w2 = await createUser({ name: "cl_w2" });
			const l1 = await createUser({ name: "cl_l1" });
			const l2 = await createUser({ name: "cl_l2" });
			const stranger = await createUser({ name: "cl_stranger" });
			await prisma.gameEventMember.createMany({
				data: [
					{ eventId: id, userId: w1.id, team: 0 },
					{ eventId: id, userId: w2.id, team: 0 },
					{ eventId: id, userId: l1.id, team: 1 },
					{ eventId: id, userId: l2.id, team: 1 }
				] 
			});
			const px = (userId: number, colorId: number, xs: number[], y: number) => paintPixels({ userId, tileX: tile.x, tileY: tile.y, pixels: xs.map(x => ({ x, y, colorId })) });
			await px(w1.id, 7, [0, 1, 2], 0);
			await px(w2.id, 7, [3], 0); // below the minimum
			await px(l1.id, 12, [0, 1], 1);
			await px(l2.id, 12, [2], 1); // below the minimum
			await px(stranger.id, 7, [0, 1, 2, 3, 4], 2); // not a member: counts for the colour, earns nothing
			await sweep();
			expect((await eventRow(id)).state)
				.toEqual({ scores: [9, 3], sizes: [2, 2] });
			expect((await activeEvent(id))!.play)
				.toEqual({ teams: [{ colorId: 7, colors: [7], name: "Team 1", score: 9, size: 2 }, { colorId: 12, colors: [12], name: "Team 2", score: 3, size: 2 }], prize: 500, participation: 50, minPixels: 2 });

			await admin.post(`/admin/game-events/${id}/end`);
			expect(await droplets(w1.id))
				.toBe(500);
			expect(await droplets(w2.id))
				.toBe(0);
			expect(await droplets(l1.id))
				.toBe(50);
			expect(await droplets(l2.id))
				.toBe(0);
			expect(await droplets(stranger.id))
				.toBe(0);
			const ended = await eventRow(id);
			expect(ended.payouts.participants.map((p: { name: string; droplets: number; pixels: number }) => [p.name, p.pixels, p.droplets]))
				.toEqual([
					["cl_w1", 3, 500], ["cl_l1", 2, 50], ["cl_w2", 1, 0], ["cl_l2", 1, 0]
				]);
			expect((await prisma.notification.findFirst({ where: { userId: l1.id, title: "Event ended: Clash pay" } }))!.message.split("\n\n")[0])
				.toBe("The event \"Clash pay\" is over. Team 1 won with 9 pixel(s). You earned **50 droplets** in this event. Thanks for playing!");
			// The end is paid once.
			await prisma.gameEvent.update({ where: { id }, data: { endedAt: null } });
			await settleDueEvents(prisma);
			expect(await droplets(w1.id))
				.toBe(500);
			expect(await droplets(l1.id))
				.toBe(50);
		});

		it("pays every tied team the prize, and nobody when no team scored", async () => {
			const tile = { x: 223, y: 200 };
			const id = await createClash(tile, { teams: [{ colorId: 7 }, { colorId: 12 }, { colorId: 19 }], prize: 100, participation: 10 }, "Tie");
			const users = await Promise.all(["t0", "t1", "t2"].map(name => createUser({ name: `cl_${name}` })));
			await prisma.gameEventMember.createMany({ data: users.map((u, team) => ({ eventId: id, userId: u.id, team })) });
			await paintPixels({ userId: users[0]!.id, tileX: tile.x, tileY: tile.y, pixels: [{ x: 0, y: 0, colorId: 7 }, { x: 1, y: 0, colorId: 7 }] });
			await paintPixels({ userId: users[1]!.id, tileX: tile.x, tileY: tile.y, pixels: [{ x: 0, y: 1, colorId: 12 }, { x: 1, y: 1, colorId: 12 }] });
			await paintPixels({ userId: users[2]!.id, tileX: tile.x, tileY: tile.y, pixels: [{ x: 0, y: 2, colorId: 19 }] });
			await admin.post(`/admin/game-events/${id}/end`);
			expect(await Promise.all(users.map(u => droplets(u.id))))
				.toEqual([100, 100, 10]);

			const empty = await createClash({ x: 224, y: 200 }, { teams: [{ colorId: 7 }, { colorId: 12 }], prize: 100, participation: 10 }, "Nobody");
			const idle = await createUser({ name: "cl_idle" });
			await prisma.gameEventMember.create({ data: { eventId: empty, userId: idle.id, team: 0 } });
			await admin.post(`/admin/game-events/${empty}/end`);
			expect(await droplets(idle.id))
				.toBe(0);
			expect((await eventRow(empty)).payouts)
				.toEqual({ totalPixels: 0, participants: [] });
			expect((await prisma.systemNotification.findFirst({ where: { title: "Event ended: Nobody" } }))!.message)
				.toBe("The event \"Nobody\" is over. No team scored. Thanks for playing!");
		});
	});

	describe("colour clash with team palettes", () => {
		async function createClash(tile: { x: number; y: number }, config: Record<string, unknown>, title: string) {
			const created = await admin.post("/admin/game-events")
				.send({ type: "clash", title, tiles: [tile], endsAt: endsAt(), rewardDroplets: 0, lowerCooldown: false, config });
			expect(created.body.success)
				.toBe(true);
			return created.body.id as number;
		}

		it("tells a member the three colours and lets them paint any of them, paid or not, and no other", async () => {
			const tile = { x: 225, y: 200 };
			const id = await createClash(tile, { teams: [{ preset: "red" }, { preset: "indigo" }], prize: 10 }, "Palette paint");
			const view = (await activeEvent(id))!.play as { teams: { colorId: number; colors: number[]; name: string }[] };
			expect(view.teams.map(team => [team.name, team.colorId, team.colors]))
				.toEqual([["Red", 7, [6, 7, 33]], ["Indigo", 21, [21, 22, 46]]]);
			const member = await createPainter({ name: "pal_in" });
			const joined = await member.agent.post(`/event/${id}/join`);
			const mine = joined.body.teamColors as number[];
			const other = joined.body.team === 0 ? [21, 22, 46] : [6, 7, 33];
			expect(joined.body)
				.toEqual({ success: true, team: joined.body.team, teamColorId: joined.body.team === 0 ? 7 : 21, teamColors: joined.body.team === 0 ? [6, 7, 33] : [21, 22, 46], teamName: joined.body.team === 0 ? "Red" : "Indigo" });
			expect((await member.agent.get("/event/mine")).body.events)
				.toEqual([expect.objectContaining({ id, teamColors: mine, teamName: joined.body.teamName, teamColorId: joined.body.teamColorId })]);
			// All three in one request, the paid one (33 or 46, not owned) included.
			expect((await paint(member.agent, tile, mine, [1, 1, 2, 1, 3, 1])).status)
				.toBe(200);
			for (const colorId of other) {
				const refused = await paint(member.agent, tile, [colorId], [5, 5]);
				expect(refused.status)
					.toBe(400);
				expect(refused.body.error)
					.toBe("Only your team colours can be painted in the colour clash area.");
			}
			// One wrong colour refuses the whole request.
			expect((await paint(member.agent, tile, [mine[0]!, 5], [6, 6, 7, 6])).status)
				.toBe(400);
			expect(await prisma.pixel.count({ where: { tileX: tile.x, tileY: tile.y } }))
				.toBe(3);
			// Outside the area the paid colour is still not theirs.
			expect((await paint(member.agent, { x: 226, y: 200 }, [mine[2]!], [1, 1])).status)
				.toBe(403);
		});

		it("scores, qualifies and pays by the pixels in any colour of the team's palette", async () => {
			const tile = { x: 227, y: 200 };
			const id = await createClash(tile, { teams: [{ preset: "red" }, { preset: "green" }], prize: 500, participation: 50, minPixels: 3 }, "Palette pay");
			const red = await createUser({ name: "pal_red" });
			const redLow = await createUser({ name: "pal_redlow" });
			const green = await createUser({ name: "pal_green" });
			await prisma.gameEventMember.createMany({
				data: [
					{ eventId: id, userId: red.id, team: 0 }, { eventId: id, userId: redLow.id, team: 0 }, { eventId: id, userId: green.id, team: 1 }
				] 
			});
			const px = (userId: number, colors: number[], y: number) => paintPixels({ userId, tileX: tile.x, tileY: tile.y, pixels: colors.map((colorId, x) => ({ x, y, colorId })) });
			await px(red.id, [6, 7, 33], 0); // one of each: 3 pixels, qualifies only when the palette counts together
			await px(redLow.id, [7, 7], 1);
			await px(green.id, [12, 13, 14, 14], 2);
			// A member's pixels in the other team's colour score for that team, not for the member.
			await px(green.id, [6], 3);
			await sweep();
			expect((await eventRow(id)).state)
				.toEqual({ scores: [6, 4], sizes: [2, 1] });
			await admin.post(`/admin/game-events/${id}/end`);
			expect(await droplets(red.id))
				.toBe(500);
			expect(await droplets(redLow.id))
				.toBe(0);
			expect(await droplets(green.id))
				.toBe(50);
			expect((await eventRow(id)).payouts.participants.map((p: { name: string; pixels: number; droplets: number }) => [p.name, p.pixels, p.droplets]))
				.toEqual([["pal_red", 3, 500], ["pal_green", 4, 50], ["pal_redlow", 2, 0]]);
			expect((await prisma.notification.findFirst({ where: { userId: green.id, title: "Event ended: Palette pay" } }))!.message.split("\n\n")[0])
				.toBe("The event \"Palette pay\" is over. Red won with 6 pixel(s). You earned **50 droplets** in this event. Thanks for playing!");
		});

		it("keeps a clash stored with one colour per team working (no migration)", async () => {
			const tile = { x: 228, y: 200 };
			const id = await createClash(tile, { teams: [{ colorId: 7 }, { colorId: 12 }], prize: 100, participation: 10 }, "Old clash");
			// The row as a build before palettes wrote it: teams with a colorId only.
			await prisma.gameEvent.update({ where: { id }, data: { config: JSON.stringify({ teams: [{ colorId: 7 }, { colorId: 12 }], prize: 100, participation: 10, minPixels: 1 }) } });
			invalidateEventCache();
			expect(((await activeEvent(id))!.play as { teams: unknown[] }).teams)
				.toEqual([
					{ colorId: 7, colors: [7], name: "Team 1", score: 0, size: 0 }, { colorId: 12, colors: [12], name: "Team 2", score: 0, size: 0 }
				]);
			const member = await createPainter({ name: "pal_old" });
			const joined = await member.agent.post(`/event/${id}/join`);
			const mine = joined.body.teamColorId as number;
			expect(joined.body.teamColors)
				.toEqual([mine]);
			expect((await paint(member.agent, tile, [mine], [1, 1])).status)
				.toBe(200);
			expect((await paint(member.agent, tile, [mine === 7 ? 6 : 13], [2, 2])).status)
				.toBe(400);
			const before = await droplets(member.user.id);
			await admin.post(`/admin/game-events/${id}/end`);
			expect((await droplets(member.user.id)) - before)
				.toBe(100);
		});
	});

	describe("treasure hunt", () => {
		it("keeps the spots secret, pays the first players to paint there once, and ends when all are found", async () => {
			await clearSystemNotifications();
			const created = await admin.post("/admin/game-events")
				.send({
					type: "treasure", title: "Hunt", endsAt: endsAt(), rewardDroplets: 0, lowerCooldown: false,
					config: {
						spots: [
							{ tileX: 230, tileY: 200, x: 10, y: 10, radius: 2, clue: "Under the old bridge", winners: 2, droplets: 300 },
							{ tileX: 231, tileY: 200, x: 500, y: 500, radius: 0, clue: "Where the river ends", winners: 1, droplets: 100 }
						] 
					}
				});
			const id = created.body.id as number;
			expect(created.body.success)
				.toBe(true);
			const notice = await prisma.systemNotification.findFirst({ where: { title: "Event started: Hunt" } });
			expect(notice)
				.toMatchObject({ eventId: id, locationLat: null, locationLng: null });

			let view = await activeEvent(id);
			expect(view!.tiles)
				.toEqual([]);
			expect(view!.play.spots)
				.toEqual([
					{ clue: "Under the old bridge", winners: 2, droplets: 300, found: false, winnerNames: [], location: null },
					{ clue: "Where the river ends", winners: 1, droplets: 100, found: false, winnerNames: [], location: null }
				]);
			// Nothing a player can read names a tile of the hunt.
			expect(JSON.stringify(view)).not.toMatch(/23[01]/);

			const p1 = await createPainter({ name: "tr_p1" });
			const p2 = await createPainter({ name: "tr_p2" });
			const p3 = await createPainter({ name: "tr_p3" });
			// Three pixels away: a miss.
			expect((await paint(p1.agent, { x: 230, y: 200 }, [5], [13, 10])).status)
				.toBe(200);
			expect(await droplets(p1.user.id))
				.toBe(1);
			const before = await droplets(p1.user.id);
			expect((await paint(p1.agent, { x: 230, y: 200 }, [5], [11, 10])).status)
				.toBe(200);
			const paintReward = (await droplets(p1.user.id)) - before - 300;
			expect(paintReward)
				.toBeGreaterThanOrEqual(0);
			expect(paintReward)
				.toBeLessThan(10);
			// The same player cannot take the second prize of the spot.
			const again = await droplets(p1.user.id);
			await paint(p1.agent, { x: 230, y: 200 }, [5], [10, 10]);
			expect((await droplets(p1.user.id)) - again)
				.toBeLessThan(10);
			expect((await p1.agent.get("/event/mine")).body.events)
				.toEqual([{ id, team: null, teamColorId: null, teamColors: null, teamName: null, droplets: 300 }]);
			view = await activeEvent(id);
			expect(view!.play.spots[0])
				.toMatchObject({ found: false, winnerNames: ["tr_p1"], location: null });

			// Admins never win: they can read the coordinates.
			const staff = await createPainter({ name: "tr_staff", role: UserRole.Admin });
			await paint(staff.agent, { x: 231, y: 200 }, [5], [500, 500]);
			expect(await prisma.gameEventAward.count({ where: { eventId: id, userId: staff.user.id } }))
				.toBe(0);

			await paint(p2.agent, { x: 230, y: 200 }, [5], [10, 12]);
			expect(await droplets(p2.user.id))
				.toBeGreaterThanOrEqual(300);
			view = await activeEvent(id);
			expect(view!.play.spots[0].found)
				.toBe(true);
			expect(view!.play.spots[0].winnerNames)
				.toEqual(["tr_p1", "tr_p2"]);
			expect(view!.play.spots[0].location.lat)
				.toBeTypeOf("number");
			expect(await prisma.systemNotification.count({ where: { title: "Treasure 1 found: Hunt" } }))
				.toBe(1);

			// The spot is full: a third player gets nothing there.
			await paint(p3.agent, { x: 230, y: 200 }, [5], [10, 11]);
			expect(await prisma.gameEventAward.count({ where: { eventId: id, userId: p3.user.id } }))
				.toBe(0);

			// The last spot ends the hunt at once.
			await paint(p3.agent, { x: 231, y: 200 }, [5], [500, 500]);
			const ended = await eventRow(id);
			expect(ended.endedAt)
				.toBeInstanceOf(Date);
			expect(ended.payouts.participants.map((p: { name: string; droplets: number }) => [p.name, p.droplets])
				.toSorted())
				.toEqual([["tr_p1", 300], ["tr_p2", 300], ["tr_p3", 100]]);
			expect(await prisma.gameEventAward.count({ where: { eventId: id } }))
				.toBe(3);
			void adminId;
		});
	});

	describe("king of the hill", () => {
		it("gives each standing pixel one point per second from the count after it was placed", () => {
			const t0 = new Date("2026-12-19T10:00:00Z");
			const at = (s: number) => new Date(t0.getTime() + s * 1000);
			const empty = { checkedAt: null, points: {}, standing: {}, top: [], pixels: 0 };
			// The first count only notes what stands.
			let state = hillStep(empty, new Map([[1, 5], [2, 3]]), t0);
			expect(state)
				.toMatchObject({ points: {}, standing: { 1: 5, 2: 3 }, pixels: 8 });
			// A minute later both earn for what stood; 3 joins now and earns nothing yet.
			state = hillStep(state, new Map([[1, 5], [2, 1], [3, 4]]), at(60));
			expect(state.points)
				.toEqual({ 1: 300, 2: 180 });
			state = hillStep(state, new Map([[3, 4]]), at(90));
			expect(state.points)
				.toEqual({ 1: 450, 2: 210, 3: 120 });
			// A gap after a restart credits at most five minutes.
			state = hillStep(state, new Map([[3, 4]]), at(90 + 3600));
			expect(state.points[3])
				.toBe(120 + 4 * HILL_MAX_STEP_MS / 1000);
			expect(hillShares({ 1: 300, 2: 100, 3: 0 }, 1000))
				.toEqual(new Map([[1, 750], [2, 250]]));
			expect(hillShares({}, 1000).size)
				.toBe(0);
		});

		it("scores pixels on the whole tile, not transparent ones, and shares the prize by points", async () => {
			await clearSystemNotifications();
			const r1 = await createPainter({ name: "hill_r1" });
			const r2 = await createPainter({ name: "hill_r2" });
			const clear = await createPainter({ name: "hill_clear" });
			const created = await admin.post("/admin/game-events")
				.send({
					type: "hill", title: "Hill", endsAt: endsAt(), rewardDroplets: 0, lowerCooldown: false,
					config: { tileX: 240, tileY: 200, prize: 900 }
				});
			const id = created.body.id as number;
			expect(created.body.success)
				.toBe(true);
			const row = await eventRow(id);
			expect(row.tiles)
				.toBe(JSON.stringify([{ x: 240, y: 200 }]));
			expect(row.config)
				.toEqual({ tileX: 240, tileY: 200, prize: 900 });
			// Taking pixels is the game here, and the start notice says so.
			expect((await prisma.systemNotification.findFirst({ where: { title: "Event started: Hill" } }))!.message)
				.toContain("**Painting over others** Allowed in this event's area.");
			expect(row.locationLat)
				.toBeCloseTo(worldPixelToLatLng(240 * SIZE + SIZE / 2, 200 * SIZE + SIZE / 2).lat, 6);

			// Far corners of the tile count too.
			await paint(r1.agent, { x: 240, y: 200 }, [5, 5, 5], [0, 0, 999, 999, 500, 3]);
			await paint(r2.agent, { x: 240, y: 200 }, [6], [7, 7]);
			await paint(clear.agent, { x: 240, y: 200 }, [0, 0], [8, 8, 9, 9]);
			// The database clock may run ahead of this one: date the event's start and its pixels back.
			await prisma.pixel.updateMany({ where: { tileX: 240, tileY: 200 }, data: { paintedAt: new Date(Date.now() - 30_000) } });
			await prisma.gameEvent.update({ where: { id }, data: { startsAt: new Date(Date.now() - HOUR) } });
			await sweep();
			let view = await activeEvent(id);
			expect(view!.play)
				.toMatchObject({ tile: { tileX: 240, tileY: 200 }, pixels: 4, prize: 900 });
			const counted = (await eventRow(id)).state;
			expect(counted.standing)
				.toEqual({ [r1.user.id]: 3, [r2.user.id]: 1 });
			// Each leader's standing pixels go out with the panel and the live leaderboard.
			await prisma.gameEvent.update({ where: { id }, data: { state: JSON.stringify({ ...counted, top: [{ userId: r1.user.id, name: "hill_r1", points: 9 }] }) } });
			invalidateEventCache();
			expect((await activeEvent(id))!.play.top)
				.toEqual([{ userId: r1.user.id, name: "hill_r1", points: 9, standing: 3 }]);
			await prisma.gameEvent.update({ where: { id }, data: { state: JSON.stringify(counted) } });
			invalidateEventCache();

			// Two minutes pass, then the event ends.
			await prisma.gameEvent.update({
				where: { id }, data: {
					state: JSON.stringify({
						...counted, checkedAt: new Date(Date.now() - 120_000)
							.toISOString() 
					}),
					endsAt: new Date(Date.now() - 1000)
				}
			});
			const before = { r1: await droplets(r1.user.id), r2: await droplets(r2.user.id), clear: await droplets(clear.user.id) };
			await sweep();
			const ended = await eventRow(id);
			expect(ended.endedAt)
				.toBeInstanceOf(Date);
			const p1 = ended.state.points[r1.user.id] as number;
			const p2 = ended.state.points[r2.user.id] as number;
			expect(p1)
				.toBe(p2 * 3);
			expect(p2)
				.toBeGreaterThanOrEqual(119);
			expect(ended.state.points[clear.user.id])
				.toBeUndefined();
			expect(await droplets(r1.user.id) - before.r1)
				.toBe(675);
			expect(await droplets(r2.user.id) - before.r2)
				.toBe(225);
			expect(await droplets(clear.user.id))
				.toBe(before.clear);
			expect(ended.state.top[0])
				.toMatchObject({ userId: r1.user.id, points: p1 });
			const notice = await prisma.notification.findFirst({ where: { userId: r1.user.id }, orderBy: { id: "desc" } });
			expect(notice?.message)
				.toContain("scored the most points.");
			expect(notice?.message)
				.toContain(`**Points** ${p1.toLocaleString()}\n\n**Pixels** 3\n\n**Share** 75% of the event`);
			// The results rank and share by points, not by the pixels left standing.
			// Payouts stored without points (before this rule) are read the same way.
			const stored = JSON.parse((await prisma.gameEvent.findUniqueOrThrow({ where: { id } })).payouts!);
			const old = stored.participants.map((p: { userId: number }) => ({
				...p, points: undefined, pixels: p.userId === r1.user.id ? 1 : 50, percent: p.userId === r1.user.id ? 2 : 98
			}));
			await prisma.gameEvent.update({ where: { id }, data: { payouts: JSON.stringify({ ...stored, participants: old }) } });
			const page = await admin.get(`/event/history/${id}`);
			expect(page.body.leaderboard)
				.toMatchObject([
					{ rank: 1, userId: r1.user.id, pixels: 1, points: p1, percent: 75, droplets: 675 },
					{ rank: 2, userId: r2.user.id, pixels: 50, points: p2, percent: 25, droplets: 225 }
				]);
			// Everyone who scored took part.
			expect(await achievementProgress(prisma, r1.user.id))
				.toMatchObject({ events: 1 });
			expect(await achievementProgress(prisma, r2.user.id))
				.toMatchObject({ events: 1 });
			view = await activeEvent(id);
			expect(view)
				.toBeUndefined();
		});

		it("refuses a hill without a valid tile", () => {
			expect(validateEventConfig("hill", { tileX: -1, tileY: 3, prize: 1 }))
				.toEqual({ error: "The hill's tile is not a valid tile" });
			expect(validateEventConfig("hill", { tileX: 1, tileY: 3, prize: 5, x: 4, size: 9 }))
				.toEqual({ config: { tileX: 1, tileY: 3, prize: 5 } });
		});
	});

	describe("colour-limited events", () => {
		it("lets only the event's colours be painted in its area, owned or not, and says so in the start notice", async () => {
			const tile = { x: 245, y: 205 };
			const created = await admin.post("/admin/game-events")
				.send({ title: "Two tones", tiles: [tile], endsAt: endsAt(), rewardDroplets: 0, lowerCooldown: false, config: { paintColors: [5, 40] } });
			expect(created.body.success)
				.toBe(true);
			const id = created.body.id as number;
			expect((await eventRow(id)).config)
				.toEqual({ paintColors: [5, 40] });
			expect((await activeEvent(id))!)
				.toMatchObject({ type: "classic", paintColors: [5, 40], play: null });
			const notice = await prisma.systemNotification.findFirst({ where: { title: "Event started: Two tones" } });
			expect(notice!.message)
				.toMatch(/\*\*Colours\*\* Only .+ and .+ can be painted in the area\./);

			const painter = await createPainter({ name: "limit_p" });
			const wrong = await paint(painter.agent, tile, [6], [1, 1]);
			expect(wrong.status)
				.toBe(400);
			expect(wrong.body.error)
				.toBe("Only this event's colours can be painted in its area.");
			// The eraser is a colour too.
			expect((await paint(painter.agent, tile, [0], [1, 1])).status)
				.toBe(400);
			// A premium colour of the event is paintable there without owning it.
			expect((await paint(painter.agent, tile, [5, 40], [1, 1, 2, 2])).status)
				.toBe(200);
			// Outside the area nothing changes.
			expect((await paint(painter.agent, { x: 246, y: 205 }, [6], [1, 1])).status)
				.toBe(200);
			expect((await paint(painter.agent, { x: 246, y: 205 }, [40], [2, 2])).status)
				.toBe(403);
		});

		it("refuses a colour limit on types with colour rules of their own, and bad colour lists", () => {
			expect(validateEventConfig("classic", { paintColors: [1, 2, 3, 4, 5, 6, 7, 8, 9] }))
				.toEqual({ error: "An event allows at most 8 colours" });
			expect(validateEventConfig("classic", { paintColors: [0] }))
				.toEqual({ error: "An event colour is not in the palette" });
			expect(validateEventConfig("classic", { paintColors: [] }))
				.toEqual({ config: null });
			expect(validateEventConfig("hill", { tileX: 1, tileY: 3, prize: 5, paintColors: [5, 5, 6] }))
				.toEqual({ config: { tileX: 1, tileY: 3, prize: 5, paintColors: [5, 6] } });
			expect(validateEventConfig("clash", { prize: 1, teams: [{ preset: "red" }, { preset: "indigo" }], paintColors: [5] }))
				.not.toHaveProperty("config.paintColors");
			// A treasure hunt has no area to limit, a limit stored before included.
			expect(paintColorsOf({ type: "treasure", config: { spots: [], paintColors: [5] } }))
				.toBeNull();
		});
	});

	describe("classic events stay as they were", () => {
		it("creates a classic event when no type is sent and lists every type for admins", async () => {
			const created = await admin.post("/admin/game-events")
				.send({ title: "Plain", tiles: [{ x: 240, y: 200 }], endsAt: endsAt(), rewardDroplets: 5, lowerCooldown: false });
			expect(created.body.success)
				.toBe(true);
			const row = await eventRow(created.body.id);
			expect(row)
				.toMatchObject({ type: "classic", config: null, state: null });
			const view = await activeEvent(created.body.id);
			expect(view)
				.toMatchObject({ type: "classic", play: null, activeTiles: [], tiles: [{ x: 240, y: 200 }] });
			const listed = (await admin.get("/admin/game-events")).body.events.find((e: { id: number }) => e.id === created.body.id);
			expect(listed)
				.toMatchObject({ type: "classic", config: null, state: null, tiles: [{ x: 240, y: 200 }] });
			const anyUser = await createUser({ name: "plain_user" });
			const a = await agent();
			await login(a, anyUser.name, anyUser.password);
			expect((await a.get("/event/mine")).body)
				.toEqual({ events: [] });
		});
	});
});
