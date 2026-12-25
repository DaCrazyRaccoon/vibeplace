import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { inflateSync } from "node:zlib";
import { PrismaClient } from "@prisma/client";
import sharp, { OverlayOptions } from "sharp";
import { aroundTheEdge, TILE_COUNT, TILE_SIZE } from "../config/pixel.js";
import { EventPayout, eventScore, getActiveEvents, liveStandings, rankParticipants, serialize, SerializedEvent } from "./game-event.js";
import { BlindState, ClashConfig, ClashState, HillState, MosaicState, StopsConfig, StopsState, teamName, TreasureConfig, TreasureState, usesTargets } from "./game-event-types.js";
import { eventSpot } from "./link-preview.js";
import { EMPTY_TILE_PNG, getOverviewTile, MAX_OVERVIEW_LEVEL } from "./overview.js";

/**
 * Past events for players: the list and detail of ended events, the final
 * picture of each (GameEventImage, made when the event ends), its timelapse
 * video (a file under EVENT_MEDIA_DIR, uploaded by the Discord bot) and the
 * leaderboard of a running event.
 *
 * Everything here is public. An answer holds display names, account ids,
 * pixels and droplets of an event, and nothing else of a player.
 */

/* ---------------- Files ---------------------------------------------- */

/** Folder of event videos. EVENT_MEDIA_DIR in .env; unset = "event-media" under the working directory. */
export function eventMediaDir(): string {
	return path.resolve(process.env["EVENT_MEDIA_DIR"]?.trim() || "event-media");
}

/** Largest timelapse the upload route takes. */
export const MAX_TIMELAPSE_BYTES = 25 * 1024 * 1024;

export function timelapsePath(eventId: number): string {
	return path.join(eventMediaDir(), `timelapse-${eventId}.mp4`);
}

/** Size and time of an event's timelapse file, or null when it has none. */
export async function timelapseInfo(eventId: number): Promise<{ size: number; mtimeMs: number } | null> {
	try {
		const stat = await fs.stat(timelapsePath(eventId));
		return stat.isFile() && stat.size > 0 ? { size: stat.size, mtimeMs: stat.mtimeMs } : null;
	} catch {
		return null;
	}
}

/** An MP4 starts with a box whose type is "ftyp". */
export function looksLikeMp4(bytes: Buffer): boolean {
	return bytes.length >= 12 && bytes.subarray(4, 8)
		.toString("latin1") === "ftyp";
}

/** Writes the timelapse of an event; a file that is there already is replaced in one step. */
export async function saveTimelapse(eventId: number, bytes: Buffer): Promise<void> {
	const target = timelapsePath(eventId);
	await fs.mkdir(path.dirname(target), { recursive: true });
	const temp = `${target}.${process.pid}.${Date.now()}.tmp`;
	try {
		await fs.writeFile(temp, bytes);
		await fs.rename(temp, target);
	} catch (error) {
		await fs.rm(temp, { force: true })
			.catch(() => null);
		throw error;
	}
}

export async function removeTimelapse(eventId: number): Promise<void> {
	await fs.rm(timelapsePath(eventId), { force: true });
}

/* ---------------- Final picture -------------------------------------- */

/** Longest side of a stored picture. */
export const FINAL_IMAGE_EDGE = 1024;
/** Longest side of the area that is put together before it is scaled down. */
const COMPOSE_EDGE = 2048;

interface Box {
	left: number;
	top: number;
	width: number;
	height: number;
}

function boxOfTiles(tiles: { x: number; y: number }[]): Box | null {
	const valid = tiles.filter(tile => Number.isInteger(tile.x) && Number.isInteger(tile.y) && tile.x >= 0 && tile.y >= 0 && tile.x < TILE_COUNT && tile.y < TILE_COUNT);
	if (valid.length === 0) return null;
	const xs = aroundTheEdge(valid.map(tile => tile.x));
	const ys = valid.map(tile => tile.y);
	const left = Math.min(...xs) * TILE_SIZE;
	const top = Math.min(...ys) * TILE_SIZE;
	return { left, top, width: (Math.max(...xs) + 1) * TILE_SIZE - left, height: (Math.max(...ys) + 1) * TILE_SIZE - top };
}

