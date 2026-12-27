import { Prisma, type PrismaClient } from "@prisma/client";

/**
 * Daily streak (routes/users.ts): days in a row on which the player painted
 * at least one pixel, by UTC day. Tables UserStreak and StreakClaim
 * (migration 20261215000000_profiles_social).
 *
 * The paint path is not touched: a day counts when UserRegionStats (the day
 * buckets the paint transaction writes) holds pixels for it, and the
 * UserStreak row is brought up to date when it is read. A missed day sets
 * the shown streak to 0; the row keeps the last run until the next paint.
 *
 * This file imports no other service (services/user.ts reads it for GET /me).
 */

/** Droplets of a claim on streak day `n`: STREAK_REWARD_STEP x min(n, STREAK_REWARD_DAYS). */
export const STREAK_REWARD_STEP = 50;
export const STREAK_REWARD_DAYS = 7;
/** How long "nothing painted since the last look" is kept for GET /me. */
const QUIET_MEMO_MS = 15_000;
const QUIET_MEMO_MAX = 20_000;

const DAY_MS = 24 * 60 * 60 * 1000;

type Db = PrismaClient | Prisma.TransactionClient;

/** A refusal with its own status and text; the routes answer `{ error, status }`. */
export class SocialError extends Error {
	constructor(message: string, readonly status: 400 | 403 | 404 | 409 | 429) {
		super(message);
		this.name = "SocialError";
	}
}

/** The UTC day of a date, "YYYY-MM-DD". */
export function dayKey(date: Date = new Date()): string {
	return date.toISOString()
		.slice(0, 10);
}

function dayStart(key: string): Date {
	return new Date(`${key}T00:00:00.000Z`);
}

export function previousDay(key: string): string {
	return dayKey(new Date(dayStart(key)
		.getTime() - DAY_MS));
}

export function streakReward(streakDay: number): number {
	return STREAK_REWARD_STEP * Math.min(STREAK_REWARD_DAYS, Math.max(1, Math.floor(streakDay)));
}

/** The rewards of streak days 1 to STREAK_REWARD_DAYS (every later day pays the last one). */
export const STREAK_REWARDS: readonly number[] = Array.from({ length: STREAK_REWARD_DAYS }, (_, index) => streakReward(index + 1));

export interface StreakState {
	current: number;
	best: number;
	/** The last day counted, or null before the first. */
	lastDay: string | null;
}

/** Counts painted days (ascending, all after `state.lastDay`) into the streak. */
export function advanceStreak(state: StreakState, days: readonly string[]): StreakState {
	let { current, best, lastDay } = state;
	for (const day of days) {
		if (lastDay !== null && day <= lastDay) continue;
		current = lastDay !== null && previousDay(day) === lastDay ? current + 1 : 1;
		best = Math.max(best, current);
		lastDay = day;
	}
	return { current, best, lastDay };
}

/** The longest run of consecutive days in an ascending list of days. */
export function longestRun(days: readonly string[]): number {
	return advanceStreak({ current: 0, best: 0, lastDay: null }, days).best;
}

/** The UTC days after `after` on which the player painted, ascending. */
async function paintedDaysAfter(db: Db, userId: number, after: string | null): Promise<string[]> {
	const rows = await db.$queryRaw<{ day: string }[]>(Prisma.sql`
		SELECT DATE_FORMAT(timePeriod, '%Y-%m-%d') AS day
		FROM UserRegionStats
		WHERE userId = ${userId} ${after === null ? Prisma.empty : Prisma.sql`AND timePeriod > ${dayStart(after)}`}
		GROUP BY timePeriod
		HAVING SUM(pixelsPainted) > 0
		ORDER BY timePeriod
	`);
	return rows.map(row => String(row.day));
}

const quiet = new Map<number, { at: number; lastDay: string | null }>();

/** Tests: forget what GET /me kept. */
export function resetStreakMemo(): void {
	quiet.clear();
}

/**
 * The stored streak, after counting every painted day since the last look.
 * Two calls at once write the same row from the same days. `relaxed` (GET
 * /me) skips the day query for QUIET_MEMO_MS after one that found nothing.
 */
export async function syncStreak(db: Db, userId: number, now: Date = new Date(), relaxed = false): Promise<StreakState> {
	const row = await db.userStreak.findUnique({ where: { userId } });
	const state: StreakState = row ? { current: row.current, best: row.best, lastDay: row.lastDay } : { current: 0, best: 0, lastDay: null };
	// Today is counted: no later day exists.
	if (state.lastDay === dayKey(now)) return state;
	if (relaxed) {
		const kept = quiet.get(userId);
		if (kept && kept.lastDay === state.lastDay && Date.now() - kept.at < QUIET_MEMO_MS) return state;
	}
	const days = await paintedDaysAfter(db, userId, state.lastDay);
	if (days.length === 0) {
		if (quiet.size >= QUIET_MEMO_MAX) quiet.clear();
		quiet.set(userId, { at: Date.now(), lastDay: state.lastDay });
		return state;
	}
	quiet.delete(userId);
	const next = advanceStreak(state, days);
	const data = { current: next.current, best: next.best, lastDay: next.lastDay! };
	try {
		await db.userStreak.upsert({ where: { userId }, create: { userId, ...data }, update: data });
	} catch (error) {
		// Another call wrote the same row from the same days first.
		if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")) throw error;
	}
	return next;
}

/**
 * SQL for the live streak of the User row in scope, as shownStreak counts it
 * from the stored row (0 once a day was missed). For the recharge interval
 * (config/cooldown.ts): the row is as fresh as the player's last GET /me.
 */
