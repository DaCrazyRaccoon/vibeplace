import jwt from "jsonwebtoken";
import { beforeAll, describe, expect, it } from "vitest";
import { agent } from "../helpers/app.js";
import { ensureRegion, ensureSystemUsers, prisma, resetDb } from "../helpers/db.js";
import { alphaAt, createPainter, decodePng, getUser, ipv4ToNumber, nextTile, paint, paletteRgba, readTile, rgbaAt, utcMidnight, withinSeconds, type Painter } from "./helpers.js";

const BAD_REQUEST = { error: "Bad Request", status: 400 };

describe("POST /:season/pixel/:tileX/:tileY", () => {
	beforeAll(async () => {
		await resetDb();
		await ensureSystemUsers();
		await ensureRegion();
	});

	describe("session and request validation", () => {
		it("answers 401 without a session cookie", async () => {
			const res = await (await agent()).post("/s0/pixel/1024/1024")
				.send({ colors: [5], coords: [1, 1] });
			expect(res.status).toBe(401);
			expect(res.body).toEqual({ error: "Unauthorized", status: 401 });
		});

		it("rejects a season other than s0", async () => {
			const { agent: a } = await createPainter();
			const res = await a.post("/s1/pixel/1024/1024")
				.send({ colors: [5], coords: [1, 1] });
			expect(res.status).toBe(400);
			expect(res.body).toEqual(BAD_REQUEST);
		});

		it("rejects non-numeric tile coordinates", async () => {
			const { agent: a } = await createPainter();
			const res = await paint(a, { x: "abc", y: 5 }, [5], [1, 1]);
			expect(res.status).toBe(400);
			expect(res.body).toEqual(BAD_REQUEST);
			const res2 = await paint(a, { x: 5, y: "NaN" }, [5], [1, 1]);
			expect(res2.status).toBe(400);
		});

		it("rejects colors that are not an array", async () => {
			const { agent: a } = await createPainter();
			const res = await paint(a, nextTile(), 5, [1, 1]);
			expect(res.status).toBe(400);
			expect(res.body).toEqual(BAD_REQUEST);
		});

		it("rejects a missing coords array", async () => {
			const { agent: a } = await createPainter();
			const res = await a.post("/s0/pixel/1024/1024")
				.send({ colors: [5] });
			expect(res.status).toBe(400);
			expect(res.body).toEqual(BAD_REQUEST);
		});

		it("rejects coords whose length is not twice the colors length", async () => {
			const { agent: a } = await createPainter();
			const res = await paint(a, nextTile(), [5, 6], [1, 1, 2]);
			expect(res.status).toBe(400);
			expect(res.body).toEqual(BAD_REQUEST);
		});

		it("accepts empty arrays and paints nothing", async () => {
			const tile = nextTile();
			const { agent: a, user } = await createPainter();
			const res = await paint(a, tile, [], []);
			expect(res.status).toBe(200);
			expect(res.body).toEqual({ painted: 0 });
			expect(await readTile(tile.x, tile.y)).toBeNull();
			expect((await getUser(user.id)).pixelsPainted).toBe(0);
		});

		it("answers 400 when the body is missing (B-19)", async () => {
			const { agent: a, user } = await createPainter();
			const res = await a.post("/s0/pixel/1024/1024");
			expect(res.status).toBe(400);
			expect(res.body).toMatchObject({ status: 400 });
			expect(typeof res.body.error).toBe("string");
			expect((await getUser(user.id)).pixelsPainted).toBe(0);
		});

		it("answers a JSON 400 when the JSON is malformed (Batch 3, BUG-15)", async () => {
			const { agent: a } = await createPainter();
			const res = await a.post("/s0/pixel/1024/1024")
				.set("content-type", "application/json")
				.send("{bad");
			expect(res.status).toBe(400);
			expect(res.body).toEqual({ error: "Invalid JSON format" });
		});


		it("accepts a JSON body sent as text/plain", async () => {
			const tile = nextTile();
			const { agent: a } = await createPainter();
			const res = await a.post(`/s0/pixel/${tile.x}/${tile.y}`)
				.set("content-type", "text/plain")
				.send(JSON.stringify({ colors: [5], coords: [1, 1] }));
			expect(res.status).toBe(200);
			expect(res.body).toEqual({ painted: 1 });
		});
	});

	describe("suspension gates", () => {
		it("refuses a banned player with 451 and the ban shape", async () => {
			const { agent: a, user } = await createPainter({ banned: true });
			const res = await paint(a, nextTile(), [5], [1, 1]);
			expect(res.status).toBe(451);
			expect(res.body).toEqual({ err: "other", suspension: "ban" });
			expect(await prisma.pixel.count({ where: { paintedBy: user.id } })).toBe(0);
		});

		it("reports the stored suspension reason in err", async () => {
			const { agent: a } = await createPainter({ banned: true, suspensionReason: "griefing" });
			const res = await paint(a, nextTile(), [5], [1, 1]);
			expect(res.status).toBe(451);
			expect(res.body).toEqual({ err: "griefing", suspension: "ban" });
		});

		it("refuses a timed-out player with the timeout shape", async () => {
			const { agent: a, user } = await createPainter({ timeoutUntil: new Date(Date.now() + 86_400_000) });
			const res = await paint(a, nextTile(), [5], [1, 1]);
			expect(res.status).toBe(451);
			expect(res.body).toEqual({ err: "other", suspension: "timeout" });
			expect(await prisma.pixel.count({ where: { paintedBy: user.id } })).toBe(0);
		});

		it("lets a player paint once the timeout has passed", async () => {
			const { agent: a } = await createPainter({ timeoutUntil: new Date(Date.now() - 1000) });
			const res = await paint(a, nextTile(), [5], [1, 1]);
			expect(res.status).toBe(200);
			expect(res.body).toEqual({ painted: 1 });
		});

		it("validates the request before the suspension check", async () => {
			const { agent: a } = await createPainter({ banned: true });
			const res = await paint(a, nextTile(), 5, [1, 1]);
			expect(res.status).toBe(400);
			expect(res.body).toEqual(BAD_REQUEST);
		});

		it("refuses a paint from a VPN range with a VPN reminder, not a suspension, and without banning the account", async () => {
			await prisma.bannedIP.create({
				data: {
					cidr: "10.1.2.0/24",
					ipv4Min: ipv4ToNumber("10.1.2.0"),
					ipv4Max: ipv4ToNumber("10.1.2.255"),
					suspensionReason: "ip-list"
				}
			});
			const tile = nextTile();
			const { agent: a, user } = await createPainter();
			const blocked = await paint(a, tile, [5], [1, 1], { "cf-connecting-ip": "10.1.2.3" });
			expect(blocked.status).toBe(403);
			expect(blocked.body).toEqual({ error: "VPNs and proxies are not allowed here. Turn yours off to continue.", code: "vpn_blocked", status: 403 });
			expect((await getUser(user.id)).banned).toBe(false);
			expect(await prisma.pixel.count({ where: { paintedBy: user.id } })).toBe(0);

			const allowed = await paint(a, tile, [5], [1, 1], { "cf-connecting-ip": "10.1.3.3" });
			expect(allowed.status).toBe(200);
			expect(allowed.body).toEqual({ painted: 1 });
		});

		it("still answers 451 for the address of a banned player (not a VPN)", async () => {
			await prisma.bannedIP.create({
				data: {
					cidr: "10.9.2.0/24",
					ipv4Min: ipv4ToNumber("10.9.2.0"),
					ipv4Max: ipv4ToNumber("10.9.2.255"),
					suspensionReason: "griefing"
				}
			});
			const { agent: a } = await createPainter();
			const blocked = await paint(a, nextTile(), [5], [1, 1], { "cf-connecting-ip": "10.9.2.3" });
			expect(blocked.status).toBe(451);
			expect(blocked.body).toEqual({ err: "other", suspension: "ban" });
		});

		it("answers 401 refresh when the session's user row no longer exists", async () => {
			const { agent: a, user } = await createPainter({ login: false });
			const session = await prisma.session.create({
				data: { userId: user.id, expiresAt: new Date(Date.now() + 86_400_000) }
			});
			const token = jwt.sign({ userId: user.id, sessionId: session.id, role: "user" }, process.env["JWT_SECRET"]!);
			await prisma.user.delete({ where: { id: user.id } });
			const res = await paint(a, nextTile(), [5], [1, 1], { cookie: `j=${token}` });
			expect(res.status).toBe(401);
			expect(res.body).toEqual({ error: "refresh", status: 401 });
		});
	});

	describe("a successful paint", () => {
		const tile = nextTile();
		let painter: Painter;
		let response: { status: number; body: unknown };
		let startedAt: number;

		beforeAll(async () => {
			painter = await createPainter({ currentCharges: 30, maxCharges: 30, droplets: 0 });
			startedAt = Date.now();
			response = await paint(painter.agent, tile, [5, 7, 12], [10, 20, 11, 20, 10, 21], { "cf-connecting-ip": "203.0.113.7" });
		});

		it("answers the painted count", () => {
			expect(response.status).toBe(200);
			expect(response.body).toEqual({ painted: 3 });
		});

		it("persists one Pixel row per coordinate with the region of the pixel", async () => {
			const rows = await prisma.pixel.findMany({
				where: { tileX: tile.x, tileY: tile.y },
				orderBy: [{ y: "asc" }, { x: "asc" }]
			});
			expect(rows.map(r => ({ season: r.season, x: r.x, y: r.y, colorId: r.colorId, paintedBy: r.paintedBy, city: r.regionCityId, country: r.regionCountryId }))).toEqual([
				{ season: 0, x: 10, y: 20, colorId: 5, paintedBy: painter.user.id, city: 1, country: 1 },
				{ season: 0, x: 11, y: 20, colorId: 7, paintedBy: painter.user.id, city: 1, country: 1 },
				{ season: 0, x: 10, y: 21, colorId: 12, paintedBy: painter.user.id, city: 1, country: 1 }
			]);
			for (const row of rows) {
				expect(withinSeconds(row.paintedAt, 30, startedAt)).toBe(true);
			}
		});

		it("deducts one charge per pixel and stamps the recharge clock", async () => {
			const user = await getUser(painter.user.id);
			expect(user.currentCharges).toBe(27);
			expect(user.maxCharges).toBe(30);
			expect(withinSeconds(user.chargesLastUpdatedAt, 30, startedAt)).toBe(true);
		});

		it("credits pixelsPainted, droplets and the level formula", async () => {
			const user = await getUser(painter.user.id);
			expect(user.pixelsPainted).toBe(3);
			expect(user.droplets).toBe(3);
			expect(user.level).toBeCloseTo((3 / 30) ** 0.65 + 1, 10);
		});

		it("records the proxied client IP as lastIP", async () => {
			expect((await getUser(painter.user.id)).lastIP).toBe("203.0.113.7");
		});

		it("stores the tile PNG with the palette colours at the painted coordinates", async () => {
			const stored = await prisma.tile.findUnique({
				where: { season_x_y: { season: 0, x: tile.x, y: tile.y } },
				select: { imageData: true }
			});
			expect(stored?.imageData).toBeTruthy();
			const image = await decodePng(Buffer.from(stored!.imageData!));
			expect(image.width).toBe(1000);
			expect(image.height).toBe(1000);
			expect(rgbaAt(image, 10, 20)).toEqual(paletteRgba(5));
			expect(rgbaAt(image, 11, 20)).toEqual(paletteRgba(7));
			expect(rgbaAt(image, 10, 21)).toEqual(paletteRgba(12));
			expect(alphaAt(image, 12, 20)).toBe(0);
			expect(alphaAt(image, 0, 0)).toBe(0);
		});

		it("serves the same bytes through the tile route", async () => {
			const stored = await readTile(tile.x, tile.y);
			const res = await painter.agent.get(`/files/s0/tiles/${tile.x}/${tile.y}.png`);
			expect(res.status).toBe(200);
			expect(Buffer.compare(res.body as Buffer, stored!.imageData!)).toBe(0);
		});

		it("creates today's UserRegionStats row keyed at UTC midnight with sentinel 0 for no alliance; the daily table stays empty (Batch 3 D30, Batch 6 D14/D15)", async () => {
			const stats = await prisma.userRegionStats.findMany({ where: { userId: painter.user.id } });
			expect(stats).toHaveLength(1);
			expect(stats[0]).toMatchObject({ regionCityId: 1, regionCountryId: 1, allianceId: 0, pixelsPainted: 3 });
			expect(stats[0]!.timePeriod.getTime()).toBe(utcMidnight().getTime());
			expect(withinSeconds(stats[0]!.lastPaintedAt, 30, startedAt)).toBe(true);

			expect(await prisma.userRegionStatsDaily.count({ where: { userId: painter.user.id } })).toBe(0);
		});

		it("is visible through the pixel-info route", async () => {
			const res = await painter.agent.get(`/s0/pixel/${tile.x}/${tile.y}?x=11&y=20`);
			expect(res.status).toBe(200);
			expect(res.body.paintedBy.id).toBe(painter.user.id);
			expect(res.body.region.name).toBe("Testville");
		});

		it("keeps earlier pixels when the tile is painted again and increments the same stats rows", async () => {
			const res = await paint(painter.agent, tile, [1], [500, 500]);
			expect(res.body).toEqual({ painted: 1 });
			expect(await prisma.pixel.count({ where: { tileX: tile.x, tileY: tile.y } })).toBe(4);

			const stored = await readTile(tile.x, tile.y);
			const image = await decodePng(stored!.imageData!);
			expect(rgbaAt(image, 10, 20)).toEqual(paletteRgba(5));
			expect(rgbaAt(image, 500, 500)).toEqual(paletteRgba(1));

			const stats = await prisma.userRegionStats.findMany({ where: { userId: painter.user.id } });
			expect(stats).toHaveLength(1);
			expect(stats[0]!.pixelsPainted).toBe(4);

			const user = await getUser(painter.user.id);
			expect(user.pixelsPainted).toBe(4);
			expect(user.droplets).toBe(4);
			expect(user.currentCharges).toBeCloseTo(26, 4);
		});
	});

	describe("rate limiting", () => {
		it("answers 429 once an IP exceeds 60 attempts in 10 s while ENABLE_RATE_LIMIT is on, and lets it through again once the flag is off", async () => {
			const { agent: a } = await createPainter();
			const headers = { "cf-connecting-ip": "203.0.113.250" };
			const previous = process.env["ENABLE_RATE_LIMIT"];
			process.env["ENABLE_RATE_LIMIT"] = "true";
			try {
				// Invalid bodies count as attempts and answer fast: the limiter runs before validation.
				const first = await Promise.all(Array.from({ length: 60 }, () => paint(a, { x: 1024, y: 1024 }, 5, [1, 1], headers)));
				expect(first.map(r => r.status)).toEqual(Array.from({ length: 60 }, () => 400));
				const blocked = await paint(a, { x: 1024, y: 1024 }, 5, [1, 1], headers);
				expect(blocked.status).toBe(429);
				expect(blocked.body).toEqual({ error: "Too many requests. Please slow down." });
				const other = await paint(a, { x: 1024, y: 1024 }, 5, [1, 1], { "cf-connecting-ip": "203.0.113.251" });
				expect(other.status).toBe(400);
			} finally {
				if (previous === undefined) delete process.env["ENABLE_RATE_LIMIT"];
				else process.env["ENABLE_RATE_LIMIT"] = previous;
			}
			// The flag is read per request: the blocked IP goes straight through once it is off.
			const released = await paint(a, { x: 1024, y: 1024 }, 5, [1, 1], headers);
			expect(released.status).toBe(400);
		});
	});

	describe("client IP bookkeeping", () => {
		it("falls back to the socket address as lastIP when no proxy header is present", async () => {
			const { agent: a, user } = await createPainter();
			await paint(a, nextTile(), [5], [1, 1]);
			expect((await getUser(user.id)).lastIP).toMatch(/127\.0\.0\.1$/);
		});

		it("takes the first address of a comma-separated x-forwarded-for", async () => {
			const { agent: a, user } = await createPainter();
			await paint(a, nextTile(), [5], [1, 1], { "x-forwarded-for": "198.51.100.9, 10.0.0.1" });
			expect((await getUser(user.id)).lastIP).toBe("198.51.100.9");
		});
	});
});
