import { createCanvas, loadImage } from "@napi-rs/canvas";
import sharp from "sharp";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createUser, ensureRegion, ensureSystemUsers, prisma, resetDb, type TestUserInput } from "../helpers/db.js";
import { PixelService } from "../../src/services/pixel.js";
import { RegionService } from "../../src/services/region.js";
import { COLOR_PALETTE } from "../../src/utils/colors.js";
import { alphaAt, decodePng, ensureTileRow, getUser, NO_RECHARGE_COOLDOWN_MS, paletteRgba, readTile, rgbaAt, TILE_SIZE, type DecodedImage } from "./helpers.js";

/*
 * The tile write path of Phase 3 (audit P-3, P-10, P-11, P-12, P-16, P-43,
 * P-44, S-2): draws of one tile merge and run without the tile row lock,
 * with a check under the lock; renders of a tile without an image run once;
 * the paint transaction books the alliance last. These tests lock that the
 * PNG always shows the colours of the Pixel table and that every paint is
 * charged exactly once.
 */

const LOCAL = { ip: "127.0.0.1" };

type Encoder = { quantizeRaw(data: Uint8ClampedArray): Promise<Buffer> };

async function painterRow(input: TestUserInput & { allianceId?: number } = {}) {
	const { allianceId, ...userInput } = input;
	const created = await createUser(userInput);
	return prisma.user.update({
		where: { id: created.id },
		data: { chargesCooldownMs: NO_RECHARGE_COOLDOWN_MS, ...(allianceId === undefined ? {} : { allianceId }) }
	});
}

let tileCounter = 0;
function tile(): { tileX: number; tileY: number } {
	tileCounter += 1;
	return { tileX: 300 + tileCounter, tileY: 700 };
}

async function storedImage(t: { tileX: number; tileY: number }): Promise<DecodedImage> {
	const row = await readTile(t.tileX, t.tileY);
	expect(row?.imageData).toBeTruthy();
	return await decodePng(row!.imageData!);
}

/** Every pixel of the stored PNG against the Pixel table: palette colour where a row has one, transparent elsewhere. */
async function expectPngMatchesTable(t: { tileX: number; tileY: number }): Promise<number> {
	const image = await storedImage(t);
	const rows = await prisma.pixel.findMany({ where: { season: 0, tileX: t.tileX, tileY: t.tileY }, select: { x: true, y: true, colorId: true } });
	const expected = new Map<number, number>();
	for (const row of rows) {
		if (row.colorId !== 0 && COLOR_PALETTE[row.colorId]) expected.set(row.y * TILE_SIZE + row.x, row.colorId);
	}
	for (let y = 0; y < TILE_SIZE; y++) {
		for (let x = 0; x < TILE_SIZE; x++) {
			const colorId = expected.get(y * TILE_SIZE + x);
			if (colorId === undefined) {
				if (alphaAt(image, x, y) !== 0) throw new Error(`pixel (${x}, ${y}) is painted in the PNG but not in the table`);
			} else {
				expect(rgbaAt(image, x, y), `(${x}, ${y})`).toEqual(paletteRgba(colorId));
			}
		}
	}
	return expected.size;
}

/** A 1000x1000 palette PNG with these pixels, encoded like a stored tile. */
async function tilePng(pixels: { x: number; y: number; colorId: number }[]): Promise<Buffer> {
	const data = Buffer.alloc(TILE_SIZE * TILE_SIZE * 4);
	for (const p of pixels) {
		const [r, g, b] = COLOR_PALETTE[p.colorId]!.rgb;
		data.set([r, g, b, 255], (p.y * TILE_SIZE + p.x) * 4);
	}
	return await sharp(data, { raw: { width: TILE_SIZE, height: TILE_SIZE, channels: 4 } })
		.png({ palette: true, quality: 100, colors: 256, dither: 0, compressionLevel: 8, effort: 4 })
		.toBuffer();
}