export function liveStreakSql(now: Date = new Date()): Prisma.Sql {
	return Prisma.sql`COALESCE((SELECT UserStreak.current FROM UserStreak WHERE UserStreak.userId = User.id AND UserStreak.lastDay >= ${previousDay(dayKey(now))}), 0)`;
}

/** The same number for one player, from the stored row. */
export async function liveStreakDays(db: Db, userId: number, now: Date = new Date()): Promise<number> {
	const row = await db.userStreak.findUnique({ where: { userId } });
	return row ? shownStreak(row, now).current : 0;
}

/** The streak as other players see it: a run that ended before yesterday is over. */
export function shownStreak(state: StreakState, now: Date = new Date()): { current: number; best: number } {
	const today = dayKey(now);
	const alive = state.lastDay === today || state.lastDay === previousDay(today);
	return { current: alive ? state.current : 0, best: state.best };
}

export interface StreakView {
	current: number;
	best: number;
	paintedToday: boolean;
	claimedToday: boolean;
	/** Droplets of the next claim the player can make (today's, or tomorrow's once claimed). */
	nextReward: number;
	/** Droplets of streak days 1 to 7. */
	rewards: readonly number[];
	/** When the UTC day ends. */
	resetsAt: string;
}

/** The streak of GET /me. */
export async function streakView(db: Db, userId: number, now: Date = new Date(), relaxed = false): Promise<StreakView> {
	const state = await syncStreak(db, userId, now, relaxed);
	const today = dayKey(now);
	const { current, best } = shownStreak(state, now);
	const paintedToday = state.lastDay === today;
	const claimedToday = paintedToday
		&& await db.streakClaim.findUnique({ where: { userId_day: { userId, day: today } }, select: { id: true } }) !== null;
	return {
		current,
		best,
		paintedToday,
		claimedToday,
		nextReward: streakReward(paintedToday && !claimedToday ? current : current + 1),
		rewards: STREAK_REWARDS,
		resetsAt: new Date(dayStart(today)
			.getTime() + DAY_MS)
			.toISOString()
	};
}

/**
 * Pays today's streak reward once. The StreakClaim row and the droplets
 * commit together under the user row lock; the unique key (player, day)
 * refuses a second payout.
 */
export async function claimStreak(prisma: PrismaClient, userId: number, now: Date = new Date()) {
	const today = dayKey(now);
	try {
		return await prisma.$transaction(async (tx) => {
			const [user] = await tx.$queryRaw<{ droplets: number }[]>(Prisma.sql`SELECT droplets FROM User WHERE id = ${userId} LIMIT 1 FOR UPDATE`);
			if (!user) {
				throw new SocialError("User not found", 404);
			}
			const state = await syncStreak(tx, userId, now);
			if (state.lastDay !== today) {
				throw new SocialError("Paint a pixel today to claim", 400);
			}
			const taken = await tx.streakClaim.findUnique({ where: { userId_day: { userId, day: today } }, select: { id: true } });
			if (taken) {
				throw new SocialError("Already claimed today", 409);
			}
			const reward = streakReward(state.current);
			await tx.streakClaim.create({ data: { userId, day: today, streakDay: state.current, droplets: reward } });
			await tx.user.update({ where: { id: userId }, data: { droplets: { increment: reward } } });
			return { success: true, reward, droplets: Number(user.droplets) + reward, streak: await streakView(tx, userId, now) };
		}, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
	} catch (error) {
		if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
			throw new SocialError("Already claimed today", 409);
		}
		throw error;
	}
}

/* ---------------- Friends list privacy -------------------------------- */

export interface SocialSettings {
	showOnline: boolean;
	allowFriendRequests: boolean;
	/** Other players see the linked Discord account. */
	showDiscord: boolean;
}

export async function socialSettings(db: Db, userId: number): Promise<SocialSettings> {
	const row = await db.userSocialSettings.findUnique({ where: { userId } });
	return { showOnline: row?.showOnline ?? true, allowFriendRequests: row?.allowFriendRequests ?? true, showDiscord: row?.showDiscord ?? true };
}

/** Changes one or more switches. Anything but a boolean is refused. */
export async function setSocialSettings(prisma: PrismaClient, userId: number, body: unknown): Promise<SocialSettings> {
	const input = (body !== null && typeof body === "object" ? body : {}) as Record<string, unknown>;
	const data: Partial<SocialSettings> = {};
	for (const field of ["showOnline", "allowFriendRequests", "showDiscord"] as const) {
		if (input[field] === undefined) continue;
		if (typeof input[field] !== "boolean") {
			throw new SocialError(`${field} must be true or false`, 400);
		}
		data[field] = input[field];
	}
	if (Object.keys(data).length === 0) {
		throw new SocialError("Nothing to change", 400);
	}
	await prisma.userSocialSettings.upsert({ where: { userId }, create: { userId, ...data }, update: data });
	return await socialSettings(prisma, userId);
}

/** What GET /me adds: the caller's streak and friends list switches. */
export async function meSocialFields(prisma: PrismaClient, userId: number): Promise<{ streak: StreakView; social: SocialSettings }> {
	try {
		const [streak, social] = await Promise.all([streakView(prisma, userId, new Date(), true), socialSettings(prisma, userId)]);
		return { streak, social };
	} catch (error) {
		// The profile never fails for its extras.
		console.error(`[Streak] reading the streak of user ${userId} failed:`, error);
		const now = new Date();
		return {
			streak: {
				current: 0, best: 0, paintedToday: false, claimedToday: false, nextReward: streakReward(1), rewards: STREAK_REWARDS, resetsAt: new Date(dayStart(dayKey(now))
					.getTime() + DAY_MS)
					.toISOString() 
			},
			social: { showOnline: true, allowFriendRequests: true, showDiscord: true }
		};
	}
}
