import { beforeEach, describe, expect, it } from "vitest";
import { agent } from "../helpers/app.js";
import { createUser, prisma, resetDb } from "../helpers/db.js";
import { getHeatmap, HEATMAP_MAX_CELLS, HEATMAP_WINDOWS, resetHeatmapCache } from "../../src/services/heatmap.js";

/**
 * The map's activity layer (services/heatmap.ts and GET /heatmap): pixels
 * painted per 100 x 100 cell in a time window, public, totals only.
 */

const HOUR_MS = 60 * 60 * 1000;
const NOW = new Date("2026-03-10T12:30:00.000Z");

interface Paint {
	tileX?: number;
	tileY?: number;
	/** Bounding box inside the tile: [minX, minY, maxX, maxY]. */
	box?: [number, number, number, number];
	pixels?: number;
	/** How long before NOW. */
	agoMs?: number;
	userId?: number;
}

function row({ tileX = 0, tileY = 0, box = [0, 0, 0, 0], pixels = 1, agoMs = 60_000, userId = 1 }: Paint) {
	return { userId, createdAt: new Date(NOW.getTime() - agoMs), tileX, tileY, pixels, minX: box[0], minY: box[1], maxX: box[2], maxY: box[3] };
}

const paint = (...paints: Paint[]) => prisma.paintEvent.createMany({ data: paints.map(row) });

