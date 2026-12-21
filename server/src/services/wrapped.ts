import { Prisma, type PrismaClient } from "@prisma/client";
import { COUNTRIES } from "../utils/country.js";
import { isOwnerRole } from "../utils/roles.js";
import { longestRun } from "./streak.js";

/**
 * Yearly wrap-up (GET /me/wrapped): one player's year in numbers.
 *
 * WRAPPED_AUDIENCE is the one switch of who may open it. "owner" keeps it to
 * the site owner (everyone else gets 404, as if the route did not exist);
 * change it to "everyone" to release it to all players. The app has the same
 * switch in app/src/lib/wrapped.ts.
 *
 * Every number comes from data kept for the whole year:
 *   UserRegionStats   pixels per player, region and UTC day (the counter of
 *                     the leaderboards; pixels removed by moderation are
 *                     taken off it)
 *   GameEventAward    rewards of typed events
 *   AllianceLedger    gifts to alliance treasuries (rows of an alliance that
 *                     was deleted are gone)
 *   StreakClaim       daily streak rewards
 *   Friendship        friendships by the day they were accepted
 * The world records (the whole canvas's year) come from the same tables, kept an hour.
 * Left out, because no full-year source exists: the favourite colour (Pixel
 * holds only the colour that is on the canvas now), the time of day (the
 * paint log is kept 30 days), rewards of classic events (a JSON text per
 * event) and how many pixels survived.
 */

export const WRAPPED_AUDIENCE: "owner" | "everyone" = "everyone";

/** May this role open the wrap-up? The only audience check of the feature. */
export function maySeeWrapped(role: string | null | undefined): boolean {
	return (WRAPPED_AUDIENCE as string) === "everyone" || isOwnerRole(role);
}

/** The first year with data (the site opened in 2025). */
export const WRAPPED_FIRST_YEAR = 2025;
/** How long the yearly totals of all players (for the rank) are kept. */
const TOTALS_TTL_MS = 60 * 60_000;

/** The month (1 to 12, UTC) on whose first day a year's recap opens. */
export const WRAPPED_OPENS_MONTH = 12;

/** The newest year whose recap is open: this year from December 1 (UTC), last year before that. */
export function latestWrappedYear(now: Date = new Date()): number {
	const year = now.getUTCMonth() + 1 >= WRAPPED_OPENS_MONTH ? now.getUTCFullYear() : now.getUTCFullYear() - 1;
	return Math.max(WRAPPED_FIRST_YEAR, year);
}

/** The year of a query value: an open year from WRAPPED_FIRST_YEAR on, the newest open year by default, or null. */
export function wrappedYear(raw: unknown, now: Date = new Date()): number | null {
	const current = latestWrappedYear(now);
	if (raw === undefined || raw === "") return current;
	if (typeof raw !== "string" || !/^\d{4}$/.test(raw)) return null;
	const year = Number(raw);
	return year >= WRAPPED_FIRST_YEAR && year <= current ? year : null;
}

const totals = new Map<number, { at: number; sorted: Promise<number[]> }>();

/** Tests: forget the kept yearly totals. */
export function resetWrappedCache(): void {
	totals.clear();
	records.clear();
}

/** Every player's pixels of the year, highest first. One grouped read per year and hour. */
function yearTotals(prisma: PrismaClient, year: number, from: Date, to: Date): Promise<number[]> {
	const kept = totals.get(year);
	if (kept && Date.now() - kept.at < TOTALS_TTL_MS) return kept.sorted;
	const sorted = prisma.$queryRaw<{ pixels: unknown }[]>(Prisma.sql`
		SELECT SUM(pixelsPainted) AS pixels FROM UserRegionStats
		WHERE timePeriod >= ${from} AND timePeriod < ${to}
		GROUP BY userId HAVING SUM(pixelsPainted) > 0
	`)
		.then(rows => rows.map(row => Number(row.pixels))
			.sort((a, b) => b - a));
	const entry = { at: Date.now(), sorted };
	totals.set(year, entry);
	sorted.catch(() => {
		if (totals.get(year) === entry) totals.delete(year);
	});
	return sorted;
}

/** The whole canvas's year, the same for every player: kept an hour per year like the totals. */
export interface WorldRecords {
	/** Pixels painted by everyone that year. */
	pixels: number;
	/** Players with a pixel that year. */
	painters: number;
	busiestDay: { date: string; pixels: number } | null;
	/** The UTC day with the most different painters. */
	crowdedDay: { date: string; players: number } | null;
	topPainter: { name: string; pixels: number } | null;
	/** The event of that year with the most rewarded players. */
	biggestEvent: { title: string; players: number } | null;
}

const records = new Map<number, { at: number; value: Promise<WorldRecords> }>();

