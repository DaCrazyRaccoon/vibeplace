import { createHash } from "node:crypto";
import { gzipSync, inflateSync } from "node:zlib";
import { PrismaClient } from "@prisma/client";
import sharp from "sharp";
import { TILE_SIZE } from "../config/pixel.js";
import { COLOR_PALETTE } from "../utils/colors.js";
import { EventType, StopsConfig } from "./game-event-types.js";

/**
 * Template share codes for events, made by the server from the uploaded
 * template: the share service takes the site's key (TEMPLATE_SHARE_KEY, the
 * same secret as its ADMIN_SHARE_KEY) instead of a human check. Without a
 * key the admin's browser makes the codes and sends them with the event.
 */

const MIN_KEY_CHARS = 32;
/** Largest image a code is made for; a wider template starts without one. */
export const MAX_SHARE_PIXELS = 16_000_000;
const PREVIEW_EDGE = 512;
const SHARE_TIMEOUT_MS = 20_000;
const PARALLEL = 4;

export function shareKey(): string | null {
	const key = process.env["TEMPLATE_SHARE_KEY"]?.trim() ?? "";
	return key.length >= MIN_KEY_CHARS ? key : null;
}

export function shareOrigin(): string {
	return (process.env["TEMPLATE_SHARE_ORIGIN"]?.trim() || "https://share.example.invalid").replace(/\/+$/, "");
}

export interface ShareTile {
	tileX: number;
	tileY: number;
	/** One tile: a palette colour id per pixel, 0 = no target. */
	grid: Uint8Array;
}

export interface ShareBounds {
	gx: number;
	gy: number;
	w: number;
	h: number;
}

