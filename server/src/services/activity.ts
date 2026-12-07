import { PrismaClient } from "@prisma/client";
import { liveStreamCount, liveUserCount } from "./live.js";

/**
 * Activity over time for the staff activity page (GET /admin/stats/activity):
 * painters per day from the day buckets of UserRegionStatsDaily (the whole
 * history), painters per hour from the paint log (PaintEvent, which the
 * anti-bot layer writes and keeps ANTIBOT_LOG_DAYS days), and players online
 * from OnlineSample, one row every five minutes written here.
 */

export const ONLINE_SAMPLE_INTERVAL_MS = 5 * 60 * 1000;
/** Samples older than this are dropped. */
export const ONLINE_SAMPLE_KEEP_DAYS = 90;
/** The hourly chart and the online chart go back this far. */
export const ACTIVITY_HOURS_DAYS = 30;
/** How long one answer is kept: the two GROUP BY reads are not cheap. */
export const ACTIVITY_CACHE_MS = 5 * 60 * 1000;

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

export interface ActivityDay {
	/** UTC day, YYYY-MM-DD. */
	date: string;
	painters: number;
	pixels: number;
}

export interface ActivityHour {
	/** Start of the UTC hour, ISO-8601. */
	hour: string;
	painters: number;
	pixels: number;
}

export interface ActivityOnline {
	/** Start of the UTC hour, ISO-8601. */
	hour: string;
	/** Most signed-in players with the page open at one sample of the hour. */
	players: number;
	/** Most open live streams (tabs) at one sample of the hour. */
	streams: number;
}

export interface Activity {
	generatedAt: string;
	days: ActivityDay[];
	hours: ActivityHour[];
	online: ActivityOnline[];
	/** Right now, from this server process. */
	onlineNow: { players: number; streams: number };
}

/** Writes one sample of the players online and drops the samples past the keep time. */
export async function recordOnlineSample(prisma: PrismaClient, now = new Date()): Promise<void> {
	await prisma.onlineSample.create({ data: { at: now, players: liveUserCount(), streams: liveStreamCount() } });
	await prisma.onlineSample.deleteMany({ where: { at: { lt: new Date(now.getTime() - ONLINE_SAMPLE_KEEP_DAYS * DAY_MS) } } });
}

let cached: { at: number; value: Omit<Activity, "onlineNow"> } | null = null;
let loading: Promise<Omit<Activity, "onlineNow">> | null = null;

/** Tests: forget the kept answer. */
export function resetActivityCache(): void {
	cached = null;
}

async function load(prisma: PrismaClient, now: Date): Promise<Omit<Activity, "onlineNow">> {
	const since = new Date(now.getTime() - ACTIVITY_HOURS_DAYS * DAY_MS);
	const [days, hours, online] = await Promise.all([
		prisma.$queryRaw<{ date: Date; painters: unknown; pixels: unknown }[]>`
			SELECT date, COUNT(DISTINCT userId) AS painters, COALESCE(SUM(pixelsPainted), 0) AS pixels
			FROM UserRegionStatsDaily
			WHERE pixelsPainted > 0
			GROUP BY date
			ORDER BY date`,
		prisma.$queryRaw<{ bucket: unknown; painters: unknown; pixels: unknown }[]>`
			SELECT FLOOR(UNIX_TIMESTAMP(createdAt) / 3600) AS bucket, COUNT(DISTINCT userId) AS painters, COALESCE(SUM(pixels), 0) AS pixels
			FROM PaintEvent
			WHERE createdAt >= ${since}
			GROUP BY bucket
			ORDER BY bucket`,
		prisma.$queryRaw<{ bucket: unknown; players: unknown; streams: unknown }[]>`
			SELECT FLOOR(UNIX_TIMESTAMP(at) / 3600) AS bucket, MAX(players) AS players, MAX(streams) AS streams
			FROM OnlineSample
			WHERE at >= ${since}
			GROUP BY bucket
			ORDER BY bucket`
	]);
	const hourOf = (bucket: unknown) => new Date(Number(bucket) * HOUR_MS)
		.toISOString();
	return {
		generatedAt: now.toISOString(),
		days: days.map(row => ({
			date: row.date.toISOString()
				.slice(0, 10),
			painters: Number(row.painters),
			pixels: Number(row.pixels)
		})),
		hours: hours.map(row => ({ hour: hourOf(row.bucket), painters: Number(row.painters), pixels: Number(row.pixels) })),
		online: online.map(row => ({ hour: hourOf(row.bucket), players: Number(row.players), streams: Number(row.streams) }))
	};
}

/** The activity answer, kept ACTIVITY_CACHE_MS; `onlineNow` is always fresh. */
export async function getActivity(prisma: PrismaClient, now = new Date()): Promise<Activity> {
	if (!cached || now.getTime() - cached.at >= ACTIVITY_CACHE_MS) {
		loading ??= load(prisma, now)
			.then((value) => {
				cached = { at: now.getTime(), value };
				return value;
			})
			.finally(() => {
				loading = null;
			});
		await loading;
	}
	return { ...cached!.value, onlineNow: { players: liveUserCount(), streams: liveStreamCount() } };
}
