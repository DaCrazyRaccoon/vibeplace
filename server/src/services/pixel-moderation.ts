import { Prisma, PrismaClient } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { batchPreviewBounds, logModAction, type PreviewBounds, renderBinPreview } from "./moderation-log.js";
import { envNumber } from "../config/env.js";
import { LEVEL_BASE_PIXEL, LEVEL_EXPONENT, TILE_COUNT, TILE_SIZE } from "../config/pixel.js";

/**
 * Pixel moderation — staff deletion tools backed by a recycle bin.
 *
 * Every moderation deletion (user wipe, area clear, admin erase, automatic
 * ban wipe) MOVES the Pixel rows into DeletedPixel instead of dropping them.
 * During the appeal window (PIXEL_APPEAL_DAYS, default 90) the rows can be
 * restored — including automatically when a ban is lifted. After the window
 * `purgeExpiredDeletions` removes them permanently; they cannot be recovered.
 *
 * Restores use INSERT IGNORE: a coordinate that has been painted over since
 * the deletion keeps the NEWER pixel (the archived row is then dropped and
 * counted as skipped).
 *
 * Counters (audit B-6): each chunk of a wipe or a restore books its own
 * counter change in the transaction that moves its rows. A wipe debits the
 * rows it moved into the bin; a restore credits only the rows it really put
 * back (a skipped, painted-over pixel is not credited). The DeletionBatch
 * summary row is written before the first chunk and grows with each chunk.
 * All wipes and restores of one painter run one after the other (per-user
 * lock, one backend process).
 *
 * Tile PNGs are re-rendered from the Pixel table after each operation.
 * User-scale operations can touch hundreds of tiles, so redraws run in the
 * background; the affected tiles refresh for players within the normal ~15 s
 * tile polling cycle.
 */

// Minimum 1: "0" keeps meaning the default (audit R-54).
export const PIXEL_APPEAL_DAYS = envNumber("PIXEL_APPEAL_DAYS", 90, 1);

const WORLD_PIXELS = TILE_COUNT * TILE_SIZE;
/** TILE_SIZE as SQL text: the batch box query keeps its literal form. */
const TILE_SIZE_SQL = Prisma.raw(String(TILE_SIZE));
/** Area clears are bounded — 1M pixels covers a full tile with room to spare. */
export const MAX_CLEAR_AREA = 1_000_000;
/**
 * Area tools also bound the tile span (audit P-40, owner decision Q8t): the
 * area cap alone let a 1 × 1,000,000 strip cross about 1,000 tiles, with one
 * query, one transaction and one redraw per tile inside one request.
 */
export const MAX_CLEAR_TILE_SPAN = 4;

export type DeletionCause = "user-wipe" | "area-wipe" | "ban" | "erase" | "template-restore";

export interface TileRef {
	season: number;
	tileX: number;
	tileY: number;
}

export interface WipeResult {
	deleted: number;
	batchId: string;
	tiles: number;
	/** Pixels of `excludeUserIds` left in the area (area wipes with that option only). */
	kept?: number;
}

export interface RestoreResult {
	restored: number;
	skipped: number;
	tiles: number;
}

function appealExpiry(now = new Date()): Date {
	return new Date(now.getTime() + PIXEL_APPEAL_DAYS * 24 * 60 * 60 * 1000);
}

function sleep(ms: number): Promise<void> {
	return new Promise(resolve => setTimeout(resolve, ms));
}

/* ------------------------------------------------------------------ */
/* Operation progress (polled by the frontend's progress toasts)      */
/* ------------------------------------------------------------------ */

/** Rows moved per transaction — one step of the reported progress. */
const OP_CHUNK = 50_000;
const OP_TTL_MS = 5 * 60 * 1000;

export interface OpProgress {
	done: number;
	total: number;
	finished: boolean;
}

const opProgress = new Map<string, OpProgress & { at: number }>();

function setOpProgress(opId: string | undefined, done: number, total: number, finished = false): void {
	if (!opId) return;
	const now = Date.now();
	opProgress.set(opId, { done, total, finished, at: now });
	// Opportunistic sweep — the map only ever holds a handful of entries.
	for (const [key, value] of opProgress) {
		if (now - value.at > OP_TTL_MS) opProgress.delete(key);
	}
}

export function readOpProgress(opId: string): OpProgress {
	const entry = opProgress.get(opId);
	return entry ? { done: entry.done, total: entry.total, finished: entry.finished } : { done: 0, total: 0, finished: false };
}

// Tile redraws reuse ONE lazily-created PixelService. The import is dynamic
// because pixel.ts (via user.ts) statically imports this module — a static
// import back would create a cycle.
let pixelServicePromise: Promise<{ updatePixelTile(tileX: number, tileY: number, season?: number): Promise<unknown> }> | null = null;
function getPixelService(_prisma: PrismaClient) {
	pixelServicePromise ??= import("./pixel.js").then(m => m.pixelService);
	return pixelServicePromise;
}

/* ------------------------------------------------------------------ */
/* Per-painter serialization (audit B-6)                              */
/* ------------------------------------------------------------------ */

const userLocks = new Map<number, Promise<void>>();

/** Waits for the previous holder of `userId`'s lock; resolves with the release function. */
async function acquireUserLock(userId: number): Promise<() => void> {
	const previous = userLocks.get(userId) ?? Promise.resolve();
	let release!: () => void;
	const held = new Promise<void>(resolve => {
		release = resolve;
	});
	const tail = previous.then(() => held);
	userLocks.set(userId, tail);
	await previous;
	return () => {
		release();
		if (userLocks.get(userId) === tail) userLocks.delete(userId);
	};
}

/**
 * Runs `body` while it holds the locks of all `userIds`. Wipes and restores
 * of one painter never overlap: an unban restore, a staff "restore all" and
 * a double click used to credit the same rows twice (audit B-6). Locks are
 * taken in ascending id order, so two multi-painter operations cannot wait
 * for each other. In-process only: the backend runs as one process.
 */
async function withUserLocks<T>(userIds: number[], body: () => Promise<T>): Promise<T> {
	const ids = [...new Set(userIds)].sort((a, b) => a - b);
	const releases: (() => void)[] = [];
	try {
		for (const id of ids) releases.push(await acquireUserLock(id));
		return await body();
	} finally {
		for (const release of releases) release();
	}
}

/* ------------------------------------------------------------------ */
/* Move transactions                                                  */
/* ------------------------------------------------------------------ */

/**
 * A MariaDB deadlock (1213) or lock-wait timeout (1205), as Prisma reports
 * them: P2034 for model queries, P2010 with the server code for raw ones.
 */
export function isLockConflict(error: unknown): boolean {
	const e = error as { code?: unknown; message?: unknown; meta?: { code?: unknown } } | null;
	if (e?.code === "P2034") return true;
	const serverCode = String(e?.meta?.code ?? "");
	if (serverCode === "1213" || serverCode === "1205") return true;
	const message = typeof e?.message === "string" ? e.message : "";
	return /deadlock found|lock wait timeout exceeded/i.test(message);
}

/** A copy and a delete of one chunk touched different row counts; the chunk is rolled back. */
class ChunkMismatchError extends Error {}

/**
 * One chunk moves up to 50,000 rows and books their counters. REPEATABLE
 * READ: the locking read that opens each chunk also locks the gaps of the
 * scanned range, so no matching row appears between the copy and the delete.
 */
const MOVE_TX_OPTIONS = {
	maxWait: 10_000,
	timeout: 300_000,
	isolationLevel: "RepeatableRead"
} as const;

const MOVE_ATTEMPTS = 3;

/**
 * Committed wipe and restore chunks and counter repairs of this process. The
 * leaderboard rebuild reads it (audit P-14): these writes can change stats
 * rows of any day, which its database fingerprint does not cover.
 */
let statsVersion = 0;

/** Grows after every committed change of the leaderboard counters made here. */
export function moderationStatsVersion(): number {
	return statsVersion;
}

/** Runs one chunk in its own transaction; a lost deadlock or a mismatch runs it again. */
export async function moveChunk<T>(prisma: PrismaClient, label: string, body: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
	for (let attempt = 1; ; attempt++) {
		try {
			const result = await prisma.$transaction(body, MOVE_TX_OPTIONS);
			statsVersion++;
			return result;
		} catch (error) {
			const retryable = error instanceof ChunkMismatchError || isLockConflict(error);
			if (!retryable || attempt >= MOVE_ATTEMPTS) throw error;
			console.warn(`[PixelModeration] ${label}: chunk attempt ${attempt}/${MOVE_ATTEMPTS} failed, retrying:`, (error as Error).message);
			await sleep(200 * attempt);
		}
	}
}

