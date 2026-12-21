import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { gunzip, gzip } from "node:zlib";
import type { PrismaClient } from "@prisma/client";
import { envNumber } from "../config/env.js";
import { TILE_COUNT } from "../config/pixel.js";
import { EMPTY_TILE_PNG, getOverviewTile, MAX_OVERVIEW_LEVEL, renderOverviewFromChildren } from "./overview.js";

/**
 * Canvas archive: dated, read-only snapshots of the whole canvas.
 *
 * Storage (files under ARCHIVE_DIR, not the database, so the nightly
 * database dump does not grow):
 *
 *   blobs/<2 hex>/<sha256>.png   one tile image, stored once per content
 *   snapshots/<id>.json.gz       the manifest of one snapshot
 *   index.json                   the list of snapshots
 *
 * A snapshot covers the native tiles (level 0) and the overview pyramid of
 * season 0: the live levels 1..7, and above them levels 8..11 that only the
 * archive has, so the whole world fits in one tile (level 11) and pixels stay
 * visible at any zoom. Only tiles with an image are listed. The tile
 * PNGs are the palette PNGs the game already stores, kept byte for byte, so
 * an image that did not change since ANY earlier snapshot costs nothing.
 *
 * A manifest maps "level/x/y" to a blob hash. To keep manifests small it
 * holds only the changes since the previous snapshot (`parent`); every
 * FULL_EVERY-th manifest is complete, which bounds the chain a reader walks.
 *
 * Snapshot ids are the UTC minute of the snapshot, "YYYYMMDD-HHmm". An id is
 * never reused, so a tile URL of a snapshot never changes its image and can
 * be cached for good.
 */

const gzipAsync = promisify(gzip);
const gunzipAsync = promisify(gunzip);

/** Highest overview level of a snapshot: one tile for the whole world (2048 = 2^11 tiles per side). */
export const ARCHIVE_MAX_LEVEL = Math.log2(TILE_COUNT);

/** Level 0 (native) to ARCHIVE_MAX_LEVEL, inside the world. */
export function validateArchiveCoords(level: number, x: number, y: number): boolean {
	if (!Number.isInteger(level) || level < 0 || level > ARCHIVE_MAX_LEVEL) return false;
	const count = Math.ceil(TILE_COUNT / 2 ** level);
	return Number.isInteger(x) && Number.isInteger(y) && x >= 0 && y >= 0 && x < count && y < count;
}

/** Every FULL_EVERY-th manifest is complete instead of a delta. */
export const FULL_EVERY = 30;
const SNAPSHOT_ID = /^\d{8}-\d{4}$/;
const HASH = /^[\da-f]{64}$/;
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

export interface SnapshotInfo {
	id: string;
	/** ISO date of the snapshot. */
	takenAt: string;
	/** Native tiles in the snapshot. */
	tiles: number;
	/** Native and overview tiles in the snapshot. */
	entries: number;
	/** Bytes of tile images this snapshot added to the archive. */
	newBytes: number;
	/** Id of the snapshot this manifest is a delta of; null for a complete manifest. */
	parent: string | null;
}

interface Manifest {
	v: 1;
	id: string;
	parent: string | null;
	/** "level/x/y" to blob hash: every entry (complete) or the changed ones (delta). */
	set: Record<string, string>;
	/** Entries of the parent that are gone (delta only). */
	del: string[];
}

interface Index {
	version: 1;
	snapshots: SnapshotInfo[];
}

/** Folder of the archive. ARCHIVE_DIR in .env; unset = "archive" under the working directory. */
export function archiveDir(): string {
	return path.resolve(process.env["ARCHIVE_DIR"]?.trim() || "archive");
}

/** Hours between two scheduled snapshots; 0 (the default) = no scheduled snapshots. */
export function archiveIntervalHours(): number {
	return envNumber("ARCHIVE_INTERVAL_HOURS", 0, 0);
}

/** Days a snapshot is kept; 0 (the default) = for ever. */
export function archiveKeepDays(): number {
	return envNumber("ARCHIVE_KEEP_DAYS", 0, 0);
}

export function isSnapshotId(id: string): boolean {
	return SNAPSHOT_ID.test(id);
}

