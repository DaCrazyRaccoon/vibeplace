import { deflateSync, inflateSync } from "node:zlib";
import { Prisma, PrismaClient } from "@prisma/client";
import sharp from "sharp";
import { emitToAll } from "./live.js";
import { resetBlindAreas } from "./blind-canvas.js";
import { NotificationService } from "./notification.js";
import { logModAction } from "./moderation-log.js";
import { TILE_COUNT, TILE_SIZE } from "../config/pixel.js";
import { COLOR_PALETTE, onPaletteChange } from "../utils/colors.js";
import { ValidationError } from "../utils/error.js";
import {
	BlindConfig,
	BlindState,
	ClashConfig,
	ClashState,
	EventConfig,
	EventState,
	EventTile,
	EventType,
	HillConfig,
	HillPlayer,
	HillState,
	isEventType,
	isPaintColor,
	MosaicConfig,
	MosaicState,
	openTileLine,
	paintColorsOf,
	percentOf,
	StopsConfig,
	StopsState,
	teamColors,
	teamName,
	TreasureConfig,
	TreasureState,
	usesTargets,
	worldPixelToLatLng
} from "./game-event-types.js";

/**
 * Site events — admin-defined painting events over a set of game tiles.
 *
 * While an event runs, pixels painted inside its tiles count as
 * contribution. When `endsAt` passes, the settlement sweep (30s interval +
 * boot) splits the droplet reward proportionally between contributors
 * (floor per share; the sub-droplet remainder stays unspent), and records
 * who got what in the moderation log. Every player gets exactly ONE
 * "Event ended" notification: participants a personalized one carrying
 * their pixels/percent/droplets, everyone else the generic broadcast
 * (which is hidden from participants — no duplicates). Events with
 * `lowerCooldown` drop EVERYONE's effective pixel recharge to the event's
 * `cooldownMs` (2s unless the admin chose another) while active.
 *
 * Typed events (services/game-event-types.ts) add to this: the same sweep
 * moves them forward (advanceEvents: template progress, milestones, the
 * next stop, team scores), the paint path reports paints (onPaintCommitted:
 * treasure spots) and asks for the clash rule (clashRuleFor). Every payout
 * of a typed event is a GameEventAward row written in the transaction that
 * pays it, under the event's row lock, so nothing is paid twice.
 */

export type { EventTile } from "./game-event-types.js";

/** The recharge of a lower-cooldown event that names none. */
export const EVENT_LOW_COOLDOWN_MS = 2000;
export const EVENT_COOLDOWN_MIN_MS = 1000;
export const EVENT_COOLDOWN_MAX_MS = 30_000;

/** An admin's event recharge: whole seconds from 1 to 30, in ms. */
export function validEventCooldownMs(value: unknown): value is number {
	return typeof value === "number" && Number.isInteger(value) && value % 1000 === 0 && value >= EVENT_COOLDOWN_MIN_MS && value <= EVENT_COOLDOWN_MAX_MS;
}
const MAX_EVENT_TILES = 100;

export function validateEventTiles(raw: unknown): EventTile[] | null {
	if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_EVENT_TILES) return null;
	const seen = new Set<string>();
	const tiles: EventTile[] = [];
	for (const entry of raw) {
		const x = Number((entry as EventTile)?.x);
		const y = Number((entry as EventTile)?.y);
		if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= TILE_COUNT || y >= TILE_COUNT) return null;
		const key = `${x},${y}`;
		if (seen.has(key)) continue;
		seen.add(key);
		tiles.push({ x, y });
	}
	return tiles;
}

export interface EventPayout {
	userId: number;
	name: string;
	pixels: number;
	/** Share of the event's total pixels (King of the hill: points), one decimal (e.g. 33.3). */
	percent: number;
	droplets: number;
	/** King of the hill only: what the event is ranked and paid by. */
	points?: number;
}

export interface SerializedEvent {
	id: number;
	title: string;
	message: string | null;
	tiles: EventTile[];
	locationLat: number;
	locationLng: number;
	templateCode: string | null;
	rewardDroplets: number;
	lowerCooldown: boolean;
	/** The recharge while lowerCooldown is on. */
	cooldownMs: number;
	startsAt: Date;
	endsAt: Date;
	endedAt: Date | null;
	payouts: { totalPixels: number; participants: EventPayout[]; noRewards?: boolean } | null;
	createdBy: number;
	type: EventType;
	config: EventConfig;
	state: EventState;
}

/**
 * King of the hill is won by points, so its payouts carry them and the share
 * is a share of the points. The points come from the event's final count,
 * which also covers events that ended before payouts stored them.
 */
function withPoints(participants: EventPayout[], state: HillState): EventPayout[] {
	const points = state.points ?? {};
	const total = Object.values(points)
		.reduce((sum, n) => sum + n, 0);
	return participants.map(p => {
		const mine = points[p.userId] ?? 0;
		return { ...p, points: mine, percent: total > 0 ? Math.round((mine / total) * 1000) / 10 : 0 };
	});
}

export function serialize(row: {
	id: number; title: string; message: string | null; tiles: string;
	locationLat: number; locationLng: number; templateCode: string | null;
	rewardDroplets: number; lowerCooldown: boolean; cooldownMs?: number | null; startsAt: Date;
	endsAt: Date; endedAt: Date | null; payouts: string | null; createdBy: number;
	type?: string; config?: string | null; state?: string | null;
}): SerializedEvent {
	let tiles: EventTile[] = [];
	let payouts: SerializedEvent["payouts"] = null;
	let config: EventConfig = null;
	let state: EventState = null;
	let type: EventType = isEventType(row.type) ? row.type : "classic";
	try { tiles = JSON.parse(row.tiles) } catch { /* corrupt tiles JSON — treat as empty */ }
	try { payouts = row.payouts ? JSON.parse(row.payouts) : null } catch { /* ignore */ }
	if (type !== "classic") {
		try {
			config = row.config ? JSON.parse(row.config) : null;
			state = row.state ? JSON.parse(row.state) : null;
		} catch { /* handled below */ }
		// A typed event without readable settings plays as a classic one.
		if (!config || !state) {
			type = "classic";
			config = null;
			state = null;
		}
	} else if (row.config) {
		// A classic event keeps a config only for its colour limit (paintColorsOf).
		try { config = JSON.parse(row.config) } catch { config = null }
	}
	if (type === "hill" && payouts) payouts = { ...payouts, participants: withPoints(payouts.participants ?? [], state as HillState) };
	return { ...row, cooldownMs: row.cooldownMs ?? EVENT_LOW_COOLDOWN_MS, tiles, payouts, type, config, state };
}

/* ---------------- Active-event cache (cooldown + public route) -------- */

let cache: { at: number; active: SerializedEvent[] } | null = null;
const CACHE_MS = 15_000;

async function activeEventsCached(prisma: PrismaClient): Promise<SerializedEvent[]> {
	if (cache && Date.now() - cache.at < CACHE_MS) return cache.active;
	const now = new Date();
	const rows = await prisma.gameEvent.findMany({
		where: { endedAt: null, startsAt: { lte: now }, endsAt: { gt: now } },
		orderBy: { endsAt: "asc" }
	});
	cache = { at: Date.now(), active: rows.map(serialize) };
	return cache.active;
}

export function invalidateEventCache(): void {
	cache = null;
	resetBlindAreas();
}

/** Player-facing list of running events (for the map outlines). */
export async function getActiveEvents(prisma: PrismaClient): Promise<SerializedEvent[]> {
	return activeEventsCached(prisma);
}

/**
 * Effective recharge cooldown: the fastest running lower-cooldown event's
 * for everyone (never SLOWER than the player's own boost).
 */
export async function effectiveCooldownMs(prisma: PrismaClient, userCooldownMs: number): Promise<number> {
	try {
		const active = await activeEventsCached(prisma);
		for (const event of active) {
			if (event.lowerCooldown) userCooldownMs = Math.min(event.cooldownMs, userCooldownMs);
		}
	} catch (error) {
		console.error("[GameEvent] cooldown check failed:", error);
	}
	return userCooldownMs;
}

/* ---------------- Templates (mosaic, tour, tile build) ---------------- */

type Db = PrismaClient | Prisma.TransactionClient;

export const TARGET_BYTES = TILE_SIZE * TILE_SIZE;
/** Largest deflated template of one tile the upload route accepts. */
export const MAX_TARGET_UPLOAD_BYTES = 1_500_000;

/**
 * A template of one tile as uploaded: deflated, 1000x1000 bytes, each a
 * palette colour id or 0 (no target). Returns the count of target pixels,
 * or null when the upload is not a template.
 */
export function checkTargetUpload(deflated: Uint8Array): { total: number } | null {
	let raw: Buffer;
	try {
		raw = inflateSync(deflated, { maxOutputLength: TARGET_BYTES });
	} catch {
		return null;
	}
	if (raw.length !== TARGET_BYTES) return null;
	let total = 0;
	for (const value of raw) {
		if (value === 0) continue;
		if (!isPaintColor(value)) return null;
		total++;
	}
	return { total };
}

/** Deflates a 1000x1000 colour id grid (tests and tools). */
export function packTarget(grid: Uint8Array): Buffer {
	return deflateSync(grid);
}

function unpackTarget(data: Uint8Array): Uint8Array {
	return inflateSync(data, { maxOutputLength: TARGET_BYTES });
}

/**
 * The middle of the target pixels of some template tiles, so a link to the
 * event lands on the picture and not on the centre of a mostly empty tile.
 */