/**
 * The order in which the chunks of one selection take their rows (audit
 * P-5): the columns of an index that the selection ranges over, then id
 * (unless those columns are unique already). A chunk then reads its
 * OP_CHUNK rows in index order and stops. With
 * `ORDER BY id` alone, every chunk read and sorted all remaining rows of a
 * painter (O(N²) work, and in REPEATABLE READ a lock on every scanned row).
 * Column names and hints are constants of this file, never input.
 */
interface ChunkOrder {
	columns: readonly string[];
	/** An index hint for the locking read only. */
	hint?: string;
}

/** User wipes: index (paintedBy, paintedAt). */
const ORDER_PAINTED: ChunkOrder = { columns: ["paintedAt", "id"] };
/**
 * Area wipes: the unique index (season, tileX, tileY, x, y). The selection
 * fixes season and tile, so (x, y) is unique and needs no id (with id, the
 * database sorts: 323 ms against 74 ms for a busy tile).
 */
const ORDER_COORDINATES: ChunkOrder = { columns: ["x", "y"] };
/**
 * Restores of one batch: index (batchId), whose entries are in id order. The
 * optimizer otherwise walks the whole bin in primary-key order to find the
 * batch's first 50,000 rows (measured: 200,000 rows read for a batch of
 * 20,000); the hint only keeps the primary key out of the ORDER BY choice.
 */
const ORDER_ID: ChunkOrder = { columns: ["id"], hint: "IGNORE INDEX FOR ORDER BY (PRIMARY)" };
/** Restores of one painter: index (paintedBy, deletedAt). */
const ORDER_DELETED: ChunkOrder = { columns: ["deletedAt", "id"] };

/** The locked chunk: the order keys of its first and last row, and its row count. */
interface LockedRange {
	first: unknown[];
	last: unknown[];
	count: number;
}

/** `columns >= values` (or `<=`) in lexicographic order, as plain comparisons the range optimizer can use. */
function lexicographic(columns: readonly string[], values: unknown[], op: ">" | "<"): Prisma.Sql {
	const [column, ...rest] = columns;
	const name = Prisma.raw(column!);
	if (rest.length === 0) {
		return Prisma.sql`${name} ${Prisma.raw(`${op}=`)} ${values[0]}`;
	}
	return Prisma.sql`(${name} ${Prisma.raw(op)} ${values[0]} OR (${name} = ${values[0]} AND ${lexicographic(rest, values.slice(1), op)}))`;
}

/** The rows of `where` from the first to the last locked row: exactly the locked rows. */
function lockedRows(where: Prisma.Sql, order: ChunkOrder, range: LockedRange): Prisma.Sql {
	return Prisma.sql`${where} AND ${lexicographic(order.columns, range.first, ">")} AND ${lexicographic(order.columns, range.last, "<")}`;
}

/**
 * Locks the first OP_CHUNK rows of `table` that match `where`, in `order`.
 * Every later statement of the chunk filters on `where` AND the key range
 * from the first to the last locked row (lockedRows), which then matches
 * exactly the locked rows: the locking read also locks the gaps of the range
 * it scanned, so no matching row can appear inside it.
 */
async function lockChunk(tx: Prisma.TransactionClient, table: "Pixel" | "DeletedPixel", where: Prisma.Sql, order: ChunkOrder): Promise<LockedRange | null> {
	const columns = Prisma.raw(order.columns.join(", "));
	const hint = Prisma.raw(order.hint ?? "");
	const rows = await tx.$queryRaw<Record<string, unknown>[]>(Prisma.sql`
		SELECT ${columns}, rn, n FROM (
			SELECT ${columns}, ROW_NUMBER() OVER (ORDER BY ${columns}) AS rn, COUNT(*) OVER () AS n
			FROM (SELECT ${columns} FROM ${Prisma.raw(table)} ${hint} WHERE ${where} ORDER BY ${columns} LIMIT ${OP_CHUNK} FOR UPDATE) locked
		) ranked
		WHERE rn = 1 OR rn = n
		ORDER BY rn
	`);
	const count = Number(rows[0]?.["n"] ?? 0);
	if (count === 0) return null;
	const keys = (row: Record<string, unknown>) => order.columns.map(column => row[column]);
	return { first: keys(rows[0]!), last: keys(rows.at(-1)!), count };
}

/* ------------------------------------------------------------------ */
/* Counter bookkeeping                                                */
/* ------------------------------------------------------------------ */

/** Bin rows of one painter, region and paint day, and how many they are. */
interface CounterGroup {
	userId: number;
	regionCityId: number | null;
	regionCountryId: number | null;
	day: Date;
	n: bigint | number;
}

/**
 * DATE(paintedAt) is the UTC day: Prisma stores DATETIME values in UTC, so
 * it is the same bucket as dayBucket() in the paint path (audit R-64: one
 * day rule, utils/day-bucket.ts).
 */
async function binGroups(db: Prisma.TransactionClient, where: Prisma.Sql): Promise<CounterGroup[]> {
	return await db.$queryRaw<CounterGroup[]>(Prisma.sql`
		SELECT paintedBy AS userId, regionCityId, regionCountryId, DATE(paintedAt) AS day, COUNT(*) AS n
		FROM DeletedPixel WHERE ${where}
		GROUP BY paintedBy, regionCityId, regionCountryId, DATE(paintedAt)
	`);
}

/**
 * Keep leaderboards honest: wiped pixels leave the boards, restored ones
 * return. Moves the lifetime counter (User.pixelsPainted — global player
 * board + levels), the painter's current alliance and the day-bucketed
 * region stats (region/alliance boards) by `sign`, with GREATEST(0, …)
 * floors. A credit also raises the stored level to the level of the new
 * count, without level rewards: the next paint then pays nothing for levels
 * the player had before the wipe (audit B-15). Returns the number of users.
 * Errors propagate, so a failure rolls the caller's move back with it.
 */
async function applyCounterDelta(tx: Prisma.TransactionClient, groups: CounterGroup[], sign: 1 | -1): Promise<number> {
	const totals = new Map<number, number>();
	for (const g of groups) totals.set(g.userId, (totals.get(g.userId) ?? 0) + Number(g.n));
	// Ascending ids: concurrent operations lock the User rows in one order.
	const users = [...totals.entries()].sort((a, b) => a[0] - b[0]);
	for (const [userId, n] of users) {
		// A credit assigns the level first, from the old count plus n, so the
		// result does not depend on MariaDB's assignment order. Same formula
		// as calculateLevel in pixel.ts; * 1e0 keeps it in DOUBLE.
		const counter = sign > 0
			? Prisma.sql`
				UPDATE User SET
					level = GREATEST(level, POW(GREATEST(pixelsPainted + ${n}, 0) * 1e0 / ${LEVEL_BASE_PIXEL}, ${LEVEL_EXPONENT}) + 1),
					pixelsPainted = pixelsPainted + ${n}
				WHERE id = ${userId}
			`
			: Prisma.sql`UPDATE User SET pixelsPainted = GREATEST(0, pixelsPainted - ${n}) WHERE id = ${userId}`;
		await tx.$executeRaw(counter);
		// The paint path credits the painter's alliance at paint time; a
		// wipe or restore moves the same amount on the current alliance
		// (audit D30/B5-13).
		await tx.$executeRaw`
			UPDATE Alliance a JOIN User u ON u.allianceId = a.id
			SET a.pixelsPainted = GREATEST(0, a.pixelsPainted + ${sign * n})
			WHERE u.id = ${userId}
		`;
	}

	// Stats rows are day-bucketed with sentinel 0 for "no region" (audit
	// D14); each group moves only its largest matching row, so multi-alliance
	// splits never over-subtract. The daily rollup table is frozen (D15).
	// A NULL and a 0 region are two groups but one stats key; such groups go
	// in separate rounds, in their order, so each one sees the change of the
	// one before (as the one-UPDATE-per-group code did).
	const rounds: CounterGroup[][] = [];
	const seen = new Map<string, number>();
	for (const g of groups) {
		const key = statsKey(g.userId, g.regionCityId ?? 0, g.regionCountryId ?? 0, g.day);
		const round = seen.get(key) ?? 0;
		seen.set(key, round + 1);
		(rounds[round] ??= []).push(g);
	}
	for (const round of rounds) {
		for (let start = 0; start < round.length; start += STATS_GROUPS_PER_STATEMENT) {
			await applyStatsDelta(tx, round.slice(start, start + STATS_GROUPS_PER_STATEMENT), sign);
		}
	}
	return users.length;
}

function statsKey(userId: unknown, city: unknown, country: unknown, day: Date): string {
	return `${Number(userId)}:${Number(city)}:${Number(country)}:${day.getTime()}`;
}

/** Counter groups per locking read and per UPDATE (audit P-39). */
const STATS_GROUPS_PER_STATEMENT = 500;

