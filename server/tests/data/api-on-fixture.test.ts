/**
 * TB5 (b): the API driven on the restored synthetic sample — login with the
 * fixture accounts, /me against the fixture user rows, tile PNGs byte-for-
 * byte, pixel info for the sampled pixels and the leaderboards.
 *
 * The fixture's emails are ciphertext under a known test key; this file sets
 * that key before the app loads (tests/setup.ts clears it), so /me can be
 * checked for the exact decrypted address.
 */
import { crc32 } from "node:zlib";
import jwt from "jsonwebtoken";
import sharp from "sharp";
import type TestAgent from "supertest/lib/agent.js";
import { beforeAll, describe, expect, it, vi } from "vitest";

// Same literal as FIXTURE_EMAIL_KEY in tests/data/fixtures/constants.ts (a test asserts that).
vi.hoisted(() => {
	process.env["EMAIL_ENCRYPTION_KEY"] = "synthetic-fixture-email-key-not-a-secret";
});

import { JWT_SECRET } from "../../src/config/auth.js";
import { emailCryptoConfigured } from "../../src/services/account-security.js";
import { PixelService } from "../../src/services/pixel.js";
import { COLOR_PALETTE } from "../../src/utils/colors.js";
import { agent } from "../helpers/app.js";
import { ensureRegion, ensureSystemUsers, prisma, resetDb } from "../helpers/db.js";
import { login } from "../helpers/session.js";
import { readFixtureSidecar, restorePreviewSample } from "./helpers.js";
import type { SidecarSamplePixel } from "./sidecar.js";

const sidecar = readFixtureSidecar();
const FIXTURE_PASSWORD = sidecar.facts.password;

function fixtureUser(name: string) {
	const user = sidecar.users.find(u => u.name === name);
	if (!user) throw new Error(`fixture has no user ${name}`);
	const details = sidecar.userDetails.find(d => d.id === user.id)!;
	return { ...user, ...details };
}

const player1 = fixtureUser("player1");
const staffadmin = fixtureUser("staffadmin");
const player1Alliance = sidecar.alliances.find(a => a.id === player1.allianceId)!;
const firstTile = sidecar.sample.tiles[0]!;
const { absentTile, emptyPixel, soloCity } = sidecar.facts;

/** GETs a binary body (supertest does not buffer image/* by default). */
function getBinary(a: TestAgent, url: string, headers: Record<string, string> = {}) {
	let req = a.get(url)
		.buffer(true)
		.parse((res, cb) => {
			const chunks: Buffer[] = [];
			res.on("data", (chunk: Buffer) => chunks.push(chunk));
			res.on("end", () => cb(null, Buffer.concat(chunks)));
		});
	for (const [key, value] of Object.entries(headers)) req = req.set(key, value);
	return req;
}

/** A session cookie minted the way /login does, without a login (so no lastIP write). */
async function sessionCookieFor(userId: number, role: string): Promise<string> {
	const session = await prisma.session.create({
		data: { userId, expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000) }
	});
	const token = jwt.sign({
		userId,
		sessionId: session.id,
		role,
		iss: "openplace",
		exp: Math.floor(session.expiresAt.getTime() / 1000),
		iat: Math.floor(Date.now() / 1000)
	}, JWT_SECRET!);
	return `j=${token}`;
}

function tileOf(x: number, y: number) {
	const tile = sidecar.tiles.find(t => t.x === x && t.y === y);
	if (!tile) throw new Error(`fixture has no tile ${x}/${y}`);
	return tile;
}

/** The (id, name…) shape /leaderboard returns for a view row of type region. */
function regionEntryFor(cityId: number, pixelsPainted: number) {
	const region = sidecar.regions.find(r => r.cityId === cityId);
	if (!region) return null;
	return { id: region.id, name: region.name, pixelsPainted, cityId: region.cityId, number: region.number, countryId: region.countryId };
}

let player: TestAgent;
let admin: TestAgent;
let anon: TestAgent;