export function targetsCenter(targets: { tileX: number; tileY: number; data: Uint8Array }[]): { lat: number; lng: number } | null {
	let minX = Infinity;
	let minY = Infinity;
	let maxX = -Infinity;
	let maxY = -Infinity;
	for (const target of targets) {
		const grid = unpackTarget(target.data);
		for (const [index, colorId] of grid.entries()) {
			if (colorId === 0) continue;
			const gx = target.tileX * TILE_SIZE + (index % TILE_SIZE);
			const gy = target.tileY * TILE_SIZE + Math.floor(index / TILE_SIZE);
			if (gx < minX) minX = gx;
			if (gx > maxX) maxX = gx;
			if (gy < minY) minY = gy;
			if (gy > maxY) maxY = gy;
		}
	}
	if (minX === Infinity) return null;
	return worldPixelToLatLng((minX + maxX + 1) / 2, (minY + maxY + 1) / 2);
}

export interface StopScan {
	correct: number;
	total: number;
	/** Correct pixels each player painted since the event started. */
	byUser: Map<number, number>;
}

const SCAN_COLUMNS = 100;

/**
 * Compares the canvas with the template of one stop. Reads the tile's
 * pixels 100 columns at a time, so a full tile never sits in memory at once.
 */
export async function scanStop(db: Db, eventId: number, stop: number, startsAt: Date): Promise<StopScan> {
	const targets = await db.gameEventTarget.findMany({ where: { eventId, stop }, select: { tileX: true, tileY: true, total: true, data: true } });
	const scan: StopScan = { correct: 0, total: 0, byUser: new Map() };
	for (const target of targets) {
		scan.total += target.total;
		const grid = unpackTarget(target.data);
		for (let from = 0; from < TILE_SIZE; from += SCAN_COLUMNS) {
			const rows = await db.$queryRaw<{ x: number; y: number; colorId: number; paintedBy: number; paintedAt: Date }[]>(
				Prisma.sql`SELECT x, y, colorId, paintedBy, paintedAt FROM Pixel
					WHERE season = 0 AND tileX = ${target.tileX} AND tileY = ${target.tileY}
					AND x >= ${from} AND x < ${from + SCAN_COLUMNS}`
			);
			for (const row of rows) {
				const wanted = grid[row.y * TILE_SIZE + row.x];
				if (!wanted || wanted !== row.colorId) continue;
				scan.correct++;
				if (row.paintedAt >= startsAt) scan.byUser.set(row.paintedBy, (scan.byUser.get(row.paintedBy) ?? 0) + 1);
			}
		}
	}
	return scan;
}

// A scan is kept until a paint lands in one of its tiles (5 minutes at most:
// staff wipes and restores do not pass through the paint path). 
const scanCache = new Map<string, { at: number; tiles: string[]; scan: StopScan }>();
const dirtyTiles = new Map<string, number>();
const SCAN_MAX_AGE_MS = 5 * 60 * 1000;

async function cachedScan(prisma: PrismaClient, eventId: number, stop: number, startsAt: Date): Promise<StopScan> {
	const key = `${eventId}:${stop}`;
	const hit = scanCache.get(key);
	if (hit && Date.now() - hit.at < SCAN_MAX_AGE_MS && hit.tiles.every(tile => (dirtyTiles.get(tile) ?? 0) < hit.at)) return hit.scan;
	const at = Date.now();
	const tiles = (await prisma.gameEventTarget.findMany({ where: { eventId, stop }, select: { tileX: true, tileY: true } })).map(t => `${t.tileX},${t.tileY}`);
	const scan = await scanStop(prisma, eventId, stop, startsAt);
	scanCache.set(key, { at, tiles, scan });
	return scan;
}

const pngCache = new Map<string, Buffer>();
const PNG_CACHE_SIZE = 32;
// The cached pictures hold palette RGB.
onPaletteChange(() => pngCache.clear());

/** Forget every cached scan and template image (tests). */
export function resetEventScans(): void {
	scanCache.clear();
	dirtyTiles.clear();
	pngCache.clear();
}

/**
 * The template of one tile as a PNG (transparent where there is no target),
 * for the map overlay. Null when the event has no such tile or the stop is
 * not unlocked yet.
 */
export async function renderTargetPng(prisma: PrismaClient, eventId: number, stop: number, tileX: number, tileY: number): Promise<Buffer | null> {
	const event = (await activeEventsCached(prisma)).find(e => e.id === eventId);
	if (!event || !usesTargets(event.type)) return null;
	const unlocked = event.type === "mosaic" ? 0 : (event.state as StopsState).stop;
	if (stop > unlocked) return null;
	const key = `${eventId}:${stop}:${tileX}:${tileY}`;
	const cached = pngCache.get(key);
	if (cached) return cached;
	const target = await prisma.gameEventTarget.findFirst({ where: { eventId, stop, tileX, tileY }, select: { data: true } });
	if (!target) return null;
	const grid = unpackTarget(target.data);
	const rgba = Buffer.alloc(TARGET_BYTES * 4);
	for (let i = 0; i < TARGET_BYTES; i++) {
		const colorId = grid[i]!;
		if (colorId === 0) continue;
		// An id the palette does not know stays transparent.
		const color = COLOR_PALETTE[colorId];
		if (!color) continue;
		const [r, g, b] = color.rgb;
		rgba[i * 4] = r;
		rgba[i * 4 + 1] = g;
		rgba[i * 4 + 2] = b;
		rgba[i * 4 + 3] = 255;
	}
	const png = await sharp(rgba, { raw: { width: TILE_SIZE, height: TILE_SIZE, channels: 4 } })
		.png({ palette: true, compressionLevel: 9 })
		.toBuffer();
	if (pngCache.size >= PNG_CACHE_SIZE) {
		const oldest = pngCache.keys()
			.next().value;
		if (oldest !== undefined) pngCache.delete(oldest);
	}
	pngCache.set(key, png);
	return png;
}

/* ---------------- Awards --------------------------------------------- */

interface NewAward {
	userId: number;
	kind: string;
	refKey: string;
	droplets: number;
	pixels: number;
}

/**
 * Writes award rows and pays their droplets. Call inside a transaction that
 * holds the event's row lock. An award that exists already (same player,
 * kind and key) is skipped and not paid again. Returns the awards written.
 */
async function payAwards(tx: Prisma.TransactionClient, eventId: number, awards: NewAward[]): Promise<NewAward[]> {
	if (awards.length === 0) return [];
	const existing = await tx.gameEventAward.findMany({ where: { eventId }, select: { userId: true, kind: true, refKey: true } });
	const taken = new Set(existing.map(a => `${a.userId}|${a.kind}|${a.refKey}`));
	const fresh = awards.filter(a => !taken.has(`${a.userId}|${a.kind}|${a.refKey}`));
	if (fresh.length === 0) return [];
	await tx.gameEventAward.createMany({ data: fresh.map(a => ({ eventId, ...a })) });
	// In id order, so two transactions never wait for each other's rows.
	for (const award of fresh.filter(a => a.droplets > 0)
		.toSorted((a, b) => a.userId - b.userId)) {
		await tx.user.update({ where: { id: award.userId }, data: { droplets: { increment: award.droplets } } });
	}
	return fresh;
}

/** Locks a running event's row and returns it, or null when it has ended. */
async function lockRunningEvent(tx: Prisma.TransactionClient, eventId: number): Promise<SerializedEvent | null> {
	const locked = await tx.$queryRaw<{ id: number }[]>(Prisma.sql`SELECT id FROM GameEvent WHERE id = ${eventId} AND endedAt IS NULL FOR UPDATE`);
	if (locked.length === 0) return null;
	return serialize(await tx.gameEvent.findUniqueOrThrow({ where: { id: eventId } }));
}

/** What an admin may change on a running event. Anything left out stays. */
export interface EventEdit {
	title?: string;
	message?: string | null;
	endsAt?: Date;
	rewardDroplets?: number;
	lowerCooldown?: boolean;
	cooldownMs?: number;
	templateCode?: string | null;
	/** Tour, tile build: the droplet pool of every stop, in order. */
	stopRewards?: number[];
	/** Colour clash. */
	prize?: number;
	participation?: number;
}

/**
 * Applies an edit to a running event under the same row lock the payouts
 * take, so a change never lands in the middle of one. Returns the event as
 * it is afterwards, or an error text. The pool of a stop that is already
 * complete (and paid) cannot change.
 */
export async function editRunningEvent(prisma: PrismaClient, eventId: number, edit: EventEdit): Promise<{ event: SerializedEvent } | { error: string }> {
	const result = await prisma.$transaction(async (tx): Promise<{ event: SerializedEvent } | { error: string }> => {
		const event = await lockRunningEvent(tx, eventId);
		if (!event) return { error: "This event has already ended" };
		const data: Prisma.GameEventUpdateInput = {};
		if (edit.title !== undefined) data.title = edit.title;
		if (edit.message !== undefined) data.message = edit.message;
		if (edit.endsAt !== undefined) data.endsAt = edit.endsAt;
		if (edit.rewardDroplets !== undefined) data.rewardDroplets = edit.rewardDroplets;
		if (edit.lowerCooldown !== undefined) data.lowerCooldown = edit.lowerCooldown;
		if (edit.cooldownMs !== undefined) data.cooldownMs = edit.cooldownMs;
		if (edit.templateCode !== undefined) {
			if (event.type !== "classic" && event.type !== "mosaic") return { error: "This event type has no template share code" };
			data.templateCode = edit.templateCode;
		}
		if (edit.stopRewards !== undefined) {
			if (event.type !== "tour" && event.type !== "tilebuild") return { error: "This event type has no stops" };
			const config = event.config as StopsConfig;
			const done = (event.state as StopsState).stop;
			if (edit.stopRewards.length !== config.stops.length) return { error: "Give one pool per stop" };
			for (const [index, stop] of config.stops.entries()) {
				if (index < done && edit.stopRewards[index] !== stop.reward) return { error: "A completed stop is already paid; its pool cannot change" };
				stop.reward = edit.stopRewards[index]!;
			}
			data.config = JSON.stringify(config);
		}
		if (edit.prize !== undefined || edit.participation !== undefined) {
			if (event.type !== "clash") return { error: "This event type has no team prizes" };
			const config = event.config as ClashConfig;
			if (edit.prize !== undefined) config.prize = edit.prize;
			if (edit.participation !== undefined) config.participation = edit.participation;
			data.config = JSON.stringify(config);
		}
		return { event: serialize(await tx.gameEvent.update({ where: { id: eventId }, data })) };
	});
	invalidateEventCache();
	return result;
}

