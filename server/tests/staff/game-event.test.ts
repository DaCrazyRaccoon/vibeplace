import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type TestAgent from "supertest/lib/agent.js";
import type { PrismaClient } from "@prisma/client";
import { agent } from "../helpers/app.js";
import { NotificationService } from "../../src/services/notification.js";
import {
	effectiveCooldownMs,
	EVENT_LOW_COOLDOWN_MS,
	getActiveEvents,
	invalidateEventCache,
	settleDueEvents,
	validateEventTiles
} from "../../src/services/game-event.js";
import { clearSystemNotifications, createUser, DAY_MS, paintPixels, prisma, setupDb, staffAgent, UserRole, waitFor } from "./helpers.js";

const HOUR = 60 * 60 * 1000;

interface EventInput {
	title?: string;
	tiles?: { x: number; y: number }[];
	startsAt?: Date;
	endsAt?: Date;
	endedAt?: Date | null;
	rewardDroplets?: number;
	lowerCooldown?: boolean;
	cooldownMs?: number | null;
	message?: string | null;
	templateCode?: string | null;
	createdBy?: number;
	tilesRaw?: string;
}

async function createEvent(input: EventInput = {}) {
	return prisma.gameEvent.create({
		data: {
			title: input.title ?? "Test event",
			message: input.message ?? null,
			tiles: input.tilesRaw ?? JSON.stringify(input.tiles ?? [{ x: 10, y: 10 }]),
			locationLat: 0,
			locationLng: 0,
			templateCode: input.templateCode ?? null,
			rewardDroplets: input.rewardDroplets ?? 0,
			lowerCooldown: input.lowerCooldown ?? false,
			cooldownMs: input.cooldownMs ?? null,
			startsAt: input.startsAt ?? new Date(Date.now() - HOUR),
			endsAt: input.endsAt ?? new Date(Date.now() + HOUR),
			endedAt: input.endedAt ?? null,
			createdBy: input.createdBy ?? 1
		}
	});
}


