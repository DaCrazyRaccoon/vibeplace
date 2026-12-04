import { beforeAll, describe, expect, it } from "vitest";
import { ensureRegion, ensureSystemUsers, prisma, resetDb } from "../helpers/db.js";
import { UserRole } from "../../src/types/index.js";
import { PIXEL_APPEAL_DAYS } from "../../src/services/pixel-moderation.js";
import { alphaAt, createPainter, decodePng, getUser, nextTile, paint, paletteRgba, readTile, rgbaAt } from "./helpers.js";

const BAD_REQUEST = { error: "Bad Request", status: 400 };
const NOT_PURCHASED = { error: "attempted to paint with a colour that was not purchased.", status: 403 };

async function tileImage(x: number, y: number) {
	const row = await readTile(x, y);
	if (!row?.imageData) throw new Error(`tile ${x},${y} has no image`);
	return decodePng(row.imageData);
}

describe("paint edge cases", () => {
	beforeAll(async () => {
		await resetDb();
		await ensureSystemUsers();
		await ensureRegion();
	});

	describe("repaints and duplicates", () => {
		it("repainting an owned pixel switches the owner and colour without a new row", async () => {
			const tile = nextTile();
			const alice = await createPainter();
			const bob = await createPainter();
			expect((await paint(alice.agent, tile, [5], [3, 3])).body).toEqual({ painted: 1 });
			expect((await paint(bob.agent, tile, [7], [3, 3])).body).toEqual({ painted: 1 });

			const rows = await prisma.pixel.findMany({ where: { tileX: tile.x, tileY: tile.y } });
			expect(rows).toHaveLength(1);
			expect(rows[0]).toMatchObject({ x: 3, y: 3, colorId: 7, paintedBy: bob.user.id });
			expect(rgbaAt(await tileImage(tile.x, tile.y), 3, 3)).toEqual(paletteRgba(7));
			expect((await getUser(alice.user.id)).pixelsPainted).toBe(1);
			expect((await getUser(bob.user.id)).pixelsPainted).toBe(1);
		});

		it("charges and counts duplicate coordinates in one request once while keeping the last colour (Batch 4, B-5)", async () => {
			const tile = nextTile();
			const { agent: a, user } = await createPainter({ currentCharges: 30, maxCharges: 30, droplets: 0 });
			expect((await paint(a, tile, [5, 6], [4, 4, 4, 4])).body).toEqual({ painted: 1 });
			const rows = await prisma.pixel.findMany({ where: { tileX: tile.x, tileY: tile.y } });
			expect(rows.map(r => [r.x, r.y, r.colorId])).toEqual([[4, 4, 6]]);
			const row = await getUser(user.id);
			expect(row.currentCharges).toBe(29);
			expect(row.pixelsPainted).toBe(1);
			expect(row.droplets).toBe(1);
			const stats = await prisma.userRegionStats.findMany({ where: { userId: user.id } });
			expect(stats.map(s => s.pixelsPainted)).toEqual([1]);
			expect(rgbaAt(await tileImage(tile.x, tile.y), 4, 4)).toEqual(paletteRgba(6));
		});

		it("counts a coordinate sent three times among others once, and the last of its colours wins (Batch 4, B-5)", async () => {
			const tile = nextTile();
			const { agent: a, user } = await createPainter({ currentCharges: 30, maxCharges: 30 });
			expect((await paint(a, tile, [5, 7, 6, 8], [4, 4, 5, 5, 4, 4, 4, 4])).body).toEqual({ painted: 2 });
			const rows = await prisma.pixel.findMany({ where: { tileX: tile.x, tileY: tile.y }, orderBy: { x: "asc" } });
			expect(rows.map(r => [r.x, r.y, r.colorId])).toEqual([[4, 4, 8], [5, 5, 7]]);
			expect(await getUser(user.id)).toMatchObject({ currentCharges: 28, pixelsPainted: 2 });
			const image = await tileImage(tile.x, tile.y);
			expect(rgbaAt(image, 4, 4)).toEqual(paletteRgba(8));
			expect(rgbaAt(image, 5, 5)).toEqual(paletteRgba(7));
		});

		it("lets a request through the charge pre-check when only its duplicates exceed the balance (Batch 4, B-5)", async () => {
			const tile = nextTile();
			const { agent: a, user } = await createPainter({ currentCharges: 2, maxCharges: 2 });
			// 6 entries on 2 coordinates: the pre-check (2 / 0.9 + 1 pixels) counts coordinates.
			const res = await paint(a, tile, [5, 5, 5, 5, 5, 5], [1, 1, 2, 2, 1, 1, 2, 2, 1, 1, 2, 2]);
			expect(res.body).toEqual({ painted: 2 });
			expect((await getUser(user.id)).currentCharges).toBe(0);
		});
	});

	describe("coordinate filtering", () => {
		it("refuses a request with one coordinate outside the tile and writes nothing (Batch 3, D23)", async () => {
			const tile = nextTile();
			const { agent: a, user } = await createPainter({ currentCharges: 30, maxCharges: 30 });
			for (const coords of [[-1, 5, 7, 7], [1000, 5, 7, 7], [5, 1000, 7, 7]]) {
				const res = await paint(a, tile, [5, 5], coords);
				expect(res.status).toBe(400);
				expect(res.body).toEqual(BAD_REQUEST);
			}
			expect(await prisma.pixel.count({ where: { tileX: tile.x, tileY: tile.y } })).toBe(0);
			expect(await readTile(tile.x, tile.y)).toBeNull();
			expect((await getUser(user.id)).currentCharges).toBe(30);
		});

		it("answers 400 and writes nothing when every coordinate is out of range", async () => {
			const tile = nextTile();
			const { agent: a, user } = await createPainter({ currentCharges: 30, maxCharges: 30 });
			const res = await paint(a, tile, [5, 5], [-1, -1, 1000, 1000]);
			expect(res.status).toBe(400);
			expect(await readTile(tile.x, tile.y)).toBeNull();
			expect(await prisma.pixel.count({ where: { tileX: tile.x, tileY: tile.y } })).toBe(0);
			const row = await getUser(user.id);
			expect(row.currentCharges).toBe(30);
			expect(row.pixelsPainted).toBe(0);
		});

		it("refuses numeric strings for colours and coordinates (Batch 3, D23)", async () => {
			const tile = nextTile();
			const { agent: a } = await createPainter();
			expect((await paint(a, tile, ["5"], [6, 6])).status).toBe(400);
			expect((await paint(a, tile, [5], ["6", "6"])).status).toBe(400);
			expect(await prisma.pixel.count({ where: { tileX: tile.x, tileY: tile.y } })).toBe(0);
		});

		it("answers 400 for a null coordinate (Batch 3, D23)", async () => {
			const tile = nextTile();
			const { agent: a, user } = await createPainter();
			const res = await paint(a, tile, [5], [null, 5]);
			expect(res.status).toBe(400);
			expect(res.body).toEqual(BAD_REQUEST);
			expect(await prisma.pixel.count({ where: { tileX: tile.x, tileY: tile.y } })).toBe(0);
			expect((await getUser(user.id)).pixelsPainted).toBe(0);
		});
	});

	describe("colour 0 and the admin erase path", () => {
		it("lets a normal player paint colour 0 as a charged, persisted, transparent pixel", async () => {
			const tile = nextTile();
			const { agent: a, user } = await createPainter({ currentCharges: 30, maxCharges: 30 });
			await paint(a, tile, [5], [3, 3]);
			expect(rgbaAt(await tileImage(tile.x, tile.y), 3, 3)).toEqual(paletteRgba(5));

			expect((await paint(a, tile, [0], [3, 3])).body).toEqual({ painted: 1 });
			const rows = await prisma.pixel.findMany({ where: { tileX: tile.x, tileY: tile.y } });
			expect(rows.map(r => [r.x, r.y, r.colorId])).toEqual([[3, 3, 0]]);
			expect(alphaAt(await tileImage(tile.x, tile.y), 3, 3)).toBe(0);
			const row = await getUser(user.id);
			// Two paints: the second one recharges a sliver (elapsed / 1e9 ms) before charging.
			expect(row.currentCharges).toBeCloseTo(28, 4);
			expect(row.pixelsPainted).toBe(2);
		});

		it("moves erased pixels to DeletedPixel for an admin painting only colour 0, without charging the admin and without region-stat credit (Batch 3, D32)", async () => {
			const tile = nextTile();
			const bob = await createPainter({ currentCharges: 30, maxCharges: 30 });
			expect((await paint(bob.agent, tile, [5, 6, 7], [1, 1, 2, 2, 3, 3])).body).toEqual({ painted: 3 });

			const admin = await createPainter({ role: UserRole.Admin, currentCharges: 30, maxCharges: 30, droplets: 10, pixelsPainted: 4 });
			const res = await paint(admin.agent, tile, [0, 0, 0], [1, 1, 2, 2, 9, 9]);
			expect(res.status).toBe(200);
			expect(res.body).toEqual({ painted: 3 });

			const remaining = await prisma.pixel.findMany({ where: { tileX: tile.x, tileY: tile.y } });
			expect(remaining.map(r => [r.x, r.y, r.colorId, r.paintedBy])).toEqual([[3, 3, 7, bob.user.id]]);

			const binned = await prisma.deletedPixel.findMany({ where: { tileX: tile.x, tileY: tile.y }, orderBy: { x: "asc" } });
			expect(binned.map(d => [d.x, d.y, d.colorId, d.paintedBy, d.deletedBy, d.cause])).toEqual([
				[1, 1, 5, bob.user.id, admin.user.id, "erase"],
				[2, 2, 6, bob.user.id, admin.user.id, "erase"]
			]);
			expect(new Set(binned.map(d => d.batchId)).size).toBe(1);
			for (const d of binned) {
				expect(d.expiresAt.getTime() - d.deletedAt.getTime()).toBe(PIXEL_APPEAL_DAYS * 86_400_000);
			}

			const image = await tileImage(tile.x, tile.y);
			expect(alphaAt(image, 1, 1)).toBe(0);
			expect(alphaAt(image, 2, 2)).toBe(0);
			expect(rgbaAt(image, 3, 3)).toEqual(paletteRgba(7));

			const adminRow = await getUser(admin.user.id);
			expect(adminRow.currentCharges).toBe(30);
			expect(adminRow.pixelsPainted).toBe(4);
			expect(adminRow.droplets).toBe(10);

			// An erase is not painting: no region stats are credited to the admin.
			expect(await prisma.userRegionStats.count({ where: { userId: admin.user.id } })).toBe(0);
		});

		it("commits the erase's summary row and the painters' debit with the paint, before the answer (Batch 4, B-1, B-6)", async () => {
			const tile = nextTile();
			const alliance = await prisma.alliance.create({ data: { name: "Erased Painters", pixelsPainted: 0 } });
			const bob = await createPainter({ currentCharges: 30, maxCharges: 30, allianceId: alliance.id, allianceJoinedAt: new Date() });
			expect((await paint(bob.agent, tile, [5, 6, 7], [1, 1, 2, 2, 3, 3])).body).toEqual({ painted: 3 });
			expect((await prisma.alliance.findUniqueOrThrow({ where: { id: alliance.id } })).pixelsPainted).toBe(3);

			const admin = await createPainter({ role: UserRole.Admin });
			expect((await paint(admin.agent, tile, [0, 0], [1, 1, 2, 2])).body).toEqual({ painted: 2 });
			// No waiting: the old code wrote these in an unawaited background task.
			const [binned] = await prisma.deletedPixel.findMany({ where: { tileX: tile.x, tileY: tile.y }, take: 1 });
			const summary = await prisma.deletionBatch.findUniqueOrThrow({ where: { id: binned!.batchId } });
			expect(summary).toMatchObject({ cause: "erase", deletedBy: admin.user.id, count: 2, minX: tile.x * 1000 + 1, maxX: tile.x * 1000 + 2 });
			expect((await getUser(bob.user.id)).pixelsPainted).toBe(1);
			expect((await prisma.alliance.findUniqueOrThrow({ where: { id: alliance.id } })).pixelsPainted).toBe(1);
			const stats = await prisma.userRegionStats.findMany({ where: { userId: bob.user.id } });
			expect(stats.map(s => s.pixelsPainted)).toEqual([1]);
		});

		it("leaves no summary row for an erase that met no pixel (Batch 4, B-6)", async () => {
			const tile = nextTile();
			const admin = await createPainter({ role: UserRole.Admin });
			const before = await prisma.deletionBatch.count();
			expect((await paint(admin.agent, tile, [0], [7, 7])).body).toEqual({ painted: 1 });
			expect(await prisma.deletionBatch.count()).toBe(before);
			expect(await prisma.deletedPixel.count({ where: { tileX: tile.x, tileY: tile.y } })).toBe(0);
		});


		it("treats an admin request that mixes colour 0 with other colours as a normal charged paint", async () => {
			const tile = nextTile();
			const admin = await createPainter({ role: UserRole.Admin, currentCharges: 30, maxCharges: 30 });
			expect((await paint(admin.agent, tile, [0, 5], [1, 1, 2, 2])).body).toEqual({ painted: 2 });
			const rows = await prisma.pixel.findMany({ where: { tileX: tile.x, tileY: tile.y }, orderBy: { x: "asc" } });
			expect(rows.map(r => [r.x, r.y, r.colorId])).toEqual([[1, 1, 0], [2, 2, 5]]);
			expect(await prisma.deletedPixel.count({ where: { tileX: tile.x, tileY: tile.y } })).toBe(0);
			const row = await getUser(admin.user.id);
			expect(row.currentCharges).toBe(28);
			expect(row.pixelsPainted).toBe(2);
		});
	});

	describe("colour purchase gate", () => {
		it("refuses a paid colour that is not in extraColorsBitmap and writes nothing", async () => {
			const tile = nextTile();
			const { agent: a, user } = await createPainter({ extraColorsBitmap: 0 });
			const res = await paint(a, tile, [32], [1, 1]);
			expect(res.status).toBe(403);
			expect(res.body).toEqual(NOT_PURCHASED);
			expect(await readTile(tile.x, tile.y)).toBeNull();
			expect((await getUser(user.id)).pixelsPainted).toBe(0);
		});

		it("accepts a paid colour whose bit is set", async () => {
			const tile = nextTile();
			const { agent: a } = await createPainter({ extraColorsBitmap: 1 });
			expect((await paint(a, tile, [32], [1, 1])).body).toEqual({ painted: 1 });
			expect(rgbaAt(await tileImage(tile.x, tile.y), 1, 1)).toEqual(paletteRgba(32));
		});

		it("maps colour 63 to the sign bit of the bitmap", async () => {
			const denied = await createPainter({ extraColorsBitmap: 0x7F_FF_FF_FF });
			expect((await paint(denied.agent, nextTile(), [63], [1, 1])).status).toBe(403);
			const allowed = await createPainter({ extraColorsBitmap: -1 });
			expect((await paint(allowed.agent, nextTile(), [63], [1, 1])).body).toEqual({ painted: 1 });
		});

		it("validates coordinates before the colour gate", async () => {
			const { agent: a } = await createPainter({ extraColorsBitmap: 0 });
			const res = await paint(a, nextTile(), [32], [-1, -1]);
			expect(res.status).toBe(400);
			expect(res.body).toEqual(BAD_REQUEST);
		});
	});

	describe("values refused since Batch 3 (D23)", () => {
		it("refuses colour 64 even when bit 0 is set and writes nothing", async () => {
			const tile = nextTile();
			const { agent: a, user } = await createPainter({ extraColorsBitmap: 1, currentCharges: 30, maxCharges: 30 });
			const res = await paint(a, tile, [64], [2, 2]);
			expect(res.status).toBe(400);
			expect(res.body).toEqual(BAD_REQUEST);
			expect(await prisma.pixel.count({ where: { tileX: tile.x, tileY: tile.y } })).toBe(0);
			expect(await readTile(tile.x, tile.y)).toBeNull();
			const row = await getUser(user.id);
			expect(row.pixelsPainted).toBe(0);
			expect(row.currentCharges).toBe(30);
		});

		it("refuses colour 64 when bit 0 is clear", async () => {
			const { agent: a } = await createPainter({ extraColorsBitmap: 0 });
			expect((await paint(a, nextTile(), [64], [2, 2])).status).toBe(400);
		});

		it("answers 400 for a negative colour and creates no tile row", async () => {
			const tile = nextTile();
			const { agent: a, user } = await createPainter();
			const res = await paint(a, tile, [-1], [2, 2]);
			expect(res.status).toBe(400);
			expect(res.body).toEqual(BAD_REQUEST);
			expect(await prisma.pixel.count({ where: { tileX: tile.x, tileY: tile.y } })).toBe(0);
			expect(await readTile(tile.x, tile.y)).toBeNull();
			expect((await getUser(user.id)).pixelsPainted).toBe(0);
		});

		it("answers 400 for a fractional colour id", async () => {
			const tile = nextTile();
			const { agent: a } = await createPainter();
			expect((await paint(a, tile, [1.5], [3, 7])).status).toBe(400);
			expect(await prisma.pixel.count({ where: { tileX: tile.x, tileY: tile.y } })).toBe(0);
		});


		it("answers 400 for a fractional x and writes nothing (Batch 3, BUG-34d)", async () => {
			const tile = nextTile();
			const { agent: a, user } = await createPainter();
			expect((await paint(a, tile, [5], [10.1, 5])).status).toBe(400);
			expect((await paint(a, tile, [5], [10.5, 6])).status).toBe(400);
			expect(await prisma.pixel.count({ where: { tileX: tile.x, tileY: tile.y } })).toBe(0);
			expect(await readTile(tile.x, tile.y)).toBeNull();
			expect((await getUser(user.id)).pixelsPainted).toBe(0);
		});

		it("still accepts integer-valued floats such as 10.0", async () => {
			const tile = nextTile();
			const { agent: a } = await createPainter();
			expect((await paint(a, tile, [5], [10.0, 6])).body).toEqual({ painted: 1 });
			const rows = await prisma.pixel.findMany({ where: { tileX: tile.x, tileY: tile.y } });
			expect(rows.map(r => [r.x, r.y])).toEqual([[10, 6]]);
		});


		it("answers 400 for a negative tile and leaves no stray tile row (Batch 3, D23)", async () => {
			const { agent: a, user } = await createPainter();
			const res = await paint(a, { x: -5, y: 777 }, [5], [1, 1]);
			expect(res.status).toBe(400);
			expect(res.body).toEqual(BAD_REQUEST);
			expect(await readTile(0, 777)).toBeNull();
			expect(await prisma.pixel.count({ where: { tileY: 777 } })).toBe(0);
			expect((await getUser(user.id)).pixelsPainted).toBe(0);
		});

		it("answers 400 for a tile beyond the unsigned smallint range", async () => {
			const { agent: a } = await createPainter();
			const res = await paint(a, { x: 70_000, y: 778 }, [5], [1, 1]);
			expect(res.status).toBe(400);
			expect(res.body).toEqual(BAD_REQUEST);
			expect(await prisma.pixel.count({ where: { tileY: 778 } })).toBe(0);
		});

		it("answers 400 for a tile outside the 2048x2048 world", async () => {
			const { agent: a } = await createPainter();
			for (const x of [2048, 5000]) {
				const res = await paint(a, { x, y: 779 }, [5], [1, 1]);
				expect(res.status).toBe(400);
				expect(res.body).toEqual(BAD_REQUEST);
			}
			expect(await prisma.pixel.count({ where: { tileY: 779 } })).toBe(0);
		});

		it("truncates a fractional tile coordinate in the URL", async () => {
			const { agent: a } = await createPainter();
			const res = await paint(a, { x: "1.5", y: 780 }, [5], [1, 1]);
			expect(res.status).toBe(200);
			expect(await prisma.pixel.count({ where: { tileX: 1, tileY: 780 } })).toBe(1);
		});

	});

	describe("large requests", () => {
		it("paints 1001 pixels through the 500-row insert batches and the 1000-pixel canvas chunks", async () => {
			const tile = nextTile();
			const { agent: a, user } = await createPainter({ currentCharges: 1100, maxCharges: 1100 });
			const colors: number[] = [];
			const coords: number[] = [];
			for (let i = 0; i < 1001; i++) {
				colors.push((i % 31) + 1);
				coords.push(i % 1000, Math.floor(i / 1000));
			}
			const res = await paint(a, tile, colors, coords);
			expect(res.status).toBe(200);
			expect(res.body).toEqual({ painted: 1001 });
			expect(await prisma.pixel.count({ where: { tileX: tile.x, tileY: tile.y } })).toBe(1001);
			const row = await getUser(user.id);
			expect(row.currentCharges).toBeCloseTo(99, 3);
			expect(row.pixelsPainted).toBe(1001);
			const image = await tileImage(tile.x, tile.y);
			expect(rgbaAt(image, 0, 0)).toEqual(paletteRgba(1));
			expect(rgbaAt(image, 999, 0)).toEqual(paletteRgba((999 % 31) + 1));
			expect(rgbaAt(image, 0, 1)).toEqual(paletteRgba((1000 % 31) + 1));
			expect(alphaAt(image, 1, 1)).toBe(0);
		}, 60_000);
	});
});