/**
 * Moves the stats rows of `groups` by `sign` × n in two statements (audit
 * P-39; it was one UPDATE … ORDER BY pixelsPainted DESC LIMIT 1 per group).
 * The locking read covers the same (user, city, country) index ranges as
 * those UPDATEs and reads the latest committed values. The target of a group
 * is the same row as before: the largest pixelsPainted, and on a tie the
 * lowest id (what MariaDB's filesort picks for that UPDATE; the tests check
 * both forms against each other).
 */
async function applyStatsDelta(tx: Prisma.TransactionClient, groups: CounterGroup[], sign: 1 | -1): Promise<void> {
	if (groups.length === 0) return;
	const userIds = [...new Set(groups.map(g => g.userId))];
	const conditions = groups.map(g => Prisma.sql`(userId = ${g.userId} AND regionCityId = ${g.regionCityId ?? 0} AND regionCountryId = ${g.regionCountryId ?? 0} AND timePeriod = ${g.day})`);
	const rows = await tx.$queryRaw<{ id: number; userId: number; regionCityId: number; regionCountryId: number; timePeriod: Date; pixelsPainted: number }[]>(Prisma.sql`
		SELECT id, userId, regionCityId, regionCountryId, timePeriod, pixelsPainted FROM UserRegionStats
		WHERE userId IN (${Prisma.join(userIds)}) AND (${Prisma.join(conditions, " OR ")})
		FOR UPDATE
	`);
	const targets = new Map<string, { id: number; pixelsPainted: number }>();
	for (const row of rows) {
		const key = statsKey(row.userId, row.regionCityId, row.regionCountryId, row.timePeriod);
		const best = targets.get(key);
		const id = Number(row.id);
		const painted = Number(row.pixelsPainted);
		if (!best || painted > best.pixelsPainted || (painted === best.pixelsPainted && id < best.id)) {
			targets.set(key, { id, pixelsPainted: painted });
		}
	}
	const deltas: { id: number; delta: number }[] = [];
	for (const g of groups) {
		const target = targets.get(statsKey(g.userId, g.regionCityId ?? 0, g.regionCountryId ?? 0, g.day));
		if (target) deltas.push({ id: target.id, delta: sign * Number(g.n) });
	}
	if (deltas.length === 0) return;
	await tx.$executeRaw`
		UPDATE UserRegionStats
		SET pixelsPainted = GREATEST(0, pixelsPainted + CASE id ${Prisma.join(deltas.map(d => Prisma.sql`WHEN ${d.id} THEN ${d.delta}`), " ")} END)
		WHERE id IN (${Prisma.join(deltas.map(d => d.id))})
	`;
}

/**
 * Counter change for any bin selection, in a transaction of its own. Wipes
 * and restores do not use it any more: they book their counters per chunk
 * inside the move (audit B-6). Kept for manual repairs and the tests. A
 * debit that hit a floor is not remembered: a later credit of the same
 * rows adds their full count. Errors are logged, not thrown.
 */
export async function adjustLeaderboardStats(
	prisma: PrismaClient,
	where: Prisma.Sql,
	sign: 1 | -1,
	label: string
): Promise<void> {
	try {
		const groups = await binGroups(prisma, where);
		if (groups.length === 0) return;
		const users = await prisma.$transaction(async tx => await applyCounterDelta(tx, groups, sign), MOVE_TX_OPTIONS);
		statsVersion++;
		console.log(`[PixelModeration] ${label}: leaderboard stats adjusted for ${users} user(s) (sign ${sign})`);
	} catch (error) {
		console.error(`[PixelModeration] ${label}: leaderboard stat adjustment failed:`, error);
	}
}

/* ------------------------------------------------------------------ */
/* Batch summary rows (audit D11, B-6)                                */
/* ------------------------------------------------------------------ */

export interface DeletionBatchInput {
	batchId: string;
	cause: DeletionCause;
	deletedBy: number;
	/** The operation's cutoff; every bin row of the batch carries it as deletedAt. */
	deletedAt: Date;
	expiresAt: Date;
}

/**
 * Writes the summary row of a new batch with count 0, BEFORE the first row
 * moves: a crash half-way leaves a listed, restorable batch instead of bin
 * rows that no listing shows (audit B-6).
 */
export async function openDeletionBatch(db: Prisma.TransactionClient, batch: DeletionBatchInput): Promise<void> {
	await db.$executeRaw`
		INSERT INTO DeletionBatch (id, cause, deletedBy, deletedAt, expiresAt, count)
		VALUES (${batch.batchId}, ${batch.cause}, ${batch.deletedBy}, ${batch.deletedAt}, ${batch.expiresAt}, 0)
	`;
}

/**
 * Books the bin rows that a wipe chunk just moved (rows of the batch with an
 * id above `afterId`): debits the painters' counters and grows the batch
 * summary (count and bounding box). Runs inside the move transaction.
 */
export async function settleWipeChunk(tx: Prisma.TransactionClient, batchId: string, afterId: number): Promise<{ moved: number; lastId: number }> {
	const chunk = Prisma.sql`batchId = ${batchId} AND id > ${afterId}`;
	const [summary] = await tx.$queryRaw<{ n: unknown; lastId: unknown; minX: unknown; minY: unknown; maxX: unknown; maxY: unknown }[]>(Prisma.sql`
		SELECT COUNT(*) AS n, MAX(id) AS lastId,
			MIN(tileX * ${TILE_SIZE_SQL} + x) AS minX, MIN(tileY * ${TILE_SIZE_SQL} + y) AS minY, MAX(tileX * ${TILE_SIZE_SQL} + x) AS maxX, MAX(tileY * ${TILE_SIZE_SQL} + y) AS maxY
		FROM DeletedPixel WHERE ${chunk}
	`);
	const moved = Number(summary?.n ?? 0);
	if (moved === 0) return { moved: 0, lastId: afterId };
	await applyCounterDelta(tx, await binGroups(tx, chunk), -1);
	const [minX, minY, maxX, maxY] = [summary!.minX, summary!.minY, summary!.maxX, summary!.maxY].map(Number);
	await tx.$executeRaw`
		UPDATE DeletionBatch SET
			count = count + ${moved},
			minX = LEAST(COALESCE(minX, ${minX}), ${minX}),
			minY = LEAST(COALESCE(minY, ${minY}), ${minY}),
			maxX = GREATEST(COALESCE(maxX, ${maxX}), ${maxX}),
			maxY = GREATEST(COALESCE(maxY, ${maxY}), ${maxY})
		WHERE id = ${batchId}
	`;
	return { moved, lastId: Number(summary!.lastId) };
}

/** A batch that moved nothing keeps no summary row (as before B-6). */
export async function closeDeletionBatch(db: Prisma.TransactionClient, batchId: string): Promise<void> {
	await db.$executeRaw`DELETE FROM DeletionBatch WHERE id = ${batchId} AND count = 0`;
}

interface BinBatch {
	batchId: string;
	cause: DeletionCause;
	deletedBy: number;
	cutoff: Date;
	expiresAt: Date;
}

/**
 * Moves one chunk of live pixels that match `selection` into the bin and
 * books it. The rows are locked first, so the copy and the delete cover
 * exactly the same rows even while players paint.
 */
async function moveChunkToBin(tx: Prisma.TransactionClient, selection: Prisma.Sql, order: ChunkOrder, batch: BinBatch, afterId: number): Promise<{ moved: number; lastId: number }> {
	const range = await lockChunk(tx, "Pixel", selection, order);
	if (!range) return { moved: 0, lastId: afterId };
	const rows = lockedRows(selection, order, range);
	const copied = Number(await tx.$executeRaw`
		INSERT INTO DeletedPixel (batchId, season, tileX, tileY, x, y, colorId, paintedBy, paintedAt, regionCityId, regionCountryId, deletedBy, cause, deletedAt, expiresAt)
		SELECT ${batch.batchId}, season, tileX, tileY, x, y, colorId, paintedBy, paintedAt, regionCityId, regionCountryId, ${batch.deletedBy}, ${batch.cause}, ${batch.cutoff}, ${batch.expiresAt}
		FROM Pixel WHERE ${rows}
	`);
	const removed = Number(await tx.$executeRaw`DELETE FROM Pixel WHERE ${rows}`);
	if (copied !== range.count || removed !== range.count) {
		throw new ChunkMismatchError(`locked ${range.count}, copied ${copied}, deleted ${removed}`);
	}
	const settled = await settleWipeChunk(tx, batch.batchId, afterId);
	return { moved: removed, lastId: settled.lastId };
}

/* ------------------------------------------------------------------ */
/* Wipes                                                              */
/* ------------------------------------------------------------------ */

/** Re-render tile PNGs from the Pixel table. Sequential; errors are logged, not thrown. */
export async function redrawTiles(prisma: PrismaClient, tiles: TileRef[], label: string): Promise<void> {
	if (tiles.length === 0) return;
	try {
		const service = await getPixelService(prisma);
		for (const tile of tiles) {
			try {
				await service.updatePixelTile(tile.tileX, tile.tileY, tile.season);
			} catch (error) {
				console.error(`[PixelModeration] ${label}: failed to redraw tile (${tile.tileX}, ${tile.tileY}):`, error);
			}
		}
		console.log(`[PixelModeration] ${label}: redrew ${tiles.length} tile(s)`);
	} catch (error) {
		console.error(`[PixelModeration] ${label}: tile redraw failed:`, error);
	}
}

