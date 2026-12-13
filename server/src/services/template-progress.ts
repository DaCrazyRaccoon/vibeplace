import { gunzipSync } from "node:zlib";
import type { PrismaClient } from "@prisma/client";
import sharp from "sharp";
import { TILE_COUNT, TILE_SIZE } from "../config/pixel.js";
import { COLOR_PALETTE, onPaletteChange, paletteIds } from "../utils/colors.js";
import { shareOrigin } from "./event-share.js";

/**
 * How much of a shared template is painted: the share of its visible pixels
 * that have the right colour on the canvas. For the link preview of a
 * template link (services/link-preview.ts); nothing else asks for it.
 *
 * The template comes from the share service by its code. It is read like the
 * template tool reads it: a pixel counts when its alpha is over 128, its
 * colour is the nearest palette colour, and the colours the sharer hid are
 * left out. The canvas side is the stored tile pictures, the same pixels the
 * tool compares with in the browser.
 *
 * Bounds: one answer per code a minute, two templates worked on at a time,
 * 4,000,000 pixels and 16 tiles per template at most. Anything over a bound,
 * and any failure, is "no progress" (null): the preview then has no bar.
 */

export interface TemplateProgress {
	correct: number;
	total: number;
	/** When the canvas was compared. */
	at: Date;
}

/** Largest template (width x height) that is compared. */
export const MAX_PROGRESS_PIXELS = 4_000_000;
/** Most tiles one template may touch. */
export const MAX_PROGRESS_TILES = 16;
/** How long an answer is kept. */
export const PROGRESS_TTL_MS = 60_000;

const MAX_PAYLOAD_CHARS = 12_000_000;
const MAX_JSON_BYTES = 16 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 4000;
const MAX_RUNNING = 2;
const ANSWER_LIMIT = 200;
/** Decoded templates kept (their pixels never change under one code). */
const TARGET_BUDGET_PIXELS = 8_000_000;

const WORLD_PIXELS = TILE_COUNT * TILE_SIZE;
const SHARE_CODE = /^[\dA-Za-z]{10}$/;
const PAYLOAD = /^OPTT1([GJ])\.([\w-]+)$/;

/**
 * The palette as packed RGB by colour id (0 = no colour), rebuilt whenever
 * the palette changes. PACKED and ID_BY_RGB hold every known colour, the
 * disabled ones too (their pixels are still on the canvas); MATCH_IDS, the
 * colours a picture is matched to, holds only the enabled ones.
 */
const pack = (r: number, g: number, b: number) => (r << 16) | (g << 8) | b;
const PACKED = new Int32Array(256)
	.fill(-1);
const ID_BY_RGB = new Map<number, number>();
let MATCH_IDS: number[] = [];
function rebuildPaletteTables(): void {
	PACKED.fill(-1);
	ID_BY_RGB.clear();
	MATCH_IDS = [];
	for (const id of paletteIds()) {
		const color = COLOR_PALETTE[id]!;
		PACKED[id] = pack(color.rgb[0], color.rgb[1], color.rgb[2]);
		if (!ID_BY_RGB.has(PACKED[id]!)) ID_BY_RGB.set(PACKED[id]!, id);
		if (color.enabled) MATCH_IDS.push(id);
	}
}
rebuildPaletteTables();
onPaletteChange(rebuildPaletteTables);

function nearestColorId(r: number, g: number, b: number): number {
	let best = 0;
	let bestDistance = Infinity;
	for (const id of MATCH_IDS) {
		const [pr, pg, pb] = COLOR_PALETTE[id]!.rgb;
		const distance = (r - pr) ** 2 + (g - pg) ** 2 + (b - pb) ** 2;
		if (distance < bestDistance) {
			bestDistance = distance;
			best = id;
		}
	}
	return best;
}

export interface TemplateTarget {
	/** World pixel of the top-left corner. */
	gx: number;
	gy: number;
	w: number;
	h: number;
	/** Wanted colour id per pixel, 0 = none. */
	grid: Uint8Array;
	total: number;
}

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/**
 * The pixels a share asks for, or null when it has no place, no visible
 * pixel, is over the bounds, or was resized by its sharer (the tool's
 * resampling cannot be repeated here pixel for pixel, and a near count would
 * pass for an exact one).
 */