export const PLAY_TX = { timeout: 120_000, maxWait: 10_000, isolationLevel: "ReadCommitted" } as const;

async function namesOf(db: Db, userIds: number[]): Promise<Map<number, string>> {
	if (userIds.length === 0) return new Map();
	const users = await db.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true, nickname: true } });
	return new Map(users.map(u => [u.id, u.nickname || u.name]));
}

async function notifyMany(prisma: PrismaClient, items: { userId: number; title: string; message: string }[]): Promise<void> {
	if (items.length === 0) return;
	try {
		await new NotificationService(prisma)
			.createMany(items.map(item => ({ ...item, icon: "event", sendingUserId: item.userId })));
	} catch (error) {
		console.error("[GameEvent] notifications failed:", error);
	}
}

/* ---------------- Mosaic milestones ---------------------------------- */

async function payMilestones(prisma: PrismaClient, eventId: number): Promise<void> {
	const paid = await prisma.$transaction(async (tx) => {
		const event = await lockRunningEvent(tx, eventId);
		if (!event || event.type !== "mosaic") return null;
		const config = event.config as MosaicConfig;
		const state = event.state as MosaicState;
		const scan = await scanStop(tx, eventId, 0, event.startsAt);
		const percent = percentOf(scan.correct, scan.total);
		const awards: NewAward[] = [];
		const hit = [...state.hit];
		for (const [index, milestone] of config.milestones.entries()) {
			if (hit.includes(index) || percent < milestone.percent) continue;
			hit.push(index);
			for (const [userId, pixels] of scan.byUser) {
				if (pixels >= config.minPixels) awards.push({ userId, kind: "milestone", refKey: String(milestone.percent), droplets: milestone.droplets, pixels });
			}
		}
		const written = await payAwards(tx, eventId, awards);
		const next: MosaicState = { correct: scan.correct, total: scan.total, percent, hit };
		await tx.gameEvent.update({ where: { id: eventId }, data: { state: JSON.stringify(next) } });
		return { event, written };
	}, PLAY_TX);
	if (!paid) return;
	invalidateEventCache();
	await notifyMany(prisma, paid.written.map(award => ({
		userId: award.userId,
		title: `Milestone reached: ${paid.event.title}`,
		message: `The event "${paid.event.title}" reached ${award.refKey}%. You earned **${award.droplets.toLocaleString()} droplets**. Keep painting!`
	})));
	if (paid.written.length > 0) {
		void logModAction(prisma, {
			actorId: 0,
			action: "event-payout",
			details: { eventId, title: paid.event.title, kind: "milestone", awards: paid.written.map(a => ({ userId: a.userId, milestone: `${a.refKey}%`, droplets: a.droplets })) }
		});
	}
}

/* ---------------- Tour and tile build stops -------------------------- */

async function stopTotal(db: Db, eventId: number, stop: number): Promise<number> {
	const sum = await db.gameEventTarget.aggregate({ where: { eventId, stop }, _sum: { total: true } });
	return sum._sum.total ?? 0;
}

/**
 * The first stop of a tour or tile build whose template is not painted yet,
 * with its pixel count: a new event starts there, so stops that are already
 * complete on the canvas are not announced or paid. Null when all are.
 */
export async function firstOpenStop(db: Db, eventId: number, config: StopsConfig, startsAt: Date): Promise<{ stop: number; total: number } | null> {
	for (const stop of config.stops.keys()) {
		const scan = await scanStop(db, eventId, stop, startsAt);
		if (percentOf(scan.correct, scan.total) < config.completePercent) return { stop, total: scan.total };
	}
	return null;
}

/**
 * Edits the start notice of an event and sends it again: it counts as new
 * (top of the list, unread, back for those who dismissed it) and says what
 * changed in `updateNote`.
 */
export async function renewStartNotice(prisma: PrismaClient, id: number, data: Prisma.SystemNotificationUpdateInput, updateNote: string): Promise<void> {
	await prisma.$transaction([
		prisma.systemNotification.update({ where: { id }, data: { ...data, updateNote, createdAt: new Date() } }),
		prisma.systemNotificationRead.deleteMany({ where: { systemNotificationId: id } }),
		prisma.systemNotificationHidden.deleteMany({ where: { systemNotificationId: id } })
	]);
	emitToAll("notification");
}

/** A tile build keeps ONE notice: its start notice moves to the tile that just opened (place, share code, last line). */
async function moveStartNotice(prisma: PrismaClient, eventId: number, stop: number, config: StopsConfig): Promise<void> {
	const notice = await prisma.systemNotification.findFirst({ where: { eventId, title: { startsWith: "Event started: " } }, select: { id: true, message: true } });
	if (!notice) return;
	const next = config.stops[stop]!;
	// The last line in both its forms: a notice written before the labelled blocks keeps moving.
	const base = notice.message.replace(/\n\n(?:Tile \d+ of \d+ is open now\.|\*\*Open now\*\* Tile \d+ of \d+)$/, "");
	await renewStartNotice(
		prisma,
		notice.id,
		{ message: `${base}\n\n${openTileLine(stop, config.stops.length)}`, locationLat: next.lat, locationLng: next.lng, templateCode: next.templateCode },
		`Tile ${stop + 1} of ${config.stops.length} is open`
	);
}

/** Takes the broadcasts of an event out of every inbox: it is over. */
async function clearEventNotices(prisma: PrismaClient, eventId: number): Promise<void> {
	const ids = (await prisma.systemNotification.findMany({ where: { eventId }, select: { id: true } })).map(row => row.id);
	if (ids.length === 0) return;
	await prisma.$transaction([
		prisma.systemNotificationRead.deleteMany({ where: { systemNotificationId: { in: ids } } }),
		prisma.systemNotificationHidden.deleteMany({ where: { systemNotificationId: { in: ids } } }),
		prisma.systemNotification.deleteMany({ where: { id: { in: ids } } })
	]);
}

async function completeStop(prisma: PrismaClient, eventId: number, stopIndex: number): Promise<void> {
	const done = await prisma.$transaction(async (tx) => {
		const event = await lockRunningEvent(tx, eventId);
		if (!event || (event.type !== "tour" && event.type !== "tilebuild")) return null;
		const config = event.config as StopsConfig;
		const state = event.state as StopsState;
		if (state.stop !== stopIndex) return null;
		const scan = await scanStop(tx, eventId, stopIndex, event.startsAt);
		if (percentOf(scan.correct, scan.total) < config.completePercent) return null;
		const reward = config.stops[stopIndex]!.reward;
		const pixels = [...scan.byUser.values()].reduce((sum, n) => sum + n, 0);
		const written = await payAwards(tx, eventId, [...scan.byUser].map(([userId, n]) => ({
			userId,
			kind: "stop",
			refKey: String(stopIndex),
			droplets: Math.floor((reward * n) / pixels),
			pixels: n
		})));
		const last = stopIndex + 1 >= config.stops.length;
		const next: StopsState = { stop: stopIndex + 1, correct: 0, total: last ? 0 : await stopTotal(tx, eventId, stopIndex + 1), percent: 0 };
		await tx.gameEvent.update({
			where: { id: eventId },
			// The last stop ends the event: the sweep settles it right after.
			data: { state: JSON.stringify(next), ...(last && event.endsAt > new Date() ? { endsAt: new Date() } : {}) }
		});
		return { event, config, written, last };
	}, PLAY_TX);
	if (!done) return;
	invalidateEventCache();
	const { event, config, written, last } = done;
	const what = event.type === "tilebuild" ? "Tile" : "Stop";
	const label = `${what} ${stopIndex + 1} of ${config.stops.length}`;
	await notifyMany(prisma, written.map(award => ({
		userId: award.userId,
		title: `${what} complete: ${event.title}`,
		message: `${label} of "${event.title}" is complete. You placed ${award.pixels.toLocaleString()} pixel(s) of it and earned **${award.droplets.toLocaleString()} droplets**.`
	})));
	if (!last && event.type === "tilebuild") {
		try {
			await moveStartNotice(prisma, eventId, stopIndex + 1, config);
		} catch (error) {
			console.error("[GameEvent] start notice update failed:", error);
		}
	} else if (!last) {
		const nextStop = config.stops[stopIndex + 1]!;
		try {
			await new NotificationService(prisma)
				.createSystemNotification(
					"event",
					`Next ${what.toLowerCase()} unlocked: ${event.title}`,
					`${label} is complete. ${what} ${stopIndex + 2}${nextStop.title ? ` (${nextStop.title})` : ""} is open now.`,
					{
						location: { lat: nextStop.lat, lng: nextStop.lng, zoom: 12 },
						...(nextStop.templateCode ? { templateCode: nextStop.templateCode } : {}),
						eventId
					}
				);
		} catch (error) {
			console.error("[GameEvent] stop broadcast failed:", error);
		}
	}
	void logModAction(prisma, {
		actorId: 0,
		action: "event-payout",
		details: { eventId, title: event.title, kind: "stop", stop: stopIndex + 1, awards: written.map(a => ({ userId: a.userId, pixels: a.pixels, droplets: a.droplets })) }
	});
}

/* ---------------- Colour clash --------------------------------------- */