/** The box around every target pixel of an event's template, in world pixels. */
async function boxOfTargets(prisma: PrismaClient, eventId: number): Promise<Box | null> {
	const ids = await prisma.gameEventTarget.findMany({ where: { eventId }, select: { id: true } });
	let minX = Infinity;
	let minY = Infinity;
	let maxX = -Infinity;
	let maxY = -Infinity;
	// Tiles on both sides of the world's edge: the low side comes after the high one.
	const columns = await prisma.gameEventTarget.findMany({ where: { eventId }, select: { tileX: true } });
	const across = aroundTheEdge(columns.map(row => row.tileX))
		.some(column => column >= TILE_COUNT);
	// One tile at a time: a template of 100 tiles never sits in memory at once.
	for (const { id } of ids) {
		const target = await prisma.gameEventTarget.findUnique({ where: { id }, select: { tileX: true, tileY: true, data: true } });
		if (!target) continue;
		if (across && target.tileX < TILE_COUNT / 2) target.tileX += TILE_COUNT;
		const grid = inflateSync(target.data, { maxOutputLength: TILE_SIZE * TILE_SIZE });
		for (let y = 0; y < TILE_SIZE; y++) {
			const row = y * TILE_SIZE;
			for (let x = 0; x < TILE_SIZE; x++) {
				if (grid[row + x] === 0) continue;
				const gx = target.tileX * TILE_SIZE + x;
				const gy = target.tileY * TILE_SIZE + y;
				if (gx < minX) minX = gx;
				if (gx > maxX) maxX = gx;
				if (gy < minY) minY = gy;
				if (gy > maxY) maxY = gy;
			}
		}
	}
	if (minX === Infinity) return null;
	return { left: minX, top: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
}

/**
 * The area the final picture shows: the template (mosaic, tour, tile build)
 * or the event tiles (classic, clash). A treasure hunt has no area. An area
 * too wide to draw (tiles far apart) is cut to its first tile.
 */
export async function eventArea(prisma: PrismaClient, event: SerializedEvent): Promise<Box | null> {
	const box = (usesTargets(event.type) ? await boxOfTargets(prisma, event.id) : null) ?? boxOfTiles(event.tiles);
	if (!box) return null;
	if (Math.max(box.width, box.height) / 2 ** MAX_OVERVIEW_LEVEL <= COMPOSE_EDGE) return box;
	return boxOfTiles(event.tiles.slice(0, 1));
}

async function tileImage(prisma: PrismaClient, level: number, x: number, y: number): Promise<Buffer | null> {
	if (level === 0) {
		const row = await prisma.tile.findFirst({ where: { season: 0, x, y }, select: { id: true } });
		if (!row) return null;
		const { pixelService } = await import("./pixel.js");
		return (await pixelService.getTileImage(x, y)).buffer;
	}
	const { buffer } = await getOverviewTile(prisma, level, x, y);
	return buffer.equals(EMPTY_TILE_PNG) ? null : buffer;
}

/** PNG of a world box from the live canvas, its longest side at most FINAL_IMAGE_EDGE; unpainted pixels stay transparent. */
export async function renderArea(prisma: PrismaClient, box: Box): Promise<{ png: Buffer; width: number; height: number }> {
	let level = 0;
	while (level < MAX_OVERVIEW_LEVEL && Math.max(box.width, box.height) / 2 ** level > COMPOSE_EDGE) level++;
	const scale = 2 ** level;
	const left = Math.floor(box.left / scale);
	const top = Math.floor(box.top / scale);
	const width = Math.max(1, Math.min(COMPOSE_EDGE, Math.ceil((box.left + box.width) / scale) - left));
	const height = Math.max(1, Math.min(COMPOSE_EDGE, Math.ceil((box.top + box.height) / scale) - top));
	const columns = Math.ceil(TILE_COUNT / scale);
	const lastTile = columns - 1;
	const pieces: OverlayOptions[] = [];
	for (let ty = Math.floor(top / TILE_SIZE); ty <= Math.min(lastTile, Math.floor((top + height - 1) / TILE_SIZE)); ty++) {
		// X goes round the world: a box past tile 2047 continues at tile 0.
		for (let tx = Math.floor(left / TILE_SIZE); tx <= Math.floor((left + width - 1) / TILE_SIZE); tx++) {
			const png = await tileImage(prisma, level, ((tx % columns) + columns) % columns, ty);
			if (!png) continue;
			const l = Math.max(left, tx * TILE_SIZE);
			const t = Math.max(top, ty * TILE_SIZE);
			const r = Math.min(left + width, (tx + 1) * TILE_SIZE);
			const b = Math.min(top + height, (ty + 1) * TILE_SIZE);
			if (r <= l || b <= t) continue;
			const input = await sharp(png)
				.ensureAlpha()
				.extract({ left: l - tx * TILE_SIZE, top: t - ty * TILE_SIZE, width: r - l, height: b - t })
				.png()
				.toBuffer();
			pieces.push({ input, left: l - left, top: t - top });
		}
	}
	const area = await sharp({ create: { width, height, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
		.composite(pieces)
		.png()
		.toBuffer();
	const shrink = Math.min(1, FINAL_IMAGE_EDGE / Math.max(width, height));
	const outWidth = Math.max(1, Math.round(width * shrink));
	const outHeight = Math.max(1, Math.round(height * shrink));
	const png = await sharp(area)
		.resize(outWidth, outHeight, { kernel: "nearest", fit: "fill" })
		.png({ compressionLevel: 9, palette: true, colors: 256, dither: 0 })
		.toBuffer();
	return { png, width: outWidth, height: outHeight };
}

/**
 * Makes and stores the final picture of an event from the canvas as it is
 * now. True when a picture was stored. The caller catches: a failure here
 * never undoes a settlement.
 */
export async function captureEventImage(prisma: PrismaClient, eventId: number): Promise<boolean> {
	const row = await prisma.gameEvent.findUnique({ where: { id: eventId } });
	if (!row) return false;
	const box = await eventArea(prisma, serialize(row));
	if (!box) return false;
	const { png, width, height } = await renderArea(prisma, box);
	const hash = createHash("sha256")
		.update(png)
		.digest("hex");
	const image = new Uint8Array(png);
	await prisma.gameEventImage.upsert({
		where: { eventId },
		create: { eventId, image, width, height, hash },
		update: { image, width, height, hash, createdAt: new Date() }
	});
	resetEventHistoryCaches();
	return true;
}

/* ---------------- Ended events --------------------------------------- */

export const HISTORY_DEFAULT_LIMIT = 12;
export const HISTORY_MAX_LIMIT = 30;
/** Rows of an ended event's leaderboard in the detail answer. */
export const HISTORY_LEADERBOARD_LIMIT = 100;
const WINNERS = 3;

export interface RankedRow {
	rank: number;
	userId: number;
	name: string;
	pixels: number;
	percent: number;
	droplets: number;
	/** King of the hill only: the rank and the share go by these. */
	points?: number;
}

export type HistoryResult =
	| { kind: "clash"; teams: { name: string; colorId: number; score: number; members: number; winner: boolean }[] }
	| { kind: "mosaic"; percent: number; correct: number; total: number }
	| { kind: "stops"; done: number; stops: number }
	| { kind: "treasure"; found: number; spots: number }
	| { kind: "hill"; leader: string | null; top: { name: string; points: number }[] }
	| { kind: "blind"; painters: number; pixels: number }
	| null;

/** The outcome that belongs to the event type (team scores, template percent, stops, spots). */
export function historyResult(event: SerializedEvent): HistoryResult {
	if (event.type === "clash") {
		const state = event.state as ClashState;
		const scores = (state.scores ?? []).map(Number);
		const best = Math.max(0, ...scores);
		return {
			kind: "clash",
			teams: (event.config as ClashConfig).teams.map((team, index) => ({
				name: teamName(team, index),
				colorId: team.colorId,
				score: scores[index] ?? 0,
				members: Number(state.sizes?.[index] ?? 0),
				winner: best > 0 && scores[index] === best
			}))
		};
	}
	if (event.type === "mosaic") {
		const state = event.state as MosaicState;
		return { kind: "mosaic", percent: Number(state.percent) || 0, correct: Number(state.correct) || 0, total: Number(state.total) || 0 };
	}
	if (event.type === "tour" || event.type === "tilebuild") {
		const stops = (event.config as StopsConfig).stops.length;
		return { kind: "stops", done: Math.min(stops, Number((event.state as StopsState).stop) || 0), stops };
	}
	if (event.type === "blind") {
		const state = event.state as BlindState;
		return { kind: "blind", painters: Number(state.painters) || 0, pixels: Number(state.pixels) || 0 };
	}
	if (event.type === "hill") {
		const state = event.state as HillState;
		const top = (state.top ?? []).slice(0, 10)
			.map(p => ({ name: p.name, points: p.points }));
		return { kind: "hill", leader: top[0]?.name ?? null, top };
	}
	if (event.type === "treasure") {
		const config = event.config as TreasureConfig;
		const state = event.state as TreasureState;
		// A spot counts once it has all its winners, as during the event.
		return { kind: "treasure", found: config.spots.filter((spot, index) => (state.spots?.[index]?.winners.length ?? 0) >= spot.winners).length, spots: config.spots.length };
	}
	return null;
}

/** Ranks as shown: the best score first. Players with the same score and droplets share a rank. */
function ranked(participants: EventPayout[]): RankedRow[] {
	const rows: RankedRow[] = [];
	for (const [index, p] of rankParticipants(participants)
		.entries()) {
		const before = rows[index - 1];
		const tie = before !== undefined && eventScore(before) === eventScore(p) && before.droplets === p.droplets;
		rows.push({ rank: tie ? before.rank : index + 1, userId: p.userId, name: p.name, pixels: p.pixels, percent: p.percent, droplets: p.droplets, ...(p.points !== undefined && { points: p.points }) });
	}
	return rows;
}

/** Who took part in each ended event. It never changes, so each event is read once (key: id and end time). */
const endedPlayers = new Map<string, Set<number>>();

/** The ended events a player took part in: everyone on the event's leaderboard, paid or not. */
export async function endedEventsJoined(prisma: PrismaClient, userId: number): Promise<number[]> {
	const ended = await prisma.gameEvent.findMany({ where: { endedAt: { not: null } }, select: { id: true, endedAt: true } });
	const keyOf = (event: { id: number; endedAt: Date | null }) => `${event.id}|${event.endedAt!.getTime()}`;
	const missing = ended.filter(event => !endedPlayers.has(keyOf(event)))
		.map(event => event.id);
	if (missing.length > 0) {
		for (const row of await prisma.gameEvent.findMany({ where: { id: { in: missing }, endedAt: { not: null } } })) {
			endedPlayers.set(keyOf(row), new Set((serialize(row).payouts?.participants ?? []).map(p => p.userId)));
		}
	}
	return ended.filter(event => endedPlayers.get(keyOf(event))
		?.has(userId))
		.map(event => event.id);
}

/** The names players go by today (a renamed or deleted account is shown as it is now). */
/** The names of accounts as they are now (nickname first). */
export async function currentNames(prisma: PrismaClient, userIds: number[]): Promise<Map<number, string>> {
	if (userIds.length === 0) return new Map();
	const users = await prisma.user.findMany({ where: { id: { in: [...new Set(userIds)] } }, select: { id: true, name: true, nickname: true } });
	return new Map(users.map(user => [user.id, user.nickname || user.name]));
}

function withNames(rows: RankedRow[], names: Map<number, string>): RankedRow[] {
	return rows.map(row => ({ ...row, name: names.get(row.userId) ?? row.name }));
}

export function imageUrl(eventId: number, hash: string): string {
	return `/event/history/${eventId}/image.png?v=${hash.slice(0, 12)}`;
}

export function timelapseUrl(eventId: number, mtimeMs: number): string {
	return `/files/events/${eventId}/timelapse.mp4?v=${Math.floor(mtimeMs / 1000)
		.toString(36)}`;
}

function summary(event: SerializedEvent, rows: RankedRow[], image: { hash: string; width: number; height: number } | undefined, timelapse: { mtimeMs: number } | null) {
	return {
		id: event.id,
		title: event.title,
		type: event.type,
		startsAt: event.startsAt,
		endedAt: event.endedAt,
		rewardDroplets: event.rewardDroplets,
		noRewards: event.payouts?.noRewards === true,
		totalPixels: event.payouts?.totalPixels ?? 0,
		participants: rows.length,
		winners: rows.slice(0, WINNERS),
		result: historyResult(event),
		hasImage: image !== undefined,
		imageUrl: image ? imageUrl(event.id, image.hash) : null,
		imageWidth: image?.width ?? null,
		imageHeight: image?.height ?? null,
		hasTimelapse: timelapse !== null,
		timelapseUrl: timelapse ? timelapseUrl(event.id, timelapse.mtimeMs) : null
	};
}

export type HistorySummary = ReturnType<typeof summary>;

/** Ended events, newest first. `before`: only events that ended earlier than that time. */
export async function listHistory(prisma: PrismaClient, before: Date | null, limit: number): Promise<{ events: HistorySummary[]; nextBefore: string | null }> {
	const rows = await prisma.gameEvent.findMany({
		where: { endedAt: before ? { lt: before } : { not: null } },
		orderBy: [{ endedAt: "desc" }, { id: "desc" }],
		take: limit + 1
	});
	const page = rows.slice(0, limit)
		.map(serialize);
	const ids = page.map(event => event.id);
	const [images, timelapses] = await Promise.all([
		ids.length > 0 ? prisma.gameEventImage.findMany({ where: { eventId: { in: ids } }, select: { eventId: true, hash: true, width: true, height: true } }) : [],
		Promise.all(ids.map(id => timelapseInfo(id)))
	]);
	const imageOf = new Map(images.map(image => [image.eventId, image]));
	const lists = page.map(event => ranked(event.payouts?.participants ?? []));
	const names = await currentNames(prisma, lists.flatMap(list => list.slice(0, WINNERS)
		.map(row => row.userId)));
	return {
		events: page.map((event, index) => summary(event, [...withNames(lists[index]!.slice(0, WINNERS), names), ...lists[index]!.slice(WINNERS)], imageOf.get(event.id), timelapses[index] ?? null)),
		nextBefore: rows.length > limit ? page.at(-1)!.endedAt!.toISOString() : null
	};
}

/** One ended event with its leaderboard, and the row of `viewerId` when they took part. Null: no such ended event. */
export async function historyDetail(prisma: PrismaClient, eventId: number, viewerId: number | null) {
	const row = await prisma.gameEvent.findFirst({ where: { id: eventId, endedAt: { not: null } } });
	if (!row) return null;
	const event = serialize(row);
	const all = ranked(event.payouts?.participants ?? []);
	const top = all.slice(0, HISTORY_LEADERBOARD_LIMIT);
	const mine = viewerId === null ? undefined : all.find(entry => entry.userId === viewerId);
	const [image, timelapse, names] = await Promise.all([
		prisma.gameEventImage.findUnique({ where: { eventId }, select: { hash: true, width: true, height: true } }),
		timelapseInfo(eventId),
		currentNames(prisma, [...top.map(entry => entry.userId), ...(mine ? [mine.userId] : [])])
	]);
	return {
		...summary(event, [...withNames(top.slice(0, WINNERS), names), ...all.slice(WINNERS)], image ?? undefined, timelapse),
		message: event.message,
		// A treasure hunt has no place on the map.
		location: event.type === "treasure" ? null : eventSpot(event),
		leaderboard: withNames(top, names),
		me: mine ? withNames([mine], names)[0]! : null
	};
}

/* ---------------- Running leaderboard -------------------------------- */

export const LIVE_LEADERBOARD_LIMIT = 50;
const LIVE_TTL_MS = 30_000;

interface LiveBoard {
	at: number;
	totalPixels: number;
	/** Every player with pixels, best first. */
	order: { userId: number; pixels: number }[];
	names: Map<number, string>;
}

const boards = new Map<number, Promise<LiveBoard>>();

function countsOf(event: SerializedEvent): "finds" | "correct" | "team" | "pixels" | "points" {
	if (event.type === "treasure") return "finds";
	if (event.type === "hill") return "points";
	if (usesTargets(event.type)) return "correct";
	return event.type === "clash" ? "team" : "pixels";
}

/** Forgets the cached leaderboards (tests, and after an event changes). */
export function resetEventHistoryCaches(): void {
	boards.clear();
}

async function buildBoard(prisma: PrismaClient, event: SerializedEvent): Promise<LiveBoard> {
	const standings = await liveStandings(prisma, event);
	const order = [...standings].map(([userId, pixels]) => ({ userId, pixels }))
		.sort((a, b) => b.pixels - a.pixels || a.userId - b.userId);
	const names = await currentNames(prisma, order.slice(0, LIVE_LEADERBOARD_LIMIT)
		.map(entry => entry.userId));
	return { at: Date.now(), totalPixels: order.reduce((sum, entry) => sum + entry.pixels, 0), order, names };
}

/**
 * The leaderboard of a running event: the first 50 players by pixels, kept
 * 30 s, and the row of `viewerId` when they have pixels in it. Null when no
 * event with this id is running.
 */
export async function liveLeaderboard(prisma: PrismaClient, eventId: number, viewerId: number | null) {
	const event = (await getActiveEvents(prisma)).find(entry => entry.id === eventId);
	if (!event) return null;
	let pending = boards.get(eventId);
	const known = pending ? await pending.catch(() => null) : null;
	if (!pending || !known || Date.now() - known.at >= LIVE_TTL_MS) {
		pending = buildBoard(prisma, event);
		boards.set(eventId, pending);
		pending.catch(() => boards.delete(eventId));
		for (const id of boards.keys()) {
			if (id !== eventId && boards.size > 20) boards.delete(id);
		}
	}
	const board = await pending;
	const rankAt = (index: number): number => {
		let first = index;
		while (first > 0 && board.order[first - 1]!.pixels === board.order[index]!.pixels) first--;
		return first + 1;
	};
	// King of the hill ranks by points; each row also says how many of its pixels stand on the tile now.
	const standingOf = event.type === "hill" ? (event.state as HillState).standing ?? {} : null;
	const row = (index: number, name: string) => {
		const entry = board.order[index]!;
		const base = { rank: rankAt(index), userId: entry.userId, name, pixels: entry.pixels };
		return standingOf ? { ...base, standing: Number(standingOf[entry.userId]) || 0 } : base;
	};
	const mineIndex = viewerId === null ? -1 : board.order.findIndex(entry => entry.userId === viewerId);
	let me = null;
	if (mineIndex !== -1) {
		const name = board.names.get(viewerId!) ?? (await currentNames(prisma, [viewerId!])).get(viewerId!) ?? `#${viewerId}`;
		me = row(mineIndex, name);
	}
	return {
		id: event.id,
		type: event.type,
		updatedAt: new Date(board.at)
			.toISOString(),
		totalPixels: board.totalPixels,
		participants: board.order.length,
		// What "pixels" counts in this event type.
		counts: countsOf(event),
		players: board.order.slice(0, LIVE_LEADERBOARD_LIMIT)
			.map((entry, index) => row(index, board.names.get(entry.userId) ?? `#${entry.userId}`)),
		me
	};
}