describe("game events", () => {
	beforeAll(async () => {
		await setupDb();
	});

	afterEach(() => {
		invalidateEventCache();
		vi.restoreAllMocks();
	});

	describe("validateEventTiles", () => {
		it("rejects non-arrays, empty lists and more than 100 tiles", () => {
			expect(validateEventTiles(undefined)).toBeNull();
			expect(validateEventTiles("x")).toBeNull();
			expect(validateEventTiles({ x: 1, y: 1 })).toBeNull();
			expect(validateEventTiles([])).toBeNull();
			expect(validateEventTiles(Array.from({ length: 101 }, (_, i) => ({ x: i, y: 0 })))).toBeNull();
			expect(validateEventTiles(Array.from({ length: 100 }, (_, i) => ({ x: i, y: 0 })))).toHaveLength(100);
		});

		it("rejects the whole list when any tile is out of range or not an integer", () => {
			expect(validateEventTiles([{ x: 1, y: 1 }, { x: -1, y: 0 }])).toBeNull();
			expect(validateEventTiles([{ x: 2048, y: 0 }])).toBeNull();
			expect(validateEventTiles([{ x: 0, y: 2048 }])).toBeNull();
			expect(validateEventTiles([{ x: 1.5, y: 0 }])).toBeNull();
			expect(validateEventTiles([{ x: 1 }])).toBeNull();
			expect(validateEventTiles([null])).toBeNull();
			expect(validateEventTiles([{ x: 2047, y: 2047 }])).toEqual([{ x: 2047, y: 2047 }]);
		});

		it("coerces numeric strings and drops duplicates, keeping first-seen order", () => {
			expect(validateEventTiles([{ x: "5", y: "6" }, { x: 5, y: 6 }, { x: 1, y: 2 }])).toEqual([{ x: 5, y: 6 }, { x: 1, y: 2 }]);
		});

		it("counts the raw length (duplicates included) against the 100 cap", () => {
			expect(validateEventTiles(Array.from({ length: 101 }, () => ({ x: 1, y: 1 })))).toBeNull();
		});
	});

	describe("getActiveEvents / cache", () => {
		it("lists running events ordered by end time, with parsed tiles and null payouts", async () => {
			await prisma.gameEvent.deleteMany();
			const later = await createEvent({ title: "later", endsAt: new Date(Date.now() + 2 * HOUR), tiles: [{ x: 1, y: 2 }] });
			const sooner = await createEvent({ title: "sooner", endsAt: new Date(Date.now() + HOUR) });
			await createEvent({ title: "future", startsAt: new Date(Date.now() + HOUR), endsAt: new Date(Date.now() + 2 * HOUR) });
			await createEvent({ title: "past", startsAt: new Date(Date.now() - 2 * HOUR), endsAt: new Date(Date.now() - HOUR) });
			await createEvent({ title: "ended", endedAt: new Date() });
			invalidateEventCache();
			const active = await getActiveEvents(prisma);
			expect(active.map(e => e.title)).toEqual(["sooner", "later"]);
			expect(active[1]).toMatchObject({ id: later.id, tiles: [{ x: 1, y: 2 }], payouts: null, endedAt: null });
			expect(active[0]!.id).toBe(sooner.id);
		});

		it("treats corrupt tiles JSON as an empty tile list", async () => {
			await prisma.gameEvent.deleteMany();
			await createEvent({ title: "corrupt", tilesRaw: "{not json" });
			invalidateEventCache();
			const [event] = await getActiveEvents(prisma);
			expect(event!.tiles).toEqual([]);
		});

		it("serves the cached list for 15 seconds until invalidated", async () => {
			await prisma.gameEvent.deleteMany();
			invalidateEventCache();
			expect(await getActiveEvents(prisma)).toEqual([]);
			await createEvent({ title: "fresh" });
			expect(await getActiveEvents(prisma)).toEqual([]);
			invalidateEventCache();
			expect((await getActiveEvents(prisma)).map(e => e.title)).toEqual(["fresh"]);
		});
	});

	describe("effectiveCooldownMs", () => {
		it("returns the player's own cooldown when no lower-cooldown event runs", async () => {
			await prisma.gameEvent.deleteMany();
			await createEvent({ lowerCooldown: false });
			invalidateEventCache();
			expect(await effectiveCooldownMs(prisma, 30_000)).toBe(30_000);
		});

		it("drops to 2s while a lower-cooldown event runs, never slower than the player's boost", async () => {
			await prisma.gameEvent.deleteMany();
			await createEvent({ lowerCooldown: true });
			invalidateEventCache();
			expect(EVENT_LOW_COOLDOWN_MS).toBe(2000);
			expect(await effectiveCooldownMs(prisma, 30_000)).toBe(2000);
			expect(await effectiveCooldownMs(prisma, 1000)).toBe(1000);
		});

		it("uses the event's own cooldown, the fastest of several, and ignores one whose switch is off", async () => {
			await prisma.gameEvent.deleteMany();
			await createEvent({ lowerCooldown: true, cooldownMs: 10_000 });
			await createEvent({ lowerCooldown: false, cooldownMs: 1000 });
			invalidateEventCache();
			expect(await effectiveCooldownMs(prisma, 30_000)).toBe(10_000);
			expect(await effectiveCooldownMs(prisma, 5000)).toBe(5000);
			await createEvent({ lowerCooldown: true, cooldownMs: 4000 });
			invalidateEventCache();
			expect(await effectiveCooldownMs(prisma, 30_000)).toBe(4000);
		});

		it("falls back to the player's cooldown when the lookup fails", async () => {
			invalidateEventCache();
			const broken = { gameEvent: { findMany: async () => { throw new Error("db down"); } } } as unknown as PrismaClient;
			expect(await effectiveCooldownMs(broken, 12_345)).toBe(12_345);
		});
	});

	describe("settleDueEvents", () => {
		beforeAll(async () => {
			await prisma.gameEvent.deleteMany();
		});

		it("leaves running and already-ended events alone", async () => {
			const running = await createEvent({ title: "running" });
			const ended = await createEvent({ title: "ended", endsAt: new Date(Date.now() - HOUR), endedAt: new Date("2026-01-01T00:00:00Z") });
			await settleDueEvents(prisma);
			expect((await prisma.gameEvent.findUnique({ where: { id: running.id } }))!.endedAt).toBeNull();
			expect((await prisma.gameEvent.findUnique({ where: { id: ended.id } }))!.endedAt).toEqual(new Date("2026-01-01T00:00:00Z"));
			expect((await prisma.gameEvent.findUnique({ where: { id: ended.id } }))!.payouts).toBeNull();
		});

		it("settles a due event with no contributors: empty payouts, a 'nobody painted' broadcast and a system log", async () => {
			await clearSystemNotifications();
			const event = await createEvent({ title: "Quiet", tiles: [{ x: 20, y: 20 }], startsAt: new Date(Date.now() - 2 * HOUR), endsAt: new Date(Date.now() - HOUR), rewardDroplets: 500 });
			await settleDueEvents(prisma);
			const row = await prisma.gameEvent.findUnique({ where: { id: event.id } });
			expect(row!.endedAt).toBeInstanceOf(Date);
			expect(JSON.parse(row!.payouts!)).toEqual({ totalPixels: 0, participants: [] });
			const broadcast = await prisma.systemNotification.findFirst({ where: { title: "Event ended: Quiet" } });
			expect(broadcast).toMatchObject({ icon: "event", sticky: false, message: "The event \"Quiet\" is over. Nobody painted in the event area this time — better luck next event!" });
			expect(await prisma.systemNotificationHidden.count({ where: { systemNotificationId: broadcast!.id } })).toBe(0);
			const log = await waitFor(() => prisma.moderationLog.findFirst({ where: { action: "event-payout", details: { contains: `"eventId":${event.id}` } } }));
			expect(log.actorId).toBe(0);
			expect(JSON.parse(log.details)).toEqual({ eventId: event.id, title: "Quiet", rewardDroplets: 500, totalPixels: 0, participants: [] });
		});

		it("splits the reward by standing pixels painted inside the tiles during the window", async () => {
			const startsAt = new Date(Date.now() - 2 * HOUR);
			const endsAt = new Date(Date.now() - HOUR);
			const inside = new Date(Date.now() - 90 * 60 * 1000);
			const a = await createUser({ name: "ev_a", droplets: 10 });
			const b = await createUser({ name: "ev_b", droplets: 0 });
			await prisma.user.update({ where: { id: b.id }, data: { nickname: "Bea" } });
			const before = await createUser({ name: "ev_before" });
			const elsewhere = await createUser({ name: "ev_elsewhere" });
			const erased = await createUser({ name: "ev_erased" });
			await paintPixels({ userId: a.id, tileX: 30, tileY: 30, paintedAt: inside, pixels: [{ x: 1, y: 1 }, { x: 2, y: 1 }] });
			await paintPixels({ userId: a.id, tileX: 31, tileY: 30, paintedAt: inside, pixels: [{ x: 1, y: 1 }] });
			await paintPixels({ userId: b.id, tileX: 30, tileY: 30, paintedAt: inside, pixels: [{ x: 3, y: 1 }] });
			await paintPixels({ userId: before.id, tileX: 30, tileY: 30, paintedAt: new Date(startsAt.getTime() - 1000), pixels: [{ x: 4, y: 1 }] });
			await paintPixels({ userId: elsewhere.id, tileX: 32, tileY: 30, paintedAt: inside, pixels: [{ x: 1, y: 1 }] });
			await paintPixels({ userId: erased.id, tileX: 30, tileY: 30, paintedAt: inside, pixels: [{ x: 5, y: 1, colorId: 0 }] });
			const event = await createEvent({ title: "Split", tiles: [{ x: 30, y: 30 }, { x: 31, y: 30 }], startsAt, endsAt, rewardDroplets: 100 });

			await settleDueEvents(prisma);

			const row = await prisma.gameEvent.findUnique({ where: { id: event.id } });
			expect(JSON.parse(row!.payouts!)).toEqual({
				totalPixels: 4,
				participants: [
					{ userId: a.id, name: "ev_a", pixels: 3, percent: 75, droplets: 75 },
					{ userId: b.id, name: "Bea", pixels: 1, percent: 25, droplets: 25 }
				]
			});
			expect((await prisma.user.findUnique({ where: { id: a.id } }))!.droplets).toBe(85);
			expect((await prisma.user.findUnique({ where: { id: b.id } }))!.droplets).toBe(25);
			expect((await prisma.user.findUnique({ where: { id: before.id } }))!.droplets).toBe(0);

			const personal = await prisma.notification.findFirst({ where: { userId: a.id, title: "Event ended: Split" } });
			expect(personal).toMatchObject({ icon: "event", sendingUserId: a.id });
			// The sentence as before; the personal recap lines follow it (tests/staff/event-extra.test.ts).
			expect(personal!.message.split("\n\n")[0]).toBe("The event \"Split\" is over — 4 pixel(s) were painted in total. You placed 3 pixel(s) (75% of the event) and earned **75 droplets** of the 100-droplet reward pool. Thanks for painting!");
			expect(await prisma.notification.count({ where: { userId: before.id, title: "Event ended: Split" } })).toBe(0);

			const broadcast = await prisma.systemNotification.findFirst({ where: { title: "Event ended: Split" } });
			expect(broadcast!.message).toBe("The event \"Split\" is over — 4 pixel(s) were painted and the 100-droplet reward pool was split between 2 participant(s). Thanks for playing!");
			const hidden = await prisma.systemNotificationHidden.findMany({ where: { systemNotificationId: broadcast!.id } });
			expect(hidden.map(h => h.userId).sort((x, y) => x - y)).toEqual([a.id, b.id].sort((x, y) => x - y));

			const log = await waitFor(() => prisma.moderationLog.findFirst({ where: { action: "event-payout", details: { contains: `"eventId":${event.id}` } } }));
			expect(JSON.parse(log.details).participants).toEqual([
				{ userId: a.id, name: "ev_a", pixels: 3, percent: "75%", droplets: 75 },
				{ userId: b.id, name: "Bea", pixels: 1, percent: "25%", droplets: 25 }
			]);
		});

		it("floors each share and rounds the percentage to one decimal (remainder stays unspent)", async () => {
			const startsAt = new Date(Date.now() - 2 * HOUR);
			const endsAt = new Date(Date.now() - HOUR);
			const inside = new Date(Date.now() - 90 * 60 * 1000);
			const a = await createUser({ name: "ev_round_a" });
			const b = await createUser({ name: "ev_round_b" });
			await paintPixels({ userId: a.id, tileX: 40, tileY: 40, paintedAt: inside, pixels: [{ x: 1, y: 1 }, { x: 2, y: 1 }] });
			await paintPixels({ userId: b.id, tileX: 40, tileY: 40, paintedAt: inside, pixels: [{ x: 3, y: 1 }] });
			const event = await createEvent({ title: "Thirds", tiles: [{ x: 40, y: 40 }], startsAt, endsAt, rewardDroplets: 100 });
			await settleDueEvents(prisma);
			const payouts = JSON.parse((await prisma.gameEvent.findUnique({ where: { id: event.id } }))!.payouts!);
			expect(payouts.participants.map((p: { percent: number; droplets: number }) => [p.percent, p.droplets])).toEqual([[66.7, 66], [33.3, 33]]);
			expect((await prisma.user.findUnique({ where: { id: a.id } }))!.droplets).toBe(66);
			expect((await prisma.user.findUnique({ where: { id: b.id } }))!.droplets).toBe(33);
		});

		it("still notifies participants of a zero-droplet event without touching balances", async () => {
			const inside = new Date(Date.now() - 90 * 60 * 1000);
			const a = await createUser({ name: "ev_free", droplets: 7 });
			await paintPixels({ userId: a.id, tileX: 50, tileY: 50, paintedAt: inside, pixels: [{ x: 1, y: 1 }] });
			await createEvent({ title: "Free", tiles: [{ x: 50, y: 50 }], startsAt: new Date(Date.now() - 2 * HOUR), endsAt: new Date(Date.now() - HOUR), rewardDroplets: 0 });
			await settleDueEvents(prisma);
			expect((await prisma.user.findUnique({ where: { id: a.id } }))!.droplets).toBe(7);
			const personal = await prisma.notification.findFirst({ where: { userId: a.id, title: "Event ended: Free" } });
			expect(personal!.message).toContain("earned **0 droplets** of the 0-droplet reward pool");
		});

		it("ignores pixels painted after the window closed and other seasons", async () => {
			const startsAt = new Date(Date.now() - 3 * HOUR);
			const endsAt = new Date(Date.now() - 2 * HOUR);
			const a = await createUser({ name: "ev_late" });
			await paintPixels({ userId: a.id, tileX: 60, tileY: 60, paintedAt: new Date(endsAt.getTime() + 1000), pixels: [{ x: 1, y: 1 }] });
			await paintPixels({ userId: a.id, tileX: 60, tileY: 60, season: 1, paintedAt: new Date(startsAt.getTime() + 1000), pixels: [{ x: 2, y: 1 }] });
			const event = await createEvent({ title: "Late", tiles: [{ x: 60, y: 60 }], startsAt, endsAt, rewardDroplets: 10 });
			await settleDueEvents(prisma);
			expect(JSON.parse((await prisma.gameEvent.findUnique({ where: { id: event.id } }))!.payouts!)).toEqual({ totalPixels: 0, participants: [] });
		});

		it("pays the reward once when a second sweep runs during settlement (Batch 3, D26)", async () => {
			const inside = new Date(Date.now() - 90 * 60 * 1000);
			const a = await createUser({ name: "ev_double", droplets: 0 });
			await paintPixels({ userId: a.id, tileX: 70, tileY: 70, paintedAt: inside, pixels: [{ x: 1, y: 1 }] });
			const event = await createEvent({ title: "Double", tiles: [{ x: 70, y: 70 }], startsAt: new Date(Date.now() - 2 * HOUR), endsAt: new Date(Date.now() - HOUR), rewardDroplets: 40 });

			// Checkpoint inside the first settlement: the participant has been
			// paid, endedAt is still null, and a second sweep (the 30 s timer or
			// the admin "end" route) settles the same event again. The payout
			// notifications go out in one batch since Batches 5-6 (audit P-41).
			const original = NotificationService.prototype.createMany;
			let checkpoints = 0;
			let dropletsAtCheckpoint = -1;
			let endedAtAtCheckpoint: Date | null | undefined;
			vi.spyOn(NotificationService.prototype, "createMany").mockImplementation(async function (this: NotificationService, ...args) {
				if (checkpoints === 0) {
					checkpoints++;
					dropletsAtCheckpoint = (await prisma.user.findUnique({ where: { id: a.id } }))!.droplets;
					endedAtAtCheckpoint = (await prisma.gameEvent.findUnique({ where: { id: event.id } }))!.endedAt;
					await settleDueEvents(prisma);
				}
				return original.apply(this, args);
			});

			await settleDueEvents(prisma);

			// The event is claimed (endedAt stamped) and paid before any notification goes out.
			expect(dropletsAtCheckpoint).toBe(40);
			expect(endedAtAtCheckpoint).toBeInstanceOf(Date);
			expect((await prisma.user.findUnique({ where: { id: a.id } }))!.droplets).toBe(40);
			expect(await prisma.notification.count({ where: { userId: a.id, title: "Event ended: Double" } })).toBe(1);
			expect(await prisma.systemNotification.count({ where: { title: "Event ended: Double" } })).toBe(1);
			expect((await prisma.gameEvent.findUnique({ where: { id: event.id } }))!.endedAt).toBeInstanceOf(Date);
		});

		it("a settlement that fails rolls its claim back, and the next sweep pays exactly once (Batch 4, B-2)", async () => {
			const inside = new Date(Date.now() - 90 * 60 * 1000);
			const a = await createUser({ name: "ev_retry", droplets: 0 });
			await paintPixels({ userId: a.id, tileX: 80, tileY: 80, paintedAt: inside, pixels: [{ x: 1, y: 1 }] });
			const event = await createEvent({ title: "Retry", tiles: [{ x: 80, y: 80 }], startsAt: new Date(Date.now() - 2 * HOUR), endsAt: new Date(Date.now() - HOUR), rewardDroplets: 30 });

			// The first settlement dies after its payout writes, before the commit
			// (a crash, a timeout, a payout record too large for the column).
			const original = prisma.$transaction.bind(prisma) as unknown as (arg: unknown, options?: unknown) => Promise<unknown>;
			const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
			const spy = vi.spyOn(prisma as unknown as { $transaction: (arg: unknown, options?: unknown) => Promise<unknown> }, "$transaction")
				.mockImplementationOnce((arg: unknown, options?: unknown) => {
					if (typeof arg !== "function") return Promise.reject(new Error("simulated failure"));
					return original(async (tx: unknown) => {
						await (arg as (tx: unknown) => Promise<unknown>)(tx);
						throw new Error("simulated failure before commit");
					}, options);
				});
			try {
				await settleDueEvents(prisma);
			} finally {
				spy.mockRestore();
				errorSpy.mockRestore();
			}
			let row = await prisma.gameEvent.findUniqueOrThrow({ where: { id: event.id } });
			expect(row.endedAt).toBeNull();
			expect(row.payouts).toBeNull();
			expect((await prisma.user.findUniqueOrThrow({ where: { id: a.id } })).droplets).toBe(0);
			expect(await prisma.notification.count({ where: { userId: a.id, title: "Event ended: Retry" } })).toBe(0);

			// The next sweep retries and pays; a later sweep changes nothing.
			await settleDueEvents(prisma);
			await settleDueEvents(prisma);
			row = await prisma.gameEvent.findUniqueOrThrow({ where: { id: event.id } });
			expect(row.endedAt).toBeInstanceOf(Date);
			expect(JSON.parse(row.payouts!).participants).toEqual([{ userId: a.id, name: "ev_retry", pixels: 1, percent: 100, droplets: 30 }]);
			expect((await prisma.user.findUniqueOrThrow({ where: { id: a.id } })).droplets).toBe(30);
			expect(await prisma.notification.count({ where: { userId: a.id, title: "Event ended: Retry" } })).toBe(1);
		});

	});

	describe("routes", () => {
		let admin: TestAgent;
		let adminUser: Awaited<ReturnType<typeof createUser>>;
		let mod: TestAgent;

		beforeAll(async () => {
			await prisma.gameEvent.deleteMany();
			await clearSystemNotifications();
			({ agent: admin, user: adminUser } = await staffAgent(UserRole.Admin));
			({ agent: mod } = await staffAgent(UserRole.Moderator));
		});

		describe("GET /event/active", () => {
			it("is public, cached for 30s and exposes the player-facing fields only", async () => {
				await createEvent({ title: "Public", message: "Hi", tiles: [{ x: 3, y: 4 }], templateCode: "ABCDEF", rewardDroplets: 5, lowerCooldown: true });
				invalidateEventCache();
				const res = await (await agent()).get("/event/active");
				expect(res.status).toBe(200);
				expect(res.headers["cache-control"]).toBe("public, max-age=30");
				expect(res.body.events).toHaveLength(1);
				const [event] = res.body.events;
				expect(Object.keys(event).sort()).toEqual(["cooldownMs", "endsAt", "id", "locationLat", "locationLng", "lowerCooldown", "message", "rewardDroplets", "startsAt", "templateCode", "tiles", "title", "type", "play", "activeTiles", "paintColors"].sort());
				expect(event).toMatchObject({ title: "Public", message: "Hi", tiles: [{ x: 3, y: 4 }], templateCode: "ABCDEF", rewardDroplets: 5, lowerCooldown: true, cooldownMs: 2000 });
			});

			it("returns an empty list when nothing runs", async () => {
				await prisma.gameEvent.deleteMany();
				invalidateEventCache();
				const res = await (await agent()).get("/event/active");
				expect(res.body).toEqual({ events: [] });
			});
		});

		describe("GET /admin/game-events", () => {
			it("is admin-only", async () => {
				expect((await (await agent()).get("/admin/game-events")).status).toBe(401);
				expect((await mod.get("/admin/game-events")).status).toBe(403);
			});

			it("lists every event newest first with parsed tiles and payouts", async () => {
				await prisma.gameEvent.deleteMany();
				const first = await createEvent({ title: "first", tiles: [{ x: 1, y: 1 }] });
				await prisma.gameEvent.update({ where: { id: first.id }, data: { createdAt: new Date("2026-01-01T00:00:00Z") } });
				// createdAt is pinned on every row: two creates in the same millisecond
				// would make the createdAt ordering ambiguous.
				const second = await createEvent({ title: "second", endedAt: new Date(), tilesRaw: "broken" });
				await prisma.gameEvent.update({ where: { id: second.id }, data: { payouts: JSON.stringify({ totalPixels: 1, participants: [] }), createdAt: new Date("2026-01-02T00:00:00Z") } });
				const third = await createEvent({ title: "third" });
				await prisma.gameEvent.update({ where: { id: third.id }, data: { payouts: "{corrupt", createdAt: new Date("2026-01-03T00:00:00Z") } });
				const res = await admin.get("/admin/game-events");
				expect(res.status).toBe(200);
				expect(res.body.events.map((e: { title: string }) => e.title)).toEqual(["third", "second", "first"]);
				expect(res.body.events[2]).toMatchObject({ id: first.id, tiles: [{ x: 1, y: 1 }], payouts: null, createdBy: 1 });
				expect(res.body.events[1]).toMatchObject({ tiles: [], payouts: { totalPixels: 1, participants: [] } });
				expect(res.body.events[0].payouts).toBeNull();
			});

			it("caps the listing at the 1,000 newest events", async () => {
				await prisma.gameEvent.deleteMany();
				const base = new Date("2026-03-01T00:00:00Z").getTime();
				await prisma.gameEvent.createMany({
					data: Array.from({ length: 1001 }, (_, i) => ({
						title: `bulk ${i}`,
						tiles: "[]",
						locationLat: 0,
						locationLng: 0,
						endsAt: new Date(Date.now() + HOUR),
						createdBy: 1,
						createdAt: new Date(base + i * 60_000)
					}))
				});
				const res = await admin.get("/admin/game-events");
				expect(res.body.events).toHaveLength(1000);
				expect(res.body.events[0].title).toBe("bulk 1000");
				expect(res.body.events[999].title).toBe("bulk 1");
				await prisma.gameEvent.deleteMany();
				invalidateEventCache();
			});
		});

		describe("POST /admin/game-events", () => {
			const valid = () => ({
				title: "  Paint the sea  ",
				message: "  Come paint!  ",
				tiles: [{ x: 1024, y: 1024 }, { x: 1025, y: 1024 }],
				endsAt: new Date(Date.now() + DAY_MS).toISOString(),
				templateCode: "ABC123",
				rewardDroplets: 1000,
				lowerCooldown: true
			});

			it("is admin-only", async () => {
				expect((await mod.post("/admin/game-events").send(valid())).status).toBe(403);
			});

			it("validates the title", async () => {
				for (const title of [undefined, "", "   ", 42, "x".repeat(121)]) {
					const res = await admin.post("/admin/game-events").send({ ...valid(), title });
					expect(res.status).toBe(400);
					expect(res.body).toEqual({ error: "Title is required (max 120 characters)", status: 400 });
				}
			});

			it("validates the tiles", async () => {
				for (const tiles of [undefined, [], [{ x: 5000, y: 0 }], Array.from({ length: 101 }, (_, i) => ({ x: i, y: 0 }))]) {
					const res = await admin.post("/admin/game-events").send({ ...valid(), tiles });
					expect(res.body).toEqual({ error: "Pick between 1 and 100 valid tiles", status: 400 });
				}
			});

			it("validates the end date", async () => {
				for (const endsAt of [undefined, "nope", new Date(Date.now() - 1000).toISOString()]) {
					const res = await admin.post("/admin/game-events").send({ ...valid(), endsAt });
					expect(res.body).toEqual({ error: "The end date must be in the future", status: 400 });
				}
			});

			it("validates the reward", async () => {
				for (const rewardDroplets of [undefined, -1, 1.5, 100_000_001, "abc"]) {
					const res = await admin.post("/admin/game-events").send({ ...valid(), rewardDroplets });
					expect(res.body).toEqual({ error: "Reward must be between 0 and 100,000,000 droplets", status: 400 });
				}
			});

			it("validates the template code but treats empty/null as none", async () => {
				for (const templateCode of ["abc", "has space", "x".repeat(21), "ab-cdef"]) {
					const res = await admin.post("/admin/game-events").send({ ...valid(), templateCode });
					expect(res.body).toEqual({ error: "That template share code doesn't look valid", status: 400 });
				}
				const res = await admin.post("/admin/game-events").send({ ...valid(), templateCode: "" });
				expect(res.status).toBe(200);
				expect((await prisma.gameEvent.findUnique({ where: { id: res.body.id } }))!.templateCode).toBeNull();
			});

			it("creates the event, broadcasts a start notification with the location and logs it", async () => {
				await clearSystemNotifications();
				const input = valid();
				const res = await admin.post("/admin/game-events").send(input);
				expect(res.status).toBe(200);
				expect(res.body).toEqual({ success: true, id: expect.any(Number) });
				const row = await prisma.gameEvent.findUnique({ where: { id: res.body.id } });
				// The centre of tiles (1024, 1024) and (1025, 1024): global pixel
				// (1,025,000, 1,024,500) of 2,048,000, in Web Mercator degrees
				// (audit T-30: a fixed value, not the route's formula again).
				const center = { lat: -0.0878905905308251, lng: 0.17578125 };
				expect(row).toMatchObject({
					title: "Paint the sea",
					message: "Come paint!",
					tiles: JSON.stringify(input.tiles),
					templateCode: "ABC123",
					rewardDroplets: 1000,
					lowerCooldown: true,
					endedAt: null,
					payouts: null,
					createdBy: adminUser.id
				});
				expect(row!.locationLat).toBeCloseTo(center.lat, 9);
				expect(row!.locationLng).toBeCloseTo(center.lng, 9);
				expect(row!.endsAt).toEqual(new Date(input.endsAt));

				const broadcast = await prisma.systemNotification.findFirst({ where: { title: "Event started: Paint the sea" } });
				expect(broadcast).toMatchObject({ icon: "event", sticky: false, locationZoom: 12, templateCode: "ABC123" });
				expect(broadcast!.locationLat).toBeCloseTo(center.lat, 9);
				expect(broadcast!.message).toContain("Come paint!\n\n**Reward pool** 1,000 droplets, split by pixels painted in the event area.\n\n**Boost** Pixel recharge is 2 seconds for everyone while the event runs.\n\n**Ends** ");
				// A UTC timestamp: the site shows it in the reader's time zone.
				expect(broadcast!.message).toMatch(/\*\*Ends\*\* \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);

				// Filter on THIS event's id: an earlier test in this describe also
				// logged an event-create row for the same admin, and the audit write
				// is fire-and-forget, so the newest row may still be the old one.
				const log = await waitFor(() => prisma.moderationLog.findFirst({
					where: { action: "event-create", actorId: adminUser.id, details: { contains: `"eventId":${res.body.id}` } }
				}));
				expect(JSON.parse(log.details)).toEqual({
					eventId: res.body.id,
					title: "Paint the sea",
					tiles: 2,
					rewardDroplets: 1000,
					lowerCooldown: true,
					endsAt: new Date(input.endsAt).toISOString()
				});

				// The public list sees it immediately (cache invalidated).
				const active = await (await agent()).get("/event/active");
				expect(active.body.events.map((e: { id: number }) => e.id)).toContain(res.body.id);
			});

			it("stores a chosen cooldown, says it in the notice, and refuses one outside 1 to 30 whole seconds", async () => {
				const res = await admin.post("/admin/game-events").send({ ...valid(), title: "Slow boost", lowerCooldown: true, cooldownMs: 5000 });
				expect(res.status).toBe(200);
				expect(await prisma.gameEvent.findUnique({ where: { id: res.body.id } })).toMatchObject({ lowerCooldown: true, cooldownMs: 5000 });
				const broadcast = await prisma.systemNotification.findFirst({ where: { title: "Event started: Slow boost" }, orderBy: { id: "desc" } });
				expect(broadcast!.message).toContain("**Boost** Pixel recharge is 5 seconds for everyone while the event runs.");
				const active = (await (await agent()).get("/event/active")).body.events.find((e: { id: number }) => e.id === res.body.id);
				expect(active).toMatchObject({ lowerCooldown: true, cooldownMs: 5000 });

				const one = await admin.post("/admin/game-events").send({ ...valid(), title: "One second", lowerCooldown: true, cooldownMs: 1000 });
				expect(one.status).toBe(200);
				const single = await prisma.systemNotification.findFirst({ where: { title: "Event started: One second" }, orderBy: { id: "desc" } });
				expect(single!.message).toContain("Pixel recharge is 1 second for everyone");

				for (const cooldownMs of [0, 999, 1500, 31_000, -2000, "5000", true]) {
					const bad = await admin.post("/admin/game-events").send({ ...valid(), lowerCooldown: true, cooldownMs });
					expect(bad.status, JSON.stringify(cooldownMs)).toBe(400);
					expect(bad.body.error).toBe("The event cooldown must be a whole number of seconds from 1 to 30");
				}
			});

			it("stores a null message for blank input, no template code, and lowerCooldown false unless exactly true", async () => {
				const res = await admin.post("/admin/game-events").send({ ...valid(), message: "   ", templateCode: undefined, lowerCooldown: "yes", rewardDroplets: 0 });
				expect(res.status).toBe(200);
				const row = await prisma.gameEvent.findUnique({ where: { id: res.body.id } });
				expect(row).toMatchObject({ message: null, templateCode: null, lowerCooldown: false, rewardDroplets: 0 });
				const broadcast = await prisma.systemNotification.findFirst({ where: { title: "Event started: Paint the sea" }, orderBy: { id: "desc" } });
				expect(broadcast!.message.startsWith("**Ends** ")).toBe(true);
				expect(broadcast!.templateCode).toBeNull();
			});

			it("caps the message at 4000 characters", async () => {
				const res = await admin.post("/admin/game-events").send({ ...valid(), message: "m".repeat(5000) });
				expect(res.status).toBe(200);
				expect((await prisma.gameEvent.findUnique({ where: { id: res.body.id } }))!.message).toHaveLength(4000);
			});
		});

		describe("POST /admin/game-events/:id/end", () => {
			it("is admin-only", async () => {
				expect((await mod.post("/admin/game-events/1/end")).status).toBe(403);
			});

			it("answers 404 for unknown ids (including non-numeric ones)", async () => {
				expect((await admin.post("/admin/game-events/999999/end")).body).toEqual({ error: "Event not found", status: 404 });
				expect((await admin.post("/admin/game-events/abc/end")).status).toBe(404);
			});

			it("refuses to end an event twice", async () => {
				const ended = await createEvent({ endedAt: new Date() });
				const res = await admin.post(`/admin/game-events/${ended.id}/end`);
				expect(res.body).toEqual({ error: "This event has already ended", status: 400 });
			});

			it("pulls endsAt to now and settles immediately", async () => {
				const event = await createEvent({ title: "Cut short", endsAt: new Date(Date.now() + DAY_MS) });
				const before = Date.now();
				const res = await admin.post(`/admin/game-events/${event.id}/end`);
				expect(res.body).toEqual({ success: true });
				const row = await prisma.gameEvent.findUnique({ where: { id: event.id } });
				expect(row!.endsAt.getTime()).toBeGreaterThanOrEqual(before - 1000);
				expect(row!.endsAt.getTime()).toBeLessThanOrEqual(Date.now() + 1000);
				expect(row!.endedAt).toBeInstanceOf(Date);
				expect(JSON.parse(row!.payouts!)).toEqual({ totalPixels: 0, participants: [] });
				expect(await prisma.systemNotification.count({ where: { title: "Event ended: Cut short" } })).toBe(1);
			});

			it("settles an overdue-but-unsettled event without moving endsAt", async () => {
				const endsAt = new Date(Date.now() - HOUR);
				const event = await createEvent({ title: "Overdue", endsAt });
				await admin.post(`/admin/game-events/${event.id}/end`);
				const row = await prisma.gameEvent.findUnique({ where: { id: event.id } });
				expect(row!.endsAt).toEqual(endsAt);
				expect(row!.endedAt).toBeInstanceOf(Date);
			});

			it("records who ended the event in an event-end log row (Batch 4, B-29)", async () => {
				const scheduledEnd = new Date(Date.now() + DAY_MS);
				const event = await createEvent({ title: "Stopped", endsAt: scheduledEnd });
				expect((await admin.post(`/admin/game-events/${event.id}/end`)).body).toEqual({ success: true });
				const log = await waitFor(() => prisma.moderationLog.findFirst({ where: { action: "event-end", details: { contains: `"eventId":${event.id}` } } }));
				expect(log.actorId).toBe(adminUser.id);
				expect(JSON.parse(log.details)).toEqual({ eventId: event.id, title: "Stopped", scheduledEnd: scheduledEnd.toISOString(), endedEarly: true });
			});
		});
	});
});
