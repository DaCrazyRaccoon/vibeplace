import { Prisma, PrismaClient } from "@prisma/client";
import sharp, { type PngOptions } from "sharp";
import { TILE_COUNT, TILE_SIZE } from "../config/pixel.js";
import { envNumber } from "../config/env.js";
import { EMPTY_TILE_PNG_BYTES } from "./empty-tile-png.js";

/**
 * Overview tiles — the zoomed-out pixel pyramid.
 *
 * The native pixel tiles exist only at z11 (one 1000×1000 PNG per game
 * tile), so below that zoom the map used to show nothing until a whole
 * viewport of tiles burst-loaded at the reveal threshold. Overview level k
 * (1..MAX_OVERVIEW_LEVEL) covers 2^k × 2^k native tiles in one 1000×1000
 * PNG; an output pixel is painted when ANY world pixel of its 2^k × 2^k
 * block is painted, in the average colour of the painted pixels (linear
 * light), so art keeps its shading and even single pixels stay visible
 * from far away instead of fading into the empty map.
 *
 * Since Batch 6 (audit P6) level 1 is built from the four native tile PNGs
 * and every higher level from its four children; the Pixel table is read
 * only to render a native tile that has no stored image (audit B-10). Each cached row carries two counters — `version`, bumped by
 * markOverviewDirty for every ancestor of a changed native tile, and
 * `renderedVersion`, the version the stored image came from. A tile is
 * served from the cache while the two are equal (audit P-1: every writer of
 * a native tile image marks the pyramid, services/pixel.ts). The image age
 * limit OVERVIEW_TTL_MS (one day) is only a safety net for tiles changed
 * outside the app; concurrent requests for one stale tile share a single
 * render, and a slow render answers the previous image meanwhile.
 */

export const MAX_OVERVIEW_LEVEL = 7;
/**
 * Safety-net age limit of a cached overview image (audit P-1). It was 60 s:
 * then one request a minute re-rendered the whole populated subtree of a
 * zoomed-out tile, although the versions said nothing had changed.
 */
export const OVERVIEW_TTL_MS = envNumber("OVERVIEW_TTL_MS", 86_400_000, 1);
/** How long a request waits for a new image before it gets the previous one. */
export const OVERVIEW_WAIT_MS = envNumber("OVERVIEW_WAIT_MS", 300, 1);
/** The wait of a request that names none; an object so a test can shorten it. */
export const overviewWait = { ms: OVERVIEW_WAIT_MS };

/**
 * Encoder options of every stored tile PNG, native and overview (audit S-3).
 * More effort has no effect on the file size but costs time; less effort
 * shifts palette colours slightly.
 */
export const TILE_PNG_OPTIONS: Readonly<PngOptions> ={ palette: true, quality: 100, colors: 256, dither: 0, compressionLevel: 8, effort: 4 };

/** A fully transparent TILE_SIZE² PNG, shared by the empty native tile and empty overview tiles (audit S-3). */
export const EMPTY_TILE_PNG: Buffer = EMPTY_TILE_PNG_BYTES;

const HALF = TILE_SIZE / 2;
const RGBA = 4;

/**
 * Colour averaging happens in linear light: averaging the stored sRGB
 * values makes mixed blocks too dark. SRGB_TO_LINEAR maps a channel byte to
 * 0..LINEAR_MAX, LINEAR_TO_SRGB maps a linear average back to a byte.
 */
const LINEAR_MAX = 4095;
const SRGB_TO_LINEAR = new Uint16Array(256);
const LINEAR_TO_SRGB = new Uint8Array(LINEAR_MAX + 1);
for (let value = 0; value < 256; value++) {
	const c = value / 255;
	SRGB_TO_LINEAR[value] = Math.round((c <= 0.040_45 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4) * LINEAR_MAX);
}
for (let value = 0; value <= LINEAR_MAX; value++) {
	const c = value / LINEAR_MAX;
	LINEAR_TO_SRGB[value] = Math.round((c <= 0.003_130_8 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055) * 255);
}

export function validateOverviewCoords(level: number, x: number, y: number): boolean {
	if (!Number.isInteger(level) || level < 1 || level > MAX_OVERVIEW_LEVEL) return false;
	const count = Math.ceil(TILE_COUNT / 2 ** level);
	return Number.isInteger(x) && Number.isInteger(y) && x >= 0 && y >= 0 && x < count && y < count;
}

/**
 * Bump the version of every overview tile above a changed native tile. Only
 * rows that exist are touched: a tile nobody has requested yet is rendered
 * fresh on its first request anyway.
 */
export async function markOverviewDirty(prisma: PrismaClient, season: number, tileX: number, tileY: number): Promise<void> {
	const positions: Prisma.Sql[] = [];
	for (let level = 1; level <= MAX_OVERVIEW_LEVEL; level++) {
		positions.push(Prisma.sql`(level = ${level} AND x = ${tileX >> level} AND y = ${tileY >> level})`);
	}
	await prisma.$executeRaw`
		UPDATE OverviewTile SET version = version + 1
		WHERE season = ${season} AND (${Prisma.join(positions, " OR ")})
	`;
}

