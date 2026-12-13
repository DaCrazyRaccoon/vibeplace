import { beforeAll, describe, expect, it } from "vitest";
import { agent } from "../helpers/app.js";
import { ensureRegion, ensureSystemUsers, prisma, resetDb } from "../helpers/db.js";
import { PixelService } from "../../src/services/pixel.js";
import { createPainter, ensureTileRow, type Painter } from "./helpers.js";

const TESTVILLE = { id: 1, cityId: 1, name: "Testville", number: 1, countryId: 1, flagId: 1 };
const BAD_REQUEST = { error: "Bad Request", status: 400 };

describe("GET /:season/pixel/:tileX/:tileY", () => {
	const tile = { x: 1024, y: 1024 };
	let alice: Painter;
	let bob: Painter;
	let carol: Painter;
	let alliance: { id: number; name: string };
	let paintedAt: Date;

	beforeAll(async () => {
		await resetDb();
		await ensureSystemUsers();
		await ensureRegion();
		alliance = await prisma.alliance.create({ data: { name: "Info Club" } });
		alice = await createPainter({ login: false });
		bob = await createPainter({ login: false, nickname: "Bobby", allianceId: alliance.id });
		await prisma.user.update({ where: { id: bob.user.id }, data: { equippedFlag: 4, picture: "https://example.test/bob.png", discord: "bobby", verified: true } });
		carol = await createPainter({ login: false, banned: true });
		await ensureTileRow(tile.x, tile.y);
		paintedAt = new Date("2026-03-04T05:06:07.000Z");
		await prisma.pixel.createMany({
			data: [
				{ season: 0, tileX: tile.x, tileY: tile.y, x: 0, y: 0, colorId: 5, paintedBy: carol.user.id, paintedAt, regionCityId: 1, regionCountryId: 1 },
				{ season: 0, tileX: tile.x, tileY: tile.y, x: 1, y: 1, colorId: 6, paintedBy: bob.user.id, paintedAt, regionCityId: 1, regionCountryId: 1 },
				{ season: 0, tileX: tile.x, tileY: tile.y, x: 5, y: 5, colorId: 7, paintedBy: alice.user.id, paintedAt, regionCityId: 1, regionCountryId: 1 }
			]
		});
	});

	it("returns the region and paintedBy {id: 0} for an empty pixel", async () => {
		const res = await (await agent()).get(`/s0/pixel/${tile.x}/${tile.y}?x=9&y=9`);
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ region: TESTVILLE, paintedBy: { id: 0 } });
	});

	it("returns the painter's public profile for a painted pixel", async () => {
		const res = await (await agent()).get(`/s0/pixel/${tile.x}/${tile.y}?x=5&y=5`);
		expect(res.status).toBe(200);
		expect(res.body).toEqual({
			region: TESTVILLE,
			paintedBy: {
				id: alice.user.id,
				name: alice.user.name,
				allianceId: 0,
				allianceName: "",
				equippedFlag: 0,
				picture: null,
				discord: null,
				discordUserId: null,
				verified: false,
				paintedAt: paintedAt.toISOString()
			}
		});
	});

	it("prefers the nickname and fills the alliance, flag, picture and discord fields", async () => {
		const res = await (await agent()).get(`/s0/pixel/${tile.x}/${tile.y}?x=1&y=1`);
		expect(res.body.paintedBy).toEqual({
			id: bob.user.id,
			name: "Bobby",
			allianceId: alliance.id,
			allianceName: "Info Club",
			equippedFlag: 4,
			picture: "https://example.test/bob.png",
			discord: "bobby",
			discordUserId: null,
			verified: true,
			paintedAt: paintedAt.toISOString()
		});
	});

	it("masks a banned painter as Banned with only the paint time", async () => {
		const res = await (await agent()).get(`/s0/pixel/${tile.x}/${tile.y}?x=0&y=0`);
		expect(res.body.paintedBy).toEqual({ id: -1, name: "Banned", paintedAt: paintedAt.toISOString() });
	});

	it("masks a timed-out painter the same way, and names them again once the timeout is over", async () => {
		const url = `/s0/pixel/${tile.x}/${tile.y}?x=1&y=1`;
		await prisma.user.update({ where: { id: bob.user.id }, data: { timeoutUntil: new Date(Date.now() + 3_600_000) } });
		expect((await (await agent()).get(url)).body.paintedBy).toEqual({ id: -1, name: "Banned", paintedAt: paintedAt.toISOString() });
		await prisma.user.update({ where: { id: bob.user.id }, data: { timeoutUntil: new Date(Date.now() - 1000) } });
		expect((await (await agent()).get(url)).body.paintedBy).toMatchObject({ id: bob.user.id, name: "Bobby" });
	});

	it("does not need a session", async () => {
		const res = await (await agent()).get(`/s0/pixel/${tile.x}/${tile.y}?x=5&y=5`);
		expect(res.status).toBe(200);
	});

	it("answers 400 for a bad season, a missing, NaN or out-of-tile coordinate, or a NaN tile", async () => {
		const a = await agent();
		for (const url of [
			`/s1/pixel/${tile.x}/${tile.y}?x=5&y=5`,
			`/s0/pixel/${tile.x}/${tile.y}?y=5`,
			`/s0/pixel/${tile.x}/${tile.y}?x=abc&y=5`,
			`/s0/pixel/${tile.x}/${tile.y}?x=1000&y=5`,
			`/s0/pixel/${tile.x}/${tile.y}?x=-1&y=5`,
			`/s0/pixel/abc/${tile.y}?x=5&y=5`
		]) {
			const res = await a.get(url);
			expect(res.status, url).toBe(400);
			expect(res.body, url).toEqual(BAD_REQUEST);
		}
	});

	it("truncates fractional pixel coordinates in the query string", async () => {
		const res = await (await agent()).get(`/s0/pixel/${tile.x}/${tile.y}?x=5.9&y=5.2`);
		expect(res.status).toBe(200);
		expect(res.body.paintedBy.id).toBe(alice.user.id);
	});

	it("answers 400 for a negative tile (Batch 3, D23)", async () => {
		const res = await (await agent()).get(`/s0/pixel/-1/${tile.y}?x=5&y=5`);
		expect(res.status).toBe(400);
		expect(res.body).toEqual(BAD_REQUEST);
	});

	describe("GET /:season/region/:tileX/:tileY (Batch 4, P20)", () => {
		it("answers the region only, publicly, with a one-hour cache header", async () => {
			const res = await (await agent()).get(`/s0/region/${tile.x}/${tile.y}?x=5&y=5`);
			expect(res.status).toBe(200);
			expect(res.body).toEqual({ region: TESTVILLE });
			expect(res.headers["cache-control"]).toBe("public, max-age=3600");
		});

		it("answers 400 for a bad season, tile or pixel coordinate", async () => {
			const a = await agent();
			expect((await a.get(`/s1/region/${tile.x}/${tile.y}?x=5&y=5`)).status).toBe(400);
			expect((await a.get(`/s0/region/-1/${tile.y}?x=5&y=5`)).status).toBe(400);
			expect((await a.get(`/s0/region/${tile.x}/${tile.y}?x=1000&y=5`)).status).toBe(400);
			expect((await a.get(`/s0/region/${tile.x}/${tile.y}?x=abc&y=5`)).body).toEqual(BAD_REQUEST);
		});
	});

	describe("PixelService.getPixelInfo rectangle mode", () => {
		it("lists every cell in row-major order, without masking banned painters and without verified/paintedAt", async () => {
			const service = new PixelService(prisma);
			const result = await service.getPixelInfo({ season: 0, tileX: tile.x, tileY: tile.y, x0: 0, y0: 0, x1: 1, y1: 1 });
			expect(result.region).toEqual(TESTVILLE);
			expect(result.paintedBy).toEqual([
				{
					id: carol.user.id,
					name: carol.user.name,
					allianceId: 0,
					allianceName: "",
					equippedFlag: 0,
					picture: null,
					discord: null,
					discordUserId: null
				},
				{ id: 0 },
				{ id: 0 },
				{
					id: bob.user.id,
					name: "Bobby",
					allianceId: alliance.id,
					allianceName: "Info Club",
					equippedFlag: 4,
					picture: "https://example.test/bob.png",
					discord: "bobby",
					discordUserId: null
				}
			]);
		});

		it("returns {id: 0} for every cell of an unpainted rectangle", async () => {
			const service = new PixelService(prisma);
			const result = await service.getPixelInfo({ season: 0, tileX: tile.x, tileY: tile.y, x0: 100, y0: 100, x1: 102, y1: 100 });
			expect(result.paintedBy).toEqual([{ id: 0 }, { id: 0 }, { id: 0 }]);
		});
	});
});