describe("API on the preview sample", () => {
	beforeAll(async () => {
		await resetDb();
		await restorePreviewSample(prisma);
		await ensureSystemUsers();
		await ensureRegion();
		player = await agent();
		admin = await agent();
		anon = await agent();
		await login(player, "player1", FIXTURE_PASSWORD);
		await login(admin, "staffadmin", FIXTURE_PASSWORD);
	});

	describe("login", () => {
		it("player1 and staffadmin sign in with the fixture password and get one session each", async () => {
			expect(await prisma.session.count({ where: { userId: player1.id } })).toBe(1);
			expect(await prisma.session.count({ where: { userId: staffadmin.id } })).toBe(1);
		});

		it("rejects a wrong password with 401", async () => {
			const res = await anon.post("/login")
				.send({ username: "player1", password: "not-the-password" });
			expect(res.status).toBe(401);
			expect(res.body).toEqual({ error: "Invalid username or password" });
		});

		it("rewrites lastIP of the fixture user on login (current behaviour)", async () => {
			const row = await prisma.user.findUniqueOrThrow({ where: { id: player1.id }, select: { lastIP: true } });
			expect(row.lastIP).toContain("127.0.0.1");
		});
	});

	describe("GET /me", () => {
		it("returns the fixture row of player1: droplets, pixelsPainted, role, level and favourites", async () => {
			const res = await player.get("/me");
			expect(res.status).toBe(200);
			expect(res.body).toMatchObject({
				id: player1.id,
				droplets: player1.droplets,
				pixelsPainted: player1.pixelsPainted,
				role: player1.role,
				level: player1.level,
				banned: player1.banned,
				verified: player1.verified,
				emailVerified: player1.emailVerified,
				allianceId: player1.allianceId,
				allianceRole: player1.allianceRole,
				equippedFlag: player1.equippedFlag,
				extraColorsBitmap: player1.extraColorsBitmap,
				discord: "",
				discordUserId: null,
				isCustomer: false,
				needsPhoneVerification: false,
				suspensionReason: null
			});
			expect(res.body.favoriteLocations).toHaveLength(player1.favoriteLocations);
			for (const location of res.body.favoriteLocations) {
				expect(location).toEqual({
					id: expect.any(Number),
					name: expect.any(String),
					latitude: expect.any(Number),
					longitude: expect.any(Number),
					folderId: null
				});
			}
			expect(res.body.picture).toMatch(/^data:image\//);
			expect(res.body.picture).toHaveLength(player1.pictureLength);
			expect(res.body.charges.max).toBe(player1.maxCharges);
			expect(res.body.charges.count).toBeGreaterThanOrEqual(player1.currentCharges);
			expect(res.body.charges.count).toBeLessThanOrEqual(player1.maxCharges);
			expect(typeof res.body.charges.cooldownMs).toBe("number");
			expect(new Date(res.body.timeoutUntil).getTime()).not.toBeNaN();
			expect(typeof res.body.flagsBitmap).toBe("string");
			expect(res.body.experiments).toEqual({
				"2025-09_pawtect": { variant: "disabled" },
				"2025-09_discord_linking": { enabled: false }
			});
		});

		it("reports the nickname as `name`, not the login name (current behaviour)", async () => {
			const res = await player.get("/me");
			expect(res.body.name).toBe(player1.nickname);
			expect(res.body.name).not.toBe(player1.name);
		});

		it("derives maxFavoriteLocations from the displayed level: 10 + floor(floor((pixels/30)^0.65 + 1) / 10)", async () => {
			const res = await player.get("/me");
			// Fixed values (audit T-30): player1 has 48,210 pixels, so the
			// displayed level is 122 and the cap is 10 + 12.
			expect(player1.pixelsPainted).toBe(48_210);
			expect(res.body.maxFavoriteLocations).toBe(22);
			const adminRes = await admin.get("/me");
			expect(adminRes.body.maxFavoriteLocations).toBe(10);
		});

		it("returns the linked email decrypted with the fixture's EMAIL_ENCRYPTION_KEY, and null for an account without one (audit T-14)", async () => {
			expect(process.env["EMAIL_ENCRYPTION_KEY"]).toBe(sidecar.facts.emailKey);
			expect(emailCryptoConfigured()).toBe(true);
			const stored = await prisma.user.findUniqueOrThrow({ where: { id: player1.id }, select: { email: true } });
			expect(stored.email).toMatch(/^enc:v1:/);
			const res = await player.get("/me");
			expect(res.body.email).toBe(sidecar.facts.emails["player1"]);
			expect(res.body.emailVerified).toBe(true);
			const adminRes = await admin.get("/me");
			expect(adminRes.body.email).toBeNull();
		});

		it("returns the fixture row of staffadmin: role admin, droplets, no favourites, no picture", async () => {
			const res = await admin.get("/me");
			expect(res.status).toBe(200);
			expect(res.body).toMatchObject({
				id: staffadmin.id,
				name: staffadmin.name,
				droplets: staffadmin.droplets,
				pixelsPainted: staffadmin.pixelsPainted,
				role: "admin",
				level: staffadmin.level,
				allianceId: null,
				allianceRole: "member",
				picture: "",
				favoriteLocations: []
			});
			expect(res.body.charges).toEqual({
				cooldownMs: expect.any(Number),
				count: staffadmin.maxCharges,
				max: staffadmin.maxCharges,
				boost: null,
				boosts: { baseMs: expect.any(Number), quietPercent: 0, streakPercent: 0, streakDays: 0, streakStepPercent: 0, streakMaxDays: 6 }
			});
		});

		it("answers 401 without a session", async () => {
			const res = await anon.get("/me");
			expect(res.status).toBe(401);
			expect(res.body).toEqual({ error: "Unauthorized", status: 401 });
		});

		it("reports the recharged charge count on a plain GET and leaves the row untouched (Batch 2, D24)", async () => {
			const rechargeUser = fixtureUser(sidecar.facts.rechargeUser);
			expect(rechargeUser.currentCharges).toBeLessThan(rechargeUser.maxCharges);
			const before = await prisma.user.findUniqueOrThrow({
				where: { id: rechargeUser.id },
				select: { currentCharges: true, chargesLastUpdatedAt: true }
			});
			expect(before.currentCharges).toBe(rechargeUser.currentCharges);
			const cookie = await sessionCookieFor(rechargeUser.id, rechargeUser.role);
			const res = await anon.get("/me")
				.set("Cookie", cookie);
			expect(res.status).toBe(200);
			expect(res.body.charges.count).toBe(rechargeUser.maxCharges);
			const after = await prisma.user.findUniqueOrThrow({
				where: { id: rechargeUser.id },
				select: { currentCharges: true, chargesLastUpdatedAt: true }
			});
			expect(after.currentCharges).toBe(before.currentCharges);
			expect(after.chargesLastUpdatedAt.getTime()).toBe(before.chargesLastUpdatedAt.getTime());
		});
	});

	describe("tile images", () => {
		it(`GET /files/s0/tiles/${firstTile.x}/${firstTile.y}.png returns the stored PNG bytes byte-for-byte`, async () => {
			const tile = tileOf(firstTile.x, firstTile.y);
			const stored = await prisma.tile.findUniqueOrThrow({ where: { season_x_y: { season: 0, x: tile.x, y: tile.y } }, select: { imageData: true } });
			const res = await getBinary(anon, `/files/s0/tiles/${tile.x}/${tile.y}.png`);
			expect(res.status).toBe(200);
			expect(res.headers["content-type"]).toBe("image/png");
			const body = res.body as Buffer;
			expect(Buffer.isBuffer(body)).toBe(true);
			expect(body.length).toBe(tile.length);
			expect(crc32(body)).toBe(tile.crc32);
			expect(Buffer.compare(body, Buffer.from(stored.imageData!))).toBe(0);
		});

		it("serves every fixture tile byte-for-byte with private, must-revalidate caching headers", async () => {
			for (const tile of sidecar.tiles) {
				const stored = await prisma.tile.findUniqueOrThrow({ where: { season_x_y: { season: tile.season, x: tile.x, y: tile.y } }, select: { imageData: true } });
				const res = await getBinary(anon, `/files/s${tile.season}/tiles/${tile.x}/${tile.y}.png`);
				expect(res.status, `${tile.x}/${tile.y}`).toBe(200);
				const body = res.body as Buffer;
				expect(body.length, `${tile.x}/${tile.y}`).toBe(tile.length);
				expect(crc32(body), `${tile.x}/${tile.y}`).toBe(tile.crc32);
				expect(Buffer.compare(body, Buffer.from(stored.imageData!)), `${tile.x}/${tile.y}`).toBe(0);
				expect(res.headers["cache-control"]).toBe("private, must-revalidate");
				expect(res.headers["pragma"]).toBe("no-cache");
				expect(res.headers["expires"]).toBe("0");
			}
		});

		it("sends Tile.updatedAt as Last-Modified and answers 304 to a matching If-Modified-Since (Batch 2, P0a)", async () => {
			const tile = tileOf(firstTile.x, firstTile.y);
			const updatedAt = new Date(tile.updatedAt);
			const first = await getBinary(anon, `/files/s0/tiles/${tile.x}/${tile.y}.png`);
			expect(first.status).toBe(200);
			const lastModified = new Date(first.headers["last-modified"]!);
			expect(Math.floor(lastModified.getTime() / 1000)).toBe(Math.floor(updatedAt.getTime() / 1000));
			const conditional = await getBinary(anon, `/files/s0/tiles/${tile.x}/${tile.y}.png`, { "If-Modified-Since": first.headers["last-modified"]! });
			expect(conditional.status).toBe(304);
			expect((conditional.body as Buffer).length).toBe(0);
		});

		it("answers 200 with the blank PNG for a tile that does not exist, stores nothing, and dates it with the epoch (Batch 2, P2)", async () => {
			expect(await prisma.tile.count({ where: { x: absentTile.x, y: absentTile.y } })).toBe(0);
			const blank = new PixelService(prisma).emptyTile;
			const res = await getBinary(anon, `/files/s0/tiles/${absentTile.x}/${absentTile.y}.png`);
			expect(res.status).toBe(200);
			expect(res.headers["content-type"]).toBe("image/png");
			expect(Buffer.compare(res.body as Buffer, blank)).toBe(0);
			const lastModified = new Date(res.headers["last-modified"]!);
			// Batch 2 (P2): never-painted tiles carry a fixed epoch date.
			expect(lastModified.getTime()).toBe(0);
			expect(await prisma.tile.count({ where: { x: absentTile.x, y: absentTile.y } })).toBe(0);
		});

		it("answers 304 for an absent tile when the client replays a past Last-Modified (Batch 2, P2)", async () => {
			const res = await getBinary(anon, `/files/s0/tiles/${absentTile.x}/${absentTile.y}.png`, { "If-Modified-Since": "Sat, 01 Jan 2000 00:00:00 GMT" });
			expect(res.status).toBe(304);
			expect((res.body as Buffer).length).toBe(0);
		});

		it("answers 304 with an empty body for an absent tile whose fixed Last-Modified is not newer than the request date", async () => {
			const res = await getBinary(anon, `/files/s0/tiles/${absentTile.x}/${absentTile.y}.png`, { "If-Modified-Since": "Sat, 01 Jan 2050 00:00:00 GMT" });
			expect(res.status).toBe(304);
			expect((res.body as Buffer).length).toBe(0);
			expect(await prisma.tile.count({ where: { x: absentTile.x, y: absentTile.y } })).toBe(0);
		});

		it("rejects an unknown season or non-integer coordinates with 400", async () => {
			expect((await anon.get(`/files/s1/tiles/${firstTile.x}/${firstTile.y}.png`)).status).toBe(400);
			expect((await anon.get(`/files/s0/tiles/a/${firstTile.y}.png`)).status).toBe(400);
			expect((await anon.get(`/files/s0/tiles/${firstTile.x}/b.png`)).status).toBe(400);
		});
	});

	describe("pixel info", () => {
		const samples: SidecarSamplePixel[] = sidecar.samplePixels;

		it("has three sampled pixels by three different painters, none banned", () => {
			expect(samples).toHaveLength(3);
			expect(new Set(samples.map(s => s.paintedBy)).size).toBe(3);
			expect(samples.every(s => !s.painterBanned)).toBe(true);
		});

		for (const sample of samples) {
			it(`returns the painter and region of pixel #${sample.id} (${sample.tileX}/${sample.tileY} @ ${sample.x},${sample.y})`, async () => {
				const res = await anon.get(`/s0/pixel/${sample.tileX}/${sample.tileY}`)
					.query({ x: sample.x, y: sample.y });
				expect(res.status).toBe(200);
				expect(Object.keys(res.body).sort()).toEqual(["paintedBy", "region"]);
				expect(res.body.paintedBy).toMatchObject({
					id: sample.paintedBy,
					name: sample.painterNickname || sample.painterName,
					allianceId: sample.painterAllianceId ?? 0,
					allianceName: sample.allianceName ?? "",
					equippedFlag: sample.painterEquippedFlag,
					discord: sample.painterDiscord,
					discordUserId: sample.painterDiscordUserId,
					verified: sample.painterVerified,
					paintedAt: sample.paintedAt
				});
				if (sample.painterHasPicture) {
					expect(res.body.paintedBy.picture).toMatch(/^data:image\//);
				} else {
					expect(res.body.paintedBy.picture).toBeNull();
				}
				expect(res.body.region).toEqual({
					id: sample.regionId,
					cityId: sample.regionCityId,
					name: sample.regionName,
					number: sample.regionNumber,
					countryId: sample.regionCountryId,
					flagId: sample.regionCountryId
				});
			});

			it(`keeps the colour of pixel #${sample.id}: row colorId ${sample.colorId} and the same RGB in the stored tile PNG`, async () => {
				const row = await prisma.pixel.findUniqueOrThrow({
					where: { season_tileX_tileY_x_y: { season: sample.season, tileX: sample.tileX, tileY: sample.tileY, x: sample.x, y: sample.y } }
				});
				expect(row.id).toBe(sample.id); // INT: the BIGINT migration waits in prisma/deferred (audit D-7)
				expect(row.colorId).toBe(sample.colorId);
				expect(row.paintedBy).toBe(sample.paintedBy);
				expect(row.regionCityId).toBe(sample.regionCityId);
				expect(row.regionCountryId).toBe(sample.regionCountryId);
				const png = (await getBinary(anon, `/files/s${sample.season}/tiles/${sample.tileX}/${sample.tileY}.png`)).body as Buffer;
				const { data, info } = await sharp(png)
					.ensureAlpha()
					.raw()
					.toBuffer({ resolveWithObject: true });
				expect([info.width, info.height]).toEqual([1000, 1000]);
				const offset = (sample.y * info.width + sample.x) * info.channels;
				const [r, g, b] = COLOR_PALETTE[sample.colorId]!.rgb;
				expect([data[offset], data[offset + 1], data[offset + 2], data[offset + 3]]).toEqual([r, g, b, 255]);
			});
		}

		it("answers { id: 0 } plus the nearest region for an unpainted coordinate", async () => {
			const { tileX, tileY, x, y, region } = emptyPixel;
			expect(await prisma.pixel.count({ where: { tileX, tileY, x, y } })).toBe(0);
			const res = await anon.get(`/s0/pixel/${tileX}/${tileY}`)
				.query({ x, y });
			expect(res.status).toBe(200);
			expect(res.body.paintedBy).toEqual({ id: 0 });
			expect(res.body.region).toEqual({
				id: region.id,
				cityId: region.cityId,
				name: region.name,
				number: region.number,
				countryId: region.countryId,
				flagId: region.countryId
			});
		});

		it("rejects out-of-range pixel coordinates and unknown seasons with 400", async () => {
			const tilePath = `${firstTile.x}/${firstTile.y}`;
			expect((await anon.get(`/s0/pixel/${tilePath}`)
				.query({ x: 1000, y: 0 })).status).toBe(400);
			expect((await anon.get(`/s0/pixel/${tilePath}`)
				.query({ x: -1, y: 0 })).status).toBe(400);
			expect((await anon.get(`/s0/pixel/${tilePath}`)
				.query({ x: "a", y: 0 })).status).toBe(400);
			expect((await anon.get(`/s1/pixel/${tilePath}`)
				.query({ x: 1, y: 1 })).status).toBe(400);
		});
	});

	describe("leaderboards", () => {
		it("player all-time ranks the fixture users with pixels > 0, staff included, by pixelsPainted", async () => {
			const expected = sidecar.users
				.filter(u => u.pixelsPainted > 0)
				.sort((a, b) => b.pixelsPainted - a.pixelsPainted)
				.map(u => ({ id: u.id, pixelsPainted: u.pixelsPainted }));
			expect(expected.length).toBeGreaterThan(1);
			const res = await anon.get("/leaderboard/player/all-time");
			expect(res.status).toBe(200);
			expect(res.body.map((row: { id: number; pixelsPainted: number }) => ({ id: row.id, pixelsPainted: row.pixelsPainted }))).toEqual(expected);
			expect(res.body[0]).toMatchObject({
				id: player1.id,
				name: player1.nickname,
				allianceId: player1.allianceId,
				allianceName: player1Alliance.name,
				pixelsPainted: player1.pixelsPainted
			});
			expect(res.body[0].picture).toMatch(/^data:image\//);
			expect(res.body[1]).not.toHaveProperty("allianceId");
			expect(res.body[1]).not.toHaveProperty("picture");
		});

		it("player today/week/month come from the stored LeaderboardView rows as-is", async () => {
			for (const mode of ["today", "week", "month"]) {
				const rows = sidecar.leaderboardView.filter(r => r.type === "player" && r.mode === mode)
					.sort((a, b) => a.rank - b.rank);
				expect(rows.length, mode).toBeGreaterThan(0);
				const res = await anon.get(`/leaderboard/player/${mode}`);
				expect(res.status, mode).toBe(200);
				expect(res.body.map((row: { id: number; pixelsPainted: number }) => ({ id: row.id, pixelsPainted: row.pixelsPainted })), mode)
					.toEqual(rows.map(r => ({ id: r.entityId, pixelsPainted: r.pixelsPainted })));
				expect(res.body[0].name, mode).toBe(player1.nickname);
			}
		});

		it("alliance all-time uses Alliance.pixelsPainted; alliance today uses the view row", async () => {
			const allTime = await anon.get("/leaderboard/alliance/all-time");
			expect(allTime.status).toBe(200);
			expect(allTime.body).toEqual(sidecar.alliances.filter(a => a.pixelsPainted > 0)
				.sort((a, b) => b.pixelsPainted - a.pixelsPainted));
			const todayRows = sidecar.leaderboardView.filter(r => r.type === "alliance" && r.mode === "today")
				.sort((a, b) => a.rank - b.rank);
			expect(todayRows.length).toBeGreaterThan(0);
			const today = await anon.get("/leaderboard/alliance/today");
			expect(today.status).toBe(200);
			expect(today.body).toEqual(todayRows.map(r => ({
				id: r.entityId,
				name: sidecar.alliances.find(a => a.id === r.entityId)!.name,
				pixelsPainted: r.pixelsPainted
			})));
		});

		it("country all-time returns the stored view rows as { id, pixelsPainted } in rank order", async () => {
			const rows = sidecar.leaderboardView.filter(r => r.type === "country" && r.mode === "all-time")
				.sort((a, b) => a.rank - b.rank);
			expect(rows.length).toBeGreaterThan(0);
			const res = await anon.get("/leaderboard/country/all-time");
			expect(res.status).toBe(200);
			expect(res.body).toEqual(rows.map(r => ({ id: r.entityId, pixelsPainted: r.pixelsPainted })));
		});

		it("region all-time (country 0) enriches the stored view rows and silently drops the cityId-0 entry", async () => {
			const rows = sidecar.leaderboardView.filter(r => r.type === "region" && r.mode === "all-time")
				.sort((a, b) => a.rank - b.rank);
			const zeroCity = rows.filter(r => r.entityId === 0);
			expect(zeroCity.length).toBe(1);
			const expected = rows.map(r => regionEntryFor(r.entityId!, r.pixelsPainted))
				.filter(Boolean);
			expect(expected.length).toBe(rows.length - zeroCity.length);
			const res = await anon.get("/leaderboard/region/all-time/0");
			expect(res.status).toBe(200);
			expect(res.body.length).toBe(expected.length);
			for (const [i, entry] of expected.entries()) {
				expect(res.body[i]).toMatchObject(entry!);
				expect(typeof res.body[i].lastLatitude).toBe("number");
				expect(typeof res.body[i].lastLongitude).toBe("number");
			}
			expect(res.body.some((row: { cityId: number }) => row.cityId === 0)).toBe(false);
		});

		it("region today/week/month (country 0) enrich the stored view rows for those modes", async () => {
			for (const mode of ["today", "week", "month"]) {
				const rows = sidecar.leaderboardView.filter(r => r.type === "region" && r.mode === mode)
					.sort((a, b) => a.rank - b.rank);
				expect(rows.length, mode).toBeGreaterThan(0);
				const res = await anon.get(`/leaderboard/region/${mode}/0`);
				expect(res.status, mode).toBe(200);
				expect(res.body.length, mode).toBe(rows.length);
				for (const [i, row] of rows.entries()) {
					expect(res.body[i], mode).toMatchObject(regionEntryFor(row.entityId!, row.pixelsPainted)!);
				}
			}
		});

		it("region all-time for a country id lists that country's cities from the city-keyed view, with the UserRegionStats sums", async () => {
			const countryId = sidecar.facts.busyCountryId;
			const stats = await prisma.userRegionStats.groupBy({
				by: ["regionCityId"],
				_sum: { pixelsPainted: true },
				where: { regionCityId: { gt: 0 }, regionCountryId: countryId },
				orderBy: { _sum: { pixelsPainted: "desc" } },
				take: 50
			});
			const byPixels = (a: { pixelsPainted: number; cityId: number }, b: { pixelsPainted: number; cityId: number }) =>
				b.pixelsPainted - a.pixelsPainted || a.cityId - b.cityId;
			const expected = stats.map(s => regionEntryFor(s.regionCityId!, s._sum.pixelsPainted ?? 0))
				.filter(Boolean)
				.map(e => e!)
				.sort(byPixels);
			expect(expected.length).toBeGreaterThan(5);
			const res = await anon.get(`/leaderboard/region/all-time/${countryId}`);
			expect(res.status).toBe(200);
			const actual = res.body.map((row: Record<string, unknown>) => ({
				id: row["id"], name: row["name"], pixelsPainted: row["pixelsPainted"], cityId: row["cityId"], number: row["number"], countryId: row["countryId"]
			}))
				.sort(byPixels);
			expect(actual).toEqual(expected);
			expect(actual.every((row: { countryId: number }) => row.countryId === countryId)).toBe(true);
			const viewRow = sidecar.leaderboardView.find(r => r.type === "region" && r.mode === "all-time" && r.entityId === actual[0].cityId)!;
			expect(actual[0].pixelsPainted).toBe(viewRow.pixelsPainted);
		});

		it(`region players for ${soloCity.name} (by cityId or by Region.id) lists only player1, with the UserRegionStats sum`, async () => {
			const stats = await prisma.userRegionStats.aggregate({
				_sum: { pixelsPainted: true },
				where: { regionCityId: soloCity.cityId, userId: player1.id }
			});
			const expectedPixels = stats._sum.pixelsPainted ?? 0;
			expect(expectedPixels).toBeGreaterThan(0);
			const picture = (await prisma.user.findUniqueOrThrow({ where: { id: player1.id }, select: { picture: true } })).picture;
			const viewRow = sidecar.leaderboardView.find(r => r.type === "region" && r.mode === "all-time" && r.entityId === soloCity.cityId)!;
			expect(expectedPixels).toBe(viewRow.pixelsPainted);
			for (const key of [soloCity.cityId, soloCity.id]) {
				const res = await anon.get(`/leaderboard/region/players/${key}/all-time`);
				expect(res.status, String(key)).toBe(200);
				expect(res.body, String(key)).toEqual([{
					id: player1.id,
					name: player1.nickname,
					pixelsPainted: expectedPixels,
					allianceId: player1.allianceId,
					allianceName: player1Alliance.name,
					picture,
					// Badge fields (services/badges.ts): player1 leads the all-time board of the sample.
					milestone: 10_000,
					topPainter: true
				}]);
			}
		});

		it(`region alliances for ${soloCity.name} sums UserRegionStats per alliance and names a deleted alliance ''`, async () => {
			const stats = await prisma.userRegionStats.groupBy({
				by: ["allianceId"],
				_sum: { pixelsPainted: true },
				where: { regionCityId: soloCity.cityId, allianceId: { gt: 0 } },
				orderBy: { _sum: { pixelsPainted: "desc" } },
				take: 50
			});
			expect(stats.length).toBeGreaterThan(1);
			const names = new Map(sidecar.alliances.map(a => [a.id, a.name]));
			expect(stats.some(s => !names.has(s.allianceId!))).toBe(true);
			const expected = stats.map(s => ({
				id: s.allianceId!,
				name: names.get(s.allianceId!) ?? "",
				pixelsPainted: s._sum.pixelsPainted ?? 0,
				allianceId: s.allianceId!,
				allianceName: names.get(s.allianceId!) ?? "",
				picture: ""
			}));
			const res = await anon.get(`/leaderboard/region/alliances/${soloCity.cityId}/all-time`);
			expect(res.status).toBe(200);
			expect(res.body).toEqual(expected);
		});

		it("rejects an unknown mode with 400", async () => {
			expect((await anon.get("/leaderboard/player/yesterday")).status).toBe(400);
			expect((await anon.get("/leaderboard/alliance/yesterday")).status).toBe(400);
			expect((await anon.get("/leaderboard/country/yesterday")).status).toBe(400);
			expect((await anon.get("/leaderboard/region/yesterday/0")).status).toBe(400);
			expect((await anon.get("/leaderboard/region/players/1/yesterday")).status).toBe(400);
		});
	});
});