function tileTuples(tiles: EventTile[]): Prisma.Sql {
	return Prisma.join(tiles.map(t => Prisma.sql`(${t.x}, ${t.y})`));
}

/** Pixels in each team's colours standing in the area that were painted during the event. */
async function clashScores(db: Db, event: SerializedEvent): Promise<number[]> {
	const config = event.config as ClashConfig;
	if (event.tiles.length === 0) return config.teams.map(() => 0);
	const rows = await db.$queryRaw<{ colorId: number; n: bigint }[]>(
		Prisma.sql`SELECT colorId, COUNT(*) AS n FROM Pixel
			WHERE season = 0 AND (tileX, tileY) IN (${tileTuples(event.tiles)})
			AND paintedAt >= ${event.startsAt} AND paintedAt <= ${event.endsAt}
			AND colorId IN (${Prisma.join(config.teams.flatMap(teamColors))})
			GROUP BY colorId`
	);
	const byColor = new Map(rows.map(r => [r.colorId, Number(r.n)]));
	// Any colour of a team's palette scores for that team.
	return config.teams.map(team => teamColors(team)
		.reduce((sum, colorId) => sum + (byColor.get(colorId) ?? 0), 0));
}

async function clashSizes(db: Db, eventId: number, teams: number): Promise<number[]> {
	const groups = await db.gameEventMember.groupBy({ by: ["team"], where: { eventId }, _count: { _all: true } });
	const sizes = Array.from({ length: teams }, () => 0);
	for (const group of groups) {
		if (group.team >= 0 && group.team < teams) sizes[group.team] = group._count._all;
	}
	return sizes;
}

async function refreshClash(prisma: PrismaClient, event: SerializedEvent): Promise<void> {
	const state = event.state as ClashState;
	const scores = await clashScores(prisma, event);
	const sizes = await clashSizes(prisma, event.id, scores.length);
	if (JSON.stringify(scores) === JSON.stringify(state.scores) && JSON.stringify(sizes) === JSON.stringify(state.sizes)) return;
	const next: ClashState = { scores, sizes };
	const changed = await prisma.gameEvent.updateMany({ where: { id: event.id, endedAt: null }, data: { state: JSON.stringify(next) } });
	if (changed.count > 0) invalidateEventCache();
}

/**
 * Puts a player in a team of a running colour clash: the smallest team,
 * a random one among equals, under the event's row lock, so team sizes
 * never differ by more than one. Joining twice returns the same team.
 */
export async function joinClash(prisma: PrismaClient, eventId: number, userId: number): Promise<{ team: number; colorId: number; colors: number[]; name: string }> {
	const joined = await prisma.$transaction(async (tx) => {
		const event = await lockRunningEvent(tx, eventId);
		if (!event || event.type !== "clash" || event.endsAt <= new Date() || event.startsAt > new Date()) {
			throw new ValidationError("This event is not running");
		}
		const config = event.config as ClashConfig;
		const existing = await tx.gameEventMember.findUnique({ where: { eventId_userId: { eventId, userId } } });
		const answer = (team: number, isNew: boolean) => ({ team, colorId: config.teams[team]!.colorId, colors: teamColors(config.teams[team]), name: teamName(config.teams[team], team), isNew });
		if (existing) return answer(existing.team, false);
		const sizes = await clashSizes(tx, eventId, config.teams.length);
		const smallest = Math.min(...sizes);
		const open = sizes.flatMap((size, team) => (size === smallest ? [team] : []));
		const team = open[Math.floor(Math.random() * open.length)]!;
		await tx.gameEventMember.create({ data: { eventId, userId, team } });
		sizes[team]!++;
		const state = event.state as ClashState;
		await tx.gameEvent.update({ where: { id: eventId }, data: { state: JSON.stringify({ scores: state.scores, sizes } satisfies ClashState) } });
		return answer(team, true);
	}, PLAY_TX);
	if (joined.isNew) invalidateEventCache();
	return { team: joined.team, colorId: joined.colorId, colors: joined.colors, name: joined.name };
}

/**
 * The colour clash rule for a paint in this tile: null when no clash runs
 * there; otherwise the only colours this player may use there (`colors`,
 * the palette of their team), which is null while they have not joined.
 */
export async function clashRuleFor(prisma: PrismaClient, userId: number, tileX: number, tileY: number): Promise<{ eventId: number; colors: number[] | null } | null> {
	const active = await activeEventsCached(prisma);
	const event = active.find(e => e.type === "clash" && e.tiles.some(t => t.x === tileX && t.y === tileY));
	if (!event) return null;
	const member = await prisma.gameEventMember.findUnique({ where: { eventId_userId: { eventId: event.id, userId } } });
	const team = member ? (event.config as ClashConfig).teams[member.team] : undefined;
	return { eventId: event.id, colors: team ? teamColors(team) : null };
}

/**
 * The colour limit at a tile: the first running event there that only allows
 * some colours (paintColorsOf), or null. Inside its area those colours are the
 * only ones that can be painted, owned or not (services/pixel.ts).
 */
export async function colorLimitFor(prisma: PrismaClient, tileX: number, tileY: number): Promise<number[] | null> {
	const active = await activeEventsCached(prisma);
	for (const event of active) {
		const colors = paintColorsOf(event);
		if (colors && event.tiles.some(t => t.x === tileX && t.y === tileY)) return colors;
	}
	return null;
}

/* ---------------- Treasure hunt -------------------------------------- */

async function claimSpot(prisma: PrismaClient, eventId: number, spotIndex: number, userId: number): Promise<void> {
	const claimed = await prisma.$transaction(async (tx) => {
		const event = await lockRunningEvent(tx, eventId);
		if (!event || event.type !== "treasure" || event.endsAt <= new Date()) return null;
		const config = event.config as TreasureConfig;
		const state = event.state as TreasureState;
		const spot = config.spots[spotIndex];
		const found = state.spots[spotIndex];
		if (!spot || !found || found.winners.length >= spot.winners || found.winners.some(w => w.userId === userId)) return null;
		const written = await payAwards(tx, eventId, [{ userId, kind: "treasure", refKey: String(spotIndex), droplets: spot.droplets, pixels: 1 }]);
		if (written.length === 0) return null;
		const name = (await namesOf(tx, [userId])).get(userId) ?? `#${userId}`;
		found.winners.push({ userId, name });
		const spotFull = found.winners.length >= spot.winners;
		const allFound = config.spots.every((s, index) => (state.spots[index]?.winners.length ?? 0) >= s.winners);
		await tx.gameEvent.update({
			where: { id: eventId },
			data: { state: JSON.stringify(state), ...(allFound && event.endsAt > new Date() ? { endsAt: new Date() } : {}) }
		});
		return { event, spot, winners: found.winners, spotFull, allFound };
	}, PLAY_TX);
	if (!claimed) return;
	invalidateEventCache();
	const { event, spot, winners, spotFull, allFound } = claimed;
	await notifyMany(prisma, [{
		userId,
		title: `Treasure found: ${event.title}`,
		message: `You found treasure ${spotIndex + 1} of "${event.title}" and earned **${spot.droplets.toLocaleString()} droplets**.`
	}]);
	if (spotFull) {
		try {
			const place = worldPixelToLatLng(spot.tileX * TILE_SIZE + spot.x + 0.5, spot.tileY * TILE_SIZE + spot.y + 0.5);
			await new NotificationService(prisma)
				.createSystemNotification(
					"event",
					`Treasure ${spotIndex + 1} found: ${event.title}`,
					`Found by ${winners.map(w => w.name)
						.join(", ")}.`,
					{ location: { lat: place.lat, lng: place.lng, zoom: 16 }, eventId }
				);
		} catch (error) {
			console.error("[GameEvent] treasure broadcast failed:", error);
		}
	}
	void logModAction(prisma, { actorId: 0, action: "event-payout", details: { eventId, title: event.title, kind: "treasure", spot: spotIndex + 1, userId, droplets: spot.droplets } });
	if (allFound) await settleDueEvents(prisma);
}

/**
 * Called after a paint is committed. Marks the tile for the template scans
 * and checks the painted pixels against the treasure spots still open.
 * Admins never win a spot (they can read the coordinates).
 */
export async function onPaintCommitted(prisma: PrismaClient, userId: number, isAdmin: boolean, tileX: number, tileY: number, pixels: { x: number; y: number; colorId: number }[]): Promise<void> {
	dirtyTiles.set(`${tileX},${tileY}`, Date.now());
	if (isAdmin) return;
	try {
		const active = await activeEventsCached(prisma);
		for (const event of active) {
			if (event.type !== "treasure") continue;
			const config = event.config as TreasureConfig;
			const state = event.state as TreasureState;
			for (const [index, spot] of config.spots.entries()) {
				const winners = state.spots[index]?.winners ?? [];
				if (winners.length >= spot.winners || winners.some(w => w.userId === userId)) continue;
				const sx = spot.tileX * TILE_SIZE + spot.x;
				const sy = spot.tileY * TILE_SIZE + spot.y;
				const hit = pixels.some(pixel => {
					if (pixel.colorId === 0) return false;
					const dx = tileX * TILE_SIZE + pixel.x - sx;
					const dy = tileY * TILE_SIZE + pixel.y - sy;
					return dx * dx + dy * dy <= spot.radius * spot.radius;
				});
				if (hit) await claimSpot(prisma, event.id, index, userId);
			}
		}
	} catch (error) {
		console.error("[GameEvent] treasure check failed:", error);
	}
}

/* ---------------- Progress sweep ------------------------------------- */

