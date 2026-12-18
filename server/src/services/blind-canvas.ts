import { Prisma, PrismaClient } from "@prisma/client";
import sharp from "sharp";
import { TILE_SIZE } from "../config/pixel.js";
import { COLOR_PALETTE } from "../utils/colors.js";

/**
 * Blind canvas events: while one runs, nobody sees the pixels inside its
 * area, the painters included, until the reveal when it ends.
 *
 * The pixels are hidden where tile images are drawn (services/pixel.ts):
 * a coordinate inside a running blind area is never drawn into a stored
 * tile, so every reader of tile images (the map, zoomed-out tiles, link
 * previews, the archive, showcases, template progress, event pictures)
 * gets the area empty. At the start the area's tile is redrawn without its
 * pixels; at the end it is redrawn with them (the reveal).
 *
 * Code that reads the Pixel table itself asks hiddenFor() (pixel info,
 * alliance template progress). Each painter sees their own pixels through
 * GET /event/:id/blind/mine, drawn by the site over the map.
 */

export interface BlindArea {
	eventId: number;
	tileX: number;
	tileY: number;
	/** Pixel box inside the tile, x1 and y1 excluded. */
	x0: number;
	y0: number;
	x1: number;
	y1: number;
	startsAt: number;
	endsAt: number;
}

const RELOAD_MS = 5000;
let areas: BlindArea[] = [];
let loadedAt = 0;
let loading: Promise<BlindArea[]> | null = null;

/** Called whenever an event is created, edited, ended or settled. */
export function resetBlindAreas(): void {
	loadedAt = 0;
}

/** For tests: forget everything. */
export function clearBlindAreasForTests(): void {
	areas = [];
	loadedAt = 0;
	loading = null;
}

function parse(row: { id: number; config: string | null; startsAt: Date; endsAt: Date }): BlindArea | null {
	try {
		const config = JSON.parse(row.config ?? "null") as { tileX: number; tileY: number; x: number; y: number; width: number; height: number } | null;
		if (!config) return null;
		return {
			eventId: row.id,
			tileX: config.tileX,
			tileY: config.tileY,
			x0: config.x,
			y0: config.y,
			x1: config.x + config.width,
			y1: config.y + config.height,
			startsAt: row.startsAt.getTime(),
			endsAt: row.endsAt.getTime()
		};
	} catch {
		return null;
	}
}

/**
 * Every blind event that is not settled yet, scheduled ones included, so
 * the start is exact without waiting for a reload. At most RELOAD_MS old.
 */
export async function loadBlindAreas(prisma: PrismaClient): Promise<BlindArea[]> {
	if (Date.now() - loadedAt < RELOAD_MS) return areas;
	if (loading) return await loading;
	loading = (async () => {
		try {
			const rows = await prisma.$queryRaw<{ id: number; config: string | null; startsAt: Date; endsAt: Date }[]>(Prisma.sql`
				SELECT id, config, startsAt, endsAt FROM GameEvent WHERE type = 'blind' AND endedAt IS NULL
			`);
			areas = rows.map(parse)
				.filter((area): area is BlindArea => area !== null);
			loadedAt = Date.now();
			return areas;
		} finally {
			loading = null;
		}
	})();
	return await loading;
}

/** The areas of one tile that are hidden at `now`. */
export function hiddenAreasOn(list: BlindArea[], tileX: number, tileY: number, now = Date.now()): BlindArea[] {
	return list.filter(area => area.tileX === tileX && area.tileY === tileY && area.startsAt <= now && now < area.endsAt);
}

export function insideArea(area: BlindArea, x: number, y: number): boolean {
	return x >= area.x0 && x < area.x1 && y >= area.y0 && y < area.y1;
}

/** Whether a pixel of a tile is hidden at `now`. */
export function isHiddenPixel(list: BlindArea[], tileX: number, tileY: number, x: number, y: number, now = Date.now()): BlindArea | null {
	for (const area of hiddenAreasOn(list, tileX, tileY, now)) {
		if (insideArea(area, x, y)) return area;
	}
	return null;
}

/** A predicate for one tile, cheap per pixel; null when nothing of the tile is hidden. */
export async function hiddenPredicate(prisma: PrismaClient, tileX: number, tileY: number): Promise<((x: number, y: number) => boolean) | null> {
	const on = hiddenAreasOn(await loadBlindAreas(prisma), tileX, tileY);
	if (on.length === 0) return null;
	return (x, y) => on.some(area => insideArea(area, x, y));
}

/**
 * The viewer's own pixels inside a running blind canvas, as a transparent
 * PNG the size of the box's tile: the site draws it over the map, so a
 * painter sees what they painted. Null when the event is not a running
 * blind canvas. A pixel someone else painted over is not the viewer's any
 * more and is left out (one bit the security review accepts).
 */
export async function ownPixelsPng(prisma: PrismaClient, eventId: number, userId: number): Promise<{ png: Buffer; tileX: number; tileY: number } | null> {
	const area = (await loadBlindAreas(prisma)).find(a => a.eventId === eventId);
	const now = Date.now();
	if (!area || now < area.startsAt || now >= area.endsAt) return null;
	const rows = await prisma.$queryRaw<{ x: number; y: number; colorId: number }[]>(Prisma.sql`
		SELECT x, y, colorId FROM Pixel
		WHERE season = 0 AND tileX = ${area.tileX} AND tileY = ${area.tileY}
			AND x >= ${area.x0} AND x < ${area.x1} AND y >= ${area.y0} AND y < ${area.y1}
			AND paintedBy = ${userId} AND paintedAt >= ${new Date(area.startsAt)}
		LIMIT ${OWN_PIXELS_MAX}
	`);
	const data = Buffer.alloc(TILE_SIZE * TILE_SIZE * 4);
	for (const row of rows) {
		const color = COLOR_PALETTE[row.colorId];
		if (!color || row.colorId === 0) continue;
		const index = (row.y * TILE_SIZE + row.x) * 4;
		data[index] = color.rgb[0];
		data[index + 1] = color.rgb[1];
		data[index + 2] = color.rgb[2];
		data[index + 3] = 255;
	}
	const png = await sharp(data, { raw: { width: TILE_SIZE, height: TILE_SIZE, channels: 4 } })
		.png({ compressionLevel: 9 })
		.toBuffer();
	return { png, tileX: area.tileX, tileY: area.tileY };
}

/** Most own pixels one overlay carries. */
export const OWN_PIXELS_MAX = 250_000;
