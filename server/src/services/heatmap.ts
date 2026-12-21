import { PrismaClient } from "@prisma/client";
import { TILE_SIZE } from "../config/pixel.js";

/**
 * Where painting happened lately, for the map's activity layer
 * (GET /heatmap). Read from the paint log (PaintEvent, written by the
 * anti-bot layer and kept ANTIBOT_LOG_DAYS days; empty while ANTIBOT_ENABLED
 * is off). Totals per area only: no account, address or device is read.
 */

/** One cell is this many canvas pixels wide and high: 10 x 10 cells per tile. */
export const HEATMAP_CELL_SIZE = 100;
/** At most this many cells in one answer, the strongest ones. */
export const HEATMAP_MAX_CELLS = 4000;

const CELLS_PER_TILE = TILE_SIZE / HEATMAP_CELL_SIZE;
const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;

/** How far back a window looks, and how long its answer is kept. */
export const HEATMAP_WINDOWS = {
	"1h": { spanMs: HOUR_MS, cacheMs: MINUTE_MS },
	"24h": { spanMs: 24 * HOUR_MS, cacheMs: 5 * MINUTE_MS },
	"7d": { spanMs: 7 * 24 * HOUR_MS, cacheMs: 15 * MINUTE_MS }
} as const;

export type HeatmapWindow = keyof typeof HEATMAP_WINDOWS;

export function isHeatmapWindow(value: unknown): value is HeatmapWindow {
	return typeof value === "string" && Object.hasOwn(HEATMAP_WINDOWS, value);
}

export interface Heatmap {
	window: HeatmapWindow;
	generatedAt: string;
	cellSize: number;
	/** Pixels of the strongest cell (0 when there are none). */
	max: number;
	/** Pixels painted in the window, the cells past the cap included. */
	total: number;
	/** `[cellX, cellY, pixels]`, strongest first; world cell indexes (canvas pixel / cellSize). */
	cells: [number, number, number][];
}

/**
 * Answers kept in memory per key: `cacheMs` says how long, one load runs at a
 * time per key, and a failed refresh gives the last answer.
 */
export function keptAnswer<K, V>(cacheMs: (key: K) => number) {
	const cached = new Map<K, { at: number; value: V }>();
	const loading = new Map<K, Promise<V>>();
	return {
		reset(): void {
			cached.clear();
			loading.clear();
		},
		async get(key: K, now: Date, load: () => Promise<V>): Promise<V> {
			const kept = cached.get(key);
			if (kept && now.getTime() - kept.at < cacheMs(key)) return kept.value;
			let running = loading.get(key);
			if (!running) {
				running = load()
					.then((value) => {
						cached.set(key, { at: now.getTime(), value });
						return value;
					})
					.finally(() => {
						loading.delete(key);
					});
				loading.set(key, running);
			}
			try {
				return await running;
			} catch (error) {
				// A failed refresh: the last answer is better than none.
				if (kept) return kept.value;
				throw error;
			}
		}
	};
}

const answers = keptAnswer<HeatmapWindow, Heatmap>(window => HEATMAP_WINDOWS[window].cacheMs);

/** Tests: forget the kept answers. */
export function resetHeatmapCache(): void {
	answers.reset();
}

/**
 * One GROUP BY over the rows of the window. A paint goes to the cell under
 * the centre of its bounding box (the box is all the log keeps of where in
 * the tile it was).
 *
 * Cost: a range read of the `createdAt` index, then one row lookup each. The
 * log is written in time order with an auto-increment key, so those lookups
 * walk neighbouring pages of the primary key and the read is close to
 * sequential. A row is one paint request per tile, not one pixel: a week of
 * 100,000 requests a day is 700,000 narrow rows, well under a second, and
 * the 7d answer is computed once per 15 minutes whatever the number of
 * visitors (one kept answer and one running query per window). Should the
 * log grow past a few million rows a week, add an hourly table of
 * (hour, cellX, cellY, pixels) and sum that instead.
 */
async function load(prisma: PrismaClient, window: HeatmapWindow, now: Date): Promise<Heatmap> {
	const since = new Date(now.getTime() - HEATMAP_WINDOWS[window].spanMs);
	const last = CELLS_PER_TILE - 1;
	const twice = HEATMAP_CELL_SIZE * 2;
	const rows = await prisma.$queryRaw<{ cellX: unknown; cellY: unknown; pixels: unknown; total: unknown }[]>`
		SELECT cellX, cellY, pixels, SUM(pixels) OVER () AS total
		FROM (
			SELECT
				tileX * ${CELLS_PER_TILE} + LEAST(${last}, GREATEST(0, (minX + maxX) DIV ${twice})) AS cellX,
				tileY * ${CELLS_PER_TILE} + LEAST(${last}, GREATEST(0, (minY + maxY) DIV ${twice})) AS cellY,
				SUM(pixels) AS pixels
			FROM PaintEvent
			WHERE createdAt >= ${since} AND createdAt <= ${now}
			GROUP BY cellX, cellY
		) AS cells
		ORDER BY pixels DESC, cellX, cellY
		LIMIT ${HEATMAP_MAX_CELLS}`;
	const cells = rows.map((row): [number, number, number] => [Number(row.cellX), Number(row.cellY), Number(row.pixels)]);
	return {
		window,
		generatedAt: now.toISOString(),
		cellSize: HEATMAP_CELL_SIZE,
		max: cells[0]?.[2] ?? 0,
		total: Number(rows[0]?.total ?? 0),
		cells
	};
}

/** The heatmap of a window, kept for the window's cache time; one query at a time per window. */
export function getHeatmap(prisma: PrismaClient, window: HeatmapWindow, now = new Date()): Promise<Heatmap> {
	return answers.get(window, now, () => load(prisma, window, now));
}
