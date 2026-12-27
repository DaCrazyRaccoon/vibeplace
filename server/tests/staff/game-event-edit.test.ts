import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import type TestAgent from "supertest/lib/agent.js";
import { agent } from "../helpers/app.js";
import { advanceEvents, invalidateEventCache, packTarget, resetEventScans, settleDueEvents } from "../../src/services/game-event.js";
import { clearSystemNotifications, createUser, paintPixels, prisma, setupDb, staffAgent, UserRole } from "./helpers.js";

/** POST /admin/game-events/:id/edit: changing an event while it runs. */

const HOUR = 60 * 60 * 1000;
const endsAt = () => new Date(Date.now() + HOUR).toISOString();

async function row(id: number) {
	const event = await prisma.gameEvent.findUniqueOrThrow({ where: { id } });
	return { ...event, config: event.config ? JSON.parse(event.config) : null, state: event.state ? JSON.parse(event.state) : null };
}

async function sweep() {
	resetEventScans();
	invalidateEventCache();
	await advanceEvents(prisma);
	await settleDueEvents(prisma);
	invalidateEventCache();
}

describe("editing a running event", () => {
	let admin: TestAgent;
	beforeAll(async () => {
		await setupDb();
		admin = (await staffAgent(UserRole.Admin)).agent;
	});

	const classic = async (title: string, tile: { x: number; y: number }) =>
		(await admin.post("/admin/game-events").send({ title, tiles: [tile], endsAt: endsAt(), rewardDroplets: 100, lowerCooldown: false })).body.id as number;

	it("changes the shared fields and rewrites the start notice", async () => {
		await clearSystemNotifications();
		const id = await classic("Before", { x: 300, y: 300 });
		const later = new Date(Date.now() + 5 * HOUR).toISOString();
		const res = await admin.post(`/admin/game-events/${id}/edit`).send({
			title: " After ", message: "New words", endsAt: later, rewardDroplets: 250, lowerCooldown: true, templateCode: "ABC123XYZ0"
		});
		expect(res.body).toEqual({ success: true });
		expect(await row(id)).toMatchObject({ title: "After", message: "New words", rewardDroplets: 250, lowerCooldown: true, templateCode: "ABC123XYZ0", endsAt: new Date(later) });
		const notice = await prisma.systemNotification.findFirstOrThrow({ where: { eventId: id } });
		expect(notice.title).toBe("Event started: After");
		expect(notice.message).toContain("New words");
		expect(notice.message).toContain("**Reward pool** 250 droplets");
		expect(notice.templateCode).toBe("ABC123XYZ0");
		expect(notice.updateNote).toBe("Changed: name, description, end time, rewards, boost, template");
		// Saving the same values again bothers nobody.
		await prisma.systemNotificationRead.create({ data: { systemNotificationId: notice.id, userId: (await createUser()).id } });
		await admin.post(`/admin/game-events/${id}/edit`).send({ title: "After", rewardDroplets: 250 });
		expect(await prisma.systemNotificationRead.count({ where: { systemNotificationId: notice.id } })).toBe(1);
		// Players see it at once.
		const active = (await (await agent()).get("/event/active")).body.events.find((e: { id: number }) => e.id === id);
		expect(active).toMatchObject({ title: "After", rewardDroplets: 250, lowerCooldown: true, cooldownMs: 2000 });
		expect(notice.message).toContain("Pixel recharge is 2 seconds for everyone");
		// The recharge of the boost can change while the event runs.
		expect((await admin.post(`/admin/game-events/${id}/edit`).send({ cooldownMs: 12_000 })).body).toEqual({ success: true });
		expect(await row(id)).toMatchObject({ lowerCooldown: true, cooldownMs: 12_000 });
		expect((await prisma.systemNotification.findFirstOrThrow({ where: { eventId: id } })).message).toContain("Pixel recharge is 12 seconds for everyone");
		const log = await prisma.moderationLog.findFirst({ where: { action: "event-edit", details: { contains: `"eventId":${id}` } } });
		expect(log).not.toBeNull();
		// An emptied description and code are cleared.
		await admin.post(`/admin/game-events/${id}/edit`).send({ message: "  ", templateCode: "" });
		expect(await row(id)).toMatchObject({ message: null, templateCode: null, title: "After" });
	});

	it("refuses bad values, nothing to change, unknown and ended events, and non-admins", async () => {
		const id = await classic("Checks", { x: 301, y: 300 });
		const edit = (body: object, eventId = id) => admin.post(`/admin/game-events/${eventId}/edit`).send(body);
		for (const body of [
			{}, { title: "" }, { title: "x".repeat(121) }, { endsAt: new Date(Date.now() - HOUR).toISOString() }, { endsAt: "soon" },
			{ rewardDroplets: -1 }, { rewardDroplets: 1.5 }, { rewardDroplets: "5" }, { lowerCooldown: "yes" }, { cooldownMs: 500 }, { cooldownMs: 2500 }, { cooldownMs: 31_000 }, { cooldownMs: "2000" }, { templateCode: "no!" },
			{ stopRewards: [1] }, { prize: 5 }, { message: 5 }
		]) expect((await edit(body)).status, JSON.stringify(body)).toBe(400);
		expect((await edit({ title: "x" }, 999_999)).status).toBe(404);
		const mod = (await staffAgent(UserRole.Moderator)).agent;
		expect((await mod.post(`/admin/game-events/${id}/edit`).send({ title: "x" })).status).toBe(403);
		await admin.post(`/admin/game-events/${id}/end`);
		expect((await edit({ title: "Late" })).status).toBe(400);
		expect((await row(id)).title).toBe("Checks");
	});

	it("tile build: changes the pools of tiles still to come, never a paid one", async () => {
		const tiles = [{ x: 310, y: 300 }, { x: 311, y: 300 }];
		const painter = await createUser({ name: "edit_tb" });
		const uploadId = randomUUID();
		const grid = new Uint8Array(1_000_000);
		grid[0] = 12;
		for (const [stop, tile] of tiles.entries()) {
			await admin.post(`/admin/game-events/targets?uploadId=${uploadId}&stop=${stop}&tileX=${tile.x}&tileY=${tile.y}`)
				.set("Content-Type", "application/octet-stream")
				.send(packTarget(grid));
		}
		const id = (await admin.post("/admin/game-events").send({
			type: "tilebuild", title: "Build", endsAt: endsAt(), rewardDroplets: 0, lowerCooldown: false, uploadId,
			config: { stops: [{ reward: 100 }, { reward: 100 }], completePercent: 100 }
		})).body.id as number;
		const edit = (body: object) => admin.post(`/admin/game-events/${id}/edit`).send(body);
		expect((await edit({ stopRewards: [40] })).status).toBe(400);
		expect((await edit({ templateCode: "ABC123XYZ0" })).status).toBe(400);
		expect((await edit({ stopRewards: [40, 70] })).body).toEqual({ success: true });
		expect((await row(id)).config.stops.map((s: { reward: number }) => s.reward)).toEqual([40, 70]);

		// Tile 1 completes and pays the edited pool.
		await paintPixels({ userId: painter.id, tileX: tiles[0]!.x, tileY: tiles[0]!.y, pixels: [{ x: 0, y: 0, colorId: 12 }] });
		await sweep();
		expect((await row(id)).state.stop).toBe(1);
		expect((await prisma.user.findUniqueOrThrow({ where: { id: painter.id } })).droplets).toBe(40);
		// Its pool is now fixed; the next tile's is not.
		expect((await edit({ stopRewards: [999, 70] })).status).toBe(400);
		expect((await edit({ stopRewards: [40, 500], rewardDroplets: 60 })).body).toEqual({ success: true });
		expect(await row(id)).toMatchObject({ rewardDroplets: 60 });
		await paintPixels({ userId: painter.id, tileX: tiles[1]!.x, tileY: tiles[1]!.y, pixels: [{ x: 0, y: 0, colorId: 12 }] });
		await sweep();
		// 40 + 500 + the bonus of 60.
		expect((await prisma.user.findUniqueOrThrow({ where: { id: painter.id } })).droplets).toBe(600);
	});

	it("clash: changes the prizes", async () => {
		const id = (await admin.post("/admin/game-events").send({
			type: "clash", title: "Clash", tiles: [{ x: 320, y: 300 }], endsAt: endsAt(), rewardDroplets: 0, lowerCooldown: false,
			config: { teams: [{ colorId: 7 }, { colorId: 12 }], prize: 100, participation: 10, minPixels: 1 }
		})).body.id as number;
		expect((await admin.post(`/admin/game-events/${id}/edit`).send({ prize: 300, participation: 0 })).body).toEqual({ success: true });
		expect((await row(id)).config).toMatchObject({ prize: 300, participation: 0, minPixels: 1 });
		expect((await admin.post(`/admin/game-events/${id}/edit`).send({ stopRewards: [1] })).status).toBe(400);
	});
});