/** Ends a finished mosaic now; the settlement sweep right after pays it. */
async function finishMosaic(prisma: PrismaClient, eventId: number, scan: { correct: number; total: number }): Promise<void> {
	await prisma.$transaction(async (tx) => {
		const fresh = await lockRunningEvent(tx, eventId);
		if (!fresh || fresh.type !== "mosaic" || fresh.endsAt <= new Date()) return;
		const state = { ...(fresh.state as MosaicState), correct: scan.correct, total: scan.total, percent: 100 };
		await tx.gameEvent.update({ where: { id: eventId }, data: { endsAt: new Date(), state: JSON.stringify(state) } });
	}, PLAY_TX);
	invalidateEventCache();
}

async function advanceEvent(prisma: PrismaClient, event: SerializedEvent): Promise<void> {
	if (event.type === "clash") return refreshClash(prisma, event);
	if (event.type === "hill") return refreshHill(prisma, event);
	if (event.type === "blind") return refreshBlind(prisma, event);
	if (!usesTargets(event.type)) return;
	const stopIndex = event.type === "mosaic" ? 0 : (event.state as StopsState).stop;
	if (event.type !== "mosaic" && stopIndex >= (event.config as StopsConfig).stops.length) return;
	const scan = await cachedScan(prisma, event.id, stopIndex, event.startsAt);
	const percent = percentOf(scan.correct, scan.total);
	if (event.type === "mosaic") {
		const config = event.config as MosaicConfig;
		const state = event.state as MosaicState;
		if (config.milestones.some((m, index) => !state.hit.includes(index) && percent >= m.percent)) return payMilestones(prisma, event.id);
		// Every pixel of the template is right: the mosaic is done. The raw
		// counts, not the rounded percent, so 99.6% does not end it.
		if (scan.total > 0 && scan.correct >= scan.total) return finishMosaic(prisma, event.id, scan);
	} else if (percent >= (event.config as StopsConfig).completePercent) {
		return completeStop(prisma, event.id, stopIndex);
	}
	const state = event.state as MosaicState | StopsState;
	if (state.correct === scan.correct && state.total === scan.total) return;
	// Under the row lock: a milestone or stop transaction may have moved on meanwhile.
	await prisma.$transaction(async (tx) => {
		const fresh = await lockRunningEvent(tx, event.id);
		if (!fresh || fresh.type !== event.type) return;
		const current = fresh.state as MosaicState | StopsState;
		if (fresh.type !== "mosaic" && (current as StopsState).stop !== stopIndex) return;
		await tx.gameEvent.update({ where: { id: event.id }, data: { state: JSON.stringify({ ...current, correct: scan.correct, total: scan.total, percent }) } });
	}, PLAY_TX);
	invalidateEventCache();
}

const UPLOAD_KEEP_MS = 24 * 60 * 60 * 1000;

/**
 * Sweep: moves every running typed event forward (template progress,
 * milestones, the next stop, team scores) and drops template uploads that
 * no event took within a day. Runs before the settlement sweep.
 */
export async function advanceEvents(prisma: PrismaClient): Promise<void> {
	const now = new Date();
	const rows = await prisma.gameEvent.findMany({ where: { endedAt: null, startsAt: { lte: now }, endsAt: { gt: now }, type: { not: "classic" } } });
	for (const row of rows) {
		try {
			await advanceEvent(prisma, serialize(row));
		} catch (error) {
			console.error(`[GameEvent] progress of event ${row.id} failed:`, error);
		}
	}
	for (const [tile, at] of dirtyTiles) {
		if (Date.now() - at > 2 * SCAN_MAX_AGE_MS) dirtyTiles.delete(tile);
	}
	try {
		await prisma.gameEventTarget.deleteMany({ where: { eventId: null, createdAt: { lt: new Date(Date.now() - UPLOAD_KEEP_MS) } } });
	} catch (error) {
		console.error("[GameEvent] upload cleanup failed:", error);
	}
}

/* ---------------- Blind canvas --------------------------------------- */

// The import is dynamic: pixel.ts imports this module (as pixel-moderation.ts does).
let pixelServicePromise: Promise<{ updatePixelTile(tileX: number, tileY: number, season?: number): Promise<unknown> }> | null = null;
function tileRedrawer() {
	pixelServicePromise ??= import("./pixel.js").then(m => m.pixelService);
	return pixelServicePromise;
}

function blindWhere(config: BlindConfig): Prisma.Sql {
	return Prisma.sql`p.season = 0 AND p.tileX = ${config.tileX} AND p.tileY = ${config.tileY}
		AND p.x >= ${config.x} AND p.x < ${config.x + config.width}
		AND p.y >= ${config.y} AND p.y < ${config.y + config.height} AND p.colorId <> 0`;
}

/** Standing pixels painted in the box since the start, per painter. */
async function blindCounts(db: Db, event: SerializedEvent, until: Date): Promise<Map<number, number>> {
	const rows = await db.$queryRaw<{ userId: number; n: bigint }[]>(Prisma.sql`
		SELECT p.paintedBy AS userId, COUNT(*) AS n FROM Pixel p
		WHERE ${blindWhere(event.config as BlindConfig)} AND p.paintedAt >= ${event.startsAt} AND p.paintedAt <= ${until}
		GROUP BY p.paintedBy
	`);
	return new Map(rows.map(row => [Number(row.userId), Number(row.n)]));
}

/**
 * Clears the box at the first sweep after the start (its tile is redrawn
 * without the box's pixels, services/blind-canvas.ts) and keeps the
 * painter and pixel counts of the panel current.
 */
async function refreshBlind(prisma: PrismaClient, event: SerializedEvent): Promise<void> {
	const config = event.config as BlindConfig;
	const state = event.state as BlindState;
	let maskedAt = state.maskedAt;
	if (!maskedAt) {
		resetBlindAreas();
		await (await tileRedrawer()).updatePixelTile(config.tileX, config.tileY, 0);
		maskedAt = new Date()
			.toISOString();
	}
	const counts = await blindCounts(prisma, event, new Date());
	const painters = counts.size;
	const pixels = [...counts.values()].reduce((sum, n) => sum + n, 0);
	if (maskedAt === state.maskedAt && painters === state.painters && pixels === state.pixels) return;
	await prisma.$transaction(async (tx) => {
		const fresh = await lockRunningEvent(tx, event.id);
		if (!fresh || fresh.type !== "blind") return;
		await tx.gameEvent.update({ where: { id: event.id }, data: { state: JSON.stringify({ maskedAt, painters, pixels } satisfies BlindState) } });
	}, PLAY_TX);
	invalidateEventCache();
}

/** The reveal: the box's tile is drawn again with every pixel. Runs before the settlement, also after a restart. */
async function revealBlind(event: SerializedEvent): Promise<void> {
	resetBlindAreas();
	const config = event.config as BlindConfig;
	await (await tileRedrawer()).updatePixelTile(config.tileX, config.tileY, 0);
}

/* ---------------- King of the hill ------------------------------------ */

/** The longest stretch one count credits: after a restart the gap is not all given away. */
export const HILL_MAX_STEP_MS = 5 * 60 * 1000;
/** Painters the panel lists. */
export const HILL_TOP = 10;
/**
 * How often the hill tile is counted. A full tile is a million pixels and
 * takes about two seconds to count, so not every sweep; each count credits
 * the time since the last one, so scores stay right, only coarser.
 */
export const HILL_COUNT_MS = 2 * 60 * 1000;

/** Pixels on the hill tile painted since the start, not transparent. */
function hillWhere(config: HillConfig, startsAt: Date): Prisma.Sql {
	return Prisma.sql`p.season = 0 AND p.tileX = ${config.tileX} AND p.tileY = ${config.tileY}
		AND p.colorId <> 0 AND p.paintedAt >= ${startsAt}`;
}

/** Standing pixels on the hill tile, by painter. */
async function hillCounts(db: Db, config: HillConfig, startsAt: Date): Promise<Map<number, number>> {
	const rows = await db.$queryRaw<{ userId: number; n: bigint }[]>(Prisma.sql`
		SELECT p.paintedBy AS userId, COUNT(*) AS n FROM Pixel p
		WHERE ${hillWhere(config, startsAt)}
		GROUP BY p.paintedBy
	`);
	return new Map(rows.map(r => [Number(r.userId), Number(r.n)]));
}

/**
 * One count of the hill. Every pixel that stood at the last count earns its
 * painter one point per second since then (at most HILL_MAX_STEP_MS), so a
 * pixel scores from the first count after it was placed until it is painted
 * over. Then the new counts are kept for the next step.
 */
export function hillStep(state: HillState, counts: Map<number, number>, now: Date): HillState {
	const points: Record<string, number> = { ...state.points };
	const standing = state.standing ?? {};
	if (state.checkedAt) {
		const seconds = Math.round(Math.min(HILL_MAX_STEP_MS, Math.max(0, now.getTime() - Date.parse(state.checkedAt))) / 1000);
		for (const [userId, n] of Object.entries(standing)) {
			if (n > 0 && seconds > 0) points[userId] = (points[userId] ?? 0) + n * seconds;
		}
	}
	const nextStanding: Record<string, number> = {};
	let pixels = 0;
	for (const [userId, n] of counts) {
		nextStanding[String(userId)] = n;
		pixels += n;
	}
	return { checkedAt: now.toISOString(), points, standing: nextStanding, top: state.top ?? [], pixels };
}

/** The painters with the most points, named, for the panel. */
async function hillTop(db: Db, points: Record<string, number>): Promise<HillPlayer[]> {
	const best = Object.entries(points)
		.map(([userId, n]) => ({ userId: Number(userId), points: n }))
		.filter(entry => entry.points > 0)
		.sort((x, y) => y.points - x.points || x.userId - y.userId)
		.slice(0, HILL_TOP);
	const names = await namesOf(db, best.map(entry => entry.userId));
	return best.map(entry => ({ ...entry, name: names.get(entry.userId) ?? `#${entry.userId}` }));
}

