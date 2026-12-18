import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { agent } from "../helpers/app.js";
import { staffAgent, UserRole } from "./helpers.js";
import { ensureRegion, ensureSystemUsers, prisma, resetDb } from "../helpers/db.js";
import { alphaAt, createPainter, decodePng, getUser, paint } from "../paint/helpers.js";
import { clearBlindAreasForTests, resetBlindAreas } from "../../src/services/blind-canvas.js";
import { advanceEvents, invalidateEventCache, settleDueEvents } from "../../src/services/game-event.js";
import { pixelService } from "../../src/services/pixel.js";

/**
 * The blind canvas leak test: while the event runs, nobody but the painter
 * sees a pixel inside the box, through any way pixels are shown; after the
 * end everything is revealed and the prize is paid.
 */

const TILE = { x: 300, y: 300 };
// The box: x 0..99, y 0..99 of tile 300/300.
const BOX = { tileX: TILE.x, tileY: TILE.y, x: 0, y: 0, width: 100, height: 100, prize: 50, minPixels: 2 };

async function tilePng(a: Awaited<ReturnType<typeof agent>>) {
	const response = await a.get(`/files/s0/tiles/${TILE.x}/${TILE.y}.png`);
	expect(response.status)
		.toBe(200);
	return decodePng(response.body as Buffer);
}

async function createBlind(startsAt: Date, endsAt: Date, createdBy: number) {
	const event = await prisma.gameEvent.create({
		data: {
			title: "Blind",
			tiles: JSON.stringify([{ x: TILE.x, y: TILE.y }]),
			locationLat: 0,
			locationLng: 0,
			startsAt,
			endsAt,
			createdBy,
			type: "blind",
			config: JSON.stringify(BOX),
			state: JSON.stringify({ maskedAt: null, painters: 0, pixels: 0 })
		}
	});
	invalidateEventCache();
	return event;
}