/**
 * Move ALL of a user's pixels into the recycle bin. Row moves are awaited
 * (fast, set-based SQL); tile redraws run in the background.
 */
export async function wipeUserPixels(
	prisma: PrismaClient,
	input: { userId: number; deletedBy: number; cause: DeletionCause; opId?: string }
): Promise<WipeResult> {
	return await withUserLocks([input.userId], async () => await wipeUserPixelsLocked(prisma, input));
}

async function wipeUserPixelsLocked(
	prisma: PrismaClient,
	input: { userId: number; deletedBy: number; cause: DeletionCause; opId?: string }
): Promise<WipeResult> {
	const { userId, deletedBy, cause, opId } = input;
	const batchId = randomUUID();
	// Deterministic cutoff so every chunk covers the same selection even if
	// the user is painted "for" concurrently.
	const cutoff = new Date();
	const expiresAt = appealExpiry(cutoff);

	// An index-only count (paintedBy, paintedAt). The tile list comes from the
	// moved bin rows below (audit P-41): a groupBy over the painter's live
	// rows read every one of them from the table.
	const total = await prisma.pixel.count({ where: { paintedBy: userId, paintedAt: { lte: cutoff } } });
	if (total === 0) {
		setOpProgress(opId, 0, 0, true);
		return { deleted: 0, batchId, tiles: 0 };
	}
	setOpProgress(opId, 0, total);

	// Chunked so large wipes report progress; each chunk moves its rows and
	// debits them in one transaction.
	const batch: BinBatch = { batchId, cause, deletedBy, cutoff, expiresAt };
	const selection = Prisma.sql`paintedBy = ${userId} AND paintedAt <= ${cutoff}`;
	await openDeletionBatch(prisma, { batchId, cause, deletedBy, deletedAt: cutoff, expiresAt });
	let deleted = 0;
	try {
		let lastBinId = 0;
		for (;;) {
			const chunk = await moveChunk(prisma, `wipe-user ${userId}`, async tx => await moveChunkToBin(tx, selection, ORDER_PAINTED, batch, lastBinId));
			deleted += chunk.moved;
			lastBinId = chunk.lastId;
			setOpProgress(opId, deleted, Math.max(total, deleted));
			if (chunk.moved < OP_CHUNK) break;
		}
	} finally {
		await closeDeletionBatch(prisma, batchId);
	}
	setOpProgress(opId, deleted, Math.max(total, deleted), true);
	const tiles = deleted > 0 ? await distinctTilesFromBinWhere(prisma, Prisma.sql`batchId = ${batchId}`) : [];

	console.log(`[PixelModeration] ${cause}: moved ${deleted} pixel(s) of user ${userId} to the recycle bin (batch ${batchId}, expires ${expiresAt.toISOString()})`);
	void redrawTiles(prisma, tiles.map(t => ({ season: t.season, tileX: t.tileX, tileY: t.tileY })), `wipe-user ${userId}`);
	void (async () => {
		const image = await renderBinPreview(prisma, Prisma.sql`batchId = ${batchId}`, await batchPreviewBounds(prisma, batchId, true));
		await logModAction(prisma, {
			actorId: deletedBy,
			action: "wipe-user",
			targetUserId: userId,
			details: { cause, batchId, deleted: Number(deleted), tiles: tiles.length, expiresAt },
			image
		});
	})()
		.catch(error => console.error(`[PixelModeration] wipe-user ${userId}: audit entry failed:`, error));
	return { deleted: Number(deleted), batchId, tiles: tiles.length };
}

/** Painters inside a global-coordinate rectangle, with live pixel counts. */
export async function listAreaPainters(
	prisma: PrismaClient,
	input: { season: number; x0: number; y0: number; x1: number; y1: number }
): Promise<{ userId: number; name: string; banned: boolean; count: number }[]> {
	const { season, x0, y0, x1, y1 } = input;
	const counts = new Map<number, number>();
	const tX0 = Math.floor(x0 / TILE_SIZE);
	const tX1 = Math.floor(x1 / TILE_SIZE);
	const tY0 = Math.floor(y0 / TILE_SIZE);
	const tY1 = Math.floor(y1 / TILE_SIZE);
	for (let tileY = tY0; tileY <= tY1; tileY++) {
		for (let tileX = tX0; tileX <= tX1; tileX++) {
			const groups = await prisma.pixel.groupBy({
				by: ["paintedBy"],
				where: {
					season,
					tileX,
					tileY,
					x: { gte: Math.max(0, x0 - tileX * TILE_SIZE), lte: Math.min(TILE_SIZE - 1, x1 - tileX * TILE_SIZE) },
					y: { gte: Math.max(0, y0 - tileY * TILE_SIZE), lte: Math.min(TILE_SIZE - 1, y1 - tileY * TILE_SIZE) }
				},
				_count: { id: true }
			});
			for (const g of groups) {
				counts.set(g.paintedBy, (counts.get(g.paintedBy) ?? 0) + (g._count as { id: number }).id);
			}
		}
	}
	if (counts.size === 0) return [];
	const users = await prisma.user.findMany({
		where: { id: { in: [...counts.keys()] } },
		select: { id: true, name: true, nickname: true, banned: true }
	});
	const names = new Map(users.map(u => [u.id, { name: u.nickname || u.name, banned: u.banned }]));
	return [...counts.entries()]
		.map(([userId, count]) => ({
			userId,
			name: names.get(userId)?.name ?? `#${userId}`,
			banned: names.get(userId)?.banned ?? false,
			count
		}))
		.sort((a, b) => b.count - a.count);
}

/**
 * Most pixel positions one listAreaPixels call returns. A full rectangle
 * (MAX_CLEAR_AREA) can hold four times this; the cap keeps the answer near
 * 2 MB of JSON and the read well under a second.
 */
export const MAX_AREA_PIXELS = 250_000;
/** Most painter ids one listAreaPixels call takes. */
export const MAX_AREA_PIXEL_USERS = 1000;

/**
 * Where `userIds` have live pixels inside a global-coordinate rectangle: per
 * painter a flat [dx, dy, dx, dy, …] list of offsets from (x0, y0). At most
 * `limit` pixels in all, read tile by tile in index order (x, then y); `truncated` says
 * the rectangle holds more.
 */
export async function listAreaPixels(
	prisma: PrismaClient,
	input: { season: number; x0: number; y0: number; x1: number; y1: number; userIds: number[]; limit?: number }
): Promise<{ painters: { userId: number; xy: number[] }[]; count: number; truncated: boolean }> {
	const { season, x0, y0, x1, y1, userIds } = input;
	const limit = input.limit ?? MAX_AREA_PIXELS;
	const byUser = new Map<number, number[]>();
	let count = 0;
	let truncated = false;
	const tX0 = Math.floor(x0 / TILE_SIZE);
	const tX1 = Math.floor(x1 / TILE_SIZE);
	const tY0 = Math.floor(y0 / TILE_SIZE);
	const tY1 = Math.floor(y1 / TILE_SIZE);
	scan: for (let tileY = tY0; tileY <= tY1; tileY++) {
		for (let tileX = tX0; tileX <= tX1; tileX++) {
			// The (season, tileX, tileY, x, y) index gives the rectangle's rows in
			// order; one row past the cap tells whether the cap cut anything.
			const rows = await prisma.pixel.findMany({
				where: {
					season,
					tileX,
					tileY,
					x: { gte: Math.max(0, x0 - tileX * TILE_SIZE), lte: Math.min(TILE_SIZE - 1, x1 - tileX * TILE_SIZE) },
					y: { gte: Math.max(0, y0 - tileY * TILE_SIZE), lte: Math.min(TILE_SIZE - 1, y1 - tileY * TILE_SIZE) },
					paintedBy: { in: userIds }
				},
				select: { x: true, y: true, paintedBy: true },
				orderBy: [{ x: "asc" }, { y: "asc" }],
				take: limit - count + 1
			});
			for (const row of rows) {
				if (count === limit) {
					truncated = true;
					break scan;
				}
				let xy = byUser.get(row.paintedBy);
				if (!xy) byUser.set(row.paintedBy, xy = []);
				xy.push(tileX * TILE_SIZE + row.x - x0, tileY * TILE_SIZE + row.y - y0);
				count++;
			}
		}
	}
	return { painters: [...byUser.entries()].map(([userId, xy]) => ({ userId, xy })), count, truncated };
}