/** "YYYYMMDD-HHmm" of a date, in UTC. */
export function snapshotIdOf(date: Date): string {
	const iso = date.toISOString();
	return `${iso.slice(0, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}-${iso.slice(11, 13)}${iso.slice(14, 16)}`;
}

export function entryKey(level: number, x: number, y: number): string {
	return `${level}/${x}/${y}`;
}

/**
 * True when a scheduled snapshot is due: time is cut into periods of
 * `intervalHours` counted from 1970-01-01 00:00 UTC, and each period gets one
 * snapshot. A daily snapshot is therefore taken just after 00:00 UTC, however
 * long the previous one took and whenever the server restarted.
 */
export function snapshotDue(lastTakenAt: Date | null, now: Date, intervalHours: number): boolean {
	if (!(intervalHours > 0)) return false;
	if (!lastTakenAt) return true;
	const period = intervalHours * HOUR_MS;
	return Math.floor(now.getTime() / period) > Math.floor(lastTakenAt.getTime() / period);
}

const indexPath = (dir: string) => path.join(dir, "index.json");
const manifestPath = (dir: string, id: string) => path.join(dir, "snapshots", `${id}.json.gz`);
const blobPath = (dir: string, hash: string) => path.join(dir, "blobs", hash.slice(0, 2), `${hash}.png`);

/** Writes a file under a temporary name and renames it, so a reader never sees half a file. */
async function writeAtomic(file: string, data: Buffer | string): Promise<void> {
	await fs.mkdir(path.dirname(file), { recursive: true });
	const temporary = `${file}.${process.pid}.tmp`;
	await fs.writeFile(temporary, data);
	await fs.rename(temporary, file);
}

async function exists(file: string): Promise<boolean> {
	try {
		await fs.access(file);
		return true;
	} catch {
		return false;
	}
}

let indexCache: { dir: string; mtimeMs: number; index: Index } | null = null;

async function readIndex(dir: string): Promise<Index> {
	let mtimeMs: number;
	try {
		mtimeMs = (await fs.stat(indexPath(dir))).mtimeMs;
	} catch {
		return { version: 1, snapshots: [] };
	}
	if (indexCache && indexCache.dir === dir && indexCache.mtimeMs === mtimeMs) return indexCache.index;
	const index = JSON.parse((await fs.readFile(indexPath(dir))).toString("utf8")) as Index;
	indexCache = { dir, mtimeMs, index };
	return index;
}

async function writeIndex(dir: string, index: Index): Promise<void> {
	await writeAtomic(indexPath(dir), JSON.stringify(index));
	indexCache = null;
	resolved.clear();
}

/** What the public routes say of the snapshots: no storage details. */
export async function publicSnapshots(): Promise<Pick<SnapshotInfo, "id" | "takenAt" | "tiles">[]> {
	return (await listSnapshots()).map(({ id, takenAt, tiles }) => ({ id, takenAt, tiles }));
}

/** The snapshots of the archive, oldest first. */
export async function listSnapshots(dir = archiveDir()): Promise<SnapshotInfo[]> {
	return (await readIndex(dir)).snapshots;
}

async function readManifest(dir: string, id: string): Promise<Manifest> {
	const packed = await fs.readFile(manifestPath(dir, id));
	return JSON.parse((await gunzipAsync(packed)).toString("utf8")) as Manifest;
}

async function writeManifest(dir: string, manifest: Manifest): Promise<void> {
	await writeAtomic(manifestPath(dir, manifest.id), await gzipAsync(JSON.stringify(manifest), { level: 9 }));
}

/** Complete entry maps of the snapshots read last (a few megabytes each). */
const RESOLVED_LIMIT = 4;
const resolved = new Map<string, Promise<Map<string, string>>>();

async function resolveUncached(dir: string, id: string): Promise<Map<string, string>> {
	// Walk back to the nearest complete manifest, then apply the deltas forwards.
	const chain: Manifest[] = [];
	let next: string | null = id;
	while (next) {
		const manifest: Manifest = await readManifest(dir, next);
		chain.push(manifest);
		next = manifest.parent;
	}
	const entries = new Map<string, string>();
	for (const manifest of chain.toReversed()) {
		for (const key of manifest.del) entries.delete(key);
		for (const [key, hash] of Object.entries(manifest.set)) entries.set(key, hash);
	}
	return entries;
}