/** Each painter's share of the prize pool: points over all points, rounded down. */
export function hillShares(points: Record<string, number>, prize: number): Map<number, number> {
	const total = Object.values(points)
		.reduce((sum, n) => sum + n, 0);
	const shares = new Map<number, number>();
	if (total <= 0 || prize <= 0) return shares;
	for (const [userId, n] of Object.entries(points)) {
		if (n > 0) shares.set(Number(userId), Math.floor((prize * n) / total));
	}
	return shares;
}

async function refreshHill(prisma: PrismaClient, event: SerializedEvent): Promise<void> {
	const last = (event.state as HillState).checkedAt;
	if (last && Date.now() - Date.parse(last) < HILL_COUNT_MS) return;
	const counts = await hillCounts(prisma, event.config as HillConfig, event.startsAt);
	const changed = await prisma.$transaction(async (tx) => {
		const fresh = await lockRunningEvent(tx, event.id);
		if (!fresh || fresh.type !== "hill") return false;
		const next = hillStep(fresh.state as HillState, counts, new Date());
		next.top = await hillTop(tx, next.points);
		await tx.gameEvent.update({ where: { id: event.id }, data: { state: JSON.stringify(next) } });
		return true;
	}, PLAY_TX);
	if (changed) invalidateEventCache();
}

/* ---------------- Settlement ----------------------------------------- */

/**
 * Contribution = pixels currently standing in the event tiles that were
 * painted during the event window, grouped by painter. Overwritten pixels
 * credit the painter who holds the coordinate at settlement time.
 */
async function contributions(
	prisma: Db,
	tiles: EventTile[],
	startsAt: Date,
	endsAt: Date,
	colorIds?: number[]
): Promise<{ userId: number; pixels: number }[]> {
	if (tiles.length === 0) return [];
	const tuples = tileTuples(tiles);
	const rows = await prisma.$queryRaw<{ paintedBy: number; n: bigint }[]>(
		Prisma.sql`SELECT paintedBy, COUNT(*) AS n FROM Pixel
			WHERE season = 0 AND (tileX, tileY) IN (${tuples})
			AND paintedAt >= ${startsAt} AND paintedAt <= ${endsAt}
			AND ${colorIds === undefined ? Prisma.sql`colorId != 0` : Prisma.sql`colorId IN (${Prisma.join(colorIds)})`}
			GROUP BY paintedBy`
	);
	return rows.map(r => ({ userId: r.paintedBy, pixels: Number(r.n) }));
}

/**
 * Pixels that count for each player of a RUNNING event right now, by the
 * rule its settlement will use: pixels standing in the area (classic),
 * correct template pixels (mosaic, the open stop of a tour or tile build,
 * plus the stops already paid), pixels in the team's colours (clash) and
 * treasures found. For the public leaderboard; nothing is written.
 */
export async function liveStandings(prisma: PrismaClient, event: SerializedEvent): Promise<Map<number, number>> {
	const pixels = new Map<number, number>();
	const add = (userId: number, n: number) => pixels.set(userId, (pixels.get(userId) ?? 0) + n);
	const now = new Date();
	switch (event.type) {
	case "classic":
		for (const row of await contributions(prisma, event.tiles, event.startsAt, now)) add(row.userId, row.pixels);
		break;
	case "mosaic":
		for (const [userId, n] of (await cachedScan(prisma, event.id, 0, event.startsAt)).byUser) add(userId, n);
		break;
	case "tour":
	case "tilebuild": {
		for (const award of await prisma.gameEventAward.findMany({ where: { eventId: event.id, kind: "stop" }, select: { userId: true, pixels: true } })) add(award.userId, award.pixels);
		const stop = (event.state as StopsState).stop;
		if (stop < (event.config as StopsConfig).stops.length) {
			for (const [userId, n] of (await cachedScan(prisma, event.id, stop, event.startsAt)).byUser) add(userId, n);
		}
		break;
	}
	case "clash": {
		const members = await prisma.gameEventMember.findMany({ where: { eventId: event.id }, select: { userId: true, team: true } });
		const teamOf = new Map(members.map(m => [m.userId, m.team]));
		for (const [team, entry] of (event.config as ClashConfig).teams.entries()) {
			for (const row of await contributions(prisma, event.tiles, event.startsAt, now, teamColors(entry))) {
				if (teamOf.get(row.userId) === team) add(row.userId, row.pixels);
			}
		}
		break;
	}
	case "treasure":
		for (const award of await prisma.gameEventAward.findMany({ where: { eventId: event.id }, select: { userId: true, pixels: true } })) add(award.userId, award.pixels);
		break;
	case "hill":
		// Points so far (pixel-seconds), as counted every sweep.
		for (const [userId, n] of Object.entries((event.state as HillState).points ?? {})) add(Number(userId), n);
		break;
	case "blind":
		// Counts only: the standings show how many pixels each painter has there, never where.
		for (const [userId, n] of await blindCounts(prisma, event, now)) add(userId, n);
		break;
	}
	for (const [userId, n] of pixels) {
		if (n <= 0) pixels.delete(userId);
	}
	return pixels;
}

/** Longest a settlement transaction may run: ~1 ms per participant, with room to spare. */
const SETTLEMENT_TIMEOUT_MS = 120_000;

interface TypedOutcome {
	/** Pixels that count for each player (the type decides which). */
	pixels: Map<number, number>;
	/** Clash only: the result for the end notices. */
	clash?: { scores: number[]; winners: number[]; names: string[]; teamOf: Map<number, number> };
	/** King of the hill only: the painter with the most points (null when nobody scored) and the final count. */
	hill?: { leader: string | null; state: HillState };
}

/** The final payouts of a typed event, inside the settlement transaction. */
async function settleTyped(tx: Prisma.TransactionClient, event: SerializedEvent): Promise<TypedOutcome> {
	const pixels = new Map<number, number>();
	const split = (pool: number): NewAward[] => {
		const total = [...pixels.values()].reduce((sum, n) => sum + n, 0);
		if (total === 0) return [];
		return [...pixels].map(([userId, n]) => ({ userId, kind: "final", refKey: "pool", droplets: Math.floor((pool * n) / total), pixels: n }));
	};
	if (event.type === "mosaic") {
		const scan = await scanStop(tx, event.id, 0, event.startsAt);
		for (const [userId, n] of scan.byUser) pixels.set(userId, n);
		const state = event.state as MosaicState;
		await tx.gameEvent.update({ where: { id: event.id }, data: { state: JSON.stringify({ ...state, correct: scan.correct, total: scan.total, percent: percentOf(scan.correct, scan.total) }) } });
		if (event.rewardDroplets > 0) await payAwards(tx, event.id, split(event.rewardDroplets));
		return { pixels };
	}
	if (event.type === "tour" || event.type === "tilebuild") {
		const earlier = await tx.gameEventAward.findMany({ where: { eventId: event.id, kind: "stop" }, select: { userId: true, pixels: true } });
		for (const award of earlier) pixels.set(award.userId, (pixels.get(award.userId) ?? 0) + award.pixels);
		// The completion bonus is paid only when every stop was finished.
		const finished = (event.state as StopsState).stop >= (event.config as StopsConfig).stops.length;
		if (finished && event.rewardDroplets > 0) await payAwards(tx, event.id, split(event.rewardDroplets));
		return { pixels };
	}
	if (event.type === "clash") {
		const config = event.config as ClashConfig;
		const scores = await clashScores(tx, event);
		const best = Math.max(...scores);
		const winners = best > 0 ? scores.flatMap((score, team) => (score === best ? [team] : [])) : [];
		const members = await tx.gameEventMember.findMany({ where: { eventId: event.id }, select: { userId: true, team: true } });
		const teamOf = new Map(members.map(m => [m.userId, m.team]));
		const awards: NewAward[] = [];
		for (const [team, entry] of config.teams.entries()) {
			// A member's pixels in any colour of the team's palette count together.
			for (const row of await contributions(tx, event.tiles, event.startsAt, event.endsAt, teamColors(entry))) {
				// Only the team's own members count (staff may paint any colour there).
				if (teamOf.get(row.userId) !== team) continue;
				pixels.set(row.userId, row.pixels);
				if (row.pixels < config.minPixels) continue;
				const won = winners.includes(team);
				const droplets = won ? config.prize : config.participation;
				if (droplets > 0) awards.push({ userId: row.userId, kind: "clash", refKey: won ? "win" : "part", droplets, pixels: row.pixels });
			}
		}
		await payAwards(tx, event.id, awards);
		await tx.gameEvent.update({ where: { id: event.id }, data: { state: JSON.stringify({ scores, sizes: await clashSizes(tx, event.id, scores.length) } satisfies ClashState) } });
		return { pixels, clash: { scores, winners, names: config.teams.map(teamName), teamOf } };
	}
	if (event.type === "hill") {
		const config = event.config as HillConfig;
		// The last stretch up to the end time counts too.
		const until = new Date(Math.min(Date.now(), event.endsAt.getTime()));
		const final = hillStep(event.state as HillState, await hillCounts(tx, config, event.startsAt), until);
		final.top = await hillTop(tx, final.points);
		await tx.gameEvent.update({ where: { id: event.id }, data: { state: JSON.stringify(final) } });
		const shares = hillShares(final.points, config.prize);
		const awards: NewAward[] = [];
		for (const [userId, n] of Object.entries(final.points)) {
			if (n <= 0) continue;
			pixels.set(Number(userId), final.standing[userId] ?? 0);
			const droplets = shares.get(Number(userId)) ?? 0;
			if (droplets > 0) awards.push({ userId: Number(userId), kind: "hill", refKey: "points", droplets, pixels: final.standing[userId] ?? 0 });
		}
		await payAwards(tx, event.id, awards);
		return { pixels, hill: { leader: final.top[0]?.name ?? null, state: final } };
	}
	if (event.type === "blind") {
		const config = event.config as BlindConfig;
		const counts = await blindCounts(tx, event, event.endsAt);
		const awards: NewAward[] = [];
		for (const [userId, n] of counts) {
			pixels.set(userId, n);
			if (n >= config.minPixels && config.prize > 0) awards.push({ userId, kind: "blind", refKey: "paint", droplets: config.prize, pixels: n });
		}
		await payAwards(tx, event.id, awards);
		const state = event.state as BlindState;
		await tx.gameEvent.update({ where: { id: event.id }, data: { state: JSON.stringify({ ...state, painters: counts.size, pixels: [...counts.values()].reduce((sum, n) => sum + n, 0) } satisfies BlindState) } });
		return { pixels };
	}
	if (event.type !== "treasure") throw new Error(`settleTyped: no settlement for ${event.type satisfies "classic"}`);
	// Treasure: every prize was paid when its spot was found.
	const found = await tx.gameEventAward.findMany({ where: { eventId: event.id }, select: { userId: true, pixels: true } });
	for (const award of found) pixels.set(award.userId, (pixels.get(award.userId) ?? 0) + award.pixels);
	return { pixels };
}