export async function templateTarget(payload: string): Promise<TemplateTarget | null> {
	const match = PAYLOAD.exec(payload.trim());
	if (!match) return null;
	let bytes = Buffer.from(match[2]!, "base64url");
	if (match[1] === "G") bytes = gunzipSync(bytes, { maxOutputLength: MAX_JSON_BYTES });
	if (bytes.length > MAX_JSON_BYTES) return null;
	const share = JSON.parse(bytes.toString("utf8")) as { d?: unknown; w?: unknown; h?: unknown; p?: unknown; x?: unknown } | null;
	if (!share || typeof share.d !== "string" || !Array.isArray(share.p) || !finite(share.p[0]) || !finite(share.p[1])) return null;
	const image = /^data:image\/[\d+.a-z-]{1,40};base64,(.+)$/is.exec(share.d);
	if (!image) return null;

	const gx = Math.round(share.p[0]);
	const gy = Math.round(share.p[1]);
	const hidden = new Set(Array.isArray(share.x) ? share.x.filter(id => Number.isInteger(id)) as number[] : []);
	const target = await imageTarget(Buffer.from(image[1]!, "base64"), {
		gx, gy,
		...(finite(share.w) ? { w: Math.round(share.w) } : {}),
		...(finite(share.h) ? { h: Math.round(share.h) } : {})
	}, hidden);
	if (!target) return null;
	const tiles = (Math.floor((gx + target.w - 1) / TILE_SIZE) - Math.floor(gx / TILE_SIZE) + 1) * (Math.floor((gy + target.h - 1) / TILE_SIZE) - Math.floor(gy / TILE_SIZE) + 1);
	return tiles > MAX_PROGRESS_TILES ? null : target;
}

/**
 * The pixels a picture asks for at a place: palette colour per pixel, without
 * the `hidden` colours. Null when the picture cannot be read, has no visible
 * pixel, is over MAX_PROGRESS_PIXELS, or its placed size (`w`, `h`) is not
 * its own size. Shares and account templates (services/template-restore.ts)
 * are read by this one function.
 */
export async function imageTarget(bytes: Buffer, place: { gx: number; gy: number; w?: number; h?: number }, hidden: ReadonlySet<number> = new Set()): Promise<TemplateTarget | null> {
	const source = sharp(bytes, { limitInputPixels: MAX_PROGRESS_PIXELS });
	const { width, height } = await source.metadata();
	if (!width || !height) return null;
	const w = place.w ?? width;
	const h = place.h ?? height;
	if (w !== width || h !== height || w * h > MAX_PROGRESS_PIXELS) return null;

	const rgba = await source.ensureAlpha()
		.raw()
		.toBuffer();
	const grid = new Uint8Array(w * h);
	const memo = new Map<number, number>();
	let total = 0;
	for (let p = 0, i = 0; p < grid.length; p++, i += 4) {
		if (rgba[i + 3]! <= 128) continue;
		const key = pack(rgba[i]!, rgba[i + 1]!, rgba[i + 2]!);
		let id = ID_BY_RGB.get(key) ?? memo.get(key);
		if (id === undefined) {
			id = nearestColorId(rgba[i]!, rgba[i + 1]!, rgba[i + 2]!);
			if (memo.size < 65_536) memo.set(key, id);
		}
		if (hidden.has(id)) continue;
		grid[p] = id;
		total++;
	}
	return total > 0 ? { gx: place.gx, gy: place.gy, w, h, grid, total } : null;
}

/** What the canvas has where a template wants a pixel. */
export const CANVAS_MISSING = 0;
export const CANVAS_CORRECT = 1;
export const CANVAS_WRONG = 2;
export type CanvasState = typeof CANVAS_MISSING | typeof CANVAS_CORRECT | typeof CANVAS_WRONG;

/**
 * Calls `visit` for every wanted pixel of the target that is on the world,
 * with its world coordinates, the wanted colour and what the stored tile
 * picture has there.
 */
export async function scanCanvas(prisma: PrismaClient, target: TemplateTarget, visit: (x: number, y: number, wanted: number, state: CanvasState) => void): Promise<void> {
	const { pixelService } = await import("./pixel.js");
	// Above and below the world nothing is painted. X goes round it: past
	// tile 2047 the target continues at tile 0 (`tx` keeps counting, `column`
	// is the stored tile).
	const left = Math.max(0, target.gx);
	const top = Math.max(0, target.gy);
	const right = target.gx + target.w;
	const bottom = Math.min(WORLD_PIXELS, target.gy + target.h);
	for (let ty = Math.floor(top / TILE_SIZE); ty * TILE_SIZE < bottom; ty++) {
		for (let tx = Math.floor(left / TILE_SIZE); tx * TILE_SIZE < right; tx++) {
			const column = tx % TILE_COUNT;
			const row = await prisma.tile.findFirst({ where: { season: 0, x: column, y: ty }, select: { id: true } });
			let data: Buffer | null = null;
			if (row) {
				const png = (await pixelService.getTileImage(column, ty)).buffer;
				const decoded = await sharp(png)
					.ensureAlpha()
					.raw()
					.toBuffer({ resolveWithObject: true });
				if (decoded.info.width === TILE_SIZE && decoded.info.height === TILE_SIZE) data = decoded.data;
			}
			const x0 = Math.max(left, tx * TILE_SIZE);
			const x1 = Math.min(right, (tx + 1) * TILE_SIZE);
			const y0 = Math.max(top, ty * TILE_SIZE);
			const y1 = Math.min(bottom, (ty + 1) * TILE_SIZE);
			for (let y = y0; y < y1; y++) {
				let t = (y - target.gy) * target.w + (x0 - target.gx);
				let i = ((y - ty * TILE_SIZE) * TILE_SIZE + (x0 - tx * TILE_SIZE)) * 4;
				for (let x = x0; x < x1; x++, t++, i += 4) {
					const wanted = target.grid[t]!;
					if (wanted === 0) continue;
					if (!data || data[i + 3] === 0) visit(x % WORLD_PIXELS, y, wanted, CANVAS_MISSING);
					else visit(x % WORLD_PIXELS, y, wanted, pack(data[i]!, data[i + 1]!, data[i + 2]!) === PACKED[wanted] ? CANVAS_CORRECT : CANVAS_WRONG);
				}
			}
		}
	}
}