function worldRecords(prisma: PrismaClient, year: number, from: Date, to: Date): Promise<WorldRecords> {
	const kept = records.get(year);
	if (kept && Date.now() - kept.at < TOTALS_TTL_MS) return kept.value;
	const inYear = Prisma.sql`timePeriod >= ${from} AND timePeriod < ${to}`;
	const value = Promise.all([
		prisma.$queryRaw<{ day: string; pixels: unknown; players: unknown }[]>(Prisma.sql`
			SELECT DATE_FORMAT(timePeriod, '%Y-%m-%d') AS day, SUM(pixelsPainted) AS pixels, COUNT(DISTINCT userId) AS players
			FROM UserRegionStats WHERE ${inYear} GROUP BY timePeriod HAVING SUM(pixelsPainted) > 0
		`),
		prisma.$queryRaw<{ userId: number; pixels: unknown; painters: unknown }[]>(Prisma.sql`
			SELECT userId, SUM(pixelsPainted) AS pixels, (SELECT COUNT(DISTINCT userId) FROM UserRegionStats WHERE ${inYear} AND pixelsPainted > 0) AS painters
			FROM UserRegionStats WHERE ${inYear} GROUP BY userId HAVING SUM(pixelsPainted) > 0 ORDER BY pixels DESC, userId LIMIT 1
		`),
		prisma.$queryRaw<{ title: string; players: unknown }[]>(Prisma.sql`
			SELECT e.title AS title, COUNT(DISTINCT a.userId) AS players FROM GameEventAward a JOIN GameEvent e ON e.id = a.eventId
			WHERE e.startsAt >= ${from} AND e.startsAt < ${to} GROUP BY a.eventId, e.title ORDER BY players DESC, a.eventId LIMIT 1
		`)
	])
		.then(async ([days, top, events]) => {
			let pixels = 0;
			let busiestDay: WorldRecords["busiestDay"] = null;
			let crowdedDay: WorldRecords["crowdedDay"] = null;
			for (const row of days) {
				const dayPixels = Number(row.pixels);
				const players = Number(row.players);
				pixels += dayPixels;
				if (!busiestDay || dayPixels > busiestDay.pixels) busiestDay = { date: String(row.day), pixels: dayPixels };
				if (!crowdedDay || players > crowdedDay.players) crowdedDay = { date: String(row.day), players };
			}
			const best = top[0];
			const painter = best ? await prisma.user.findUnique({ where: { id: best.userId }, select: { name: true, nickname: true } }) : null;
			const biggest = events[0];
			return {
				pixels,
				painters: best ? Number(best.painters) : 0,
				busiestDay,
				crowdedDay,
				topPainter: best ? { name: painter?.nickname || painter?.name || `#${best.userId}`, pixels: Number(best.pixels) } : null,
				biggestEvent: biggest && Number(biggest.players) > 0 ? { title: biggest.title, players: Number(biggest.players) } : null
			};
		});
	const entry = { at: Date.now(), value };
	records.set(year, entry);
	value.catch(() => {
		if (records.get(year) === entry) records.delete(year);
	});
	return value;
}

const countryOf = new Map(COUNTRIES.map(country => [country.id, country]));

