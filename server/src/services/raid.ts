import { Prisma, PrismaClient } from "@prisma/client";
import { envNumber } from "../config/env.js";
import { TILE_SIZE } from "../config/pixel.js";
import { antibotEnabled } from "./antibot.js";
import { logModAction } from "./moderation-log.js";

/**
 * Raid alerts: one tile that changes unusually fast, for the staff alerts of
 * the Discord bot (GET /bot/alerts). An alert only informs. It never bans,
 * times out, removes a pixel or blocks a paint.
 *
 * The rule, over the paint log (PaintEvent, kept only while ANTIBOT_ENABLED):
 * a tile is reported when, in the last RAID_WINDOW_MINUTES (10),
 *   1. at least RAID_MIN_PIXELS (3000) pixels were painted on it,
 *   2. by at least RAID_MIN_ACCOUNTS (8) different accounts, and
 *   3. that is at least RAID_FACTOR (4) times what the same tile got in an
 *      average window of the 24 hours before (a tile that is always busy,
 *      such as a popular drawing, stays quiet; a tile with no history passes).
 * Tiles of a running game event are skipped: an event is meant to be busy.
 * After an alert the same tile is quiet for RAID_COOLDOWN_MINUTES (60).
 *
 * Cost per run: one grouped read of the window over the createdAt index, and
 * one indexed sum (tileX, tileY, createdAt) per tile that passed 1 and 2,
 * which is rare. An alert is a ModerationLog row of the system (actor 0),
 * action "raid-alert": the feed's cursor is its id, and the cooldown reads the
 * same rows, so both survive a restart.
 *
 * Off with RAID_ALERTS=false, and always off without the paint log.
 */

const OFF_VALUES = new Set(["false", "0", "off", "no"]);

export function raidAlertsEnabled(): boolean {
	return antibotEnabled() && !OFF_VALUES.has((process.env["RAID_ALERTS"] ?? "").trim()
		.toLowerCase());
}

export function raidSettings() {
	return {
		windowMinutes: envNumber("RAID_WINDOW_MINUTES", 10, 1),
		minPixels: envNumber("RAID_MIN_PIXELS", 3000, 1),
		minAccounts: envNumber("RAID_MIN_ACCOUNTS", 8, 2),
		factor: envNumber("RAID_FACTOR", 4, 1),
		cooldownMinutes: envNumber("RAID_COOLDOWN_MINUTES", 60, 1)
	};
}

/** How often the detector runs: half a default window, so a burst is seen whole at least once. */
export const RAID_CHECK_INTERVAL_MS = 5 * 60 * 1000;
const BASELINE_MS = 24 * 60 * 60 * 1000;
/** At most this many tiles are checked against their history in one run. */
const MAX_CANDIDATES = 20;

/** What a "raid-alert" log row holds. Bounds are pixels inside the tile (0 to 999). */
export interface RaidAlert {
	tileX: number;
	tileY: number;
	x0: number;
	y0: number;
	x1: number;
	y1: number;
	pixels: number;
	accounts: number;
	windowMinutes: number;
	/** Pixels of an average window on this tile in the 24 hours before. */
	usualPixels: number;
	from: string;
	to: string;
}

/** Reads a stored alert; null for a row that does not hold one. */
export function parseRaidAlert(details: string): RaidAlert | null {
	try {
		const stored = JSON.parse(details) as Partial<RaidAlert>;
		const numbers = [stored.tileX, stored.tileY, stored.x0, stored.y0, stored.x1, stored.y1, stored.pixels, stored.accounts, stored.windowMinutes];
		if (numbers.some(value => typeof value !== "number" || !Number.isFinite(value))) return null;
		if (typeof stored.from !== "string" || typeof stored.to !== "string") return null;
		return { ...(stored as RaidAlert), usualPixels: typeof stored.usualPixels === "number" ? stored.usualPixels : 0 };
	} catch {
		return null;
	}
}

const clamp = (value: number) => Math.min(TILE_SIZE - 1, Math.max(0, Math.trunc(value)));

/** One run of the detector. Returns the alerts it wrote. Never bans or changes the canvas. */
export async function detectRaids(prisma: PrismaClient, now = Date.now()): Promise<RaidAlert[]> {
	if (!raidAlertsEnabled()) return [];
	const settings = raidSettings();
	const windowMs = settings.windowMinutes * 60_000;
	const since = new Date(now - windowMs);
	const until = new Date(now);

	const busy = await prisma.$queryRaw<{ tileX: number; tileY: number; pixels: unknown; accounts: unknown; x0: unknown; y0: unknown; x1: unknown; y1: unknown }[]>(Prisma.sql`
		SELECT tileX, tileY, SUM(pixels) AS pixels, COUNT(DISTINCT userId) AS accounts,
			MIN(minX) AS x0, MIN(minY) AS y0, MAX(maxX) AS x1, MAX(maxY) AS y1
		FROM PaintEvent
		WHERE createdAt >= ${since} AND createdAt <= ${until}
		GROUP BY tileX, tileY
		HAVING SUM(pixels) >= ${settings.minPixels} AND COUNT(DISTINCT userId) >= ${settings.minAccounts}
		ORDER BY pixels DESC
		LIMIT ${MAX_CANDIDATES}
	`);
	if (busy.length === 0) return [];

	const [events, recent] = await Promise.all([
		prisma.gameEvent.findMany({ where: { startsAt: { lte: until }, endsAt: { gte: since }, endedAt: null }, select: { tiles: true } }),
		prisma.moderationLog.findMany({
			where: { action: "raid-alert", createdAt: { gte: new Date(now - settings.cooldownMinutes * 60_000) } },
			select: { details: true }
		})
	]);
	const quiet = new Set<string>();
	for (const event of events) {
		try {
			for (const tile of JSON.parse(event.tiles) as { x: number; y: number }[]) quiet.add(`${tile.x},${tile.y}`);
		} catch { /* an event without readable tiles covers none */ }
	}
	for (const row of recent) {
		const alert = parseRaidAlert(row.details);
		if (alert) quiet.add(`${alert.tileX},${alert.tileY}`);
	}

	const found: RaidAlert[] = [];
	for (const row of busy) {
		const tileX = Number(row.tileX);
		const tileY = Number(row.tileY);
		if (quiet.has(`${tileX},${tileY}`)) continue;
		const pixels = Number(row.pixels);
		const [before] = await prisma.$queryRaw<{ pixels: unknown }[]>(Prisma.sql`
			SELECT COALESCE(SUM(pixels), 0) AS pixels FROM PaintEvent
			WHERE tileX = ${tileX} AND tileY = ${tileY} AND createdAt >= ${new Date(now - windowMs - BASELINE_MS)} AND createdAt < ${since}
		`);
		const usualPixels = Math.round(Number(before?.pixels ?? 0) / (BASELINE_MS / windowMs));
		if (pixels < settings.factor * usualPixels) continue;
		const alert: RaidAlert = {
			tileX,
			tileY,
			x0: clamp(Number(row.x0)),
			y0: clamp(Number(row.y0)),
			x1: clamp(Number(row.x1)),
			y1: clamp(Number(row.y1)),
			pixels,
			accounts: Number(row.accounts),
			windowMinutes: settings.windowMinutes,
			usualPixels,
			from: since.toISOString(),
			to: until.toISOString()
		};
		await logModAction(prisma, { actorId: 0, action: "raid-alert", details: { ...alert } });
		console.log(`[raid] tile ${tileX},${tileY}: ${pixels} pixel(s) by ${alert.accounts} account(s) in ${settings.windowMinutes} min (usual ${usualPixels})`);
		found.push(alert);
	}
	return found;
}