/** Every entry ("level/x/y" to blob hash) of a snapshot that is in the index. */
function resolveSnapshot(dir: string, id: string): Promise<Map<string, string>> {
	const cacheKey = `${dir}|${id}`;
	const cached = resolved.get(cacheKey);
	if (cached) {
		resolved.delete(cacheKey);
		resolved.set(cacheKey, cached);
		return cached;
	}
	const task = resolveUncached(dir, id);
	resolved.set(cacheKey, task);
	task.catch(() => resolved.delete(cacheKey));
	while (resolved.size > RESOLVED_LIMIT) resolved.delete(resolved.keys()
		.next().value as string);
	return task;
}

/**
 * The image of one tile of a snapshot: `undefined` when the snapshot does not
 * exist, `null` when the snapshot has no image there (an empty area).
 * Level 0 is a native tile, 1..ARCHIVE_MAX_LEVEL an overview tile.
 */
export async function getArchivedTile(id: string, level: number, x: number, y: number, dir = archiveDir()): Promise<Buffer | null | undefined> {
	if (!isSnapshotId(id)) return undefined;
	const index = await readIndex(dir);
	if (!index.snapshots.some(snapshot => snapshot.id === id)) return undefined;
	const hash = (await resolveSnapshot(dir, id)).get(entryKey(level, x, y));
	// The hash comes from our own manifest; the check keeps a damaged manifest from naming another path.
	if (!hash || !HASH.test(hash)) return null;
	try {
		return await fs.readFile(blobPath(dir, hash));
	} catch {
		return null;
	}
}

export interface SnapshotResult extends SnapshotInfo {
	/** Tile images written by this snapshot (the others were in the archive already). */
	newBlobs: number;
	/** Snapshots removed by the retention rule. */
	pruned: number;
	durationMs: number;
}

export interface SnapshotOptions {
	dir?: string;
	now?: Date;
	keepDays?: number;
	log?: (line: string) => void;
}

function noLog(_line: string): void {
	// A snapshot without a log target says nothing.
}

let running: Promise<SnapshotResult> | null = null;

/** True while a snapshot is being taken in this process. */
export function snapshotRunning(): boolean {
	return running !== null;
}

/**
 * Takes a snapshot of season 0 now. The game keeps running: tiles are read
 * one after another, so a pixel painted during the run is in the snapshot or
 * not, depending on when its tile was read. One snapshot at a time; a second
 * call while one runs returns the running one.
 */
export function takeSnapshot(prisma: PrismaClient, options: SnapshotOptions = {}): Promise<SnapshotResult> {
	if (running) return running;
	running = runSnapshot(prisma, options)
		.finally(() => {
			running = null;
		});
	return running;
}