/** The smallest box around every target pixel, in world pixels; null when there is none. */
export function shareBounds(tiles: ShareTile[]): ShareBounds | null {
	let minX = Infinity;
	let minY = Infinity;
	let maxX = -Infinity;
	let maxY = -Infinity;
	for (const tile of tiles) {
		for (let y = 0; y < TILE_SIZE; y++) {
			for (let x = 0; x < TILE_SIZE; x++) {
				if (tile.grid[y * TILE_SIZE + x] === 0) continue;
				const gx = tile.tileX * TILE_SIZE + x;
				const gy = tile.tileY * TILE_SIZE + y;
				if (gx < minX) minX = gx;
				if (gx > maxX) maxX = gx;
				if (gy < minY) minY = gy;
				if (gy > maxY) maxY = gy;
			}
		}
	}
	if (minX === Infinity) return null;
	return { gx: minX, gy: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
}

function paint(tiles: ShareTile[], bounds: ShareBounds): Buffer {
	const rgba = Buffer.alloc(bounds.w * bounds.h * 4);
	for (const tile of tiles) {
		for (let y = 0; y < TILE_SIZE; y++) {
			const py = tile.tileY * TILE_SIZE + y - bounds.gy;
			if (py < 0 || py >= bounds.h) continue;
			for (let x = 0; x < TILE_SIZE; x++) {
				const colorId = tile.grid[y * TILE_SIZE + x]!;
				const px = tile.tileX * TILE_SIZE + x - bounds.gx;
				const color = colorId === 0 ? undefined : COLOR_PALETTE[colorId];
				if (!color || px < 0 || px >= bounds.w) continue;
				const offset = (py * bounds.w + px) * 4;
				rgba[offset] = color.rgb[0];
				rgba[offset + 1] = color.rgb[1];
				rgba[offset + 2] = color.rgb[2];
				rgba[offset + 3] = 255;
			}
		}
	}
	return rgba;
}

const dataUrl = (png: Buffer) => `data:image/png;base64,${png.toString("base64")}`;

/**
 * The share of a template in the template tool's format (v3: image, small
 * preview, size, place) with the hash the service files it under. Null when
 * the template is empty or too large.
 */
export async function buildShare(name: string, tiles: ShareTile[]): Promise<{ payload: string; identity: string } | null> {
	const bounds = shareBounds(tiles);
	if (!bounds || bounds.w * bounds.h > MAX_SHARE_PIXELS) return null;
	const raw = { raw: { width: bounds.w, height: bounds.h, channels: 4 as const } };
	const rgba = paint(tiles, bounds);
	const image = dataUrl(await sharp(rgba, raw)
		.png({ compressionLevel: 9 })
		.toBuffer());
	const scale = Math.min(1, PREVIEW_EDGE / Math.max(bounds.w, bounds.h));
	const preview = dataUrl(await sharp(rgba, raw)
		.resize(Math.max(1, Math.round(bounds.w * scale)), Math.max(1, Math.round(bounds.h * scale)), { kernel: "nearest" })
		.png()
		.toBuffer());
	const look = { w: bounds.w, h: bounds.h, o: 0.7, a: true, x: [] as number[], p: [bounds.gx, bounds.gy] };
	const payload = `OPTT1G.${gzipSync(JSON.stringify({ v: 3, n: name.slice(0, 80), d: image, r: preview, ...look }))
		.toString("base64url")}`;
	const identity = createHash("sha256")
		.update(JSON.stringify({ d: image, ...look }))
		.digest("base64url");
	return { payload, identity };
}

/** Stores one share with the site's key; null when there is no key, no image or the service fails. */
export async function createShareCode(name: string, tiles: ShareTile[]): Promise<string | null> {
	const key = shareKey();
	if (!key) return null;
	try {
		const share = await buildShare(name, tiles);
		if (!share) return null;
		const response = await fetch(`${shareOrigin()}/v1/share`, {
			method: "POST",
			headers: { "content-type": "application/json", "x-share-key": key },
			body: JSON.stringify(share),
			signal: AbortSignal.timeout(SHARE_TIMEOUT_MS)
		});
		const result = await response.json()
			.catch(() => null) as { code?: unknown; error?: unknown } | null;
		if (!response.ok || typeof result?.code !== "string" || !/^[\dA-Za-z]{10}$/.test(result.code)) {
			console.error(`[GameEvent] share service refused "${name}": ${response.status} ${typeof result?.error === "string" ? result.error : ""}`);
			return null;
		}
		return result.code;
	} catch (error) {
		console.error(`[GameEvent] share code for "${name}" failed:`, error);
		return null;
	}
}

async function stopTiles(prisma: PrismaClient, eventId: number, stop: number): Promise<ShareTile[]> {
	const targets = await prisma.gameEventTarget.findMany({ where: { eventId, stop }, select: { tileX: true, tileY: true, data: true } });
	return targets.map(target => ({ tileX: target.tileX, tileY: target.tileY, grid: inflateSync(target.data, { maxOutputLength: TILE_SIZE * TILE_SIZE }) }));
}

/**
 * Makes the share codes a new event still lacks and saves them: one for a
 * mosaic (on the event), one per stop of a tour or tile build from
 * `firstStop` on (earlier stops are already painted). `config` gets the stop
 * codes too. Returns the mosaic's code and how many of the wanted codes were made.
 *
 * Only the first open stop's code is waited for (the start notice shows it):
 * a code takes seconds, and a build of many tiles would outlast the request.
 * The others are made after the answer; `onLater` runs when they are saved.
 */
export async function makeEventShareCodes(
	prisma: PrismaClient,
	event: { id: number; title: string; templateCode: string | null },
	type: EventType,
	config: StopsConfig | null,
	firstStop: number,
	onLater?: () => void
): Promise<{ templateCode: string | null; made: number; wanted: number }> {
	if (type === "mosaic") {
		if (event.templateCode) return { templateCode: event.templateCode, made: 0, wanted: 0 };
		const code = await createShareCode(event.title, await stopTiles(prisma, event.id, 0));
		if (code) await prisma.gameEvent.update({ where: { id: event.id }, data: { templateCode: code } });
		return { templateCode: code, made: code ? 1 : 0, wanted: 1 };
	}
	if ((type !== "tour" && type !== "tilebuild") || !config) return { templateCode: event.templateCode, made: 0, wanted: 0 };
	const todo = [...config.stops.keys()].filter(stop => stop >= firstStop && !config.stops[stop]!.templateCode);
	const makeCode = async (stop: number) => {
		const label = config.stops[stop]!.title ?? String(stop + 1);
		return createShareCode(`${event.title}: ${label}`, await stopTiles(prisma, event.id, stop));
	};
	const now = todo.filter(stop => stop === firstStop);
	const later = todo.filter(stop => stop !== firstStop);
	let made = 0;
	for (const stop of now) {
		const code = await makeCode(stop);
		if (!code) continue;
		config.stops[stop]!.templateCode = code;
		made++;
	}
	if (made > 0) await prisma.gameEvent.update({ where: { id: event.id }, data: { config: JSON.stringify(config) } });
	if (later.length > 0) {
		void makeLaterCodes(prisma, event.id, later, makeCode)
			.then(onLater)
			.catch((error: unknown) => console.error(`[GameEvent] share codes of event ${event.id} failed:`, error));
	}
	return { templateCode: event.templateCode, made, wanted: now.length };
}

/** The codes of the stops that open later; each is saved into the stored config as it arrives. */
async function makeLaterCodes(prisma: PrismaClient, eventId: number, stops: number[], makeCode: (stop: number) => Promise<string | null>): Promise<void> {
	const next = stops[Symbol.iterator]();
	await Promise.all(Array.from({ length: PARALLEL }, async () => {
		for (const stop of next) {
			const code = await makeCode(stop);
			if (!code) continue;
			// Read and write in one transaction: an edit of the event may have changed the config meanwhile.
			await prisma.$transaction(async (tx) => {
				const rows = await tx.$queryRaw<{ config: string | null }[]>`SELECT config FROM GameEvent WHERE id = ${eventId} FOR UPDATE`;
				const stored = rows[0]?.config ? JSON.parse(rows[0].config) as StopsConfig : null;
				const target = stored?.stops[stop];
				if (!stored || !target || target.templateCode) return;
				target.templateCode = code;
				await tx.gameEvent.update({ where: { id: eventId }, data: { config: JSON.stringify(stored) } });
			});
		}
	}));
}