/** Target pixels that have their colour on the canvas (the stored tile pictures). */
export async function countCorrect(prisma: PrismaClient, target: TemplateTarget): Promise<number> {
	let correct = 0;
	await scanCanvas(prisma, target, (_x, _y, _wanted, state) => {
		if (state === CANVAS_CORRECT) correct++;
	});
	return correct;
}

/** This site's own origin (EXTERNAL_URL), or null when it is not set or not a URL. */
function siteOrigin(): string | null {
	try {
		return new URL(process.env["EXTERNAL_URL"] ?? "").origin;
	} catch {
		return null;
	}
}

/** The share service, replaceable in tests: the stored payload of a code, or null. */
export const shareTransport = {
	async payload(code: string): Promise<string | null> {
		// The share service answers reads only for the sites it knows: the request names this site.
		const response = await fetch(`${shareOrigin()}/v1/share/${code}`, {
			headers: siteOrigin() ? { Origin: siteOrigin()! } : {},
			signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
		});
		if (!response.ok || !response.body) return null;
		if (Number(response.headers.get("content-length") ?? 0) > MAX_PAYLOAD_CHARS) return null;
		const chunks: Uint8Array[] = [];
		let size = 0;
		for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
			size += chunk.length;
			if (size > MAX_PAYLOAD_CHARS) return null;
			chunks.push(chunk);
		}
		return Buffer.concat(chunks)
			.toString("utf8");
	}
};

const answers = new Map<string, { at: number; value: Promise<TemplateProgress | null> }>();
const targets = new Map<string, TemplateTarget | null>();
// A kept target or answer was matched to the palette of its time.
onPaletteChange(() => {
	answers.clear();
	targets.clear();
});
let running = 0;

async function targetOf(code: string): Promise<TemplateTarget | null> {
	const kept = targets.get(code);
	if (kept !== undefined) {
		// Most recently used last.
		targets.delete(code);
		targets.set(code, kept);
		return kept;
	}
	const payload = await shareTransport.payload(code);
	// An unknown code is not kept: it may be stored a moment later.
	if (payload === null) return null;
	const target = await templateTarget(payload)
		.catch(() => null);
	targets.set(code, target);
	let pixels = 0;
	for (const entry of targets.values()) pixels += entry?.grid.length ?? 0;
	for (const [key, entry] of targets) {
		if (pixels <= TARGET_BUDGET_PIXELS && targets.size <= ANSWER_LIMIT) break;
		if (key === code) continue;
		pixels -= entry?.grid.length ?? 0;
		targets.delete(key);
	}
	return target;
}

/**
 * Progress of the template behind a share code, at most a minute old. Null
 * when there is nothing to show; never throws.
 */
export function templateProgress(prisma: PrismaClient, code: string): Promise<TemplateProgress | null> {
	if (!SHARE_CODE.test(code)) return Promise.resolve(null);
	const now = Date.now();
	const kept = answers.get(code);
	if (kept && now - kept.at < PROGRESS_TTL_MS) return kept.value;
	// Busy: this preview goes without a bar, and nothing is kept for it.
	if (running >= MAX_RUNNING) return Promise.resolve(null);
	for (const [key, entry] of answers) {
		if (now - entry.at >= PROGRESS_TTL_MS) answers.delete(key);
	}
	while (answers.size >= ANSWER_LIMIT) answers.delete(answers.keys()
		.next().value as string);
	running++;
	const value = (async () => {
		try {
			const target = await targetOf(code);
			if (!target) return null;
			const at = new Date();
			const correct = await countCorrect(prisma, target);
			return { correct, total: target.total, at };
		} catch (error) {
			console.error(`[LinkPreview] template progress of ${code} failed:`, error instanceof Error ? error.message : error);
			return null;
		} finally {
			running--;
		}
	})();
	answers.set(code, { at: now, value });
	return value;
}

/** For tests: forget every answer and decoded template. */
export function resetTemplateProgress(): void {
	answers.clear();
	targets.clear();
}