/**
 * Move every pixel inside a global-coordinate rectangle (inclusive) into the
 * recycle bin — optionally only pixels painted by `userIds`, and never the
 * pixels of `excludeUserIds` (a moderator's wipe keeps staff pixels; the
 * filter is part of the move itself, so a pixel painted meanwhile cannot slip
 * through). Tile redraws are awaited — the area is bounded, so at most a
 * handful of tiles are touched.
 */
export async function wipeAreaPixels(
	prisma: PrismaClient,
	input: {
		season: number; x0: number; y0: number; x1: number; y1: number; deletedBy: number; userIds?: number[]; excludeUserIds?: number[];
		/** Only pixels painted in this time window (the area rollback). */
		painted?: { from: Date; to: Date };
		/** False: the caller writes its own audit entry. */
		audit?: boolean;
	}
): Promise<WipeResult> {
	const { season, x0, y0, x1, y1, deletedBy, userIds, excludeUserIds, painted, audit } = input;
	const batchId = randomUUID();
	const cutoff = new Date();
	const expiresAt = appealExpiry(cutoff);
	const batch: BinBatch = { batchId, cause: "area-wipe", deletedBy, cutoff, expiresAt };
	const excluding = excludeUserIds && excludeUserIds.length > 0 ? excludeUserIds : null;

	let deleted = 0;
	let kept = 0;
	const touched: TileRef[] = [];
	const tX0 = Math.floor(x0 / TILE_SIZE);
	const tX1 = Math.floor(x1 / TILE_SIZE);
	const tY0 = Math.floor(y0 / TILE_SIZE);
	const tY1 = Math.floor(y1 / TILE_SIZE);

	await openDeletionBatch(prisma, { batchId, cause: "area-wipe", deletedBy, deletedAt: cutoff, expiresAt });
	try {
		let lastBinId = 0;
		for (let tileY = tY0; tileY <= tY1; tileY++) {
			for (let tileX = tX0; tileX <= tX1; tileX++) {
				const lx0 = Math.max(0, x0 - tileX * TILE_SIZE);
				const lx1 = Math.min(TILE_SIZE - 1, x1 - tileX * TILE_SIZE);
				const ly0 = Math.max(0, y0 - tileY * TILE_SIZE);
				const ly1 = Math.min(TILE_SIZE - 1, y1 - tileY * TILE_SIZE);

				const area = Prisma.sql`
					season = ${season} AND tileX = ${tileX} AND tileY = ${tileY}
					AND x BETWEEN ${lx0} AND ${lx1} AND y BETWEEN ${ly0} AND ${ly1}
				`;
				const painterFilter = userIds && userIds.length > 0
					? Prisma.sql`AND paintedBy IN (${Prisma.join(userIds)})`
					: Prisma.empty;
				const excludeFilter = excluding
					? Prisma.sql`AND paintedBy NOT IN (${Prisma.join(excluding)})`
					: Prisma.empty;
				const windowFilter = painted
					? Prisma.sql`AND paintedAt >= ${painted.from} AND paintedAt <= ${painted.to}`
					: Prisma.empty;
				const selection = Prisma.sql`${area} AND paintedAt <= ${cutoff} ${windowFilter} ${painterFilter} ${excludeFilter}`;
				let movedHere = 0;
				for (;;) {
					const chunk = await moveChunk(prisma, `area-wipe ${batchId}`, async tx => await moveChunkToBin(tx, selection, ORDER_COORDINATES, batch, lastBinId));
					movedHere += chunk.moved;
					lastBinId = chunk.lastId;
					if (chunk.moved < OP_CHUNK) break;
				}
				if (movedHere > 0) {
					deleted += movedHere;
					touched.push({ season, tileX, tileY });
				}
				if (excluding) {
					const [left] = await prisma.$queryRaw<{ n: unknown }[]>(Prisma.sql`
						SELECT COUNT(*) AS n FROM Pixel WHERE ${area} ${windowFilter} ${painterFilter} AND paintedBy IN (${Prisma.join(excluding)})
					`);
					kept += Number(left?.n ?? 0);
				}
			}
		}
	} finally {
		await closeDeletionBatch(prisma, batchId);
	}

	console.log(`[PixelModeration] area-wipe by ${deletedBy}: (${x0},${y0})–(${x1},${y1}) → ${deleted} pixel(s) to the recycle bin (batch ${batchId})`);
	await redrawTiles(prisma, touched, `area-wipe ${batchId}`);
	if (audit === false) return { deleted, batchId, tiles: touched.length, ...(excluding ? { kept } : {}) };
	void (async () => {
		const image = await renderBinPreview(prisma, Prisma.sql`batchId = ${batchId}`, await batchPreviewBounds(prisma, batchId, true));
		await logModAction(prisma, {
			actorId: deletedBy,
			action: "area-wipe",
			targetUserId: userIds && userIds.length === 1 ? (userIds[0] ?? null) : null,
			details: { x0, y0, x1, y1, ...(userIds ? { userIds } : {}), ...(excluding ? { excludeUserIds: excluding, kept } : {}), deleted, batchId, tiles: touched.length },
			image
		});
	})()
		.catch(error => console.error(`[PixelModeration] area-wipe ${batchId}: audit entry failed:`, error));
	return { deleted, batchId, tiles: touched.length, ...(excluding ? { kept } : {}) };
}

/* ------------------------------------------------------------------ */
/* Restores                                                           */
/* ------------------------------------------------------------------ */

/** Restore one recycle-bin batch (whatever hasn't expired or been painted over). */
export async function restoreBatch(prisma: PrismaClient, batchId: string, actorId = 0, opId?: string): Promise<RestoreResult> {
	// A template restore (services/template-restore.ts) is undone in two
	// steps: the pixels it wrote that still stand go first, then the pixels
	// it replaced come back like those of any batch.
	const written = await removeTemplateRestorePixels(prisma, batchId);
	// Every painter in the batch: their other wipes and restores wait.
	const painters = await prisma.$queryRaw<{ userId: number }[]>(
		Prisma.sql`SELECT DISTINCT paintedBy AS userId FROM DeletedPixel WHERE batchId = ${batchId}`
	);
	const result = await withUserLocks(painters.map(p => Number(p.userId)), async () => await restoreWhere(prisma, Prisma.sql`batchId = ${batchId}`, ORDER_ID, `restore-batch ${batchId}`, {
		actorId,
		action: "restore-batch",
		details: { batchId }
	}, opId, await batchPreviewBounds(prisma, batchId, false)));
	// Tiles that only held written pixels are in no bin row: the restore above does not redraw them.
	if (written.length > 0) void redrawTiles(prisma, written, `restore-batch ${batchId}`);
	return result;
}

/**
 * Deletes the pixels that the template restore of this batch wrote and that
 * nobody painted over since: they carry the staff member as painter and the
 * batch's time as paint time. They were never counted for anyone, so no
 * counter moves. Returns their tiles; nothing for any other batch, or when
 * the batch has expired (its pixels cannot come back then).
 */
async function removeTemplateRestorePixels(prisma: PrismaClient, batchId: string): Promise<TileRef[]> {
	const batch = await prisma.deletionBatch.findUnique({ where: { id: batchId }, select: { cause: true, deletedBy: true, deletedAt: true, expiresAt: true } });
	if (!batch || batch.cause !== "template-restore" || batch.expiresAt <= new Date()) return [];
	const written = Prisma.sql`paintedBy = ${batch.deletedBy} AND paintedAt = ${batch.deletedAt}`;
	const tiles = await prisma.$queryRaw<TileRef[]>(Prisma.sql`SELECT DISTINCT season, tileX, tileY FROM Pixel WHERE ${written}`);
	for (;;) {
		const removed = Number(await prisma.$executeRaw`DELETE FROM Pixel WHERE ${written} LIMIT ${OP_CHUNK}`);
		if (removed < OP_CHUNK) break;
	}
	return tiles.map(tile => ({ season: Number(tile.season), tileX: Number(tile.tileX), tileY: Number(tile.tileY) }));
}

/**
 * Restore a user's binned pixels. Used on unban (causes = ["ban"] so manual
 * wipes stay deleted) and by the staff "restore all" action.
 */
export async function restoreUserPixels(
	prisma: PrismaClient,
	input: { userId: number; causes: DeletionCause[]; actorId?: number; opId?: string }
): Promise<RestoreResult> {
	if (input.causes.length === 0) return { restored: 0, skipped: 0, tiles: 0 };
	const where = Prisma.sql`paintedBy = ${input.userId} AND cause IN (${Prisma.join(input.causes)})`;
	return await withUserLocks([input.userId], async () => await restoreWhere(prisma, where, ORDER_DELETED, `restore-user ${input.userId}`, {
		actorId: input.actorId ?? 0,
		action: "restore-user",
		targetUserId: input.userId,
		details: { causes: input.causes }
	}, input.opId));
}

/**
 * Puts one locked chunk of bin rows back and credits what really went back:
 * the bin rows whose pixel is now live exactly as archived (same painter,
 * paint time and colour). A painted-over coordinate keeps the newer pixel
 * and is not credited.
 */