describe("blind canvas", () => {
	beforeAll(async () => {
		await resetDb();
		await ensureSystemUsers();
		await ensureRegion();
	});

	beforeEach(() => {
		clearBlindAreasForTests();
	});

	it("hides the box from everyone but the painter until the reveal", async () => {
		const before = await createPainter({ currentCharges: 100, maxCharges: 100 });
		const alice = await createPainter({ currentCharges: 100, maxCharges: 100, droplets: 0 });
		const bob = await createPainter({ currentCharges: 100, maxCharges: 100 });
		const visitor = await agent();

		// Before the event: one pixel in the box, one outside it.
		expect((await paint(before.agent, TILE, [5, 5], [50, 50, 500, 500])).status)
			.toBe(200);
		let image = await tilePng(visitor);
		expect(alphaAt(image, 50, 50))
			.toBe(255);
		// Painted well before the start (the clock of the test is not the database's).
		await prisma.$executeRaw`UPDATE Pixel SET paintedAt = NOW(3) - INTERVAL 1 HOUR WHERE paintedBy = ${before.user.id}`;

		const event = await createBlind(new Date(Date.now() - 1000), new Date(Date.now() + 60 * 60 * 1000), before.user.id);
		// The first sweep clears the box.
		await advanceEvents(prisma);
		image = await tilePng(visitor);
		expect(alphaAt(image, 50, 50))
			.toBe(0);
		expect(alphaAt(image, 500, 500))
			.toBe(255);

		// Alice paints in the box.
		expect((await paint(alice.agent, TILE, [8, 8, 8], [10, 10, 11, 10, 12, 10])).status)
			.toBe(200);
		for (const a of [visitor, bob.agent, alice.agent]) {
			image = await tilePng(a);
			expect(alphaAt(image, 10, 10))
				.toBe(0);
		}

		// Pixel info: unpainted for others, Alice sees her own.
		for (const a of [visitor, bob.agent]) {
			const info = await a.get(`/s0/pixel/${TILE.x}/${TILE.y}?x=10&y=10`);
			expect(info.body.paintedBy)
				.toEqual({ id: 0 });
			const old = await a.get(`/s0/pixel/${TILE.x}/${TILE.y}?x=50&y=50`);
			expect(old.body.paintedBy)
				.toEqual({ id: 0 });
		}
		const own = await alice.agent.get(`/s0/pixel/${TILE.x}/${TILE.y}?x=10&y=10`);
		expect(own.body.paintedBy.id)
			.toBe(alice.user.id);

		// Her profile's "last pixel" is not shown to others while it is in the box.
		await prisma.user.update({ where: { id: alice.user.id }, data: { showLastPixel: true } });
		expect((await bob.agent.get(`/users/${alice.user.id}`)).body.lastPixel)
			.toBeUndefined();
		expect((await alice.agent.get(`/users/${alice.user.id}`)).body.lastPixel)
			.toBeDefined();

		// No other event may share the tile while the blind canvas runs.
		const admin = (await staffAgent(UserRole.Admin)).agent;
		const overlap = await admin.post("/admin/game-events")
			.send({
				title: "Overlap", tiles: [TILE], endsAt: new Date(Date.now() + 60 * 60 * 1000)
					.toISOString(), rewardDroplets: 0, lowerCooldown: false 
			});
		expect(overlap.status)
			.toBe(400);
		expect(overlap.body.error)
			.toBe("A blind canvas is running on one of these tiles");

		// The overlay: Alice's own pixels only.
		const mine = await alice.agent.get(`/event/${event.id}/blind/mine.png`);
		expect(mine.status)
			.toBe(200);
		const overlay = await decodePng(mine.body as Buffer);
		expect(alphaAt(overlay, 10, 10))
			.toBe(255);
		expect(alphaAt(overlay, 50, 50))
			.toBe(0);
		const bobs = await decodePng((await bob.agent.get(`/event/${event.id}/blind/mine.png`)).body as Buffer);
		expect(alphaAt(bobs, 10, 10))
			.toBe(0);
		expect((await visitor.get(`/event/${event.id}/blind/mine.png`)).status)
			.toBe(401);

		// Zoomed out (level 1: 2 × 2 tiles in one, tile 300 is the top-left quarter of 150).
		const overview = await decodePng((await visitor.get("/files/s0/overview/1/150/150.png")).body as Buffer);
		expect(alphaAt(overview, 5, 5))
			.toBe(0);
		expect(alphaAt(overview, 25, 25))
			.toBe(0);
		expect(alphaAt(overview, 250, 250))
			.toBe(255);

		// A tile drawn again from the table (a redraw, a ban wipe) stays hidden.
		await prisma.$executeRaw`UPDATE Tile SET imageData = NULL WHERE season = 0 AND x = ${TILE.x} AND y = ${TILE.y}`;
		image = await tilePng(visitor);
		expect(alphaAt(image, 10, 10))
			.toBe(0);
		expect(alphaAt(image, 500, 500))
			.toBe(255);
		await pixelService.updatePixelTile(TILE.x, TILE.y);
		image = await tilePng(visitor);
		expect(alphaAt(image, 10, 10))
			.toBe(0);

		// The panel counts painters and pixels, never shows them.
		await advanceEvents(prisma);
		const state = JSON.parse((await prisma.gameEvent.findUniqueOrThrow({ where: { id: event.id } })).state!);
		expect(state)
			.toMatchObject({ painters: 1, pixels: 3 });

		// The reveal: everything shows and the prize is paid.
		await prisma.gameEvent.update({ where: { id: event.id }, data: { endsAt: new Date() } });
		invalidateEventCache();
		await settleDueEvents(prisma);
		image = await tilePng(visitor);
		expect(alphaAt(image, 10, 10))
			.toBe(255);
		expect(alphaAt(image, 50, 50))
			.toBe(255);
		const info = await visitor.get(`/s0/pixel/${TILE.x}/${TILE.y}?x=10&y=10`);
		expect(info.body.paintedBy.id)
			.toBe(alice.user.id);
		const after = await decodePng((await visitor.get("/files/s0/overview/1/150/150.png")).body as Buffer);
		expect(alphaAt(after, 5, 5))
			.toBe(255);
		expect((await getUser(alice.user.id)).droplets)
			.toBeGreaterThanOrEqual(50);
		expect(await prisma.gameEventAward.count({ where: { eventId: event.id, userId: alice.user.id, kind: "blind" } }))
			.toBe(1);
		expect((await alice.agent.get(`/event/${event.id}/blind/mine.png`)).status)
			.toBe(404);
	});

	it("refuses a box that does not fit in one tile", async () => {
		const { validateEventConfig } = await import("../../src/services/game-event-types.js");
		expect(validateEventConfig("blind", { ...BOX, x: 950, width: 100 }))
			.toEqual({ error: "The box must fit inside one tile" });
		expect(validateEventConfig("blind", { ...BOX, width: 5 }))
			.toMatchObject({ error: expect.stringContaining("10 to 1000") });
		expect(validateEventConfig("blind", BOX))
			.toEqual({ config: BOX });
		resetBlindAreas();
	});
});
