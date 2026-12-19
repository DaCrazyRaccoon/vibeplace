import { beforeAll, describe, expect, it } from "vitest";
import { ensureRegion, ensureSystemUsers, prisma, resetDb } from "../helpers/db.js";
import { PixelService } from "../../src/services/pixel.js";
import { LEVEL_UP_DROPLETS_REWARD, LEVEL_UP_MAX_CHARGES_REWARD, PAINTED_DROPLETS_REWARD } from "../../src/config/pixel.js";
import { createPainter, decodePng, getUser, nextTile, paint, paletteRgba, readTile, rgbaAt } from "./helpers.js";

const CHARGE_ERROR = { error: "attempted to paint more pixels than there was charges.", status: 403 };

function line(count: number, y = 0): { colors: number[]; coords: number[] } {
	const colors: number[] = [];
	const coords: number[] = [];
	for (let i = 0; i < count; i++) {
		colors.push(1);
		coords.push(i, y);
	}
	return { colors, coords };
}

describe("paint rewards, charges and stats", () => {
	beforeAll(async () => {
		await resetDb();
		await ensureSystemUsers();
		await ensureRegion();
	});

	describe("droplets and levels", () => {
		it("pays PAINTED_DROPLETS_REWARD droplets per painted pixel", async () => {
			expect(PAINTED_DROPLETS_REWARD).toBe(1);
			const { agent: a, user } = await createPainter({ droplets: 100 });
			const { colors, coords } = line(5);
			await paint(a, nextTile(), colors, coords);
			expect((await getUser(user.id)).droplets).toBe(105);
		});

		it("does not level up below 30 pixels and levels up at 30 with the droplet and max-charge rewards", async () => {
			expect(LEVEL_UP_DROPLETS_REWARD).toBe(500);
			expect(LEVEL_UP_MAX_CHARGES_REWARD).toBe(2);
			const tile = nextTile();
			const { agent: a, user } = await createPainter({ currentCharges: 30, maxCharges: 30, droplets: 0 });

			const first = line(29);
			expect((await paint(a, tile, first.colors, first.coords)).body).toEqual({ painted: 29 });
			let row = await getUser(user.id);
			expect(row.pixelsPainted).toBe(29);
			expect(row.level).toBeCloseTo((29 / 30) ** 0.65 + 1, 10);
			expect(Math.floor(row.level)).toBe(1);
			expect(row.droplets).toBe(29);
			expect(row.maxCharges).toBe(30);
			expect(row.currentCharges).toBeCloseTo(1, 5);

			expect((await paint(a, tile, [1], [29, 0])).body).toEqual({ painted: 1 });
			row = await getUser(user.id);
			expect(row.pixelsPainted).toBe(30);
			expect(row.level).toBeCloseTo(2, 10);
			expect(row.droplets).toBe(29 + 1 + 500);
			expect(row.maxCharges).toBe(32);
			expect(row.currentCharges).toBeCloseTo(0, 4);
		});

		it("pays no level reward (only the per-pixel droplet) and keeps maxCharges when the stored level is above the computed one (Batch 3, D31)", async () => {
			const { agent: a, user } = await createPainter({ level: 5, currentCharges: 30, maxCharges: 30, droplets: 0 });
			expect((await paint(a, nextTile(), [1], [0, 0])).body).toEqual({ painted: 1 });
			const row = await getUser(user.id);
			expect(row.level).toBeCloseTo((1 / 30) ** 0.65 + 1, 10);
			expect(row.droplets).toBe(1);
			expect(row.maxCharges).toBe(30);
		});

	});

	describe("alliance counter", () => {
		it("increments Alliance.pixelsPainted and stamps allianceId on the stats rows", async () => {
			const alliance = await prisma.alliance.create({ data: { name: "Painters", pixelsPainted: 10 } });
			const { agent: a, user } = await createPainter({ allianceId: alliance.id, allianceJoinedAt: new Date() });
			expect((await paint(a, nextTile(), [1, 2], [0, 0, 1, 0])).body).toEqual({ painted: 2 });
			expect((await prisma.alliance.findUniqueOrThrow({ where: { id: alliance.id } })).pixelsPainted).toBe(12);
			const stats = await prisma.userRegionStats.findMany({ where: { userId: user.id } });
			expect(stats.map(s => [s.allianceId, s.pixelsPainted])).toEqual([[alliance.id, 2]]);
			// The daily rollup table is no longer written (Batch 6, D15).
			expect(await prisma.userRegionStatsDaily.count({ where: { userId: user.id } })).toBe(0);
		});

		it("leaves the alliance counter alone for a player without an alliance", async () => {
			const alliance = await prisma.alliance.create({ data: { name: "Bystanders", pixelsPainted: 7 } });
			const { agent: a } = await createPainter();
			await paint(a, nextTile(), [1], [0, 0]);
			expect((await prisma.alliance.findUniqueOrThrow({ where: { id: alliance.id } })).pixelsPainted).toBe(7);
		});
	});

	describe("flag discount", () => {
		it("charges 0.9 per pixel when the region's flag bit is set in flagsBitmap", async () => {
			// Testville has countryId 1, so flagId 1 → bit index 1 of the last byte.
			const { agent: a, user } = await createPainter({ currentCharges: 30, maxCharges: 30, flagsBitmap: Buffer.from([0b0000_0010]) });
			expect((await paint(a, nextTile(), [1, 1], [0, 0, 1, 0])).body).toEqual({ painted: 2 });
			expect((await getUser(user.id)).currentCharges).toBeCloseTo(30 - 1.8, 5);
		});

		it("charges the full price when the bitmap holds another flag", async () => {
			const { agent: a, user } = await createPainter({ currentCharges: 30, maxCharges: 30, flagsBitmap: Buffer.from([0b0000_0100]) });
			await paint(a, nextTile(), [1, 1], [0, 0, 1, 0]);
			expect((await getUser(user.id)).currentCharges).toBeCloseTo(28, 5);
		});
	});

	describe("recharge", () => {
		it("recharges from chargesLastUpdatedAt before checking the cost", async () => {
			// Three cooldowns have elapsed (10 min each), so 0 + 3 charges are available;
			// the request latency adds well under 0.01 of a charge at this cooldown.
			const { agent: a, user } = await createPainter({
				currentCharges: 0,
				maxCharges: 30,
				chargesCooldownMs: 600_000,
				chargesLastUpdatedAt: new Date(Date.now() - 1_800_000)
			});
			const tile = nextTile();
			const ok = await paint(a, tile, [1, 1], [0, 0, 1, 0]);
			expect(ok.status).toBe(200);
			const after = (await getUser(user.id)).currentCharges;
			expect(after).toBeGreaterThanOrEqual(1);
			expect(after).toBeLessThan(1.05);

			const short = await paint(a, tile, [1, 1, 1, 1], [2, 0, 3, 0, 4, 0, 5, 0]);
			expect(short.status).toBe(403);
			expect(short.body).toEqual(CHARGE_ERROR);
		});
	});

	describe("charge shortage (Batch 3, D22)", () => {
		it("writes nothing when the charge check fails with 403", async () => {
			const tile = nextTile();
			const { agent: a, user } = await createPainter({ currentCharges: 1, maxCharges: 30, droplets: 0 });
			const res = await paint(a, tile, [5, 6], [1, 1, 2, 2]);
			expect(res.status).toBe(403);
			expect(res.body).toEqual(CHARGE_ERROR);
		
			expect(await prisma.pixel.count({ where: { tileX: tile.x, tileY: tile.y } })).toBe(0);
			expect(await readTile(tile.x, tile.y)).toBeNull();
		
			const after = await getUser(user.id);
			expect(after.pixelsPainted).toBe(0);
			expect(after.droplets).toBe(0);
			expect(after.currentCharges).toBe(1);
			expect(await prisma.userRegionStats.count({ where: { userId: user.id } })).toBe(0);
		
			const png = await a.get(`/files/s0/tiles/${tile.x}/${tile.y}.png`);
			expect(png.status).toBe(200);
			const image = await decodePng(png.body as Buffer);
			expect(rgbaAt(image, 1, 1)[3]).toBe(0);
			expect(rgbaAt(image, 2, 2)[3]).toBe(0);
		});

		it("keeps the first painter's pixel in the table and the PNG when a repaint fails the charge check", async () => {
			const tile = nextTile();
			const first = await createPainter({ currentCharges: 30, maxCharges: 30 });
			expect((await paint(first.agent, tile, [5], [4, 4])).status).toBe(200);
		
			const broke = await createPainter({ currentCharges: 0.5, maxCharges: 30 });
			const res = await paint(broke.agent, tile, [7], [4, 4]);
			expect(res.status).toBe(403);
		
			const row = await prisma.pixel.findUniqueOrThrow({
				where: { season_tileX_tileY_x_y: { season: 0, tileX: tile.x, tileY: tile.y, x: 4, y: 4 } }
			});
			expect(row.paintedBy).toBe(first.user.id);
			expect(row.colorId).toBe(5);
		
			const png = await first.agent.get(`/files/s0/tiles/${tile.x}/${tile.y}.png`);
			const image = await decodePng(png.body as Buffer);
			expect(rgbaAt(image, 4, 4)).toEqual(paletteRgba(5));
		});
		
		it("refuses a request larger than the player's charge budget before any work (Batch 3, D22)", async () => {
			const tile = nextTile();
			const { agent: a, user } = await createPainter({ currentCharges: 30, maxCharges: 30 });
			const colors = Array.from({ length: 40 }, () => 1);
			const coords = Array.from({ length: 40 }, (_, i) => [i, 0]).flat();
			const res = await paint(a, tile, colors, coords);
			expect(res.status).toBe(403);
			expect(res.body).toEqual(CHARGE_ERROR);
			expect(await readTile(tile.x, tile.y)).toBeNull();
			expect((await getUser(user.id)).currentCharges).toBe(30);
		});

	});

	describe("PixelService.updateUserRegionStatsForAllianceChange", () => {
		it("brings no earlier pixels into a new alliance", async () => {
			const service = new PixelService(prisma);
			const { agent: a, user } = await createPainter();
			await paint(a, nextTile(), [1, 1], [0, 0, 1, 0]);
			const alliance = await prisma.alliance.create({ data: { name: "Movers" } });

			await service.updateUserRegionStatsForAllianceChange(user.id, null, alliance.id);

			const stats = await prisma.userRegionStats.findMany({ where: { userId: user.id } });
			expect(stats.map(s => s.allianceId)).toEqual([0]);
		});

		it("takes an old alliance's rows back to no alliance on a switch, not into the next one", async () => {
			const service = new PixelService(prisma);
			const { user } = await createPainter();
			const timePeriod = new Date("2026-09-01T00:00:00.000Z");
			await prisma.userRegionStats.create({ data: { userId: user.id, regionCityId: 1, regionCountryId: 1, allianceId: 7, timePeriod, pixelsPainted: 3 } });
			await service.updateUserRegionStatsForAllianceChange(user.id, 7, 8);
			const stats = await prisma.userRegionStats.findMany({ where: { userId: user.id } });
			expect(stats.map(s => [s.allianceId, s.pixelsPainted])).toEqual([[0, 3]]);
		});

		it("only touches rows stamped with the old alliance id", async () => {
			const service = new PixelService(prisma);
			const { agent: a, user } = await createPainter();
			await paint(a, nextTile(), [1], [0, 0]);
			await service.updateUserRegionStatsForAllianceChange(user.id, 999_999, 5);
			const stats = await prisma.userRegionStats.findMany({ where: { userId: user.id } });
			expect(stats.map(s => s.allianceId)).toEqual([0]); // sentinel 0 = no alliance (Batch 6, D14)
		});

	});
});