async function restoreChunk(tx: Prisma.TransactionClient, selection: Prisma.Sql, order: ChunkOrder, label: string): Promise<{ removed: number; restored: number }> {
	const range = await lockChunk(tx, "DeletedPixel", selection, order);
	if (!range) return { removed: 0, restored: 0 };
	const rows = lockedRows(selection, order, range);
	const restored = Number(await tx.$executeRaw`
		INSERT IGNORE INTO Pixel (season, tileX, tileY, x, y, colorId, paintedBy, paintedAt, regionCityId, regionCountryId)
		SELECT season, tileX, tileY, x, y, colorId, paintedBy, paintedAt, regionCityId, regionCountryId
		FROM DeletedPixel WHERE ${rows}
		ORDER BY id
	`);
	if (restored > 0) {
		const groups = await tx.$queryRaw<CounterGroup[]>(Prisma.sql`
			SELECT d.paintedBy AS userId, d.regionCityId, d.regionCountryId, DATE(d.paintedAt) AS day, COUNT(DISTINCT p.id) AS n
			FROM (
				SELECT season, tileX, tileY, x, y, colorId, paintedBy, paintedAt, regionCityId, regionCountryId
				FROM DeletedPixel WHERE ${rows}
			) d
			JOIN Pixel p ON p.season = d.season AND p.tileX = d.tileX AND p.tileY = d.tileY AND p.x = d.x AND p.y = d.y
				AND p.paintedBy = d.paintedBy AND p.paintedAt = d.paintedAt AND p.colorId = d.colorId
			GROUP BY d.paintedBy, d.regionCityId, d.regionCountryId, DATE(d.paintedAt)
		`);
		const credited = groups.reduce((sum, g) => sum + Number(g.n), 0);
		if (credited !== restored) {
			console.warn(`[PixelModeration] ${label}: ${restored} pixel(s) restored, ${credited} credited (a live pixel matched an archived one)`);
		}
		await applyCounterDelta(tx, groups, 1);
	}
	const removed = Number(await tx.$executeRaw`DELETE FROM DeletedPixel WHERE ${rows}`);
	if (removed !== range.count) {
		throw new ChunkMismatchError(`locked ${range.count}, deleted ${removed}`);
	}
	return { removed, restored };
}

async function restoreWhere(
	prisma: PrismaClient,
	where: Prisma.Sql,
	order: ChunkOrder,
	label: string,
	log: { actorId: number; action: "restore-batch" | "restore-user"; targetUserId?: number; details: Record<string, unknown> },
	opId?: string,
	previewBounds?: PreviewBounds | null
): Promise<RestoreResult> {
	// One cutoff for the whole restore (audit B-23): NOW(3) in each statement
	// could shift a chunk when a row expired between two of its statements.
	const cutoff = new Date();
	const fullWhere = Prisma.sql`${where} AND expiresAt > ${cutoff}`;
	const [rows, [{ total }]] = await Promise.all([
		prisma.$queryRaw<{ batchId: string }[]>(
			Prisma.sql`SELECT DISTINCT batchId FROM DeletedPixel WHERE ${fullWhere}`
		),
		prisma.$queryRaw<[{ total: bigint }]>(
			Prisma.sql`SELECT COUNT(*) AS total FROM DeletedPixel WHERE ${fullWhere}`
		)
	]);
	const totalCount = Number(total);
	const tiles = await distinctTilesFromBinWhere(prisma, fullWhere);
	// The preview must render BEFORE the restore empties the bin rows.
	const preview = rows.length > 0 ? await renderBinPreview(prisma, fullWhere, previewBounds) : null;
	setOpProgress(opId, 0, totalCount, totalCount === 0);

	// Restored pixels need their Tile rows to exist for the redraw upsert.
	// updatedAt has no column default, and a zero date is unreadable for
	// Prisma (audit D-12).
	await prisma.$executeRaw`
		INSERT IGNORE INTO Tile (season, x, y, updatedAt)
		SELECT DISTINCT season, tileX, tileY, NOW(3) FROM DeletedPixel WHERE ${fullWhere}
	`;

	// INSERT IGNORE: coordinates repainted since the deletion keep the newer
	// pixel. Restore is one-shot — every matched bin row is dropped after.
	// Chunked so large restores report progress; each chunk moves its rows
	// back and credits them in one transaction.
	let restoredCount = 0;
	let removedCount = 0;
	for (;;) {
		const chunk = await moveChunk(prisma, label, async tx => await restoreChunk(tx, fullWhere, order, label));
		restoredCount += chunk.restored;
		removedCount += chunk.removed;
		setOpProgress(opId, removedCount, Math.max(totalCount, removedCount));
		if (chunk.removed < OP_CHUNK) break;
	}
	setOpProgress(opId, removedCount, Math.max(totalCount, removedCount), true);
	await dropEmptyDeletionBatches(prisma, rows.map(r => r.batchId));

	const result = {
		restored: restoredCount,
		skipped: removedCount - restoredCount,
		tiles: tiles.length
	};
	console.log(`[PixelModeration] ${label}: restored ${result.restored}, skipped ${result.skipped} (painted over), batches ${rows.length}`);
	void redrawTiles(prisma, tiles, label);
	if (result.restored > 0 || result.skipped > 0) {
		void logModAction(prisma, {
			actorId: log.actorId,
			action: log.action,
			targetUserId: log.targetUserId ?? null,
			details: { ...log.details, ...result, batches: rows.length },
			image: preview
		})
			.catch(error => console.error(`[PixelModeration] ${label}: audit entry failed:`, error));
	}
	return result;
}

async function distinctTilesFromBinWhere(prisma: PrismaClient, where: Prisma.Sql): Promise<TileRef[]> {
	return await prisma.$queryRaw<TileRef[]>(
		Prisma.sql`SELECT DISTINCT season, tileX, tileY FROM DeletedPixel WHERE ${where}`
	);
}

export interface DeletionBatchSummary {
	batchId: string;
	cause: string;
	count: number;
	deletedBy: number;
	deletedByName: string | null;
	deletedAt: Date;
	expiresAt: Date;
	/** Painters whose pixels are in the batch (top 3 by count) + total distinct. */
	owners: { id: number; name: string | null; count: number }[];
	ownerCount: number;
	/** Bounding box of the batch in global pixels — the UI links to its centre. */
	bbox: { minX: number; minY: number; maxX: number; maxY: number } | null;
}

interface DeletionBatchRow {
	id: string;
	cause: string;
	deletedBy: number;
	deletedAt: Date;
	expiresAt: Date;
	minX: number | null;
	minY: number | null;
	maxX: number | null;
	maxY: number | null;
}

/** Drop summary rows whose batch has no bin rows left (fully restored). */
async function dropEmptyDeletionBatches(prisma: PrismaClient, batchIds: string[]): Promise<void> {
	if (batchIds.length === 0) return;
	await prisma.$executeRaw`
		DELETE FROM DeletionBatch WHERE id IN (${Prisma.join(batchIds)})
		AND NOT EXISTS (SELECT 1 FROM DeletedPixel d WHERE d.batchId = DeletionBatch.id)
	`;
}