/** The wrap-up of one player and year. Years with nothing painted answer zeros and empty lists. */
export async function wrappedFor(prisma: PrismaClient, userId: number, year: number) {
	const from = new Date(Date.UTC(year, 0, 1));
	const to = new Date(Date.UTC(year + 1, 0, 1));
	const inYear = Prisma.sql`timePeriod >= ${from} AND timePeriod < ${to}`;
	const [days, cities, countries, awards, donated, streakPaid, friends, user] = await Promise.all([
		prisma.$queryRaw<{ day: string; pixels: unknown }[]>(Prisma.sql`
			SELECT DATE_FORMAT(timePeriod, '%Y-%m-%d') AS day, SUM(pixelsPainted) AS pixels
			FROM UserRegionStats WHERE userId = ${userId} AND ${inYear}
			GROUP BY timePeriod HAVING SUM(pixelsPainted) > 0 ORDER BY timePeriod
		`),
		prisma.$queryRaw<{ cityId: number; pixels: unknown; name: string | null; countryId: number | null; latitude: number | null; longitude: number | null }[]>(Prisma.sql`
			SELECT s.regionCityId AS cityId, SUM(s.pixelsPainted) AS pixels, MAX(r.name) AS name, MAX(r.countryId) AS countryId,
				MAX(r.latitude) AS latitude, MAX(r.longitude) AS longitude
			FROM UserRegionStats s LEFT JOIN Region r ON r.cityId = s.regionCityId
			WHERE s.userId = ${userId} AND s.regionCityId > 0 AND s.timePeriod >= ${from} AND s.timePeriod < ${to}
			GROUP BY s.regionCityId HAVING SUM(s.pixelsPainted) > 0
			ORDER BY pixels DESC, cityId LIMIT 5
		`),
		prisma.$queryRaw<{ countryId: number; pixels: unknown }[]>(Prisma.sql`
			SELECT regionCountryId AS countryId, SUM(pixelsPainted) AS pixels
			FROM UserRegionStats WHERE userId = ${userId} AND regionCountryId > 0 AND ${inYear}
			GROUP BY regionCountryId HAVING SUM(pixelsPainted) > 0
			ORDER BY pixels DESC, countryId
		`),
		prisma.$queryRaw<{ joined: unknown; droplets: unknown }[]>(Prisma.sql`
			SELECT COUNT(DISTINCT eventId) AS joined, COALESCE(SUM(droplets), 0) AS droplets
			FROM GameEventAward WHERE userId = ${userId} AND createdAt >= ${from} AND createdAt < ${to}
		`),
		prisma.$queryRaw<{ total: unknown }[]>(Prisma.sql`
			SELECT COALESCE(SUM(amount), 0) AS total FROM AllianceLedger
			WHERE userId = ${userId} AND kind = 'donate' AND createdAt >= ${from} AND createdAt < ${to}
		`),
		prisma.streakClaim.aggregate({ where: { userId, createdAt: { gte: from, lt: to } }, _sum: { droplets: true } }),
		prisma.friendship.count({ where: { status: "accepted", acceptedAt: { gte: from, lt: to }, OR: [{ requesterId: userId }, { addresseeId: userId }] } }),
		prisma.user.findUnique({ where: { id: userId }, select: { name: true, nickname: true, alliance: { select: { id: true, name: true } } } })
	]);

	const world = await worldRecords(prisma, year, from, to);
	const perDay = days.map(row => ({ date: String(row.day), pixels: Number(row.pixels) }));
	let pixels = 0;
	let bestDay: { date: string; pixels: number } | null = null;
	const months = Array.from({ length: 12 }, () => 0);
	for (const day of perDay) {
		pixels += day.pixels;
		if (bestDay === null || day.pixels > bestDay.pixels) bestDay = day;
		months[Number(day.date.slice(5, 7)) - 1]! += day.pixels;
	}
	const busiest = months.indexOf(Math.max(...months));

	let rank: number | null = null;
	let rankedPlayers: number | null = null;
	if (pixels > 0) {
		const sorted = await yearTotals(prisma, year, from, to);
		// Players with more pixels that year, plus one.
		let low = 0;
		let high = sorted.length;
		while (low < high) {
			const middle = (low + high) >> 1;
			if (sorted[middle]! > pixels) low = middle + 1;
			else high = middle;
		}
		rank = low + 1;
		// The kept list can be up to an hour old: it never counts fewer players than the rank itself.
		rankedPlayers = Math.max(sorted.length, rank);
	}

	return {
		year,
		name: user?.nickname || user?.name || "",
		pixels,
		activeDays: perDay.length,
		/** Pixels per painted UTC day, oldest first (the year's calendar); days without a pixel are left out. */
		days: perDay,
		bestDay,
		longestStreak: longestRun(perDay.map(day => day.date)),
		/** 1 to 12, or null in a year without a pixel. */
		busiestMonth: pixels > 0 ? { month: busiest + 1, pixels: months[busiest]! } : null,
		/** Pixels per month, January first. */
		months,
		topRegions: cities.map(row => ({
			cityId: row.cityId,
			name: row.name ?? "-",
			countryCode: countryOf.get(row.countryId ?? 0)?.code ?? null,
			/** The centre of the city, for a picture of the canvas there; null for a region that is gone. */
			latitude: row.latitude === null ? null : Number(row.latitude),
			longitude: row.longitude === null ? null : Number(row.longitude),
			pixels: Number(row.pixels)
		})),
		topCountries: countries.slice(0, 5)
			.map(row => ({ countryId: row.countryId, name: countryOf.get(row.countryId)?.name ?? "-", code: countryOf.get(row.countryId)?.code ?? null, pixels: Number(row.pixels) })),
		countries: countries.length,
		/** The rank among all players by pixels of that year, or null without a pixel. */
		rank,
		/** How many players painted that year (the size of the ranking), or null without a pixel. */
		rankedPlayers,
		events: { joined: Number(awards[0]?.joined ?? 0), droplets: Number(awards[0]?.droplets ?? 0) },
		/** The alliance the player is in NOW, and the droplets given to treasuries that year. */
		alliance: user?.alliance ? { id: user.alliance.id, name: user.alliance.name } : null,
		donated: Math.max(0, Number(donated[0]?.total ?? 0)),
		streakDroplets: streakPaid._sum.droplets ?? 0,
		friendsMade: friends,
		/** The whole canvas's records of that year, the same for every player. */
		world,
		/** The player painted on the canvas's busiest day. */
		onBusiestDay: world.busiestDay !== null && perDay.some(day => day.date === world.busiestDay!.date)
	};
}