async function settleEvent(prisma: PrismaClient, eventId: number): Promise<void> {
	const after = await settlePayouts(prisma, eventId);
	if (after) await after();
}

/** The claim, the payouts and the payout record, in one transaction. */
function settleTransaction(prisma: PrismaClient, eventId: number) {
	return prisma.$transaction(async (tx) => {
		const claimed = await tx.gameEvent.updateMany({
			where: { id: eventId, endedAt: null },
			data: { endedAt: new Date() }
		});
		if (claimed.count === 0) return null;
		const event = serialize(await tx.gameEvent.findUniqueOrThrow({ where: { id: eventId } }));

		if (event.type !== "classic") {
			const outcome = await settleTyped(tx, event);
			// Everything the event paid, start to end, per player.
			const earned = new Map<number, number>();
			for (const award of await tx.gameEventAward.findMany({ where: { eventId }, select: { userId: true, droplets: true } })) {
				earned.set(award.userId, (earned.get(award.userId) ?? 0) + award.droplets);
			}
			const userIds = [...new Set([...outcome.pixels.keys(), ...earned.keys()])];
			const names = await namesOf(tx, userIds);
			const totalPixels = [...outcome.pixels.values()].reduce((sum, n) => sum + n, 0);
			const rows: EventPayout[] = userIds.map(userId => {
				const pixels = outcome.pixels.get(userId) ?? 0;
				return {
					userId,
					name: names.get(userId) ?? `#${userId}`,
					pixels,
					percent: totalPixels > 0 ? Math.round((pixels / totalPixels) * 1000) / 10 : 0,
					droplets: earned.get(userId) ?? 0
				};
			});
			const participants = (outcome.hill ? withPoints(rows, outcome.hill.state) : rows)
				.sort((a, b) => b.droplets - a.droplets || eventScore(b) - eventScore(a) || b.pixels - a.pixels || a.userId - b.userId);
			await tx.gameEvent.update({ where: { id: eventId }, data: { payouts: JSON.stringify({ totalPixels, participants }) } });
			return { event, totalPixels, participants, clash: outcome.clash, hill: outcome.hill };
		}

		const contribs = await contributions(tx, event.tiles, event.startsAt, event.endsAt);
		const totalPixels = contribs.reduce((sum, c) => sum + c.pixels, 0);

		const names = await namesOf(tx, contribs.map(c => c.userId));

		const participants: EventPayout[] = contribs.map(c => ({
			userId: c.userId,
			name: names.get(c.userId) ?? `#${c.userId}`,
			pixels: c.pixels,
			percent: totalPixels > 0 ? Math.round((c.pixels / totalPixels) * 1000) / 10 : 0,
			droplets: totalPixels > 0 ? Math.floor((event.rewardDroplets * c.pixels) / totalPixels) : 0
		}))
			.sort((a, b) => b.pixels - a.pixels);

		// In id order, so two transactions never wait for each other's rows.
		const paid = participants.filter(p => p.droplets > 0);
		for (const p of paid.toSorted((a, b) => a.userId - b.userId)) {
			await tx.user.update({
				where: { id: p.userId },
				data: { droplets: { increment: p.droplets } }
			});
		}
		await tx.gameEvent.update({
			where: { id: eventId },
			data: { payouts: JSON.stringify({ totalPixels, participants }) }
		});
		return { event, totalPixels, participants, clash: undefined, hill: undefined };
	}, { timeout: SETTLEMENT_TIMEOUT_MS, isolationLevel: "ReadCommitted" });
}

/**
 * The payout part of a settlement. Answers with the announcements still to
 * make (notices, recap, final picture), or null when there was nothing to
 * settle, so a caller in a hurry can stop waiting after the payouts.
 */
async function settlePayouts(prisma: PrismaClient, eventId: number): Promise<(() => Promise<void>) | null> {
	// A blind canvas is revealed first, so the final picture and the share
	// images show its pixels. A failed reveal stops the settlement; the next
	// sweep tries again.
	const pending = await prisma.gameEvent.findFirst({ where: { id: eventId, endedAt: null, type: "blind" } });
	if (pending && pending.endsAt.getTime() <= Date.now()) await revealBlind(serialize(pending));
	// The claim, the payouts and the payout record commit together (audit
	// B-2): the claim used to commit first, so a failure after it (a crash,
	// a timeout, an oversized payout record) left an ended event that nobody
	// was paid for and that the sweep never retried. Now a failure rolls the
	// claim back as well, and the next sweep settles the event again.
	// The conditional update stays the atomic claim (audit D26): it locks the
	// row, so a parallel settlement waits and then finds endedAt set.
	// READ COMMITTED: the payout increments must not fail on player rows that
	// a paint changed after this transaction first read.
	const settled = await settleTransaction(prisma, eventId);
	if (!settled) return null;
	invalidateEventCache();
	return () => announceSettlement(prisma, eventId, settled);
}

type Settled = NonNullable<Awaited<ReturnType<typeof settleTransaction>>>;

async function announceSettlement(prisma: PrismaClient, eventId: number, settled: Settled): Promise<void> {
	const { event, totalPixels, participants, clash, hill } = settled;

	const notifications = new NotificationService(prisma);
	const typed = event.type !== "classic";
	let clashLine = "";
	if (hill) {
		clashLine = hill.leader
			? ` ${hill.leader} scored the most points.`
			: " Nobody scored on the hill.";
	} else if (clash) {
		const names = clash.winners.map(team => clash.names[team] ?? `Team ${team + 1}`)
			.join(" and ");
		const best = Math.max(...clash.scores)
			.toLocaleString();
		clashLine = clash.winners.length === 0
			? " No team scored."
			: ` ${names} won with ${best} pixel(s).`;
	}
	// The recap under the sentence: one labelled line per personal number
	// (lib/notification-body.ts lays "**Label** value" out as a field). Rank
	// is the order of the event page's leaderboard.
	const ranked = rankParticipants(participants);
	const rankOf = new Map(ranked.map((p, index) => [p.userId, index + 1]));
	const mosaic = event.type === "mosaic" ? await mosaicRecap(prisma, event) : null;
	const teamResult = (team: number): string => {
		if (!clash || clash.winners.length === 0) return "No team scored";
		if (!clash.winners.includes(team)) return "Did not win";
		return clash.winners.length > 1 ? "Tied for first" : "Won";
	};
	const recap = (p: EventPayout): string => {
		const team = clash?.teamOf.get(p.userId);
		return [
			`**Rank** ${rankOf.get(p.userId) ?? participants.length} of ${participants.length}`,
			p.points === undefined ? null : `**Points** ${p.points.toLocaleString()}`,
			`**Pixels** ${p.pixels.toLocaleString()}`,
			`**Share** ${p.percent}% of the event`,
			`**Droplets** ${p.droplets.toLocaleString()}`,
			clash && team !== undefined ? `**Team** ${clash.names[team] ?? `Team ${team + 1}`}` : null,
			clash && team !== undefined
				? `**Team result** ${teamResult(team)}, ${(clash.scores[team] ?? 0).toLocaleString()} pixel(s)`
				: null,
			mosaic ? `**Template** ${mosaic.percent}% complete` : null,
			mosaic && mosaic.total > 0 ? `**Milestones** ${mosaic.reached.length > 0 ? `${mosaic.reached.join("%, ")}% reached` : "None reached"}` : null,
			// The event page: the notification panel shows this line as a button.
			`**Event page** ${eventPagePath(event.id)}`
		].filter(Boolean)
			.join("\n\n");
	};
	// ONE "Event ended" notification per participant: the end announcement
	// and their personal payout merged (no separate gift notification). One
	// INSERT for all of them (audit P-41); a failed batch falls back to one
	// row at a time.
	try {
		const failed = await notifications.createMany(participants.map(p => ({
			userId: p.userId,
			icon: "event",
			title: `Event ended: ${event.title}`,
			message: `${typed
				? `The event "${event.title}" is over.${clashLine} You earned **${p.droplets.toLocaleString()} droplets** in this event. Thanks for playing!`
				: `The event "${event.title}" is over — ${totalPixels.toLocaleString()} pixel(s) were painted in total. You placed ${p.pixels.toLocaleString()} pixel(s) (${p.percent}% of the event) and earned **${p.droplets.toLocaleString()} droplets** of the ${event.rewardDroplets.toLocaleString()}-droplet reward pool. Thanks for painting!`}\n\n${recap(p)}`,
			sendingUserId: p.userId
		})));
		for (const userId of failed) {
			console.error(`[GameEvent] payout notification failed for user ${userId}`);
		}
	} catch (error) {
		console.error("[GameEvent] payout notifications failed:", error);
	}

	// Everyone ELSE hears the event is over — participants already got the
	// personalized version above, so the broadcast is hidden from them.
	try {
		await clearEventNotices(prisma, event.id);
		await notifications.createSystemNotification(
			"event",
			`Event ended: ${event.title}`,
			typed
				? `The event "${event.title}" is over.${clashLine} Thanks for playing!`
				: (totalPixels > 0
						? `The event "${event.title}" is over — ${totalPixels.toLocaleString()} pixel(s) were painted and the ${event.rewardDroplets.toLocaleString()}-droplet reward pool was split between ${participants.length} participant(s). Thanks for playing!`
						: `The event "${event.title}" is over. Nobody painted in the event area this time — better luck next event!`),
			{ hideFromUserIds: participants.map(p => p.userId) }
		);
	} catch (error) {
		console.error("[GameEvent] end broadcast failed:", error);
	}

	void logModAction(prisma, {
		actorId: 0,
		action: "event-payout",
		details: {
			eventId,
			title: event.title,
			...(typed ? { type: event.type } : {}),
			rewardDroplets: event.rewardDroplets,
			totalPixels,
			participants: participants.map(p => ({ userId: p.userId, name: p.name, pixels: p.pixels, percent: `${p.percent}%`, droplets: p.droplets }))
		}
	});
	console.log(`[GameEvent] settled "${event.title}" (#${eventId}): ${participants.length} participant(s), ${totalPixels} pixel(s), ${event.rewardDroplets} droplets distributed proportionally`);
	await captureFinalImage(prisma, eventId);
}