describe("activity heatmap", () => {
	beforeEach(async () => {
		await resetDb();
		await prisma.paintEvent.deleteMany();
		resetHeatmapCache();
	});

	describe("the cells", () => {
		it("puts a paint in the cell under the centre of its box", async () => {
			await paint(
				// First and last pixel of a tile.
				{ tileX: 3, tileY: 5, box: [0, 0, 0, 0], pixels: 2 },
				{ tileX: 3, tileY: 5, box: [999, 999, 999, 999], pixels: 3 },
				// Pixels 99 and 100 are in neighbouring cells.
				{ tileX: 3, tileY: 5, box: [99, 99, 99, 99], pixels: 4 },
				{ tileX: 3, tileY: 5, box: [100, 100, 100, 100], pixels: 5 },
				// A box over several cells counts once, at its centre (250, 450).
				{ tileX: 3, tileY: 5, box: [0, 400, 500, 500], pixels: 7 },
				// The last tile of the world.
				{ tileX: 2047, tileY: 2047, box: [990, 990, 999, 999], pixels: 1 }
			);
			const heatmap = await getHeatmap(prisma, "1h", NOW);
			expect(heatmap.cellSize).toBe(100);
			expect(heatmap.cells).toEqual([
				[32, 54, 7],
				[30, 50, 6],
				[31, 51, 5],
				[39, 59, 3],
				[20479, 20479, 1]
			]);
			expect(heatmap.max).toBe(7);
			expect(heatmap.total).toBe(22);
			expect(heatmap.window).toBe("1h");
			expect(heatmap.generatedAt).toBe(NOW.toISOString());
		});

		it("adds the paints of every player in a cell and names nobody", async () => {
			const a = await createUser();
			const b = await createUser();
			await paint({ userId: a.id, box: [10, 10, 20, 20], pixels: 4 }, { userId: b.id, box: [30, 30, 40, 40], pixels: 6 });
			const heatmap = await getHeatmap(prisma, "1h", NOW);
			expect(heatmap.cells).toEqual([[0, 0, 10]]);
			expect(Object.keys(heatmap)
				.sort()).toEqual(["cellSize", "cells", "generatedAt", "max", "total", "window"]);
		});

		it("keeps to the rows of the window", async () => {
			await paint(
				{ tileX: 1, pixels: 1, agoMs: 30 * 60_000 },
				{ tileX: 2, pixels: 2, agoMs: 2 * HOUR_MS },
				{ tileX: 3, pixels: 4, agoMs: 25 * HOUR_MS },
				{ tileX: 4, pixels: 8, agoMs: 8 * 24 * HOUR_MS }
			);
			expect((await getHeatmap(prisma, "1h", NOW)).total).toBe(1);
			expect((await getHeatmap(prisma, "24h", NOW)).total).toBe(3);
			const week = await getHeatmap(prisma, "7d", NOW);
			expect(week.total).toBe(7);
			expect(week.cells).toEqual([[30, 0, 4], [20, 0, 2], [10, 0, 1]]);
		});

		it("answers empty when nobody painted", async () => {
			expect(await getHeatmap(prisma, "24h", NOW)).toMatchObject({ cells: [], max: 0, total: 0 });
		});

		it("gives the strongest cells first and stops at the cap", async () => {
			const extra = 5;
			const paints: Paint[] = [];
			for (let i = 0; i < HEATMAP_MAX_CELLS + extra; i++) {
				// One cell each; the first `extra` are the weakest.
				paints.push({ tileX: i % 100, tileY: Math.floor(i / 100), pixels: i < extra ? 1 : 2 + (i % 50) });
			}
			await paint(...paints);
			const heatmap = await getHeatmap(prisma, "1h", NOW);
			expect(heatmap.cells).toHaveLength(HEATMAP_MAX_CELLS);
			expect(heatmap.cells[0]![2]).toBe(51);
			expect(heatmap.max).toBe(51);
			const values = heatmap.cells.map(cell => cell[2]);
			expect(values).toEqual([...values].sort((x, y) => y - x));
			expect(Math.min(...values)).toBe(2);
			// The total counts the cells that were cut off too.
			expect(heatmap.total).toBe(paints.reduce((sum, p) => sum + p.pixels!, 0));
		});
	});

	describe("the kept answer", () => {
		it("is reused for the cache time of the window", async () => {
			const { cacheMs } = HEATMAP_WINDOWS["1h"];
			expect((await getHeatmap(prisma, "1h", NOW)).total).toBe(0);
			await paint({ pixels: 5, agoMs: 1000 });
			expect((await getHeatmap(prisma, "1h", new Date(NOW.getTime() + cacheMs - 1))).total).toBe(0);
			// Another window has its own answer.
			expect((await getHeatmap(prisma, "24h", NOW)).total).toBe(5);
			expect((await getHeatmap(prisma, "1h", new Date(NOW.getTime() + cacheMs))).total).toBe(5);
		});

		it("runs one query for callers that arrive together", async () => {
			await paint({ pixels: 5 });
			const [first, second] = await Promise.all([getHeatmap(prisma, "7d", NOW), getHeatmap(prisma, "7d", NOW)]);
			expect(second).toBe(first);
		});
	});

	describe("GET /heatmap", () => {
		const recent = () => prisma.paintEvent.create({ data: { ...row({ tileX: 7, tileY: 8, box: [150, 250, 150, 250], pixels: 9 }), createdAt: new Date(Date.now() - 2 * HOUR_MS) } });

		it("answers a visitor with the last 24 hours by default", async () => {
			await recent();
			const res = await (await agent()).get("/heatmap");
			expect(res.status).toBe(200);
			expect(res.body).toMatchObject({ window: "24h", cellSize: 100, max: 9, total: 9, cells: [[71, 82, 9]] });
			expect(res.headers["cache-control"]).toBe("public, max-age=300");
			expect(JSON.stringify(res.body)).not.toMatch(/user|painter/i);
		});

		it("takes the window from the query and sets the cache time to match", async () => {
			await recent();
			const a = await agent();
			const hour = await a.get("/heatmap?window=1h");
			expect(hour.body).toMatchObject({ window: "1h", cells: [], total: 0 });
			expect(hour.headers["cache-control"]).toBe("public, max-age=60");
			const week = await a.get("/api/heatmap?window=7d");
			expect(week.body).toMatchObject({ window: "7d", total: 9 });
			expect(week.headers["cache-control"]).toBe("public, max-age=900");
		});

		it("refuses another window", async () => {
			const a = await agent();
			for (const bad of ["30d", "", "1H", "constructor"]) {
				const res = await a.get(`/heatmap?window=${bad}`);
				expect(res.status, bad).toBe(400);
				expect(res.body, bad).toEqual({ error: "Bad Request", status: 400 });
				expect(res.headers["cache-control"], bad).not.toContain("public");
			}
			expect((await a.get("/heatmap?window=1h&window=7d")).status).toBe(400);
		});
	});
});