interface OverviewResult {
	buffer: Buffer;
	updatedAt: Date;
	/** True when this is the previous image and a new one is being rendered. */
	stale?: boolean;
}

const inFlight = new Map<string, Promise<OverviewResult>>();

/**
 * One overview tile. A tile whose stored image is out of date is rendered
 * again; when that takes longer than `waitMs` the previous image is answered
 * (`stale: true`) and the render finishes in the background, so a zoomed-out
 * view never waits for a whole subtree (a level-7 tile took up to two
 * minutes). The map asks again every 15 s and then gets the new image. A tile
 * without a stored image, and `waitMs = Infinity`, always wait.
 */
export async function getOverviewTile(
	prisma: PrismaClient,
	level: number,
	x: number,
	y: number,
	season = 0,
	waitMs: number = overviewWait.ms
): Promise<OverviewResult> {
	const where = { season_level_x_y: { season, level, x, y } };
	// Read first (audit P-42): the row is inserted only when it is missing.
	// The row exists BEFORE its version is read, so a paint that lands while
	// a render runs bumps a row and the next request re-renders.
	let row = await prisma.overviewTile.findUnique({ where });
	if (!row) {
		// No row is stored for an empty area: anonymous requests for unseen
		// coordinates must not grow the table (up to ~1.4M rows otherwise).
		// A later paint below finds no row to mark dirty, so the next request
		// lands here again and renders the painted tile.
		if (!await hasNativeTiles(prisma, level, x, y, season)) {
			return { buffer: EMPTY_TILE_PNG, updatedAt: new Date(0) };
		}
		await prisma.$executeRaw`
			INSERT IGNORE INTO OverviewTile (season, level, x, y, updatedAt) VALUES (${season}, ${level}, ${x}, ${y}, NOW(3))
		`;
		row = await prisma.overviewTile.findUniqueOrThrow({ where });
	}
	const stored = row.imageData ? { buffer: Buffer.from(row.imageData), updatedAt: row.updatedAt } : null;
	if (stored && row.renderedVersion >= row.version && Date.now() - row.updatedAt.getTime() < OVERVIEW_TTL_MS) {
		return stored;
	}

	const key = `${season}/${level}/${x}/${y}`;
	let render = inFlight.get(key);
	if (!render) {
		const version = row.version;
		render = (async () => {
			const buffer = await renderOverviewTile(prisma, level, x, y, season);
			const updated = await prisma.overviewTile.update({
				where,
				data: { imageData: new Uint8Array(buffer), renderedVersion: version }
			});
			return { buffer, updatedAt: updated.updatedAt };
		})()
			.finally(() => inFlight.delete(key));
		inFlight.set(key, render);
	}
	if (!stored || waitMs === Number.POSITIVE_INFINITY) return render;

	let timer: NodeJS.Timeout | undefined;
	const late = new Promise<null>(resolve => {
		timer = setTimeout(() => resolve(null), waitMs);
	});
	// The render goes on after a stale answer: its failure has no request left.
	render.catch((error: unknown) => console.error(`[Overview] render of ${key} failed:`, error));
	try {
		const result = await Promise.race([render, late]);
		return result ?? { ...stored, stale: true };
	} catch {
		return { ...stored, stale: true };
	} finally {
		clearTimeout(timer);
	}
}

interface RawImage {
	data: Buffer;
}

/**
 * True when at least one native tile lies under this overview tile. A tile
 * row without an image counts too (audit B-10): its pixels are rendered
 * when the level-1 tile above it is built.
 */
async function hasNativeTiles(prisma: PrismaClient, level: number, x: number, y: number, season: number): Promise<boolean> {
	const span = 2 ** level;
	const rows = await prisma.$queryRaw<{ one: number }[]>`
		SELECT 1 AS one FROM Tile
		WHERE season = ${season} AND x >= ${x * span} AND x < ${(x + 1) * span}
			AND y >= ${y * span} AND y < ${(y + 1) * span}
		LIMIT 1
	`;
	return rows.length > 0;
}

/**
 * The PNG of a native tile whose stored image is NULL (a draw failed, or it
 * was never drawn). getTileImage renders it from the Pixel table and stores
 * it, as a z11 request would. Dynamic import: pixel.ts imports this module.
 */
async function renderMissingNativeTile(tileX: number, tileY: number, season: number): Promise<Buffer | null> {
	try {
		const { pixelService } = await import("./pixel.js");
		return (await pixelService.getTileImage(tileX, tileY, season)).buffer;
	} catch (error) {
		console.error(`[Overview] tile (${tileX}, ${tileY}) has no image and could not be rendered:`, error);
		return null;
	}
}

async function decodeTile(png: Buffer): Promise<RawImage | null> {
	try {
		const { data, info } = await sharp(png)
			.ensureAlpha()
			.raw()
			.toBuffer({ resolveWithObject: true });
		if (info.width !== TILE_SIZE || info.height !== TILE_SIZE) return null;
		return { data };
	} catch {
		return null;
	}
}