/** The path of an ended event's page in the SPA. */
export function eventPagePath(eventId: number): string {
	return `/events/${eventId}`;
}

/** What an event ranks its players by: points on the hill, pixels everywhere else. */
export function eventScore(p: EventPayout): number {
	return p.points ?? p.pixels;
}

/**
 * The order of an ended event's leaderboard: the best score first, then most
 * droplets, then the older account. A copy; the stored payouts keep theirs.
 */
export function rankParticipants(participants: EventPayout[]): EventPayout[] {
	return participants.toSorted((a, b) => eventScore(b) - eventScore(a) || b.droplets - a.droplets || a.userId - b.userId);
}

/** Mosaic recap: how much of the template stood at the end and which milestones were paid. */
async function mosaicRecap(prisma: PrismaClient, event: SerializedEvent): Promise<{ percent: number; total: number; reached: number[] } | null> {
	try {
		const row = await prisma.gameEvent.findUnique({ where: { id: event.id }, select: { state: true } });
		const state = row?.state ? JSON.parse(row.state) as MosaicState : null;
		if (!state) return null;
		const milestones = (event.config as MosaicConfig).milestones;
		return {
			percent: state.percent,
			total: milestones.length,
			reached: (state.hit ?? []).map(index => milestones[index]?.percent)
				.filter((percent): percent is number => typeof percent === "number")
				.toSorted((a, b) => a - b)
		};
	} catch {
		return null;
	}
}

/**
 * Stores the picture of the event's area as it stands now (the event just
 * ended). Never throws: an event is settled whether or not its picture was made.
 */
async function captureFinalImage(prisma: PrismaClient, eventId: number): Promise<void> {
	try {
		const { captureEventImage } = await import("./event-history.js");
		await captureEventImage(prisma, eventId);
	} catch (error) {
		console.error(`[GameEvent] final picture of event ${eventId} failed:`, error);
	}
}

/**
 * Ends a running event now and pays nothing: no pool, no bonus, no prizes.
 * What a typed event already paid on the way (milestones, completed stops,
 * treasure finds) stays with the players and is what the payout record
 * lists. False when the event had already ended.
 */
export async function endEventWithoutRewards(prisma: PrismaClient, eventId: number): Promise<boolean> {
	const ended = await prisma.$transaction(async (tx) => {
		const now = new Date();
		// The same claim as a settlement: whichever comes first ends the event.
		const claimed = await tx.gameEvent.updateMany({ where: { id: eventId, endedAt: null }, data: { endedAt: now } });
		if (claimed.count === 0) return null;
		const event = await tx.gameEvent.findUniqueOrThrow({ where: { id: eventId }, select: { title: true, endsAt: true } });
		const earned = new Map<number, number>();
		for (const award of await tx.gameEventAward.findMany({ where: { eventId }, select: { userId: true, droplets: true } })) {
			earned.set(award.userId, (earned.get(award.userId) ?? 0) + award.droplets);
		}
		const names = await namesOf(tx, [...earned.keys()]);
		const participants: EventPayout[] = [...earned].map(([userId, droplets]) => ({ userId, name: names.get(userId) ?? `#${userId}`, pixels: 0, percent: 0, droplets }))
			.sort((a, b) => b.droplets - a.droplets || a.userId - b.userId);
		await tx.gameEvent.update({
			where: { id: eventId },
			data: {
				...(event.endsAt > now ? { endsAt: now } : {}),
				payouts: JSON.stringify({ totalPixels: 0, participants, noRewards: true })
			}
		});
		return { title: event.title, paidBefore: participants.length > 0 };
	});
	invalidateEventCache();
	if (!ended) return false;
	try {
		const notifications = new NotificationService(prisma);
		await clearEventNotices(prisma, eventId);
		await notifications.createSystemNotification(
			"event",
			`Event ended: ${ended.title}`,
			`The event "${ended.title}" was ended by the staff. ${ended.paidBefore ? "Droplets already earned in it are kept; nothing more was given out." : "No rewards were given out."}`
		);
	} catch (error) {
		console.error("[GameEvent] end broadcast failed:", error);
	}
	console.log(`[GameEvent] ended "${ended.title}" (#${eventId}) without rewards`);
	await captureFinalImage(prisma, eventId);
	return true;
}

/** Sweep: settle every event whose end time has passed. Boot + 30s timer. */
const ENDING = new Set<number>();
/** How long the admin's end request waits for the notices and final picture. */
export const END_ANNOUNCE_WAIT_MS = 5000;

/**
 * Ends one event now, from the admin page: a last progress check, the end
 * time moved to now, then the payouts. The notices and the final picture
 * get END_ANNOUNCE_WAIT_MS before the request answers; a slow one finishes
 * in the background, so the request does not time out on a big event.
 */
export async function endEventNow(prisma: PrismaClient, eventId: number): Promise<"ended" | "busy" | "gone"> {
	if (ENDING.has(eventId)) return "busy";
	ENDING.add(eventId);
	try {
		const row = await prisma.gameEvent.findFirst({ where: { id: eventId, endedAt: null } });
		if (!row) return "gone";
		const event = serialize(row);
		const now = new Date();
		if (event.endsAt > now) {
			// A milestone or stop reached since the last sweep is paid first.
			if (event.type !== "classic" && event.startsAt <= now) {
				try {
					await advanceEvent(prisma, event);
				} catch (error) {
					console.error(`[GameEvent] last progress check of event ${eventId} failed:`, error);
				}
			}
			await prisma.gameEvent.updateMany({ where: { id: eventId, endedAt: null, endsAt: { gt: new Date() } }, data: { endsAt: new Date() } });
		}
		invalidateEventCache();
		const after = await settlePayouts(prisma, eventId);
		if (after) {
			const announced = after()
				.catch((error: unknown) => console.error(`[GameEvent] announcements of event ${eventId} failed:`, error));
			await Promise.race([announced, new Promise<void>(resolve => { setTimeout(resolve, END_ANNOUNCE_WAIT_MS)
				.unref(); })]);
		}
		return "ended";
	} finally {
		ENDING.delete(eventId);
	}
}

export async function settleDueEvents(prisma: PrismaClient): Promise<void> {
	const due = await prisma.gameEvent.findMany({
		where: { endedAt: null, endsAt: { lte: new Date() } },
		select: { id: true }
	});
	for (const event of due) {
		try {
			await settleEvent(prisma, event.id);
		} catch (error) {
			console.error(`[GameEvent] settlement of event ${event.id} failed:`, error);
		}
	}
	// Template polls close in the same sweep (services/event-poll.ts).
	try {
		const { closeDuePolls } = await import("./event-poll.js");
		await closeDuePolls(prisma);
	} catch (error) {
		console.error("[GameEvent] poll sweep failed:", error);
	}
}

/**
 * Removes an ENDED event for good: its row, teams, award records, template,
 * leftover notices, final picture and timelapse file. Droplets it paid stay
 * with the players. False when there is no such ended event.
 */
export async function deleteEndedEvent(prisma: PrismaClient, eventId: number): Promise<{ title: string } | null> {
	const removed = await prisma.$transaction(async (tx) => {
		const rows = await tx.$queryRaw<{ id: number; title: string }[]>(Prisma.sql`SELECT id, title FROM GameEvent WHERE id = ${eventId} AND endedAt IS NOT NULL FOR UPDATE`);
		const row = rows[0];
		if (!row) return null;
		await tx.gameEventMember.deleteMany({ where: { eventId } });
		await tx.gameEventAward.deleteMany({ where: { eventId } });
		await tx.gameEventTarget.deleteMany({ where: { eventId } });
		await tx.gameEventImage.deleteMany({ where: { eventId } });
		await tx.gameEvent.delete({ where: { id: eventId } });
		return { title: row.title };
	});
	if (!removed) return null;
	invalidateEventCache();
	try {
		await clearEventNotices(prisma, eventId);
		const { removeTimelapse, resetEventHistoryCaches } = await import("./event-history.js");
		await removeTimelapse(eventId);
		resetEventHistoryCaches();
	} catch (error) {
		console.error(`[GameEvent] clean-up of deleted event ${eventId} failed:`, error);
	}
	return removed;
}
