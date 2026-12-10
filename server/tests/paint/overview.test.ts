import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import sharp from "sharp";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { agent } from "../helpers/app.js";
import { createUser, ensureRegion, ensureSystemUsers, prisma, resetDb } from "../helpers/db.js";
import { EMPTY_TILE_PNG, getOverviewTile, markOverviewDirty, MAX_OVERVIEW_LEVEL, OVERVIEW_TTL_MS, OVERVIEW_WAIT_MS, overviewWait, validateOverviewCoords } from "../../src/services/overview.js";
import { PixelService } from "../../src/services/pixel.js";
import { COLOR_PALETTE } from "../../src/utils/colors.js";
import { alphaAt, decodePng, ensureTileRow, isFullyTransparent, paletteRgba, rgbaAt, TILE_SIZE } from "./helpers.js";

const BAD_REQUEST = { error: "Bad Request", status: 400 };

type Rgba = [number, number, number, number];

/** The average of opaque colours in linear light, as the overview downsample mixes a block. */
function mix(...colors: Rgba[]): Rgba {
	const toLinear = (v: number) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
	const toSrgb = (c: number) => Math.round((c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055) * 255);
	const channel = (i: number) => toSrgb(colors.reduce((sum, color) => sum + toLinear(color[i]!), 0) / colors.length);
	return [channel(0), channel(1), channel(2), 255];
}

/**
 * How far one channel may sit from the reference in a tile of more than 256
 * colours: the stored PNG holds 256, so the encoder merges the rarest ones
 * into a neighbour. A tile of up to 256 colours is exact (the tests above).
 */
const PURE_SLACK = 48;
const MIXED_SLACK = 48;

/** Each channel within 2 of the expected colour: the downsample rounds once per level. */
function expectColor(actual: Rgba, expected: Rgba): void {
	for (let i = 0; i < 4; i++) expect(Math.abs(actual[i]! - expected[i]!), `channel ${i} of ${actual.join(",")} vs ${expected.join(",")}`).toBeLessThanOrEqual(2);
}

describe("the empty tile and the canvas library", () => {
	it("the empty tile is the file @napi-rs/canvas wrote, byte for byte", () => {
		expect(EMPTY_TILE_PNG.length).toBe(3986);
		expect(createHash("sha256").update(EMPTY_TILE_PNG)
			.digest("hex")).toBe("5899b516225b2c9294c39978783564f957886ae7e058c52268eb0d475fec62b8");
	});

	it("the empty tile is a TILE_SIZE square with every pixel transparent", async () => {
		const image = await decodePng(EMPTY_TILE_PNG);
		expect([image.width, image.height]).toEqual([TILE_SIZE, TILE_SIZE]);
		expect(isFullyTransparent(image)).toBe(true);
	});

	it("the server does not depend on @napi-rs/canvas (its prebuilt binary needs AVX)", () => {
		const manifest = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as { dependencies: Record<string, string>; devDependencies: Record<string, string> };
		expect(Object.keys({ ...manifest.dependencies, ...manifest.devDependencies })).not.toContain("@napi-rs/canvas");
		// A checkout does not always have both lockfiles (the public repository ships one).
		for (const lock of ["package-lock.json", "pnpm-lock.yaml"]) {
			const file = new URL(`../../${lock}`, import.meta.url);
			if (existsSync(file)) expect(readFileSync(file, "utf8"), lock).not.toContain("@napi-rs/canvas");
		}
	});
});

