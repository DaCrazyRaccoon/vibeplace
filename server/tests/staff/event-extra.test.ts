import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { agent } from "../helpers/app.js";
import { captureEventImage, FINAL_IMAGE_EDGE, MAX_TIMELAPSE_BYTES, resetEventHistoryCaches, timelapsePath } from "../../src/services/event-history.js";
import { invalidateEventCache, resetEventScans, settleDueEvents } from "../../src/services/game-event.js";
import * as eventHistory from "../../src/services/event-history.js";
import { clearSystemNotifications, createUser, isPng, paintPixels, pngSize, prisma, setupDb, staffAgent, UserRole, waitForLog } from "./helpers.js";

/*
 * Events extra: the public history of ended events with their final
 * picture, the leaderboard of a running event, the timelapse upload of the
 * bot and its public file, the personal recap notice, and the removal of an
 * ended event.
 */

const HOUR = 60 * 60 * 1000;
const KEY = "test-bot-key-0123456789-abcdefghijklmnop";
const PRIVATE_KEYS = /email|password|ip\b|lastIp|recovery|banned|role|discord/i;

interface EventInput {
	title?: string;
	tiles?: { x: number; y: number }[];
	startsAt?: Date;
	endsAt?: Date;
	endedAt?: Date | null;
	rewardDroplets?: number;
	type?: string;
	config?: unknown;
	state?: unknown;
	payouts?: unknown;
	message?: string | null;
}

async function createEvent(input: EventInput = {}) {
	return prisma.gameEvent.create({
		data: {
			title: input.title ?? "Test event",
			message: input.message ?? null,
			tiles: JSON.stringify(input.tiles ?? [{ x: 10, y: 10 }]),
			locationLat: 1,
			locationLng: 2,
			rewardDroplets: input.rewardDroplets ?? 0,
			startsAt: input.startsAt ?? new Date(Date.now() - HOUR),
			endsAt: input.endsAt ?? new Date(Date.now() + HOUR),
			endedAt: input.endedAt ?? null,
			createdBy: 1,
			type: input.type ?? "classic",
			config: input.config === undefined ? null : JSON.stringify(input.config),
			state: input.state === undefined ? null : JSON.stringify(input.state),
			payouts: input.payouts === undefined ? null : JSON.stringify(input.payouts)
		}
	});
}

/** A tiny file that starts like an MP4 (the "ftyp" box). */
function mp4(size = 64, fill = 7): Buffer {
	const bytes = Buffer.alloc(size, fill);
	bytes.writeUInt32BE(24, 0);
	bytes.write("ftypisom", 4, "latin1");
	return bytes;
}

async function botUpload(id: number | string, body: Buffer, options: { key?: string | null; type?: string } = {}) {
	let req = (await agent()).post(`/bot/events/${id}/timelapse`)
		.set("Content-Type", options.type ?? "video/mp4");
	if (options.key !== null) req = req.set("Authorization", `Bearer ${options.key ?? KEY}`);
	return req.send(body);
}