async function waitFor(check: () => Promise<boolean>, timeoutMs = 10_000): Promise<void> {
	const until = Date.now() + timeoutMs;
	while (!await check()) {
		if (Date.now() > until) throw new Error("condition not reached");
		await new Promise(resolve => setTimeout(resolve, 20));
	}
}

describe("hot tile write path (Phase 3)", () => {
	beforeAll(async () => {
		await resetDb();
		await ensureSystemUsers();
		await ensureRegion();
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	describe("region lookup of the paint path (audit P-43)", () => {
		it("regionLookup answers like getRegionForCoordinates for every pixel", async () => {
			const regions = new RegionService(prisma);
			await prisma.region.createMany({
				data: [
					{ cityId: 21, name: "North", number: 21, countryId: 2, latitude: 60, longitude: 10, population: 5 },
					{ cityId: 22, name: "South", number: 22, countryId: 3, latitude: -30, longitude: -60, population: 5 }
				]
			});
			const lookup = await regions.regionLookup();
			for (const [tx, ty] of [[1024, 1024], [0, 0], [2047, 2047], [1100, 600], [700, 1300]] as const) {
				for (const [x, y] of [[0, 0], [999, 999], [500, 1], [3, 777]] as const) {
					expect(lookup([tx, ty], [x, y])).toEqual(await regions.getRegionForCoordinates([tx, ty], [x, y]));
				}
			}
		});
	});

	describe("parallel paints on one tile (audit P-3)", () => {
		it("never loses a pixel in the PNG and charges every paint exactly once", async () => {
			const service = new PixelService(prisma);
			const encoder = vi.spyOn(service as unknown as Encoder, "quantizeRaw");
			const t = tile();
			const painters = await Promise.all(Array.from({ length: 12 }, () => painterRow({ currentCharges: 100, maxCharges: 100, droplets: 0 })));
			const paintsPerPainter = 4;
			await Promise.all(painters.map(async (painter, i) => {
				for (let k = 0; k < paintsPerPainter; k++) {
					// One pixel of its own and one pixel that all painters fight over.
					const colors = [1 + ((i + k) % 31), 1 + ((i * 7 + k) % 31)];
					const coords = [10 + i, 20 + k, 50, 50 + k];
					expect(await service.paintPixels({ userId: painter.id, ...LOCAL }, { ...t, colors, coords })).toEqual({ painted: 2 });
				}
			}));
			for (const painter of painters) {
				const after = await getUser(painter.id);
				expect(after).toMatchObject({ pixelsPainted: 2 * paintsPerPainter, droplets: 2 * paintsPerPainter });
				// A recharge sliver of ~1e-8 per paint can accrue.
				expect(after.currentCharges).toBeCloseTo(100 - 2 * paintsPerPainter, 5);
			}
			expect(await prisma.pixel.count({ where: { tileX: t.tileX, tileY: t.tileY } })).toBe(12 * paintsPerPainter + paintsPerPainter);
			expect(await expectPngMatchesTable(t)).toBe(12 * paintsPerPainter + paintsPerPainter);
			// 48 paints, fewer encodes: waiting draws were merged.
			expect(encoder.mock.calls.length).toBeLessThan(12 * paintsPerPainter);
		});

		it("draws the paints that commit while a draw runs in ONE merged draw", async () => {
			const service = new PixelService(prisma);
			const t = tile();
			const painters = await Promise.all(Array.from({ length: 6 }, () => painterRow({ currentCharges: 30, maxCharges: 30 })));
			// The tile has an image, so the held draw is the unlocked one and holds no lock.
			await service.paintPixels({ userId: painters[0]!.id, ...LOCAL }, { ...t, colors: [4], coords: [500, 500] });
			let releaseFirst!: () => void;
			const firstHeld = new Promise<void>(resolve => {
				releaseFirst = resolve;
			});
			let firstStarted = false;
			const encoder = vi.spyOn(service as unknown as Encoder, "quantizeRaw");
			const original = (PixelService.prototype as unknown as Encoder).quantizeRaw;
			encoder.mockImplementation(async function (this: unknown, data: Uint8ClampedArray) {
				if (!firstStarted) {
					firstStarted = true;
					await firstHeld;
				}
				return await original.call(this, data);
			});

			const first = service.paintPixels({ userId: painters[0]!.id, ...LOCAL }, { ...t, colors: [5], coords: [0, 0] });
			await waitFor(async () => firstStarted);
			const rest = painters.slice(1)
				.map((painter, i) => service.paintPixels({ userId: painter.id, ...LOCAL }, { ...t, colors: [6 + i], coords: [i + 1, 0] }));
			// All five paints committed and wait for the PNG.
			await waitFor(async () => (await prisma.pixel.count({ where: { tileX: t.tileX, tileY: t.tileY } })) === 7);
			await new Promise(resolve => setTimeout(resolve, 100));
			releaseFirst();
			expect(await Promise.all([first, ...rest])).toEqual(Array.from({ length: 6 }, () => ({ painted: 1 })));
			// The held draw and one merged draw for the other five paints.
			expect(encoder).toHaveBeenCalledTimes(2);
			expect(await expectPngMatchesTable(t)).toBe(7);
		});

		it("marks the overview pyramid dirty after a merged draw", async () => {
			const service = new PixelService(prisma);
			const t = tile();
			const painter = await painterRow({ currentCharges: 30, maxCharges: 30 });
			await prisma.overviewTile.create({ data: { season: 0, level: 1, x: t.tileX >> 1, y: t.tileY >> 1, version: 3, renderedVersion: 3 } });
			await service.paintPixels({ userId: painter.id, ...LOCAL }, { ...t, colors: [5], coords: [1, 1] });
			const row = await prisma.overviewTile.findUniqueOrThrow({ where: { season_level_x_y: { season: 0, level: 1, x: t.tileX >> 1, y: t.tileY >> 1 } } });
			expect(row.version).toBeGreaterThan(row.renderedVersion);
		});
	});

	describe("the check under the tile lock (audit P-3, B-8)", () => {
		it("draws again under the lock when another writer stored a new image after the unlocked read", async () => {
			const service = new PixelService(prisma);
			const t = tile();
			const painter = await painterRow({ currentCharges: 30, maxCharges: 30 });
			await service.paintPixels({ userId: painter.id, ...LOCAL }, { ...t, colors: [5], coords: [1, 1] });

			// The foreign image keeps (1, 1) and adds a marker at (7, 7) that no row explains.
			const foreign = await tilePng([{ x: 1, y: 1, colorId: 5 }, { x: 7, y: 7, colorId: 9 }]);
			const original = (PixelService.prototype as unknown as Encoder).quantizeRaw;
			let injected = false;
			const encoder = vi.spyOn(service as unknown as Encoder, "quantizeRaw").mockImplementation(async function (this: unknown, data: Uint8ClampedArray) {
				if (!injected) {
					injected = true;
					await prisma.$executeRaw`UPDATE Tile SET imageData = ${foreign} WHERE season = 0 AND x = ${t.tileX} AND y = ${t.tileY}`;
				}
				return await original.call(this, data);
			});
			await service.paintPixels({ userId: painter.id, ...LOCAL }, { ...t, colors: [12], coords: [3, 3] });
			// Unlocked encode, then the encode of the draw under the lock.
			expect(encoder).toHaveBeenCalledTimes(2);
			const image = await storedImage(t);
			expect(rgbaAt(image, 1, 1)).toEqual(paletteRgba(5));
			expect(rgbaAt(image, 7, 7)).toEqual(paletteRgba(9));
			expect(rgbaAt(image, 3, 3)).toEqual(paletteRgba(12));
		});

		it("draws the table colour when a paint of the same pixel committed after the unlocked colour read", async () => {
			const service = new PixelService(prisma);
			const t = tile();
			const alice = await painterRow({ currentCharges: 30, maxCharges: 30 });
			const bob = await painterRow({ currentCharges: 30, maxCharges: 30 });
			await service.paintPixels({ userId: alice.id, ...LOCAL }, { ...t, colors: [5], coords: [1, 1] });

			const original = (PixelService.prototype as unknown as Encoder).quantizeRaw;
			let injected = false;
			vi.spyOn(service as unknown as Encoder, "quantizeRaw").mockImplementation(async function (this: unknown, data: Uint8ClampedArray) {
				if (!injected) {
					injected = true;
					// Bob's paint of (4, 4) commits in another process; its draw has not run yet.
					await prisma.pixel.update({
						where: { season_tileX_tileY_x_y: { season: 0, tileX: t.tileX, tileY: t.tileY, x: 4, y: 4 } },
						data: { colorId: 20, paintedBy: bob.id }
					});
				}
				return await original.call(this, data);
			});
			await service.paintPixels({ userId: alice.id, ...LOCAL }, { ...t, colors: [7], coords: [4, 4] });
			expect(rgbaAt(await storedImage(t), 4, 4)).toEqual(paletteRgba(20));
			await expectPngMatchesTable(t);
		});

		it("renders the whole tile from the table when a draw finds the stored image reset (audit D28, P-11)", async () => {
			const service = new PixelService(prisma);
			const t = tile();
			const painter = await painterRow({ currentCharges: 30, maxCharges: 30 });
			await service.paintPixels({ userId: painter.id, ...LOCAL }, { ...t, colors: [5, 6, 7], coords: [1, 1, 2, 2, 3, 3] });
			await prisma.tile.updateMany({ where: { season: 0, x: t.tileX, y: t.tileY }, data: { imageData: null } });
			await service.paintPixels({ userId: painter.id, ...LOCAL }, { ...t, colors: [8], coords: [4, 4] });
			// Before Phase 3 the draw painted (4, 4) onto an empty image and dropped the other three pixels.
			expect(await expectPngMatchesTable(t)).toBe(4);
		});
	});

	describe("tiles without a stored image (audit P-11)", () => {
		it("renders once for concurrent readers and stores the image", async () => {
			const service = new PixelService(prisma);
			const t = tile();
			const painter = await painterRow();
			await ensureTileRow(t.tileX, t.tileY);
			await prisma.pixel.createMany({
				data: [
					{ season: 0, tileX: t.tileX, tileY: t.tileY, x: 1, y: 1, colorId: 5, paintedBy: painter.id },
					{ season: 0, tileX: t.tileX, tileY: t.tileY, x: 2, y: 2, colorId: 0, paintedBy: painter.id },
					{ season: 0, tileX: t.tileX, tileY: t.tileY, x: 3, y: 3, colorId: 99, paintedBy: painter.id }
				]
			});
			const encoder = vi.spyOn(service as unknown as Encoder, "quantizeRaw");
			const results = await Promise.all(Array.from({ length: 5 }, () => service.getTileImage(t.tileX, t.tileY)));
			expect(encoder).toHaveBeenCalledTimes(1);
			for (const result of results) {
				expect(Buffer.compare(result.buffer, results[0]!.buffer)).toBe(0);
				expect(result.updatedAt.getTime()).toBe(results[0]!.updatedAt.getTime());
			}
			const stored = await readTile(t.tileX, t.tileY);
			expect(Buffer.compare(stored!.imageData!, results[0]!.buffer)).toBe(0);
			const image = await decodePng(results[0]!.buffer);
			expect(rgbaAt(image, 1, 1)).toEqual(paletteRgba(5));
			expect(alphaAt(image, 2, 2)).toBe(0);
			expect(alphaAt(image, 3, 3)).toBe(0);
		});

		it("returns the image that another writer stored while the render waited for the tile lock", async () => {
			const service = new PixelService(prisma);
			const t = tile();
			const painter = await painterRow();
			await ensureTileRow(t.tileX, t.tileY);
			await prisma.pixel.create({ data: { season: 0, tileX: t.tileX, tileY: t.tileY, x: 1, y: 1, colorId: 5, paintedBy: painter.id } });
			const marker = await tilePng([{ x: 9, y: 9, colorId: 12 }]);
			const encoder = vi.spyOn(service as unknown as Encoder, "quantizeRaw");

			let reading!: Promise<{ buffer: Buffer; updatedAt: Date }>;
			await prisma.$transaction(async (tx) => {
				await tx.$queryRaw`SELECT id FROM Tile WHERE season = 0 AND x = ${t.tileX} AND y = ${t.tileY} FOR UPDATE`;
				reading = service.getTileImage(t.tileX, t.tileY);
				// The reader saw no image and now waits for the lock this transaction holds.
				await new Promise(resolve => setTimeout(resolve, 300));
				await tx.$executeRaw`UPDATE Tile SET imageData = ${marker} WHERE season = 0 AND x = ${t.tileX} AND y = ${t.tileY}`;
			}, { timeout: 10_000 });
			const result = await reading;
			expect(Buffer.compare(result.buffer, marker)).toBe(0);
			expect(encoder).not.toHaveBeenCalled();
		});
	});

	describe("renders without the canvas round trip (audit P-44, S-2)", () => {
		/** updatePixelTile before P-44: canvas ImageData, canvas PNG, then the palette encoder. */
		async function canvasRender(pixels: { x: number; y: number; colorId: number }[]): Promise<Buffer> {
			const canvas = createCanvas(TILE_SIZE, TILE_SIZE);
			const ctx = canvas.getContext("2d");
			const imageData = ctx.createImageData(TILE_SIZE, TILE_SIZE);
			for (const pixel of pixels) {
				const color = COLOR_PALETTE[pixel.colorId];
				if (!color || pixel.colorId === 0) continue;
				const index = (pixel.y * TILE_SIZE + pixel.x) * 4;
				imageData.data.set([...color.rgb, 255], index);
			}
			ctx.putImageData(imageData, 0, 0);
			return await sharp(canvas.toBuffer("image/png"))
				.png({ palette: true, quality: 100, colors: 256, dither: 0, compressionLevel: 8, effort: 4 })
				.toBuffer();
		}

		/** Same look: equal RGBA where opaque, alpha 0 where transparent. */
		function expectSameLook(a: DecodedImage, b: DecodedImage): void {
			expect(a.width).toBe(b.width);
			expect(a.height).toBe(b.height);
			for (let i = 0; i < a.data.length; i += 4) {
				if (a.data[i + 3] === 0 && b.data[i + 3] === 0) continue;
				if (a.data[i] !== b.data[i] || a.data[i + 1] !== b.data[i + 1] || a.data[i + 2] !== b.data[i + 2] || a.data[i + 3] !== b.data[i + 3]) {
					throw new Error(`pixel ${i / 4} differs: ${[...a.data.subarray(i, i + 4)].join(",")} vs ${[...b.data.subarray(i, i + 4)].join(",")}`);
				}
			}
		}

		function everyColour(): { x: number; y: number; colorId: number }[] {
			const pixels: { x: number; y: number; colorId: number }[] = [];
			for (let colorId = 0; colorId < 64; colorId++) {
				for (let k = 0; k < 40; k++) pixels.push({ x: (colorId * 13 + k * 17) % TILE_SIZE, y: (colorId * 31 + k * 7) % TILE_SIZE, colorId });
			}
			pixels.push({ x: 999, y: 999, colorId: 99 });
			// One entry per coordinate, the last one wins (as in the table).
			return [...new Map(pixels.map(p => [p.y * TILE_SIZE + p.x, p])).values()];
		}

		it("updatePixelTile stores the same pixels as the canvas render", async () => {
			const service = new PixelService(prisma);
			const t = tile();
			const painter = await painterRow();
			await ensureTileRow(t.tileX, t.tileY);
			const pixels = everyColour();
			await prisma.pixel.createMany({ data: pixels.map(p => ({ season: 0, tileX: t.tileX, tileY: t.tileY, ...p, paintedBy: painter.id })) });
			const { buffer } = await service.updatePixelTile(t.tileX, t.tileY);
			expectSameLook(await decodePng(buffer), await decodePng(await canvasRender(pixels)));
		});

		it("a draw decoded with sharp gives the same pixels as the canvas decode", async () => {
			const service = new PixelService(prisma);
			const t = tile();
			const painter = await painterRow();
			await ensureTileRow(t.tileX, t.tileY);
			const pixels = everyColour();
			await prisma.pixel.createMany({ data: pixels.map(p => ({ season: 0, tileX: t.tileX, tileY: t.tileY, ...p, paintedBy: painter.id })) });
			const base = await canvasRender(pixels);
			await prisma.$executeRaw`UPDATE Tile SET imageData = ${base} WHERE season = 0 AND x = ${t.tileX} AND y = ${t.tileY}`;
			// Repaint some pixels in the table, then draw them (and one coordinate without a row).
			const changed = pixels.slice(0, 50)
				.map((p, i) => ({ ...p, colorId: (p.colorId + 1 + i) % 64 }));
			for (const p of changed) {
				await prisma.pixel.update({ where: { season_tileX_tileY_x_y: { season: 0, tileX: t.tileX, tileY: t.tileY, x: p.x, y: p.y } }, data: { colorId: p.colorId } });
			}
			const free = { x: 998, y: 997, colorId: 5 };
			expect(await prisma.pixel.count({ where: { tileX: t.tileX, tileY: t.tileY, x: free.x, y: free.y } })).toBe(0);
			const drawn = [...changed, free];
			await service.drawPixelsToTile(drawn, t.tileX, t.tileY);

			// The draw before S-2: canvas decode of the stored PNG, table colours, same encoder.
			const canvas = createCanvas(TILE_SIZE, TILE_SIZE);
			const ctx = canvas.getContext("2d");
			ctx.drawImage(await loadImage(base), 0, 0);
			const reference = ctx.getImageData(0, 0, TILE_SIZE, TILE_SIZE);
			const rows = await prisma.pixel.findMany({ where: { tileX: t.tileX, tileY: t.tileY }, select: { x: true, y: true, colorId: true } });
			const table = new Map(rows.map(p => [p.y * TILE_SIZE + p.x, p.colorId]));
			for (const p of drawn) {
				const colorId = table.get(p.y * TILE_SIZE + p.x) ?? 0;
				const color = COLOR_PALETTE[colorId];
				if (!color) continue;
				reference.data.set([...color.rgb, colorId === 0 ? 0 : 255], (p.y * TILE_SIZE + p.x) * 4);
			}
			const expected = await sharp(Buffer.from(reference.data.buffer), { raw: { width: TILE_SIZE, height: TILE_SIZE, channels: 4 } })
				.png({ palette: true, quality: 100, colors: 256, dither: 0, compressionLevel: 8, effort: 4 })
				.toBuffer();
			expectSameLook(await storedImage(t), await decodePng(expected));
		});
	});

	describe("paint transaction (audit P-10, P-16, P-43)", () => {
		it("parallel paints of one alliance's members add up in the alliance counter", async () => {
			const service = new PixelService(prisma);
			const alliance = await prisma.alliance.create({ data: { name: "Hot Tile Club" } });
			const before = alliance.updatedAt;
			const t = tile();
			const members = await Promise.all(Array.from({ length: 6 }, () => painterRow({ currentCharges: 30, maxCharges: 30, allianceId: alliance.id })));
			await Promise.all(members.map(async (member, i) => {
				for (let k = 0; k < 3; k++) {
					await service.paintPixels({ userId: member.id, ...LOCAL }, { ...t, colors: [5, 6], coords: [i, k, 100 + i, k] });
				}
			}));
			const after = await prisma.alliance.findUniqueOrThrow({ where: { id: alliance.id } });
			expect(after.pixelsPainted).toBe(6 * 3 * 2);
			expect(after.updatedAt.getTime()).toBeGreaterThanOrEqual(before.getTime());
			const stats = await prisma.userRegionStats.aggregate({ where: { allianceId: alliance.id }, _sum: { pixelsPainted: true } });
			expect(stats._sum.pixelsPainted).toBe(36);
		});

		it("uses the user row the caller read and reads none of its own", async () => {
			const service = new PixelService(prisma);
			const painter = await painterRow({ currentCharges: 30, maxCharges: 30 });
			const row = await service.getPaintUser(painter.id);
			expect(row).toMatchObject({ id: painter.id, banned: false, maxCharges: 30, currentCharges: 30 });
			expect(row).not.toHaveProperty("passwordHash");
			expect(row).not.toHaveProperty("picture");
			const read = vi.spyOn(prisma.user, "findUnique");
			expect(await service.paintPixels({ userId: painter.id, ...LOCAL }, { ...tile(), colors: [5], coords: [1, 1] }, 0, row!)).toEqual({ painted: 1 });
			expect(read).not.toHaveBeenCalled();
			// A row of another user is not trusted: the paint reads its own.
			const other = await painterRow();
			expect(await service.paintPixels({ userId: painter.id, ...LOCAL }, { ...tile(), colors: [5], coords: [1, 1] }, 0, (await service.getPaintUser(other.id))!)).toEqual({ painted: 1 });
			expect(read).toHaveBeenCalledTimes(2);
			expect((await getUser(painter.id)).currentCharges).toBeCloseTo(28, 5);
		});

	});

	describe("pixel info (audit P-12)", () => {
		it("area mode gives the same entries as the full-row read before P-12", async () => {
			const service = new PixelService(prisma);
			const t = tile();
			await ensureTileRow(t.tileX, t.tileY);
			const alliance = await prisma.alliance.create({ data: { name: "Info Area" } });
			const a = await painterRow({ allianceId: alliance.id });
			const b = await painterRow({ banned: true });
			await prisma.user.update({ where: { id: a.id }, data: { nickname: "Ace", equippedFlag: 3, picture: "https://example.test/a.png", discord: "ace", discordUserId: "123" } });
			await prisma.pixel.createMany({
				data: [
					{ season: 0, tileX: t.tileX, tileY: t.tileY, x: 0, y: 0, colorId: 5, paintedBy: a.id },
					{ season: 0, tileX: t.tileX, tileY: t.tileY, x: 3, y: 0, colorId: 6, paintedBy: b.id },
					{ season: 0, tileX: t.tileX, tileY: t.tileY, x: 1, y: 2, colorId: 7, paintedBy: a.id },
					{ season: 0, tileX: t.tileX, tileY: t.tileY, x: 9, y: 9, colorId: 7, paintedBy: b.id }
				]
			});
			const area = { x0: 0, y0: 0, x1: 4, y1: 3 };
			const result = await service.getPixelInfo({ season: 0, tileX: t.tileX, tileY: t.tileY, ...area });

			// The read before P-12.
			const rows = await prisma.pixel.findMany({
				where: { season: 0, tileX: t.tileX, tileY: t.tileY, x: { gte: area.x0, lte: area.x1 }, y: { gte: area.y0, lte: area.y1 } },
				include: { user: { include: { alliance: true } } }
			});
			const byCell = new Map(rows.map(row => [`${row.x},${row.y}`, row]));
			const expected: unknown[] = [];
			for (let y = area.y0; y <= area.y1; y++) {
				for (let x = area.x0; x <= area.x1; x++) {
					const pixel = byCell.get(`${x},${y}`);
					expected.push(pixel
						? {
							id: pixel.user.id,
							name: pixel.user.nickname || pixel.user.name,
							allianceId: pixel.user.allianceId || 0,
							allianceName: pixel.user.alliance?.name || "",
							equippedFlag: pixel.user.equippedFlag,
							picture: pixel.user.picture,
							discord: pixel.user.discord,
							discordUserId: pixel.user.discordUserId
						}
						: { id: 0 });
				}
			}
			expect(result.paintedBy).toEqual(expected);
			expect(result.paintedBy).toHaveLength(20);
		});
	});
});