describe("services/overview", () => {
	describe("validateOverviewCoords", () => {
		it("accepts levels 1..MAX_OVERVIEW_LEVEL only", () => {
			expect(MAX_OVERVIEW_LEVEL).toBe(7);
			expect(validateOverviewCoords(0, 0, 0)).toBe(false);
			expect(validateOverviewCoords(1, 0, 0)).toBe(true);
			expect(validateOverviewCoords(7, 0, 0)).toBe(true);
			expect(validateOverviewCoords(8, 0, 0)).toBe(false);
			expect(validateOverviewCoords(1.5, 0, 0)).toBe(false);
			expect(validateOverviewCoords(Number.NaN, 0, 0)).toBe(false);
		});

		it("bounds x and y by ceil(2048 / 2^level)", () => {
			expect(validateOverviewCoords(1, 1023, 1023)).toBe(true);
			expect(validateOverviewCoords(1, 1024, 0)).toBe(false);
			expect(validateOverviewCoords(1, 0, 1024)).toBe(false);
			expect(validateOverviewCoords(7, 15, 15)).toBe(true);
			expect(validateOverviewCoords(7, 16, 0)).toBe(false);
			expect(validateOverviewCoords(3, 255, 255)).toBe(true);
			expect(validateOverviewCoords(3, 256, 0)).toBe(false);
		});

		it("rejects negative and non-integer positions", () => {
			expect(validateOverviewCoords(1, -1, 0)).toBe(false);
			expect(validateOverviewCoords(1, 0, -1)).toBe(false);
			expect(validateOverviewCoords(1, 0.5, 0)).toBe(false);
			expect(validateOverviewCoords(1, 0, Number.NaN)).toBe(false);
		});
	});

	describe("GET /files/:season/overview/:level/:x/:y.png", () => {
		let painterId: number;

		beforeAll(async () => {
			await resetDb();
			await ensureSystemUsers();
			await ensureRegion();
			painterId = (await createUser()).id;
			await ensureTileRow(1024, 1024);
			await ensureTileRow(1025, 1024);
			await prisma.pixel.createMany({
				data: [
					{ season: 0, tileX: 1024, tileY: 1024, x: 0, y: 0, colorId: 5, paintedBy: painterId },
					{ season: 0, tileX: 1024, tileY: 1024, x: 1, y: 0, colorId: 7, paintedBy: painterId },
					{ season: 0, tileX: 1024, tileY: 1024, x: 5, y: 5, colorId: 0, paintedBy: painterId },
					{ season: 0, tileX: 1025, tileY: 1024, x: 999, y: 0, colorId: 12, paintedBy: painterId }
				]
			});
			// Since Batch 6 (P6) the pyramid is built from the tile PNGs, not the Pixel table.
			const service = new PixelService(prisma);
			await service.updatePixelTile(1024, 1024);
			await service.updatePixelTile(1025, 1024);
		});

		it("rejects a bad season, level or position", async () => {
			const a = await agent();
			for (const url of [
				"/files/s1/overview/1/0/0.png",
				"/files/s0/overview/0/0/0.png",
				"/files/s0/overview/8/0/0.png",
				"/files/s0/overview/x/0/0.png",
				"/files/s0/overview/1/1024/0.png",
				"/files/s0/overview/1/0/-1.png",
				"/files/s0/overview/7/16/0.png"
			]) {
				const res = await a.get(url);
				expect(res.status, url).toBe(400);
				expect(res.body, url).toEqual(BAD_REQUEST);
			}
		});

		it("serves a transparent 1000x1000 PNG with public caching for an empty area, and stores no row (audit 2026-12 #2)", async () => {
			const res = await (await agent()).get("/files/s0/overview/2/0/0.png");
			expect(res.status).toBe(200);
			expect(res.headers["content-type"]).toBe("image/png");
			expect(res.headers["cache-control"]).toBe("public, max-age=60");
			// Same date as an empty native tile (PixelService.EMPTY_TILE_DATE).
			expect(new Date(res.headers["last-modified"]!).getTime()).toBe(0);
			const image = await decodePng(res.body as Buffer);
			expect(image.width).toBe(1000);
			expect(image.height).toBe(1000);
			expect(isFullyTransparent(image)).toBe(true);
			// Anonymous requests for empty coordinates must not grow the table.
			expect(await prisma.overviewTile.count({ where: { season: 0, level: 2, x: 0, y: 0 } })).toBe(0);
		});

		it("paints one output pixel per painted block in the average colour of its painted pixels and ignores colour 0", async () => {
			const res = await (await agent()).get("/files/s0/overview/1/512/512.png");
			expect(res.status).toBe(200);
			const image = await decodePng(res.body as Buffer);
			// White and red share the block: a light red, brighter than the plain sRGB mean.
			const mixed = mix(paletteRgba(5), paletteRgba(7));
			expectColor(rgbaAt(image, 0, 0), mixed);
			expect(mixed[1]).toBeGreaterThan((paletteRgba(5)[1] + paletteRgba(7)[1]) / 2 + 20);
			// A lone pixel keeps its exact colour at full strength.
			expect(alphaAt(image, 1, 0)).toBe(0);
			expect(rgbaAt(image, 999, 0)).toEqual(paletteRgba(12));
			expect(alphaAt(image, 2, 2)).toBe(0);
		});

		it("covers 128x128 world pixels per output pixel at level 7", async () => {
			const res = await (await agent()).get("/files/s0/overview/7/8/8.png");
			expect(res.status).toBe(200);
			const image = await decodePng(res.body as Buffer);
			expectColor(rgbaAt(image, 0, 0), mix(paletteRgba(5), paletteRgba(7)));
			expect(rgbaAt(image, 15, 0)).toEqual(paletteRgba(12));
			expect(alphaAt(image, 1, 0)).toBe(0);
		});

		it("accepts the last valid position of a level", async () => {
			const res = await (await agent()).get("/files/s0/overview/7/15/15.png");
			expect(res.status).toBe(200);
		});

		it("serves the cached tile while nothing marked it dirty, even after a direct row insert", async () => {
			// The age limit is a one-day safety net; it was 60 s, then one hour.
			expect(OVERVIEW_TTL_MS).toBe(86_400_000);
			const first = await (await agent()).get("/files/s0/overview/1/512/512.png");
			await prisma.pixel.create({ data: { season: 0, tileX: 1024, tileY: 1024, x: 10, y: 10, colorId: 3, paintedBy: painterId } });
			const second = await (await agent()).get("/files/s0/overview/1/512/512.png");
			expect(Buffer.compare(first.body as Buffer, second.body as Buffer)).toBe(0);
			expect(alphaAt(await decodePng(second.body as Buffer), 5, 5)).toBe(0);
		});

		it("re-renders as soon as the native tile is redrawn: every ancestor is marked dirty (Batch 6, P6)", async () => {
			const before = await prisma.overviewTile.findUniqueOrThrow({ where: { season_level_x_y: { season: 0, level: 1, x: 512, y: 512 } } });
			await new PixelService(prisma).updatePixelTile(1024, 1024);
			const marked = await prisma.overviewTile.findUniqueOrThrow({ where: { season_level_x_y: { season: 0, level: 1, x: 512, y: 512 } } });
			expect(marked.version).toBe(before.version + 1);
			expect(marked.renderedVersion).toBe(before.renderedVersion);
			const top = await prisma.overviewTile.findUniqueOrThrow({ where: { season_level_x_y: { season: 0, level: 7, x: 8, y: 8 } } });
			expect(top.version).toBeGreaterThan(top.renderedVersion);

			const res = await (await agent()).get("/files/s0/overview/1/512/512.png");
			expect(res.status).toBe(200);
			expect(rgbaAt(await decodePng(res.body as Buffer), 5, 5)).toEqual(paletteRgba(3));
			const rendered = await prisma.overviewTile.findUniqueOrThrow({ where: { season_level_x_y: { season: 0, level: 1, x: 512, y: 512 } } });
			expect(rendered.renderedVersion).toBe(rendered.version);

			// Level 7 is rebuilt from its children on its next request.
			const level7 = await (await agent()).get("/files/s0/overview/7/8/8.png");
			// The new grey pixel sits in its own block up to level 3 and joins the white/red block at level 4.
			expectColor(rgbaAt(await decodePng(level7.body as Buffer), 0, 0), mix(mix(paletteRgba(5), paletteRgba(7)), paletteRgba(3)));
			const topAfter = await prisma.overviewTile.findUniqueOrThrow({ where: { season_level_x_y: { season: 0, level: 7, x: 8, y: 8 } } });
			expect(topAfter.renderedVersion).toBe(topAfter.version);
		});

		it("markOverviewDirty touches only existing rows above the tile", async () => {
			await prisma.overviewTile.deleteMany({ where: { level: 3 } });
			await markOverviewDirty(prisma, 0, 1024, 1024);
			expect(await prisma.overviewTile.count({ where: { level: 3 } })).toBe(0);
			const level1 = await prisma.overviewTile.findUniqueOrThrow({ where: { season_level_x_y: { season: 0, level: 1, x: 512, y: 512 } } });
			expect(level1.version).toBe(level1.renderedVersion + 1);
			const other = await prisma.overviewTile.findUnique({ where: { season_level_x_y: { season: 0, level: 2, x: 0, y: 0 } } });
			expect(other?.version).toBe(other?.renderedVersion);
		});

		it("coalesces concurrent requests for one stale tile into a single render", async () => {
			await markOverviewDirty(prisma, 0, 1024, 1024);
			const update = vi.spyOn(prisma.overviewTile, "update");
			const results = await Promise.all(Array.from({ length: 5 }, () => getOverviewTile(prisma, 1, 512, 512)));
			expect(update).toHaveBeenCalledTimes(1);
			update.mockRestore();
			for (const r of results) expect(Buffer.compare(r.buffer, results[0]!.buffer)).toBe(0);
		});

		it("re-renders once the cached row is older than the TTL (safety net)", async () => {
			await prisma.$executeRawUnsafe("UPDATE OverviewTile SET updatedAt = '2020-01-01 00:00:00' WHERE season = 0 AND level = 1 AND x = 512 AND y = 512");
			const res = await (await agent()).get("/files/s0/overview/1/512/512.png");
			expect(res.status).toBe(200);
			const row = await prisma.overviewTile.findUniqueOrThrow({ where: { season_level_x_y: { season: 0, level: 1, x: 512, y: 512 } } });
			expect(row.updatedAt.getFullYear()).not.toBe(2020);
		});

		it("getOverviewTile returns the buffer and the row's updatedAt", async () => {
			const result = await getOverviewTile(prisma, 1, 512, 512);
			const row = await prisma.overviewTile.findUniqueOrThrow({ where: { season_level_x_y: { season: 0, level: 1, x: 512, y: 512 } } });
			expect(Buffer.compare(result.buffer, Buffer.from(row.imageData!))).toBe(0);
			expect(result.updatedAt.getTime()).toBe(row.updatedAt.getTime());
		});
	});

	describe("native tiles without a stored image (Batch 4, B-10)", () => {
		let painterId: number;

		beforeAll(async () => {
			painterId = (await createUser()).id;
		});

		it("renders a level-1 tile whose native tiles have no image from their pixels, and stores those images", async () => {
			await ensureTileRow(1500, 1500);
			await ensureTileRow(1501, 1500);
			await prisma.pixel.createMany({
				data: [
					{ season: 0, tileX: 1500, tileY: 1500, x: 0, y: 0, colorId: 5, paintedBy: painterId },
					{ season: 0, tileX: 1501, tileY: 1500, x: 0, y: 0, colorId: 12, paintedBy: painterId }
				]
			});
			const res = await (await agent()).get("/files/s0/overview/1/750/750.png");
			expect(res.status).toBe(200);
			const image = await decodePng(res.body as Buffer);
			expect(rgbaAt(image, 0, 0)).toEqual(paletteRgba(5));
			expect(rgbaAt(image, 500, 0)).toEqual(paletteRgba(12));
			for (const x of [1500, 1501]) {
				const tile = await prisma.tile.findUniqueOrThrow({ where: { season_x_y: { season: 0, x, y: 1500 } } });
				expect(tile.imageData).not.toBeNull();
			}
		});

		it("renders a child without an image next to a child that has one", async () => {
			await ensureTileRow(1502, 1500);
			await ensureTileRow(1503, 1500);
			await prisma.pixel.createMany({
				data: [
					{ season: 0, tileX: 1502, tileY: 1500, x: 2, y: 2, colorId: 7, paintedBy: painterId },
					{ season: 0, tileX: 1503, tileY: 1500, x: 2, y: 2, colorId: 9, paintedBy: painterId }
				]
			});
			await new PixelService(prisma).updatePixelTile(1502, 1500);
			expect((await prisma.tile.findUniqueOrThrow({ where: { season_x_y: { season: 0, x: 1503, y: 1500 } } })).imageData).toBeNull();
			const image = await decodePng((await getOverviewTile(prisma, 1, 751, 750)).buffer);
			expect(rgbaAt(image, 1, 1)).toEqual(paletteRgba(7));
			expect(rgbaAt(image, 501, 1)).toEqual(paletteRgba(9));
		});
	});

	describe("freshness, downsample and conditional requests (Phase 3, audit P-1, P-42)", () => {
		/** Native tiles 1600..1601 x 1600..1601 lie under the level-1 tile (800, 800). */
		const L1 = { x: 800, y: 800 };
		const where = { season_level_x_y: { season: 0, level: 1, ...L1 } };
		let reference: Buffer;

		/** A native tile PNG with random palette colours, colours outside the palette and transparent pixels. */
		async function randomTilePng(seed: number): Promise<Buffer> {
			let state = seed;
			const random = () => {
				state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
				return state;
			};
			const data = Buffer.alloc(TILE_SIZE * TILE_SIZE * 4);
			for (let i = 0; i < 20_000; i++) {
				const index = (random() % (TILE_SIZE * TILE_SIZE)) * 4;
				if (random() % 10 < 8) {
					const colorId = random() % 64;
					const [r, g, b] = COLOR_PALETTE[colorId]!.rgb;
					data.set([r, g, b, colorId === 0 ? 0 : 255], index);
				} else {
					// Not a palette colour: an opaque pixel that counts as index 0.
					data.set([7, 77, 177, 255], index);
				}
			}
			return await sharp(data, { raw: { width: TILE_SIZE, height: TILE_SIZE, channels: 4 } })
				.png()
				.toBuffer();
		}

		/**
		 * The level-1 downsample written the slow, obvious way (the reference):
		 * per block the average of its opaque pixels in linear light, alpha 2
		 * marks a block of several colours.
		 */
		async function referenceDownsample(children: { dx: number; dy: number; png: Buffer }[]): Promise<Buffer> {
			const out = Buffer.alloc(TILE_SIZE * TILE_SIZE * 4);
			const half = TILE_SIZE / 2;
			for (const child of children) {
				const { data } = await sharp(child.png)
					.ensureAlpha()
					.raw()
					.toBuffer({ resolveWithObject: true });
				for (let y = 0; y < half; y++) {
					for (let x = 0; x < half; x++) {
						const colors: Rgba[] = [];
						for (let dy = 0; dy < 2; dy++) {
							for (let dx = 0; dx < 2; dx++) {
								const i = ((y * 2 + dy) * TILE_SIZE + (x * 2 + dx)) * 4;
								if (data[i + 3] !== 0) colors.push([data[i]!, data[i + 1]!, data[i + 2]!, 255]);
							}
						}
						if (colors.length === 0) continue;
						const oneColor = colors.every((color) => color.join() === colors[0]!.join());
						const [r, g, b] = oneColor ? colors[0]! : mix(...colors);
						out.set([r, g, b, oneColor ? 255 : 2], ((child.dy * half + y) * TILE_SIZE + (child.dx * half + x)) * 4);
					}
				}
			}
			return out;
		}

		beforeAll(async () => {
			const children: { dx: number; dy: number; png: Buffer }[] = [];
			for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) {
				const png = await randomTilePng(1 + dx + 2 * dy);
				children.push({ dx, dy, png });
				await prisma.tile.create({ data: { season: 0, x: 2 * L1.x + dx, y: 2 * L1.y + dy, imageData: new Uint8Array(png) } });
			}
			reference = await referenceDownsample(children);
		});

		it("renders the average of each block's opaque pixels, and keeps the exact colour of a one-colour block", async () => {
			const image = await decodePng((await getOverviewTile(prisma, 1, L1.x, L1.y)).buffer);
			let painted = 0;
			let mixed = 0;
			let worstPure = 0;
			let worstMixed = 0;
			for (let i = 0; i < reference.length; i += 4) {
				if (reference[i + 3] === 0) {
					if (image.data[i + 3] !== 0) throw new Error(`output pixel ${i / 4} is painted, the reference is not`);
					continue;
				}
				painted++;
				if (image.data[i + 3] !== 255) throw new Error(`output pixel ${i / 4} is not opaque`);
				const pure = reference[i + 3] === 255;
				if (!pure) mixed++;
				for (let c = 0; c < 3; c++) {
					const off = Math.abs(image.data[i + c]! - reference[i + c]!);
					if (pure) worstPure = Math.max(worstPure, off);
					else worstMixed = Math.max(worstMixed, off);
				}
			}
			expect(painted).toBeGreaterThan(10_000);
			expect(mixed).toBeGreaterThan(100);
			// The 256-colour PNG encoder may move a colour a little once a tile holds more than 256.
			expect(worstPure).toBeLessThanOrEqual(PURE_SLACK);
			expect(worstMixed).toBeLessThanOrEqual(MIXED_SLACK);
		});

		it("answers the previous image when the new render is slow, and the new one on the next request", async () => {
			const first = await getOverviewTile(prisma, 1, L1.x, L1.y);
			await markOverviewDirty(prisma, 0, L1.x * 2, L1.y * 2);
			const findMany = prisma.tile.findMany.bind(prisma.tile);
			let release!: () => void;
			const gate = new Promise<void>(resolve => { release = resolve; });
			const spy = vi.spyOn(prisma.tile, "findMany").mockImplementation((async (args: never) => {
				await gate;
				return findMany(args);
			}) as never);
			try {
				const quick = await getOverviewTile(prisma, 1, L1.x, L1.y, 0, 20);
				expect(quick.stale).toBe(true);
				expect(Buffer.compare(quick.buffer, first.buffer)).toBe(0);
				expect(quick.updatedAt.getTime()).toBe(first.updatedAt.getTime());
				overviewWait.ms = 20;
				const res = await (await agent()).get(`/files/s0/overview/1/${L1.x}/${L1.y}.png`);
				expect(res.headers["cache-control"]).toBe("public, max-age=5");
				expect(Buffer.compare(res.body as Buffer, first.buffer)).toBe(0);
				// A request that has to wait (a snapshot, a parent tile) shares the running render.
				const waiting = getOverviewTile(prisma, 1, L1.x, L1.y, 0, Number.POSITIVE_INFINITY);
				release();
				expect((await waiting).stale).toBeUndefined();
				expect(spy).toHaveBeenCalledTimes(1);
			} finally {
				overviewWait.ms = OVERVIEW_WAIT_MS;
				release();
				spy.mockRestore();
			}
			const row = await prisma.overviewTile.findUniqueOrThrow({ where });
			expect(row.renderedVersion).toBe(row.version);
			const after = await (await agent()).get(`/files/s0/overview/1/${L1.x}/${L1.y}.png`);
			expect(after.headers["cache-control"]).toBe("public, max-age=60");
		});

		it("serves a cached tile that is minutes old while its version is unchanged (freshness by version, audit P-1)", async () => {
			const first = await getOverviewTile(prisma, 1, L1.x, L1.y);
			await prisma.$executeRawUnsafe(`UPDATE OverviewTile SET updatedAt = NOW(3) - INTERVAL 10 MINUTE WHERE season = 0 AND level = 1 AND x = ${L1.x} AND y = ${L1.y}`);
			const aged = await prisma.overviewTile.findUniqueOrThrow({ where });
			const update = vi.spyOn(prisma.overviewTile, "update");
			const second = await getOverviewTile(prisma, 1, L1.x, L1.y);
			expect(update).not.toHaveBeenCalled();
			update.mockRestore();
			expect(Buffer.compare(second.buffer, first.buffer)).toBe(0);
			expect(second.updatedAt.getTime()).toBe(aged.updatedAt.getTime());
		});

		it("re-renders once the version moved, whatever the age", async () => {
			await markOverviewDirty(prisma, 0, 2 * L1.x, 2 * L1.y);
			const update = vi.spyOn(prisma.overviewTile, "update");
			await getOverviewTile(prisma, 1, L1.x, L1.y);
			expect(update).toHaveBeenCalledTimes(1);
			update.mockRestore();
			const row = await prisma.overviewTile.findUniqueOrThrow({ where });
			expect(row.renderedVersion).toBe(row.version);
		});

		it("reads an existing row without an INSERT, inserts a missing one over painted tiles, and none over an empty area (audit P-42, 2026-12 #2)", async () => {
			const execute = vi.spyOn(prisma, "$executeRaw");
			await getOverviewTile(prisma, 1, L1.x, L1.y);
			expect(execute).not.toHaveBeenCalled();
			await getOverviewTile(prisma, 2, 0, 1);
			expect(execute).not.toHaveBeenCalled();
			await getOverviewTile(prisma, 2, L1.x >> 1, L1.y >> 1);
			expect(execute).toHaveBeenCalledTimes(1);
			execute.mockRestore();
			expect(await prisma.overviewTile.count({ where: { season: 0, level: 2, x: 0, y: 1 } })).toBe(0);
			expect(await prisma.overviewTile.count({ where: { season: 0, level: 2, x: L1.x >> 1, y: L1.y >> 1 } })).toBe(1);
		});

		it("answers 304 to a matching If-None-Match or If-Modified-Since, and 200 after a re-render (audit P-42)", async () => {
			const url = `/files/s0/overview/1/${L1.x}/${L1.y}.png`;
			const first = await (await agent()).get(url);
			expect(first.status).toBe(200);
			const etag = first.headers["etag"]!;
			const row = await prisma.overviewTile.findUniqueOrThrow({ where });
			expect(etag).toBe(`"${row.updatedAt.getTime()}"`);

			const byTag = await (await agent()).get(url)
				.set("if-none-match", etag);
			expect(byTag.status).toBe(304);
			expect(byTag.text).toBe("");
			expect(byTag.headers["etag"]).toBe(etag);
			expect(byTag.headers["cache-control"]).toBe("public, max-age=60");
			const byDate = await (await agent()).get(url)
				.set("if-modified-since", first.headers["last-modified"]!);
			expect(byDate.status).toBe(304);
			const otherTag = await (await agent()).get(url)
				.set("if-none-match", `"1"`);
			expect(otherTag.status).toBe(200);
			expect(otherTag.headers["content-type"]).toBe("image/png");

			await markOverviewDirty(prisma, 0, 2 * L1.x, 2 * L1.y);
			// A render needs a new millisecond for its updatedAt.
			await new Promise(resolve => setTimeout(resolve, 5));
			const changed = await (await agent()).get(url)
				.set("if-none-match", etag);
			expect(changed.status).toBe(200);
			expect(changed.headers["etag"]).not.toBe(etag);
		});
	});
});