describe("events extra", () => {
	let mediaDir: string;

	beforeAll(async () => {
		await setupDb();
		mediaDir = mkdtempSync(path.join(tmpdir(), "event-media-"));
		process.env["EVENT_MEDIA_DIR"] = mediaDir;
	});

	beforeEach(() => {
		process.env["BOT_API_KEY"] = KEY;
	});

	afterEach(() => {
		invalidateEventCache();
		resetEventScans();
		resetEventHistoryCaches();
		vi.restoreAllMocks();
	});

	afterAll(() => {
		process.env["BOT_API_KEY"] = "";
		delete process.env["EVENT_MEDIA_DIR"];
		rmSync(mediaDir, { recursive: true, force: true });
	});

	describe("settlement: final picture and recap", () => {
		it("stores a PNG of the event area and sends each participant a recap with rank, pixels, share, droplets and the event page", async () => {
			await clearSystemNotifications();
			const a = await createUser({ name: "fx_a" });
			const b = await createUser({ name: "fx_b" });
			const startsAt = new Date(Date.now() - 2 * HOUR);
			const inside = new Date(Date.now() - HOUR);
			await paintPixels({ userId: a.id, tileX: 40, tileY: 40, paintedAt: inside, pixels: [{ x: 1, y: 1 }, { x: 2, y: 1 }, { x: 3, y: 1 }] });
			await paintPixels({ userId: b.id, tileX: 40, tileY: 40, paintedAt: inside, pixels: [{ x: 9, y: 9 }] });
			const event = await createEvent({ title: "Final", tiles: [{ x: 40, y: 40 }], startsAt, endsAt: new Date(Date.now() - 1000), rewardDroplets: 100 });

			await settleDueEvents(prisma);

			const image = await prisma.gameEventImage.findUnique({ where: { eventId: event.id } });
			expect(image).not.toBeNull();
			const png = Buffer.from(image!.image);
			expect(isPng(png)).toBe(true);
			// One tile is 1000 px a side: stored as it is, under the 1024 px bound.
			expect(pngSize(png)).toEqual({ width: 1000, height: 1000 });
			expect([image!.width, image!.height]).toEqual([1000, 1000]);
			expect(image!.hash).toMatch(/^[\da-f]{64}$/);
			// The painted pixel is in the picture; an unpainted one stays transparent.
			const { data } = await sharp(png)
				.ensureAlpha()
				.raw()
				.toBuffer({ resolveWithObject: true });
			expect(data[(1 * 1000 + 1) * 4 + 3]).toBe(255);
			expect(data[(500 * 1000 + 500) * 4 + 3]).toBe(0);

			const first = await prisma.notification.findFirst({ where: { userId: a.id, title: "Event ended: Final" } });
			expect(first!.message.split("\n\n")
				.slice(1)).toEqual([
				"**Rank** 1 of 2",
				"**Pixels** 3",
				"**Share** 75% of the event",
				"**Droplets** 75",
				`**Event page** /events/${event.id}`
			]);
			const second = await prisma.notification.findFirst({ where: { userId: b.id, title: "Event ended: Final" } });
			expect(second!.message).toContain("**Rank** 2 of 2");
			expect(second!.message).toContain("**Droplets** 25");
		});

		it("settles the event even when the picture cannot be made", async () => {
			const a = await createUser({ name: "fx_fail" });
			await paintPixels({ userId: a.id, tileX: 41, tileY: 40, paintedAt: new Date(Date.now() - HOUR), pixels: [{ x: 1, y: 1 }] });
			const event = await createEvent({ title: "No picture", tiles: [{ x: 41, y: 40 }], startsAt: new Date(Date.now() - 2 * HOUR), endsAt: new Date(Date.now() - 1000), rewardDroplets: 10 });
			vi.spyOn(eventHistory, "captureEventImage")
				.mockRejectedValue(new Error("no sharp today"));
			const errors = vi.spyOn(console, "error")
				.mockImplementation(() => undefined);

			await settleDueEvents(prisma);

			const row = await prisma.gameEvent.findUniqueOrThrow({ where: { id: event.id } });
			expect(row.endedAt).not.toBeNull();
			expect((await prisma.user.findUniqueOrThrow({ where: { id: a.id } })).droplets).toBe(10);
			expect(await prisma.gameEventImage.count({ where: { eventId: event.id } })).toBe(0);
			expect(errors.mock.calls.some(call => String(call[0])
				.includes("final picture"))).toBe(true);
		});

		it("an event ended without rewards gets its picture too", async () => {
			const { agent: admin } = await staffAgent(UserRole.Admin, { name: "fx_admin_end" });
			const a = await createUser({ name: "fx_nr" });
			await paintPixels({ userId: a.id, tileX: 42, tileY: 40, paintedAt: new Date(Date.now() - 1000), pixels: [{ x: 5, y: 5 }] });
			const event = await createEvent({ title: "Stopped", tiles: [{ x: 42, y: 40 }] });
			expect((await admin.post(`/admin/game-events/${event.id}/end`)
				.send({ rewards: false })).status).toBe(200);
			expect(await prisma.gameEventImage.count({ where: { eventId: event.id } })).toBe(1);
		});

		it("scales a wide area down so its longest side is 1024 px, and gives a treasure hunt no picture", async () => {
			const a = await createUser({ name: "fx_wide" });
			await paintPixels({ userId: a.id, tileX: 50, tileY: 50, pixels: [{ x: 0, y: 0 }] });
			const wide = await createEvent({ title: "Wide", tiles: [{ x: 50, y: 50 }, { x: 52, y: 50 }], endedAt: new Date() });
			expect(await captureEventImage(prisma, wide.id)).toBe(true);
			const image = await prisma.gameEventImage.findUniqueOrThrow({ where: { eventId: wide.id } });
			expect(Math.max(image.width, image.height)).toBe(FINAL_IMAGE_EDGE);
			expect(pngSize(Buffer.from(image.image))).toEqual({ width: image.width, height: image.height });

			const hunt = await createEvent({ title: "Hunt", tiles: [], type: "treasure", config: { spots: [] }, state: { spots: [] }, endedAt: new Date() });
			expect(await captureEventImage(prisma, hunt.id)).toBe(false);
			expect(await captureEventImage(prisma, 999_999)).toBe(false);
		});
	});

	describe("GET /event/history", () => {
		let ids: number[];
		let top: Awaited<ReturnType<typeof createUser>>;

		beforeAll(async () => {
			await prisma.gameEventImage.deleteMany();
			await prisma.gameEvent.deleteMany();
			top = await createUser({ name: "hist_top" });
			const second = await createUser({ name: "hist_second" });
			const third = await createUser({ name: "hist_third" });
			const fourth = await createUser({ name: "hist_fourth" });
			await prisma.user.update({ where: { id: second.id }, data: { nickname: "Second Now" } });
			const participants = [
				// Stored in payout order (droplets first): the page ranks by pixels.
				{ userId: fourth.id, name: "hist_fourth", pixels: 1, percent: 5, droplets: 900 },
				{ userId: top.id, name: "hist_top", pixels: 10, percent: 50, droplets: 50 },
				{ userId: second.id, name: "old name", pixels: 6, percent: 30, droplets: 30 },
				{ userId: third.id, name: "hist_third", pixels: 3, percent: 15, droplets: 15 }
			];
			const older = await createEvent({ title: "Older", endedAt: new Date(Date.now() - 3 * HOUR), endsAt: new Date(Date.now() - 3 * HOUR), payouts: { totalPixels: 20, participants }, message: "About it" });
			const clash = await createEvent({
				title: "Clash",
				type: "clash",
				endedAt: new Date(Date.now() - 2 * HOUR),
				endsAt: new Date(Date.now() - 2 * HOUR),
				config: { teams: [{ colorId: 7, name: "Red" }, { colorId: 19, name: "Blue" }], prize: 5, participation: 1, minPixels: 1 },
				state: { scores: [4, 9], sizes: [2, 3] },
				payouts: { totalPixels: 13, participants: [] }
			});
			const mosaic = await createEvent({
				title: "Mosaic",
				type: "mosaic",
				endedAt: new Date(Date.now() - HOUR),
				endsAt: new Date(Date.now() - HOUR),
				config: { milestones: [{ percent: 50, droplets: 5 }], minPixels: 1 },
				state: { correct: 7, total: 8, percent: 87.5, hit: [0] },
				payouts: { totalPixels: 0, participants: [], noRewards: true }
			});
			await createEvent({ title: "Running" });
			ids = [older.id, clash.id, mosaic.id];
			await prisma.gameEventImage.create({ data: { eventId: older.id, image: new Uint8Array(await sharp({ create: { width: 2, height: 2, channels: 4, background: "#ff0000" } }).png()
				.toBuffer()), width: 2, height: 2, hash: "a".repeat(64) } });
		});

		it("lists ended events, newest first, with winners by pixels, the type result and no private data", async () => {
			const res = await (await agent()).get("/event/history");
			expect(res.status).toBe(200);
			expect(res.headers["cache-control"]).toBe("public, max-age=30");
			expect(res.body.events.map((event: { title: string }) => event.title)).toEqual(["Mosaic", "Clash", "Older"]);
			expect(res.body.nextBefore).toBeNull();
			const [mosaic, clash, older] = res.body.events;
			expect(mosaic).toMatchObject({ type: "mosaic", noRewards: true, participants: 0, winners: [], hasImage: false, imageUrl: null, hasTimelapse: false, timelapseUrl: null, result: { kind: "mosaic", percent: 87.5, correct: 7, total: 8 } });
			expect(clash.result).toEqual({
				kind: "clash",
				teams: [
					{ name: "Red", colorId: 7, score: 4, members: 2, winner: false },
					{ name: "Blue", colorId: 19, score: 9, members: 3, winner: true }
				]
			});
			expect(older).toMatchObject({ id: ids[0], totalPixels: 20, participants: 4, hasImage: true, imageWidth: 2, imageHeight: 2, result: null });
			expect(older.imageUrl).toBe(`/event/history/${ids[0]}/image.png?v=aaaaaaaaaaaa`);
			// Ranked by pixels; the name is the one the player goes by today.
			expect(older.winners.map((w: { rank: number; name: string; pixels: number }) => [w.rank, w.name, w.pixels])).toEqual([[1, "hist_top", 10], [2, "Second Now", 6], [3, "hist_third", 3]]);
			expect(older.winners[0]).toEqual({ rank: 1, userId: top.id, name: "hist_top", pixels: 10, percent: 50, droplets: 50 });
			expect(JSON.stringify(res.body)).not.toMatch(PRIVATE_KEYS);
			expect(JSON.stringify(res.body)).not.toContain("createdBy");
		});

		it("pages with limit and before, and refuses bad values", async () => {
			const a = await agent();
			const first = await a.get("/event/history?limit=2");
			expect(first.body.events.map((event: { title: string }) => event.title)).toEqual(["Mosaic", "Clash"]);
			expect(typeof first.body.nextBefore).toBe("string");
			const second = await a.get(`/event/history?limit=2&before=${encodeURIComponent(first.body.nextBefore)}`);
			expect(second.body.events.map((event: { title: string }) => event.title)).toEqual(["Older"]);
			expect(second.body.nextBefore).toBeNull();
			for (const query of ["limit=0", "limit=31", "limit=x", "before=nope"]) {
				expect((await a.get(`/event/history?${query}`)).status, query).toBe(400);
			}
		});

		it("the detail holds the leaderboard, the place on the map and the caller's own row when signed in", async () => {
			const visitor = await (await agent()).get(`/event/history/${ids[0]}`);
			expect(visitor.status).toBe(200);
			expect(visitor.headers["cache-control"]).toBe("public, max-age=30");
			expect(visitor.body).toMatchObject({ id: ids[0], title: "Older", message: "About it", participants: 4, me: null });
			expect(visitor.body.location).toMatchObject({ lat: expect.any(Number), lng: expect.any(Number), zoom: expect.any(Number) });
			expect(visitor.body.leaderboard.map((row: { rank: number; name: string }) => [row.rank, row.name])).toEqual([[1, "hist_top"], [2, "Second Now"], [3, "hist_third"], [4, "hist_fourth"]]);
			expect(JSON.stringify(visitor.body)).not.toMatch(PRIVATE_KEYS);

			const { agent: signed, user } = await staffAgent(UserRole.User, { name: "hist_me" });
			const row = await prisma.gameEvent.findUniqueOrThrow({ where: { id: ids[0]! } });
			const payouts = JSON.parse(row.payouts!);
			payouts.participants.push({ userId: user.id, name: "hist_me", pixels: 2, percent: 9, droplets: 1 });
			await prisma.gameEvent.update({ where: { id: ids[0]! }, data: { payouts: JSON.stringify(payouts) } });
			const mine = await signed.get(`/event/history/${ids[0]}`);
			expect(mine.headers["cache-control"]).toBe("private, no-cache");
			expect(mine.body.me).toEqual({ rank: 4, userId: user.id, name: "hist_me", pixels: 2, percent: 9, droplets: 1 });
		});

		it("answers 404 for a running, unknown or malformed event id", async () => {
			const a = await agent();
			const running = await prisma.gameEvent.findFirstOrThrow({ where: { title: "Running" } });
			for (const id of [running.id, 999_999, "abc", "0", "-1"]) {
				expect((await a.get(`/event/history/${id}`)).status, String(id)).toBe(404);
			}
		});

		it("serves the picture with an ETag and answers 304 for a copy the browser holds", async () => {
			const a = await agent();
			const res = await a.get(`/event/history/${ids[0]}/image.png?v=aaaaaaaaaaaa`);
			expect(res.status).toBe(200);
			expect(res.headers["content-type"]).toBe("image/png");
			expect(res.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
			expect(res.headers["etag"]).toBe(`"${"a".repeat(64)}"`);
			expect(isPng(res.body as Buffer)).toBe(true);
			expect((await a.get(`/event/history/${ids[0]}/image.png`)).headers["cache-control"]).toBe("public, max-age=300");
			const again = await a.get(`/event/history/${ids[0]}/image.png`)
				.set("If-None-Match", res.headers["etag"] as string);
			expect(again.status).toBe(304);
			expect((await a.get(`/event/history/${ids[1]}/image.png`)).status).toBe(404);
		});
	});

	describe("GET /event/:id/leaderboard", () => {
		it("ranks the players of a running event, caches 30 s and pins the caller's own rank", async () => {
			const { agent: signed, user: me } = await staffAgent(UserRole.User, { name: "lb_me" });
			const best = await createUser({ name: "lb_best" });
			const other = await createUser({ name: "lb_other" });
			const startsAt = new Date(Date.now() - HOUR);
			const event = await createEvent({ title: "Board", tiles: [{ x: 60, y: 60 }], startsAt });
			await paintPixels({ userId: best.id, tileX: 60, tileY: 60, pixels: [{ x: 1, y: 1 }, { x: 2, y: 1 }, { x: 3, y: 1 }] });
			await paintPixels({ userId: other.id, tileX: 60, tileY: 60, pixels: [{ x: 1, y: 2 }, { x: 2, y: 2 }] });
			await paintPixels({ userId: me.id, tileX: 60, tileY: 60, pixels: [{ x: 1, y: 3 }] });
			// Before the event, erased, and outside the area: none of these count.
			await paintPixels({ userId: me.id, tileX: 60, tileY: 60, paintedAt: new Date(startsAt.getTime() - 1000), pixels: [{ x: 1, y: 4 }] });
			await paintPixels({ userId: me.id, tileX: 60, tileY: 60, pixels: [{ x: 1, y: 5, colorId: 0 }] });
			await paintPixels({ userId: me.id, tileX: 61, tileY: 60, pixels: [{ x: 1, y: 1 }] });
			invalidateEventCache();

			const visitor = await (await agent()).get(`/event/${event.id}/leaderboard`);
			expect(visitor.status).toBe(200);
			expect(visitor.headers["cache-control"]).toBe("public, max-age=30");
			expect(visitor.body).toMatchObject({ id: event.id, type: "classic", counts: "pixels", totalPixels: 6, participants: 3, me: null });
			expect(visitor.body.players).toEqual([
				{ rank: 1, userId: best.id, name: "lb_best", pixels: 3 },
				{ rank: 2, userId: other.id, name: "lb_other", pixels: 2 },
				{ rank: 3, userId: me.id, name: "lb_me", pixels: 1 }
			]);
			expect(JSON.stringify(visitor.body)).not.toMatch(PRIVATE_KEYS);

			// A paint inside the 30 s is not counted yet; it is after the cache is dropped.
			await paintPixels({ userId: me.id, tileX: 60, tileY: 60, pixels: [{ x: 9, y: 9 }, { x: 9, y: 8 }, { x: 9, y: 7 }] });
			const cached = await signed.get(`/event/${event.id}/leaderboard`);
			expect(cached.headers["cache-control"]).toBe("private, no-cache");
			expect(cached.body.me).toEqual({ rank: 3, userId: me.id, name: "lb_me", pixels: 1 });
			resetEventHistoryCaches();
			const fresh = await signed.get(`/event/${event.id}/leaderboard`);
			expect(fresh.body.me).toEqual({ rank: 1, userId: me.id, name: "lb_me", pixels: 4 });
			expect(fresh.body.players[0].userId).toBe(me.id);
		});

		it("shows at most 50 players and still gives the caller a rank below them", async () => {
			const { agent: signed, user: me } = await staffAgent(UserRole.User, { name: "lb_low" });
			const event = await createEvent({ title: "Crowd", tiles: [{ x: 62, y: 60 }] });
			const users = await Promise.all(Array.from({ length: 52 }, (_, index) => createUser({ name: `lb_crowd_${index}` })));
			for (const [index, user] of users.entries()) {
				await paintPixels({ userId: user.id, tileX: 62, tileY: 60, pixels: [{ x: index, y: 0 }, { x: index, y: 1 }] });
			}
			await paintPixels({ userId: me.id, tileX: 62, tileY: 60, pixels: [{ x: 500, y: 500 }] });
			invalidateEventCache();
			const res = await signed.get(`/event/${event.id}/leaderboard`);
			expect(res.body.players).toHaveLength(50);
			expect(res.body.participants).toBe(53);
			// Everyone above has 2 pixels and shares rank 1.
			expect(res.body.players.every((player: { rank: number }) => player.rank === 1)).toBe(true);
			expect(res.body.me).toEqual({ rank: 53, userId: me.id, name: "lb_low", pixels: 1 });
		});

		it("answers 404 for an ended, unknown or malformed event", async () => {
			const ended = await createEvent({ title: "Gone", endedAt: new Date(), endsAt: new Date(Date.now() - 1000) });
			invalidateEventCache();
			const a = await agent();
			for (const id of [ended.id, 999_999, "x"]) {
				expect((await a.get(`/event/${id}/leaderboard`)).status, String(id)).toBe(404);
			}
		});
	});

	describe("timelapse", () => {
		it("POST /bot/events/:id/timelapse needs the bot key and steps aside without one configured", async () => {
			const event = await createEvent({ title: "Clip auth", endedAt: new Date(), endsAt: new Date(Date.now() - 1000) });
			expect((await botUpload(event.id, mp4(), { key: null })).status).toBe(401);
			expect((await botUpload(event.id, mp4(), { key: "wrong-key-0123456789-abcdefghijklmnopq" })).status).toBe(401);
			process.env["BOT_API_KEY"] = "";
			expect((await botUpload(event.id, mp4())).status).toBe(404);
			expect(existsSync(timelapsePath(event.id))).toBe(false);
		});

		it("stores the video of an ended event, replaces it on a second upload, and refuses everything else", async () => {
			const ended = await createEvent({ title: "Clip: the end!", endedAt: new Date(), endsAt: new Date(Date.now() - 1000) });
			const running = await createEvent({ title: "Still on" });

			expect((await botUpload(999_999, mp4())).status).toBe(404);
			expect((await botUpload("abc", mp4())).status).toBe(404);
			expect((await botUpload(running.id, mp4())).status).toBe(409);
			expect((await botUpload(ended.id, mp4(), { type: "application/octet-stream" })).status).toBe(415);
			expect((await botUpload(ended.id, Buffer.alloc(64, 1))).status).toBe(400);
			expect((await botUpload(ended.id, mp4(MAX_TIMELAPSE_BYTES + 1))).status).toBe(413);
			expect(existsSync(timelapsePath(ended.id))).toBe(false);

			const first = await botUpload(ended.id, mp4(64, 7));
			expect([first.status, first.body]).toEqual([200, { ok: true }]);
			expect(readFileSync(timelapsePath(ended.id))
				.equals(mp4(64, 7))).toBe(true);
			expect((await botUpload(ended.id, mp4(100, 9))).status).toBe(200);
			expect(readFileSync(timelapsePath(ended.id))
				.equals(mp4(100, 9))).toBe(true);

			// The history and the bot's list say the video is there.
			const detail = await (await agent()).get(`/event/history/${ended.id}`);
			expect(detail.body.hasTimelapse).toBe(true);
			expect(detail.body.timelapseUrl).toMatch(new RegExp(`^/files/events/${ended.id}/timelapse\\.mp4\\?v=[\\da-z]+$`));
			const listed = await (await agent()).get("/bot/events")
				.set("Authorization", `Bearer ${KEY}`);
			const flags = new Map((listed.body.events as { id: number; timelapse: boolean }[]).map(event => [event.id, event.timelapse]));
			expect(flags.get(ended.id)).toBe(true);
			expect(flags.get(running.id)).toBe(false);
		});

		it("GET /files/events/:id/timelapse.mp4 serves the whole file, ranges, a download name and 304", async () => {
			const event = await createEvent({ title: "Été à Paris: finale", endedAt: new Date(), endsAt: new Date(Date.now() - 1000) });
			const video = mp4(200, 3);
			for (let i = 12; i < video.length; i++) video[i] = i;
			expect((await botUpload(event.id, video)).status).toBe(200);
			const a = await agent();
			const url = `/files/events/${event.id}/timelapse.mp4`;

			const whole = await a.get(url)
				.buffer(true)
				.parse((res, done) => {
					const chunks: Buffer[] = [];
					res.on("data", (chunk: Buffer) => chunks.push(chunk));
					res.on("end", () => done(null, Buffer.concat(chunks)));
				});
			expect(whole.status).toBe(200);
			expect(whole.headers["content-type"]).toBe("video/mp4");
			expect(whole.headers["accept-ranges"]).toBe("bytes");
			expect(whole.headers["content-length"]).toBe("200");
			expect(whole.headers["cache-control"]).toBe("public, max-age=300");
			expect(whole.headers["content-disposition"]).toBeUndefined();
			expect((whole.body as Buffer).equals(video)).toBe(true);

			const bytes = (res: { on: (event: string, cb: (chunk?: Buffer) => void) => void }, done: (error: null, body: Buffer) => void) => {
				const chunks: Buffer[] = [];
				res.on("data", chunk => chunks.push(chunk!));
				res.on("end", () => done(null, Buffer.concat(chunks)));
			};
			const part = await a.get(`${url}?v=abc`)
				.set("Range", "bytes=10-19")
				.buffer(true)
				.parse(bytes);
			expect(part.status).toBe(206);
			expect(part.headers["content-range"]).toBe("bytes 10-19/200");
			expect(part.headers["content-length"]).toBe("10");
			expect(part.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
			expect((part.body as Buffer).equals(video.subarray(10, 20))).toBe(true);
			const tail = await a.get(url)
				.set("Range", "bytes=-5")
				.buffer(true)
				.parse(bytes);
			expect([tail.status, tail.headers["content-range"]]).toEqual([206, "bytes 195-199/200"]);
			const open = await a.get(url)
				.set("Range", "bytes=190-")
				.buffer(true)
				.parse(bytes);
			expect([open.status, open.headers["content-range"], (open.body as Buffer).length]).toEqual([206, "bytes 190-199/200", 10]);
			for (const range of ["bytes=200-", "bytes=9-3", "bytes=-", "lines=1-2"]) {
				const bad = await a.get(url)
					.set("Range", range);
				expect([bad.status, bad.headers["content-range"]], range).toEqual([416, "bytes */200"]);
			}

			const download = await a.get(`${url}?download=1`)
				.buffer(true)
				.parse(bytes);
			expect(download.headers["content-disposition"]).toBe("attachment; filename=\"Ete-a-Paris-finale-timelapse.mp4\"");
			const cached = await a.get(url)
				.set("If-None-Match", whole.headers["etag"] as string);
			expect(cached.status).toBe(304);

			expect((await a.get("/files/events/999999/timelapse.mp4")).status).toBe(404);
			expect((await a.get("/files/events/..%2F1/timelapse.mp4")).status).toBe(404);
		});
	});

	describe("POST /admin/game-events/:id/delete", () => {
		it("is for admins, refuses a running event, and removes the event with its picture, video and records", async () => {
			const { agent: admin, user: adminUser } = await staffAgent(UserRole.Admin, { name: "del_admin" });
			const { agent: mod } = await staffAgent(UserRole.Moderator, { name: "del_mod" });
			const player = await createUser({ name: "del_player" });
			const event = await createEvent({ title: "To delete", endedAt: new Date(), endsAt: new Date(Date.now() - 1000), payouts: { totalPixels: 0, participants: [] } });
			const running = await createEvent({ title: "Keep running" });
			await prisma.gameEventImage.create({ data: { eventId: event.id, image: new Uint8Array([1]), width: 1, height: 1, hash: "b".repeat(64) } });
			await prisma.gameEventMember.create({ data: { eventId: event.id, userId: player.id, team: 0 } });
			await prisma.gameEventAward.create({ data: { eventId: event.id, userId: player.id, kind: "final", refKey: "pool", droplets: 5 } });
			await prisma.user.update({ where: { id: player.id }, data: { droplets: 5 } });
			expect((await botUpload(event.id, mp4())).status).toBe(200);

			expect((await (await agent()).post(`/admin/game-events/${event.id}/delete`)).status).toBe(401);
			expect((await mod.post(`/admin/game-events/${event.id}/delete`)).status).toBe(403);
			expect((await admin.post(`/admin/game-events/${running.id}/delete`)).status).toBe(400);
			expect((await admin.post("/admin/game-events/999999/delete")).status).toBe(404);

			const res = await admin.post(`/admin/game-events/${event.id}/delete`);
			expect([res.status, res.body]).toEqual([200, { success: true }]);
			expect(await prisma.gameEvent.count({ where: { id: event.id } })).toBe(0);
			expect(await prisma.gameEventImage.count({ where: { eventId: event.id } })).toBe(0);
			expect(await prisma.gameEventMember.count({ where: { eventId: event.id } })).toBe(0);
			expect(await prisma.gameEventAward.count({ where: { eventId: event.id } })).toBe(0);
			expect(existsSync(timelapsePath(event.id))).toBe(false);
			// What the event paid stays with the player.
			expect((await prisma.user.findUniqueOrThrow({ where: { id: player.id } })).droplets).toBe(5);
			expect(await prisma.gameEvent.count({ where: { id: running.id } })).toBe(1);
			expect((await (await agent()).get(`/event/history/${event.id}`)).status).toBe(404);
			const log = await waitForLog("event-delete", { actorId: adminUser.id });
			expect(JSON.parse(log.details)).toEqual({ eventId: event.id, title: "To delete" });
			expect((await admin.post(`/admin/game-events/${event.id}/delete`)).status).toBe(404);
		});
	});
});