/** Recent recycle-bin batches, optionally only those containing a user's pixels. */
export async function listDeletionBatches(
	prisma: PrismaClient,
	options: { userId?: number; limit?: number } = {}
): Promise<DeletionBatchSummary[]> {
	const limit = Math.min(100, Math.max(1, options.limit ?? 50));
	// The summary table (audit D11) replaces a GROUP BY over the whole bin.
	// Only batches that still hold bin rows are listed (the batchId index
	// answers the EXISTS); a user filter narrows it to that user's rows.
	const painterFilter = options.userId ? Prisma.sql`AND d.paintedBy = ${options.userId}` : Prisma.empty;
	const summaries = await prisma.$queryRaw<DeletionBatchRow[]>(Prisma.sql`
		SELECT b.id, b.cause, b.deletedBy, b.deletedAt, b.expiresAt, b.minX, b.minY, b.maxX, b.maxY
		FROM DeletionBatch b
		WHERE EXISTS (SELECT 1 FROM DeletedPixel d WHERE d.batchId = b.id ${painterFilter})
		ORDER BY b.deletedAt DESC LIMIT ${limit}`);
	const batchIds = summaries.map(s => s.id);
	if (batchIds.length === 0) return [];

	// Whose pixels are in each batch, from the live rows (a partial restore
	// shrinks the count; the bbox stays the one recorded at wipe time).
	const ownerRows = await prisma.$queryRaw<{ batchId: string; paintedBy: number; n: bigint }[]>(
		Prisma.sql`SELECT batchId, paintedBy, COUNT(*) AS n FROM DeletedPixel
			WHERE batchId IN (${Prisma.join(batchIds)}) GROUP BY batchId, paintedBy`
	);
	const ownersByBatch = new Map<string, { id: number; count: number }[]>();
	for (const row of ownerRows) {
		const list = ownersByBatch.get(row.batchId) ?? [];
		list.push({ id: row.paintedBy, count: Number(row.n) });
		ownersByBatch.set(row.batchId, list);
	}
	for (const list of ownersByBatch.values()) list.sort((a, b) => b.count - a.count);

	const staffIds = summaries.map(s => s.deletedBy)
		.filter(id => id > 0);
	const topOwnerIds = [...ownersByBatch.values()].flatMap(list => list.slice(0, 3)
		.map(o => o.id));
	const nameIds = [...new Set([...staffIds, ...topOwnerIds])];
	const named = nameIds.length > 0
		? await prisma.user.findMany({ where: { id: { in: nameIds } }, select: { id: true, name: true, nickname: true } })
		: [];
	const names = new Map(named.map(u => [u.id, u.nickname || u.name]));

	const result: DeletionBatchSummary[] = [];
	for (const summary of summaries) {
		const owners = ownersByBatch.get(summary.id) ?? [];
		const count = options.userId
			? owners.find(o => o.id === options.userId)?.count ?? 0
			: owners.reduce((sum, o) => sum + o.count, 0);
		if (count === 0) continue; // every row restored or purged since
		result.push({
			batchId: summary.id,
			cause: summary.cause,
			count,
			deletedBy: summary.deletedBy,
			deletedByName: summary.deletedBy ? (names.get(summary.deletedBy) ?? null) : null,
			deletedAt: summary.deletedAt,
			expiresAt: summary.expiresAt,
			owners: owners.slice(0, 3)
				.map(o => ({ id: o.id, name: names.get(o.id) ?? null, count: o.count })),
			ownerCount: owners.length,
			bbox: summary.minX === null || summary.minY === null || summary.maxX === null || summary.maxY === null
				? null
				: { minX: summary.minX, minY: summary.minY, maxX: summary.maxX, maxY: summary.maxY }
		});
	}
	return result;
}

/**
 * Drop bin rows whose appeal window has ended — they become permanently
 * unrecoverable. Called on boot and hourly (see index.ts).
 */
export async function purgeExpiredDeletions(prisma: PrismaClient): Promise<number> {
	// Chunked like the wipes (audit D29): the first sweep after the appeal
	// window used to delete every expired row in one statement.
	const cutoff = new Date();
	let purged = 0;
	for (;;) {
		const removed = Number(await prisma.$executeRaw`DELETE FROM DeletedPixel WHERE expiresAt <= ${cutoff} ORDER BY expiresAt, id LIMIT ${OP_CHUNK}`);
		purged += removed;
		if (removed < OP_CHUNK) break;
	}
	await prisma.$executeRaw`DELETE FROM DeletionBatch WHERE expiresAt <= ${cutoff}`;
	if (purged > 0) {
		console.log(`[PixelModeration] purged ${purged} expired recycle-bin pixel(s) — no longer recoverable`);
		void logModAction(prisma, { actorId: 0, action: "purge", details: { purged } });
	}
	return purged;
}

/**
 * Background pixel operations (ban wipes, unban restores) run one at a
 * time (audit D33): an alliance ban-all used to start one uncapped wipe
 * loop per member at once. Staff wipes and restores do not use the queue;
 * the per-user lock orders them with the queued operations of that user.
 */
let backgroundQueue: Promise<void> = Promise.resolve();
export function enqueueBackgroundOp(label: string, op: () => Promise<unknown>): Promise<void> {
	const run = backgroundQueue.then(async () => {
		try {
			await op();
		} catch (error) {
			console.error(`[PixelModeration] background operation failed (${label}):`, error);
		}
	});
	backgroundQueue = run;
	return run;
}

/** Users of each kind that one boot sweep queues again (the rest waits for the next boot). */
export const BOOT_SWEEP_LIMIT = 100;

/**
 * The background queue lives in memory: a restart loses the ban wipes and
 * unban restores it still held (audit B-7). This boot sweep finds both from
 * the data and queues them again, at most `limit` users of each kind:
 * - restores: ban batches (DeletionBatch cause "ban", not expired) whose
 *   painter is not banned any more — the unban restore never ran;
 * - wipes: banned players whose latest "ban" audit entry has no later
 *   "unban", "wipe-user" or "restore-user" entry and who still hold pixels
 *   painted before that ban — the ban wipe never ran or stopped half-way.
 *   A ban without an audit entry (from before the patch) is never touched.
 * Each queued operation checks the ban state again when it runs. Resolves
 * when the queued operations are done.
 */
export async function resumeInterruptedBanOps(prisma: PrismaClient, limit = BOOT_SWEEP_LIMIT): Promise<{ restores: number; wipes: number }> {
	const now = new Date();
	const restoreRows = await prisma.$queryRaw<{ userId: unknown }[]>(Prisma.sql`
		SELECT DISTINCT t.userId FROM (
			SELECT (SELECT d.paintedBy FROM DeletedPixel d WHERE d.batchId = b.id AND d.expiresAt > ${now} LIMIT 1) AS userId
			FROM DeletionBatch b
			WHERE b.cause = ${"ban"} AND b.expiresAt > ${now}
		) t
		JOIN User u ON u.id = t.userId
		WHERE u.banned = 0
		ORDER BY t.userId
		LIMIT ${limit}
	`);
	const wipeRows = await prisma.$queryRaw<{ userId: unknown; actorId: unknown }[]>(Prisma.sql`
		SELECT u.id AS userId, l.actorId
		FROM User u
		JOIN ModerationLog l ON l.targetUserId = u.id AND l.action = ${"ban"}
		WHERE u.banned = 1
			AND NOT EXISTS (
				SELECT 1 FROM ModerationLog newer
				WHERE newer.targetUserId = u.id AND newer.action = ${"ban"}
					AND (newer.createdAt > l.createdAt OR (newer.createdAt = l.createdAt AND newer.id > l.id))
			)
			AND NOT EXISTS (
				SELECT 1 FROM ModerationLog settled
				WHERE settled.targetUserId = u.id AND settled.action IN (${"unban"}, ${"wipe-user"}, ${"restore-user"})
					AND settled.createdAt >= l.createdAt
			)
			AND EXISTS (SELECT 1 FROM Pixel p WHERE p.paintedBy = u.id AND p.paintedAt <= l.createdAt)
		ORDER BY u.id
		LIMIT ${limit}
	`);

	const ops: Promise<void>[] = [];
	for (const row of restoreRows) {
		const userId = Number(row.userId);
		ops.push(enqueueBackgroundOp(`boot unban-restore user ${userId}`, async () => {
			const user = await prisma.user.findUnique({ where: { id: userId }, select: { banned: true } });
			if (!user || user.banned) return;
			await restoreUserPixels(prisma, { userId, causes: ["ban"], actorId: 0 });
		}));
	}
	for (const row of wipeRows) {
		const userId = Number(row.userId);
		const actorId = Number(row.actorId);
		ops.push(enqueueBackgroundOp(`boot ban-wipe user ${userId}`, async () => {
			const user = await prisma.user.findUnique({ where: { id: userId }, select: { banned: true } });
			if (!user?.banned) return;
			await wipeUserPixels(prisma, { userId, deletedBy: actorId, cause: "ban" });
		}));
	}
	if (ops.length > 0) {
		console.log(`[PixelModeration] boot sweep: queued ${restoreRows.length} unban restore(s) and ${wipeRows.length} ban wipe(s) lost by a restart`);
	}
	await Promise.all(ops);
	return { restores: restoreRows.length, wipes: wipeRows.length };
}

/* ------------------------------------------------------------------ */
/* Area rollback                                                      */
/* ------------------------------------------------------------------ */

/**
 * Area rollback (admins and the owner): remove what was painted in a
 * rectangle during a time window, by all players or by one.
 *
 * What the stored data can restore, and what it cannot:
 *  - A pixel PAINTED in the window (the players' eraser paints colour 0, so
 *    that too) is removed: it goes to the recycle bin as one batch, and
 *    restoring that batch undoes the rollback (PIXEL_APPEAL_DAYS).
 *  - The pixel that was there BEFORE cannot be put back: the Pixel table
 *    keeps only the newest pixel of each coordinate, so the earlier colour
 *    and painter are gone. The coordinate becomes empty. The canvas archive
 *    has images of earlier states, but not who painted what.
 */

/** The most pixels one rollback may remove. */
export const MAX_ROLLBACK_PIXELS = 250_000;

export interface RollbackInput {
	season: number;
	x0: number;
	y0: number;
	x1: number;
	y1: number;
	from: Date;
	to: Date;
	/** Only this player's pixels. */
	userId?: number;
	/** Painters whose pixels stay (the owner's, for an admin). */
	excludeUserIds?: number[];
}

