import { createCanvas } from "@napi-rs/canvas";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { agent } from "../helpers/app.js";
import { createUser, ensureRegion, ensureSystemUsers, prisma, resetDb } from "../helpers/db.js";
import { PixelService } from "../../src/services/pixel.js";
import { etagMatches, tileEtag } from "../../src/routes/pixel.js";
import { alphaAt, decodePng, ensureTileRow, isFullyTransparent, paletteRgba, readTile, rgbaAt, truncate, withinSeconds } from "./helpers.js";

const BAD_REQUEST = { error: "Bad Request", status: 400 };

/** A 1000x1000 PNG with one red pixel — distinct bytes to prove which row was served. */
function markerPng(x: number, y: number): Buffer {
	const canvas = createCanvas(1000, 1000);
	const ctx = canvas.getContext("2d");
	ctx.clearRect(0, 0, 1000, 1000);
	ctx.fillStyle = "rgb(255, 0, 0)";
	ctx.fillRect(x, y, 1, 1);
	return canvas.toBuffer("image/png");
}

describe("tile routes", () => {
	const service = new PixelService(prisma);
	let painterId: number;

	beforeAll(async () => {
		await resetDb();
		await ensureSystemUsers();
		await ensureRegion();
		painterId = (await createUser()).id;
	});

	describe("GET /:season/tile/random", () => {
		it("falls back to the centre of tile 1024,1024 when no pixel exists", async () => {
			const res = await (await agent()).get("/s0/tile/random");
			expect(res.status).toBe(200);
			expect(res.body).toEqual({ pixel: { x: 500, y: 500 }, tile: { x: 1024, y: 1024 } });
		});

		it("returns the only painted pixel when there is exactly one", async () => {
			await truncate("Pixel", "Tile");
			await ensureTileRow(7, 8);
			await prisma.pixel.create({ data: { season: 0, tileX: 7, tileY: 8, x: 3, y: 4, colorId: 5, paintedBy: painterId } });
			const res = await (await agent()).get("/s0/tile/random");
			expect(res.status).toBe(200);
			expect(res.body).toEqual({ pixel: { x: 3, y: 4 }, tile: { x: 7, y: 8 } });
		});

		it("rejects an unknown season", async () => {
			const res = await (await agent()).get("/s1/tile/random");
			expect(res.status).toBe(400);
			expect(res.body).toEqual(BAD_REQUEST);
		});
	});

	describe("GET /files/:season/tiles/:x/:y.png", () => {
		it("serves the shared empty tile with no-cache headers for a tile that was never painted", async () => {
			const res = await (await agent()).get("/files/s0/tiles/900/901.png");
			expect(res.status).toBe(200);
			expect(res.headers["content-type"]).toBe("image/png");
			expect(res.headers["cache-control"]).toBe("private, must-revalidate");
			expect(res.headers["pragma"]).toBe("no-cache");
			expect(res.headers["expires"]).toBe("0");
			// Batch 2 (P2): a never-painted tile carries a fixed epoch date so clients can 304 on it.
			expect(new Date(res.headers["last-modified"]!).getTime()).toBe(0);
			expect(Buffer.compare(res.body as Buffer, service.emptyTile)).toBe(0);
			const image = await decodePng(res.body as Buffer);
			expect(image.width).toBe(1000);
			expect(image.height).toBe(1000);
			expect(isFullyTransparent(image)).toBe(true);
			expect(await readTile(900, 901)).toBeNull();
		});

		it("rejects a bad season and non-numeric coordinates", async () => {
			const a = await agent();
			for (const url of ["/files/s1/tiles/1/2.png", "/files/s0/tiles/abc/2.png", "/files/s0/tiles/1/abc.png"]) {
				const res = await a.get(url);
				expect(res.status, url).toBe(400);
				expect(res.body, url).toEqual(BAD_REQUEST);
			}
		});

		it("serves the stored PNG bytes of a painted tile", async () => {
			const png = markerPng(10, 10);
			await prisma.tile.create({ data: { season: 0, x: 1, y: 2, imageData: new Uint8Array(png) } });
			const res = await (await agent()).get("/files/s0/tiles/1/2.png");
			expect(res.status).toBe(200);
			expect(Buffer.compare(res.body as Buffer, png)).toBe(0);
		});

		it("truncates fractional coordinates in the URL", async () => {
			// Its own tile (audit T-22: it used to read the tile of the test above).
			const png = markerPng(20, 20);
			await prisma.tile.create({ data: { season: 0, x: 60, y: 61, imageData: new Uint8Array(png) } });
			const res = await (await agent()).get("/files/s0/tiles/60.5/61.9.png");
			expect(res.status).toBe(200);
			expect(Buffer.compare(res.body as Buffer, png)).toBe(0);
		});

		it("answers 400 for a negative or oversized tile coordinate (Batch 3, D23)", async () => {
			const a = await agent();
			for (const url of ["/files/s0/tiles/-1/2.png", "/files/s0/tiles/2048/2.png", "/files/s0/tiles/70000/2.png"]) {
				const res = await a.get(url);
				expect(res.status, url).toBe(400);
				expect(res.body, url).toEqual(BAD_REQUEST);
			}
		});


		it("renders a tile with NULL image data from its Pixel rows and stores the result", async () => {
			await prisma.tile.create({ data: { season: 0, x: 3, y: 4 } });
			await prisma.pixel.createMany({
				data: [
					{ season: 0, tileX: 3, tileY: 4, x: 1, y: 1, colorId: 5, paintedBy: painterId },
					{ season: 0, tileX: 3, tileY: 4, x: 2, y: 2, colorId: 0, paintedBy: painterId },
					{ season: 0, tileX: 3, tileY: 4, x: 3, y: 3, colorId: 64, paintedBy: painterId }
				]
			});
			const res = await (await agent()).get("/files/s0/tiles/3/4.png");
			expect(res.status).toBe(200);
			const image = await decodePng(res.body as Buffer);
			expect(rgbaAt(image, 1, 1)).toEqual(paletteRgba(5));
			expect(alphaAt(image, 2, 2)).toBe(0);
			expect(alphaAt(image, 3, 3)).toBe(0);
			const stored = await readTile(3, 4);
			expect(stored!.imageData).not.toBeNull();
			expect(Buffer.compare(res.body as Buffer, stored!.imageData!)).toBe(0);
		});

		it("stamps Last-Modified with the row's updatedAt when the image had to be rendered from the table", async () => {
			await prisma.tile.create({ data: { season: 0, x: 30, y: 31 } });
			await prisma.pixel.create({ data: { season: 0, tileX: 30, tileY: 31, x: 1, y: 1, colorId: 5, paintedBy: painterId } });
			const res = await (await agent()).get("/files/s0/tiles/30/31.png");
			expect(res.status).toBe(200);
			const row = await prisma.tile.findUniqueOrThrow({ where: { season_x_y: { season: 0, x: 30, y: 31 } } });
			expect(row.imageData).not.toBeNull();
			expect(Math.floor(new Date(res.headers["last-modified"]!).getTime() / 1000)).toBe(Math.floor(row.updatedAt.getTime() / 1000));
		});

		describe("Last-Modified and If-Modified-Since (AUDIT P0a)", () => {
			beforeAll(async () => {
				await prisma.tile.create({ data: { season: 0, x: 5, y: 6, imageData: new Uint8Array(markerPng(5, 6)) } });
				await prisma.$executeRawUnsafe("UPDATE Tile SET updatedAt = '2020-01-01 00:00:00' WHERE season = 0 AND x = 5 AND y = 6");
			});

			it("stamps Last-Modified with the row's updatedAt (Batch 2, P0a)", async () => {
				const res = await (await agent()).get("/files/s0/tiles/5/6.png");
				expect(res.status).toBe(200);
				const lastModified = new Date(res.headers["last-modified"]!);
				expect(lastModified.getUTCFullYear()).toBe(2020);
			});

			it("answers 304 with an empty body to an If-Modified-Since equal to the row's updatedAt (Batch 2, P0a)", async () => {
				const first = await (await agent()).get("/files/s0/tiles/5/6.png");
				const res = await (await agent()).get("/files/s0/tiles/5/6.png")
					.set("if-modified-since", first.headers["last-modified"]!);
				expect(res.status).toBe(304);
				expect(res.text).toBe("");
			});


			it("answers 304 with an empty body when If-Modified-Since is in the future", async () => {
				const future = new Date(Date.now() + 3_600_000).toUTCString();
				const res = await (await agent()).get("/files/s0/tiles/5/6.png")
					.set("if-modified-since", future);
				expect(res.status).toBe(304);
				expect(res.text).toBe("");
				expect(res.headers["last-modified"]).toBeDefined();
			});

			it("answers 304 for a never-painted tile too when If-Modified-Since is in the future", async () => {
				const future = new Date(Date.now() + 3_600_000).toUTCString();
				const res = await (await agent()).get("/files/s0/tiles/950/951.png")
					.set("if-modified-since", future);
				expect(res.status).toBe(304);
			});

			it("ignores an unparsable If-Modified-Since", async () => {
				const res = await (await agent()).get("/files/s0/tiles/5/6.png")
					.set("if-modified-since", "not-a-date");
				expect(res.status).toBe(200);
			});

			it("reads the tile once when the request has no validator (P-46)", async () => {
				const meta = vi.spyOn(PixelService.prototype, "getTileUpdatedAt");
				const image = vi.spyOn(PixelService.prototype, "getTileImage");
				const res = await (await agent()).get("/files/s0/tiles/5/6.png");
				expect(res.status).toBe(200);
				expect(new Date(res.headers["last-modified"]!).getUTCFullYear()).toBe(2020);
				expect(res.headers["etag"]).toBeDefined();
				expect(meta).not.toHaveBeenCalled();
				expect(image).toHaveBeenCalledTimes(1);
				// With a validator the timestamp read still comes first.
				await (await agent()).get("/files/s0/tiles/5/6.png").set("if-none-match", "\"x\"");
				expect(meta).toHaveBeenCalledTimes(1);
				meta.mockRestore();
				image.mockRestore();
			});
		});

		describe("ETag and If-None-Match (Batch 4, B-20)", () => {
			beforeAll(async () => {
				await prisma.tile.create({ data: { season: 0, x: 40, y: 41, imageData: new Uint8Array(markerPng(1, 1)) } });
				await prisma.$executeRawUnsafe("UPDATE Tile SET updatedAt = '2021-05-05 05:05:05.000' WHERE season = 0 AND x = 40 AND y = 41");
			});

			it("sends a strong ETag built from the millisecond updatedAt, next to Last-Modified", async () => {
				const res = await (await agent()).get("/files/s0/tiles/40/41.png");
				expect(res.status).toBe(200);
				expect(res.headers["etag"]).toBe(`"${Date.parse(res.headers["last-modified"]!)}"`);
			});

			it("answers 304 to a matching If-None-Match, also in the weak form a proxy may send", async () => {
				const first = await (await agent()).get("/files/s0/tiles/40/41.png");
				const etag = first.headers["etag"]!;
				for (const header of [etag, `W/${etag}`, `"other", ${etag}`, "*"]) {
					const res = await (await agent()).get("/files/s0/tiles/40/41.png")
						.set("if-none-match", header);
					expect(res.status, header).toBe(304);
					expect(res.text).toBe("");
					expect(res.headers["etag"]).toBe(etag);
				}
			});

			it("answers 200 with the new image when the tile changed in the same second as the client's copy", async () => {
				const first = await (await agent()).get("/files/s0/tiles/40/41.png");
				// A draw 400 ms later, inside the same second.
				await prisma.tile.update({ where: { season_x_y: { season: 0, x: 40, y: 41 } }, data: { imageData: new Uint8Array(markerPng(2, 2)) } });
				await prisma.$executeRawUnsafe("UPDATE Tile SET updatedAt = '2021-05-05 05:05:05.400' WHERE season = 0 AND x = 40 AND y = 41");
				const res = await (await agent()).get("/files/s0/tiles/40/41.png")
					.set("if-none-match", first.headers["etag"]!)
					.set("if-modified-since", first.headers["last-modified"]!);
				expect(res.status).toBe(200);
				expect(Buffer.compare(res.body as Buffer, markerPng(2, 2))).toBe(0);
				expect(res.headers["etag"]).not.toBe(first.headers["etag"]);
				// A legacy client that sends only If-Modified-Since still gets the one-second answer.
				const legacy = await (await agent()).get("/files/s0/tiles/40/41.png")
					.set("if-modified-since", first.headers["last-modified"]!);
				expect(legacy.status).toBe(304);
			});

			it("tags a never-painted tile with the epoch and a tile rendered from the table with its row time", async () => {
				const empty = await (await agent()).get("/files/s0/tiles/970/971.png");
				expect(empty.headers["etag"]).toBe("\"0\"");
				expect((await (await agent()).get("/files/s0/tiles/970/971.png").set("if-none-match", "\"0\"")).status).toBe(304);

				await prisma.tile.create({ data: { season: 0, x: 42, y: 43 } });
				const rendered = await (await agent()).get("/files/s0/tiles/42/43.png");
				expect(rendered.status).toBe(200);
				const row = await prisma.tile.findUniqueOrThrow({ where: { season_x_y: { season: 0, x: 42, y: 43 } } });
				expect(rendered.headers["etag"]).toBe(`"${row.updatedAt.getTime()}"`);
			});

			it("tileEtag and etagMatches: quoted milliseconds, weak comparison, lists and *", () => {
				expect(tileEtag(new Date(1_600_000_000_123))).toBe("\"1600000000123\"");
				expect(etagMatches("\"5\"", "\"5\"")).toBe(true);
				expect(etagMatches("W/\"5\"", "\"5\"")).toBe(true);
				expect(etagMatches(" \"4\" , \"5\" ", "\"5\"")).toBe(true);
				expect(etagMatches("*", "\"5\"")).toBe(true);
				expect(etagMatches("\"55\"", "\"5\"")).toBe(false);
				expect(etagMatches("5", "\"5\"")).toBe(false);
			});
		});
	});

	describe("PixelService tile rendering", () => {
		it("getTileImage returns the shared empty buffer and the fixed epoch date for a missing tile (Batch 2, P2)", async () => {
			const result = await service.getTileImage(960, 961);
			expect(result.buffer).toBe(service.emptyTile);
			expect(result.updatedAt.getTime()).toBe(0);
			expect(await readTile(960, 961)).toBeNull();
		});

		it("updatePixelTile renders the Pixel rows, skips colour 0 and unknown colours, and upserts the row", async () => {
			await ensureTileRow(20, 21);
			await prisma.pixel.createMany({
				data: [
					{ season: 0, tileX: 20, tileY: 21, x: 4, y: 4, colorId: 7, paintedBy: painterId },
					{ season: 0, tileX: 20, tileY: 21, x: 5, y: 5, colorId: 0, paintedBy: painterId },
					{ season: 0, tileX: 20, tileY: 21, x: 6, y: 6, colorId: 99, paintedBy: painterId }
				]
			});
			const before = Date.now();
			const result = await service.updatePixelTile(20, 21);
			expect(withinSeconds(result.updatedAt, 30, before)).toBe(true);
			const image = await decodePng(result.buffer);
			expect(rgbaAt(image, 4, 4)).toEqual(paletteRgba(7));
			expect(alphaAt(image, 5, 5)).toBe(0);
			expect(alphaAt(image, 6, 6)).toBe(0);
			const stored = await readTile(20, 21);
			expect(Buffer.compare(stored!.imageData!, result.buffer)).toBe(0);
		});

		it("updatePixelTile creates the Tile row when it does not exist", async () => {
			expect(await readTile(22, 23)).toBeNull();
			await service.updatePixelTile(22, 23);
			const stored = await readTile(22, 23);
			expect(stored).not.toBeNull();
			expect(isFullyTransparent(await decodePng(stored!.imageData!))).toBe(true);
		});

		it("drawPixelsToTile creates the Tile row when it does not exist (no Pixel row can exist yet, so the pixel is transparent)", async () => {
			expect(await readTile(24, 25)).toBeNull();
			await service.drawPixelsToTile([{ x: 1, y: 1, colorId: 5 }], 24, 25);
			const stored = await readTile(24, 25);
			expect(stored).not.toBeNull();
			expect(alphaAt(await decodePng(stored!.imageData!), 1, 1)).toBe(0);
		});

		it("drawPixelsToTile overlays the table's colours on the existing image, clears colour 0 and skips unknown colours (Batch 4, B-8)", async () => {
			await prisma.pixel.update({ where: { season_tileX_tileY_x_y: { season: 0, tileX: 20, tileY: 21, x: 4, y: 4 } }, data: { colorId: 0 } });
			await prisma.pixel.createMany({
				data: [
					{ season: 0, tileX: 20, tileY: 21, x: 8, y: 8, colorId: 12, paintedBy: painterId },
					{ season: 0, tileX: 20, tileY: 21, x: 9, y: 9, colorId: 200, paintedBy: painterId }
				]
			});
			// The passed colours are stale on purpose: the draw reads the table.
			await service.drawPixelsToTile([{ x: 4, y: 4, colorId: 7 }, { x: 8, y: 8, colorId: 3 }, { x: 9, y: 9, colorId: 3 }], 20, 21);
			const image = await decodePng((await readTile(20, 21))!.imageData!);
			expect(alphaAt(image, 4, 4)).toBe(0);
			expect(rgbaAt(image, 8, 8)).toEqual(paletteRgba(12));
			expect(alphaAt(image, 9, 9)).toBe(0);
		});

		it("getTileImage returns the stored bytes and the row's timestamp when an image exists", async () => {
			const stored = await readTile(20, 21);
			// A fixed past time: "now" (the fallback for an unreadable timestamp) cannot match it.
			const fixed = new Date(Date.UTC(2021, 2, 4, 5, 6, 7));
			await prisma.tile.update({ where: { season_x_y: { season: 0, x: 20, y: 21 } }, data: { updatedAt: fixed } });
			const result = await service.getTileImage(20, 21);
			expect(Buffer.compare(result.buffer, stored!.imageData!)).toBe(0);
			// UNIX_TIMESTAMP() comes back as a Decimal; the service converts it to the row's time.
			expect(result.updatedAt.getTime()).toBe(fixed.getTime());
		});
	});
});