async function runSnapshot(prisma: PrismaClient, options: SnapshotOptions): Promise<SnapshotResult> {
	const dir = options.dir ?? archiveDir();
	const now = options.now ?? new Date();
	const log = options.log ?? noLog;
	const started = Date.now();
	const id = snapshotIdOf(now);

	const index = await readIndex(dir);
	if (index.snapshots.some(snapshot => snapshot.id === id)) {
		throw new Error(`Archive snapshot ${id} exists already`);
	}
	const previous = index.snapshots.at(-1) ?? null;
	if (previous && previous.id > id) {
		throw new Error(`Archive snapshot ${id} would be older than the newest snapshot ${previous.id}`);
	}

	const { pixelService } = await import("./pixel.js");
	const entries = new Map<string, string>();
	let newBlobs = 0;
	let newBytes = 0;

	const store = async (key: string, image: Buffer) => {
		const hash = createHash("sha256")
			.update(image)
			.digest("hex");
		const file = blobPath(dir, hash);
		if (!await exists(file)) {
			await writeAtomic(file, image);
			newBlobs++;
			newBytes += image.length;
		}
		entries.set(key, hash);
	};

	// Native tiles. `updatedAt` is not selected: a zero date would throw (audit D-12).
	const tiles = await prisma.tile.findMany({
		where: { season: 0 },
		select: { x: true, y: true },
		orderBy: [{ x: "asc" }, { y: "asc" }]
	});
	let nativeCount = 0;
	for (const tile of tiles) {
		const { buffer } = await pixelService.getTileImage(tile.x, tile.y);
		if (buffer.equals(EMPTY_TILE_PNG)) continue;
		await store(entryKey(0, tile.x, tile.y), buffer);
		nativeCount++;
	}
	log(`[Archive] ${id}: ${nativeCount} native tiles read`);

	// The pyramid above them, lowest level first, so a tile that must render finds fresh children.
	for (let level = 1; level <= MAX_OVERVIEW_LEVEL; level++) {
		const positions = new Map<string, { x: number; y: number }>();
		for (const tile of tiles) {
			const x = tile.x >> level;
			const y = tile.y >> level;
			positions.set(`${x}/${y}`, { x, y });
		}
		for (const { x, y } of positions.values()) {
			const buffer = await currentOverviewTile(prisma, level, x, y);
			if (buffer.equals(EMPTY_TILE_PNG)) continue;
			await store(entryKey(level, x, y), buffer);
		}
	}

	// The levels the live map does not have, each from its four children in this snapshot.
	const blobOf = async (level: number, x: number, y: number): Promise<Buffer | null> => {
		const hash = entries.get(entryKey(level, x, y));
		return hash ? await fs.readFile(blobPath(dir, hash)) : null;
	};
	// A tile whose four children are the images of the previous snapshot keeps its image too.
	const before = previous ? await resolveSnapshot(dir, previous.id) : null;
	for (let level = MAX_OVERVIEW_LEVEL + 1; level <= ARCHIVE_MAX_LEVEL; level++) {
		const count = TILE_COUNT / 2 ** level;
		for (let y = 0; y < count; y++) {
			for (let x = 0; x < count; x++) {
				const childKeys = [
					entryKey(level - 1, 2 * x, 2 * y),
					entryKey(level - 1, 2 * x + 1, 2 * y),
					entryKey(level - 1, 2 * x, 2 * y + 1),
					entryKey(level - 1, 2 * x + 1, 2 * y + 1)
				];
				if (before && childKeys.every(key => before.get(key) === entries.get(key))) {
					const kept = before.get(entryKey(level, x, y));
					if (kept) entries.set(entryKey(level, x, y), kept);
					continue;
				}
				const children = [
					await blobOf(level - 1, 2 * x, 2 * y),
					await blobOf(level - 1, 2 * x + 1, 2 * y),
					await blobOf(level - 1, 2 * x, 2 * y + 1),
					await blobOf(level - 1, 2 * x + 1, 2 * y + 1)
				];
				if (children.every(child => child === null)) continue;
				const buffer = await renderOverviewFromChildren(children);
				if (!buffer.equals(EMPTY_TILE_PNG)) await store(entryKey(level, x, y), buffer);
			}
		}
	}

	// Complete manifest, or the changes since the previous snapshot.
	const sinceFull = previous ? countSinceFull(index.snapshots) : 0;
	const delta = previous !== null && sinceFull < FULL_EVERY - 1;
	const manifest: Manifest = { v: 1, id, parent: null, set: {}, del: [] };
	if (delta && before) {
		manifest.parent = previous.id;
		for (const [key, hash] of entries) {
			if (before.get(key) !== hash) manifest.set[key] = hash;
		}
		for (const key of before.keys()) {
			if (!entries.has(key)) manifest.del.push(key);
		}
	} else {
		manifest.set = Object.fromEntries(entries);
	}
	await writeManifest(dir, manifest);

	const info: SnapshotInfo = {
		id,
		takenAt: now.toISOString(),
		tiles: nativeCount,
		entries: entries.size,
		newBytes,
		parent: manifest.parent
	};
	// The index is written last: a run that stops earlier leaves no snapshot behind.
	await writeIndex(dir, { version: 1, snapshots: [...index.snapshots, info] });

	const keepDays = options.keepDays ?? archiveKeepDays();
	const pruned = keepDays > 0 ? await pruneSnapshots(keepDays, { dir, now }) : 0;

	const durationMs = Date.now() - started;
	log(`[Archive] ${id}: ${entries.size} tiles, ${newBlobs} new images (${newBytes} bytes), ${pruned} old snapshot(s) removed, ${Math.round(durationMs / 1000)} s`);
	return { ...info, newBlobs, pruned, durationMs };
}