/**
 * Writes the 2× downsample of `child` into quadrant (qx, qy) of `out`
 * (both RGBA, TILE_SIZE²). A block is painted when any of its four pixels
 * is opaque; its colour is the average of its painted pixels, so art keeps
 * its shading from far away instead of turning into speckles, and a lone
 * pixel still shows at full strength. A block of one colour keeps exactly
 * that colour.
 */
function downsampleInto(out: Buffer, child: RawImage, qx: number, qy: number): boolean {
	let painted = false;
	const { data } = child;
	for (let y = 0; y < HALF; y++) {
		for (let x = 0; x < HALF; x++) {
			let count = 0;
			let first = 0;
			let same = true;
			let r = 0;
			let g = 0;
			let b = 0;
			for (let dy = 0; dy < 2; dy++) {
				for (let dx = 0; dx < 2; dx++) {
					const i = ((y * 2 + dy) * TILE_SIZE + (x * 2 + dx)) * RGBA;
					if (data[i + 3] === 0) continue;
					const rgb = (data[i]! << 16) | (data[i + 1]! << 8) | data[i + 2]!;
					if (count === 0) first = rgb;
					else if (rgb !== first) same = false;
					r += SRGB_TO_LINEAR[data[i]!]!;
					g += SRGB_TO_LINEAR[data[i + 1]!]!;
					b += SRGB_TO_LINEAR[data[i + 2]!]!;
					count++;
				}
			}
			if (count === 0) continue;
			const o = ((qy * HALF + y) * TILE_SIZE + (qx * HALF + x)) * RGBA;
			if (same) {
				out[o] = first >> 16;
				out[o + 1] = (first >> 8) & 0xFF;
				out[o + 2] = first & 0xFF;
			} else {
				out[o] = LINEAR_TO_SRGB[Math.round(r / count)]!;
				out[o + 1] = LINEAR_TO_SRGB[Math.round(g / count)]!;
				out[o + 2] = LINEAR_TO_SRGB[Math.round(b / count)]!;
			}
			out[o + 3] = 255;
			painted = true;
		}
	}
	return painted;
}

async function renderOverviewTile(
	prisma: PrismaClient,
	level: number,
	x: number,
	y: number,
	season: number
): Promise<Buffer> {
	// Empty subtrees end here: without this an empty level-7 tile would visit
	// 4^6 children (each a cache read) before answering "transparent".
	if (!await hasNativeTiles(prisma, level, x, y, season)) return EMPTY_TILE_PNG;

	const out = Buffer.alloc(TILE_SIZE * TILE_SIZE * RGBA);
	let painted = false;

	if (level === 1) {
		// Four native tile PNGs (the images players see), 2× down each. A
		// tile without a stored image is rendered first instead of skipped
		// (audit B-10): its pixels used to stay invisible below z11.
		const tiles = await prisma.tile.findMany({
			where: { season, x: { in: [2 * x, 2 * x + 1] }, y: { in: [2 * y, 2 * y + 1] } },
			select: { x: true, y: true, imageData: true }
		});
		for (const tile of tiles) {
			const png = tile.imageData ? Buffer.from(tile.imageData) : await renderMissingNativeTile(tile.x, tile.y, season);
			if (!png) continue;
			const raw = await decodeTile(png);
			if (raw && downsampleInto(out, raw, tile.x - 2 * x, tile.y - 2 * y)) painted = true;
		}
	} else {
		// Four children of the level below, each fresh by construction.
		const childCount = Math.ceil(TILE_COUNT / 2 ** (level - 1));
		for (let dy = 0; dy < 2; dy++) {
			for (let dx = 0; dx < 2; dx++) {
				const cx = 2 * x + dx;
				const cy = 2 * y + dy;
				if (cx >= childCount || cy >= childCount) continue;
				const child = await getOverviewTile(prisma, level - 1, cx, cy, season, Number.POSITIVE_INFINITY);
				const raw = await decodeTile(child.buffer);
				if (raw && downsampleInto(out, raw, dx, dy)) painted = true;
			}
		}
	}

	if (!painted) return EMPTY_TILE_PNG;
	return await sharp(out, { raw: { width: TILE_SIZE, height: TILE_SIZE, channels: 4 } })
		.png(TILE_PNG_OPTIONS)
		.toBuffer();
}

/**
 * One overview tile from the PNGs of its four children, in the order
 * top-left, top-right, bottom-left, bottom-right (null = no image there).
 * The same downsample as the pyramid above. The canvas archive builds the
 * levels above MAX_OVERVIEW_LEVEL with it (services/archive.ts).
 */
export async function renderOverviewFromChildren(children: readonly (Buffer | null)[]): Promise<Buffer> {
	const out = Buffer.alloc(TILE_SIZE * TILE_SIZE * RGBA);
	let painted = false;
	for (let i = 0; i < 4; i++) {
		const png = children[i];
		if (!png) continue;
		const raw = await decodeTile(png);
		if (raw && downsampleInto(out, raw, i % 2, i >> 1)) painted = true;
	}
	if (!painted) return EMPTY_TILE_PNG;
	return await sharp(out, { raw: { width: TILE_SIZE, height: TILE_SIZE, channels: 4 } })
		.png(TILE_PNG_OPTIONS)
		.toBuffer();
}