describe("ending an event without rewards", () => {
	let admin: TestAgent;
	beforeAll(async () => {
		await setupDb();
		admin = (await staffAgent(UserRole.Admin)).agent;
	});

	it("classic: pays nobody, records it, and tells players once", async () => {
		await clearSystemNotifications();
		const painter = await createUser({ name: "nr_classic" });
		const tile = { x: 330, y: 300 };
		const id = (await admin.post("/admin/game-events").send({ title: "No pay", tiles: [tile], endsAt: endsAt(), rewardDroplets: 500, lowerCooldown: false })).body.id as number;
		await paintPixels({ userId: painter.id, tileX: tile.x, tileY: tile.y, pixels: [{ x: 0, y: 0, colorId: 12 }] });
		expect((await admin.post(`/admin/game-events/${id}/end`).send({ rewards: false })).body).toEqual({ success: true });
		const event = await prisma.gameEvent.findUniqueOrThrow({ where: { id } });
		expect(event.endedAt).not.toBeNull();
		expect(event.endsAt.getTime()).toBeLessThanOrEqual(Date.now());
		expect(JSON.parse(event.payouts!)).toEqual({ totalPixels: 0, participants: [], noRewards: true });
		expect((await prisma.user.findUniqueOrThrow({ where: { id: painter.id } })).droplets).toBe(0);
		// The sweep does not pay it afterwards either.
		await sweep();
		expect((await prisma.user.findUniqueOrThrow({ where: { id: painter.id } })).droplets).toBe(0);
		expect(await prisma.notification.count({ where: { userId: painter.id, title: { startsWith: "Event ended" } } })).toBe(0);
		const notices = await prisma.systemNotification.findMany({ where: { title: "Event ended: No pay" } });
		expect(notices).toHaveLength(1);
		expect(notices[0]!.message).toContain("No rewards were given out.");
		const log = await prisma.moderationLog.findFirst({ where: { action: "event-end", details: { contains: `"eventId":${id}` } } });
		expect(log!.details).toContain("\"rewards\":false");
		expect(await prisma.moderationLog.count({ where: { action: "event-payout", details: { contains: `"eventId":${id},` } } })).toBe(0);
		expect((await admin.post(`/admin/game-events/${id}/end`).send({ rewards: false })).status).toBe(400);
	});

	it("tile build: keeps what a finished tile paid, gives no pool or bonus after", async () => {
		const tiles = [{ x: 340, y: 300 }, { x: 341, y: 300 }];
		const painter = await createUser({ name: "nr_build" });
		const uploadId = randomUUID();
		const grid = new Uint8Array(1_000_000);
		grid[0] = 12;
		grid[1] = 12;
		for (const [stop, tile] of tiles.entries()) {
			await admin.post(`/admin/game-events/targets?uploadId=${uploadId}&stop=${stop}&tileX=${tile.x}&tileY=${tile.y}`)
				.set("Content-Type", "application/octet-stream")
				.send(packTarget(grid));
		}
		const id = (await admin.post("/admin/game-events").send({
			type: "tilebuild", title: "Half", endsAt: endsAt(), rewardDroplets: 1000, lowerCooldown: false, uploadId,
			config: { stops: [{ reward: 100 }, { reward: 100 }], completePercent: 100 }
		})).body.id as number;
		await paintPixels({ userId: painter.id, tileX: tiles[0]!.x, tileY: tiles[0]!.y, pixels: [{ x: 0, y: 0, colorId: 12 }, { x: 1, y: 0, colorId: 12 }] });
		await sweep();
		expect((await prisma.user.findUniqueOrThrow({ where: { id: painter.id } })).droplets).toBe(100);
		// Half of tile 2, then the event ends without rewards.
		await paintPixels({ userId: painter.id, tileX: tiles[1]!.x, tileY: tiles[1]!.y, pixels: [{ x: 0, y: 0, colorId: 12 }] });
		expect((await admin.post(`/admin/game-events/${id}/end`).send({ rewards: false })).body).toEqual({ success: true });
		await sweep();
		expect((await prisma.user.findUniqueOrThrow({ where: { id: painter.id } })).droplets).toBe(100);
		const payouts = JSON.parse((await prisma.gameEvent.findUniqueOrThrow({ where: { id } })).payouts!);
		expect(payouts).toMatchObject({ noRewards: true, participants: [{ userId: painter.id, droplets: 100 }] });
		const notice = await prisma.systemNotification.findFirstOrThrow({ where: { title: "Event ended: Half" } });
		expect(notice.message).toContain("already earned");
	});
});
