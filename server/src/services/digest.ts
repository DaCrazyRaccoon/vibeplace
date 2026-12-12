import { Prisma, PrismaClient } from "@prisma/client";
import { linkFormEnabled, pendingLinkRequests } from "./link.js";

/**
 * The numbers of one UTC day for the Discord bot's daily post
 * (GET /bot/digest). A finished day is kept 10 minutes, the running day one
 * minute: seven small reads per refresh.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const DONE_TTL_MS = 10 * 60_000;
const RUNNING_TTL_MS = 60_000;
/** The oldest day that can be asked for. */
export const DIGEST_MAX_DAYS_BACK = 366;
/** Most events listed per day and list. */
const EVENTS_LIMIT = 20;

export interface Digest {
	date: string;
	from: string;
	to: string;
	/** False while the day is still running (its numbers still grow). */
	complete: boolean;
	newPlayers: number;
	/** Pixels counted for the leaderboards that day; pixels removed by moderation since are taken off. */
	pixelsPainted: number;
	activePainters: number;
	topPainter: { id: number; name: string; pixels: number } | null;
	reports: { opened: number; closed: number; openNow: number };
	/** Link requests waiting for staff now; null when the link form is off. */
	linkRequestsWaiting: number | null;
	events: { started: { id: number; title: string; type: string }[]; ended: { id: number; title: string; type: string }[] };
}

/** The UTC day of a query value: YYYY-MM-DD from a year back to today, yesterday by default, or null. */
export function digestDay(raw: unknown, now = Date.now()): Date | null {
	const today = Math.floor(now / DAY_MS) * DAY_MS;
	if (raw === undefined || raw === "") return new Date(today - DAY_MS);
	if (typeof raw !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
	const day = Date.parse(`${raw}T00:00:00.000Z`);
	if (Number.isNaN(day) || new Date(day)
		.toISOString()
		.slice(0, 10) !== raw) return null;
	return day <= today && day >= today - DIGEST_MAX_DAYS_BACK * DAY_MS ? new Date(day) : null;
}

const kept = new Map<string, { at: number; value: Promise<Digest> }>();

/** Tests: forget the kept days. */
export function resetDigestCache(): void {
	kept.clear();
}

async function build(prisma: PrismaClient, from: Date, now: number): Promise<Digest> {
	const to = new Date(from.getTime() + DAY_MS);
	const inDay = { gte: from, lt: to };
	const [newPlayers, painted, top, opened, closed, openNow, waiting, started, ended] = await Promise.all([
		prisma.user.count({ where: { id: { gt: 0 }, createdAt: inDay } }),
		prisma.$queryRaw<{ pixels: unknown; painters: unknown }[]>(Prisma.sql`
			SELECT COALESCE(SUM(pixelsPainted), 0) AS pixels, COUNT(DISTINCT userId) AS painters
			FROM UserRegionStats WHERE timePeriod >= ${from} AND timePeriod < ${to} AND pixelsPainted > 0
		`),
		prisma.$queryRaw<{ userId: number; pixels: unknown }[]>(Prisma.sql`
			SELECT userId, SUM(pixelsPainted) AS pixels
			FROM UserRegionStats WHERE timePeriod >= ${from} AND timePeriod < ${to}
			GROUP BY userId HAVING SUM(pixelsPainted) > 0
			ORDER BY pixels DESC, userId LIMIT 1
		`),
		prisma.ticket.count({ where: { createdAt: inDay } }),
		prisma.ticket.count({ where: { resolution: { not: null }, updatedAt: inDay } }),
		prisma.ticket.count({ where: { resolution: null } }),
		linkFormEnabled() ? pendingLinkRequests(prisma) : Promise.resolve(null),
		prisma.gameEvent.findMany({ where: { startsAt: inDay }, orderBy: { startsAt: "asc" }, take: EVENTS_LIMIT, select: { id: true, title: true, type: true } }),
		prisma.gameEvent.findMany({ where: { endedAt: inDay }, orderBy: { endedAt: "asc" }, take: EVENTS_LIMIT, select: { id: true, title: true, type: true } })
	]);
	const best = top[0];
	const painter = best
		? await prisma.user.findUnique({ where: { id: Number(best.userId) }, select: { id: true, name: true, nickname: true } })
		: null;
	return {
		date: from.toISOString()
			.slice(0, 10),
		from: from.toISOString(),
		to: to.toISOString(),
		complete: to.getTime() <= now,
		newPlayers,
		pixelsPainted: Number(painted[0]?.pixels ?? 0),
		activePainters: Number(painted[0]?.painters ?? 0),
		topPainter: best && painter ? { id: painter.id, name: painter.nickname || painter.name, pixels: Number(best.pixels) } : null,
		reports: { opened, closed, openNow },
		linkRequestsWaiting: waiting,
		events: { started, ended }
	};
}

export function digestFor(prisma: PrismaClient, day: Date, now = Date.now()): Promise<Digest> {
	const key = day.toISOString();
	const running = day.getTime() + DAY_MS > now;
	const hit = kept.get(key);
	if (hit && now - hit.at < (running ? RUNNING_TTL_MS : DONE_TTL_MS)) return hit.value;
	const value = build(prisma, day, now);
	const entry = { at: now, value };
	kept.set(key, entry);
	value.catch(() => {
		if (kept.get(key) === entry) kept.delete(key);
	});
	// A handful of days at most: yesterday, today, and what staff asked for.
	if (kept.size > 40) {
		for (const [other, stored] of kept) {
			if (now - stored.at >= DONE_TTL_MS) kept.delete(other);
		}
	}
	return value;
}