export interface RollbackPreview {
	/** Pixels painted in the window that are still there: these are removed. */
	painted: number;
	/** Distinct painters of those pixels. */
	painters: number;
	/** Pixels of protected accounts in the selection: these stay. */
	kept: number;
	/** The cap on `painted`. */
	max: number;
}

/** The rectangle as a condition on the tile-local columns of Pixel. */
function rectWhere(input: { season: number; x0: number; y0: number; x1: number; y1: number }): Prisma.Sql {
	const { season, x0, y0, x1, y1 } = input;
	const parts: Prisma.Sql[] = [];
	for (let tileY = Math.floor(y0 / TILE_SIZE); tileY <= Math.floor(y1 / TILE_SIZE); tileY++) {
		for (let tileX = Math.floor(x0 / TILE_SIZE); tileX <= Math.floor(x1 / TILE_SIZE); tileX++) {
			parts.push(Prisma.sql`(tileX = ${tileX} AND tileY = ${tileY}
				AND x BETWEEN ${Math.max(0, x0 - tileX * TILE_SIZE)} AND ${Math.min(TILE_SIZE - 1, x1 - tileX * TILE_SIZE)}
				AND y BETWEEN ${Math.max(0, y0 - tileY * TILE_SIZE)} AND ${Math.min(TILE_SIZE - 1, y1 - tileY * TILE_SIZE)})`);
		}
	}
	return Prisma.sql`season = ${season} AND (${Prisma.join(parts, " OR ")})`;
}

/** What a rollback would do, without doing it. */
export async function previewAreaRollback(prisma: PrismaClient, input: RollbackInput): Promise<RollbackPreview> {
	const painter = input.userId === undefined ? Prisma.empty : Prisma.sql`AND paintedBy = ${input.userId}`;
	const excluding = input.excludeUserIds && input.excludeUserIds.length > 0 ? input.excludeUserIds : null;
	const selection = Prisma.sql`${rectWhere(input)} AND paintedAt >= ${input.from} AND paintedAt <= ${input.to} ${painter}`;
	const notKept = excluding ? Prisma.sql`AND paintedBy NOT IN (${Prisma.join(excluding)})` : Prisma.empty;
	const [[painted], [kept]] = await Promise.all([
		prisma.$queryRaw<{ n: unknown; painters: unknown }[]>(Prisma.sql`
			SELECT COUNT(*) AS n, COUNT(DISTINCT paintedBy) AS painters FROM Pixel WHERE ${selection} ${notKept}`),
		excluding
			? prisma.$queryRaw<{ n: unknown }[]>(Prisma.sql`
				SELECT COUNT(*) AS n FROM Pixel WHERE ${selection} AND paintedBy IN (${Prisma.join(excluding)})`)
			: Promise.resolve([{ n: 0 }])
	]);
	return {
		painted: Number(painted?.n ?? 0),
		painters: Number(painted?.painters ?? 0),
		kept: Number(kept?.n ?? 0),
		max: MAX_ROLLBACK_PIXELS
	};
}

/** The box, in global pixels, around the pixels of a rollback selection, and how many they are. */
export interface RollbackBounds {
	count: number;
	x0: number;
	y0: number;
	x1: number;
	y1: number;
}

/**
 * Where the pixels of a rollback selection are: the live pixels painted in
 * the window, inside `rect` when one is given, else anywhere (then `userId`
 * is required: index paintedBy, paintedAt). Null when there are none.
 */
export async function rollbackBounds(
	prisma: PrismaClient,
	input: { season: number; from: Date; to: Date; userId?: number; excludeUserIds?: number[]; rect?: { x0: number; y0: number; x1: number; y1: number } }
): Promise<RollbackBounds | null> {
	if (!input.rect && input.userId === undefined) throw new Error("rollbackBounds needs a rectangle or a player");
	const place = input.rect ? rectWhere({ season: input.season, ...input.rect }) : Prisma.sql`season = ${input.season}`;
	const painter = input.userId === undefined ? Prisma.empty : Prisma.sql`AND paintedBy = ${input.userId}`;
	const notKept = input.excludeUserIds && input.excludeUserIds.length > 0 ? Prisma.sql`AND paintedBy NOT IN (${Prisma.join(input.excludeUserIds)})` : Prisma.empty;
	const [row] = await prisma.$queryRaw<{ n: unknown; x0: unknown; y0: unknown; x1: unknown; y1: unknown }[]>(Prisma.sql`
		SELECT COUNT(*) AS n,
			MIN(tileX * ${TILE_SIZE_SQL} + x) AS x0, MIN(tileY * ${TILE_SIZE_SQL} + y) AS y0,
			MAX(tileX * ${TILE_SIZE_SQL} + x) AS x1, MAX(tileY * ${TILE_SIZE_SQL} + y) AS y1
		FROM Pixel WHERE ${place} AND paintedAt >= ${input.from} AND paintedAt <= ${input.to} ${painter} ${notKept}`);
	const count = Number(row?.n ?? 0);
	if (count === 0) return null;
	return { count, x0: Number(row!.x0), y0: Number(row!.y0), x1: Number(row!.x1), y1: Number(row!.y1) };
}

export interface RollbackResult {
	/** Pixels moved to the recycle bin. */
	removed: number;
	/** The bin batch of the removed pixels (null when none): restore it to undo the rollback. */
	batchId: string | null;
	kept: number;
}

/** Thrown when a rollback is over MAX_ROLLBACK_PIXELS; nothing was changed. */
export class RollbackTooLargeError extends Error {
	constructor(readonly preview: RollbackPreview) {
		super(`Too many pixels (${preview.painted}; max ${preview.max})`);
	}
}

/**
 * Runs the rollback: the pixels painted in the window go to the bin as one
 * batch. One audit entry, action "area-rollback", holds the rectangle, the
 * window, the count and the bin batch, with a picture of the removed pixels.
 */
export async function rollbackArea(prisma: PrismaClient, input: RollbackInput & { actorId: number }, max = MAX_ROLLBACK_PIXELS): Promise<RollbackResult> {
	const preview = { ...await previewAreaRollback(prisma, input), max };
	if (preview.painted > max) throw new RollbackTooLargeError(preview);

	const wipe = await wipeAreaPixels(prisma, {
		season: input.season, x0: input.x0, y0: input.y0, x1: input.x1, y1: input.y1,
		deletedBy: input.actorId,
		painted: { from: input.from, to: input.to },
		audit: false,
		...(input.userId === undefined ? {} : { userIds: [input.userId] }),
		...(input.excludeUserIds && input.excludeUserIds.length > 0 ? { excludeUserIds: input.excludeUserIds } : {})
	});
	const result: RollbackResult = { removed: wipe.deleted, batchId: wipe.deleted > 0 ? wipe.batchId : null, kept: wipe.kept ?? 0 };
	console.log(`[PixelModeration] area-rollback by ${input.actorId}: (${input.x0},${input.y0})–(${input.x1},${input.y1}) ${input.from.toISOString()} to ${input.to.toISOString()}: removed ${result.removed}`);
	if (result.removed > 0) {
		await logModAction(prisma, {
			actorId: input.actorId,
			action: "area-rollback",
			targetUserId: input.userId ?? null,
			details: {
				season: input.season, x0: input.x0, y0: input.y0, x1: input.x1, y1: input.y1,
				from: input.from.toISOString(), to: input.to.toISOString(),
				...(input.userId === undefined ? {} : { userId: input.userId }),
				...result
			},
			image: await renderBinPreview(prisma, Prisma.sql`batchId = ${wipe.batchId}`, await batchPreviewBounds(prisma, wipe.batchId, true))
		});
	}
	return result;
}

/** Validation helper for the clear-area route. */
export function validateClearArea(input: { x0: number; y0: number; x1: number; y1: number }): string | null {
	const { x0, y0, x1, y1 } = input;
	for (const v of [x0, y0, x1, y1]) {
		if (!Number.isInteger(v) || v < 0 || v >= WORLD_PIXELS) return "Coordinates out of range";
	}
	if (x1 < x0 || y1 < y0) return "Rectangle corners are inverted";
	const area = (x1 - x0 + 1) * (y1 - y0 + 1);
	if (area > MAX_CLEAR_AREA) return `Area too large (max ${MAX_CLEAR_AREA} pixels)`;
	const tilesAcross = Math.floor(x1 / TILE_SIZE) - Math.floor(x0 / TILE_SIZE) + 1;
	const tilesDown = Math.floor(y1 / TILE_SIZE) - Math.floor(y0 / TILE_SIZE) + 1;
	if (tilesAcross > MAX_CLEAR_TILE_SPAN || tilesDown > MAX_CLEAR_TILE_SPAN) {
		return `Area spans too many tiles (${tilesAcross} × ${tilesDown}; max ${MAX_CLEAR_TILE_SPAN} × ${MAX_CLEAR_TILE_SPAN} tiles)`;
	}
	return null;
}