/**
 * The image of a live overview tile. A cached image whose versions say that
 * nothing below it changed is used as it is: getOverviewTile would render it
 * again once it is older than OVERVIEW_TTL_MS, and a snapshot would then
 * redraw most of the pyramid (about 8,000 tiles) every time. Anything else
 * goes through getOverviewTile, which renders and stores it.
 */
async function currentOverviewTile(prisma: PrismaClient, level: number, x: number, y: number): Promise<Buffer> {
	const row = await prisma.overviewTile.findUnique({ where: { season_level_x_y: { season: 0, level, x, y } } });
	if (row?.imageData && row.renderedVersion >= row.version) return Buffer.from(row.imageData);
	return (await getOverviewTile(prisma, level, x, y, 0, Number.POSITIVE_INFINITY)).buffer;
}

/** Manifests after the last complete one, the newest snapshot included. */
function countSinceFull(snapshots: SnapshotInfo[]): number {
	let count = 0;
	for (let i = snapshots.length - 1; i >= 0 && snapshots[i]!.parent !== null; i--) count++;
	return count;
}

/**
 * Removes the snapshots older than `keepDays` (the newest one always stays)
 * and the tile images no remaining snapshot uses. Returns how many snapshots
 * were removed.
 */
export async function pruneSnapshots(keepDays: number, options: { dir?: string; now?: Date } = {}): Promise<number> {
	const dir = options.dir ?? archiveDir();
	const now = options.now ?? new Date();
	const index = await readIndex(dir);
	if (!(keepDays > 0) || index.snapshots.length === 0) return 0;

	const cutoff = now.getTime() - keepDays * DAY_MS;
	const newest = index.snapshots.at(-1)!;
	const kept = index.snapshots.filter(snapshot => snapshot === newest || new Date(snapshot.takenAt)
		.getTime() >= cutoff);
	const removed = index.snapshots.filter(snapshot => !kept.includes(snapshot));
	if (removed.length === 0) return 0;

	// The oldest kept manifest may be a delta of a removed one: make it complete first.
	const first = kept[0]!;
	if (first.parent !== null) {
		const entries = await resolveSnapshot(dir, first.id);
		await writeManifest(dir, { v: 1, id: first.id, parent: null, set: Object.fromEntries(entries), del: [] });
		kept[0] = { ...first, parent: null };
	}
	await writeIndex(dir, { version: 1, snapshots: kept });
	for (const snapshot of removed) {
		await fs.rm(manifestPath(dir, snapshot.id), { force: true });
	}

	// Every image a kept snapshot shows is in the `set` of a kept manifest.
	const used = new Set<string>();
	for (const snapshot of kept) {
		for (const hash of Object.values((await readManifest(dir, snapshot.id)).set)) used.add(hash);
	}
	const blobs = path.join(dir, "blobs");
	for (const folder of await fs.readdir(blobs)
		.catch(() => [])) {
		for (const file of await fs.readdir(path.join(blobs, folder))) {
			if (file.endsWith(".png") && !used.has(file.slice(0, -4))) {
				await fs.rm(path.join(blobs, folder, file), { force: true });
			}
		}
	}
	return removed.length;
}

/**
 * The scheduler tick (src/index.ts): takes a snapshot when one is due.
 * Returns the result, or null when nothing was due.
 */
export async function runScheduledSnapshot(prisma: PrismaClient, now = new Date()): Promise<SnapshotResult | null> {
	if (running) return null;
	const last = (await listSnapshots()).at(-1);
	if (!snapshotDue(last ? new Date(last.takenAt) : null, now, archiveIntervalHours())) return null;
	return await takeSnapshot(prisma, { now, log: console.log });
}
