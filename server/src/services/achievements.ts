import { Prisma, type PrismaClient } from "@prisma/client";
import { NotificationService } from "./notification.js";
import { syncStreak } from "./streak.js";

/**
 * Achievements with tiers (routes/users.ts). ACHIEVEMENTS is the one
 * catalogue; every kind is counted from data the game already keeps, and a
 * reached tier is stored once in UserAchievement (migration
 * 20261215000000_profiles_social) so it keeps its date and is announced
 * once. No droplets are paid.
 *
 * Nothing here runs in the paint path: evaluateAchievements is called when a
 * profile is opened and after a friend or streak action.
 *
 * The milestone badges of services/badges.ts are separate and unchanged.
 */

export const TIER_NAMES = ["bronze", "silver", "gold", "platinum", "diamond"] as const;

export interface AchievementKind {
	code: string;
	/** English name, for the unlock notification. */
	name: string;
	/** What has to be reached for tier 1, 2, ... (ascending). */
	tiers: readonly number[];
}

export const ACHIEVEMENTS: readonly AchievementKind[] = [
	{ code: "pixels", name: "Painter", tiers: [1000, 10_000, 100_000, 1_000_000, 10_000_000] },
	{ code: "streak", name: "Daily streak", tiers: [3, 7, 30, 100, 365] },
	{ code: "days", name: "Days active", tiers: [7, 30, 100, 365] },
	{ code: "regions", name: "Explorer", tiers: [3, 10, 30, 100] },
	{ code: "events", name: "Events joined", tiers: [1, 5, 15, 40] },
	{ code: "event-wins", name: "Event wins", tiers: [1, 5, 15] },
	{ code: "donations", name: "Alliance donor", tiers: [1000, 10_000, 50_000, 250_000] },
	{ code: "friends", name: "Friends", tiers: [1, 5, 15, 50] },
	{ code: "templates", name: "Template maker", tiers: [1, 3, 10] },
	{ code: "colors", name: "Palette", tiers: [8, 16, 32, 64] },
	{ code: "color-master", name: "Colour master", tiers: [1000, 10_000, 100_000] },
	{ code: "kudos", name: "Helping hand", tiers: [1, 5, 15, 50] }
];

export type AchievementProgress = Record<string, number>;

/** Standing pixels read for the two colour achievements, at most (a cost cap). */
export const COLOR_SCAN_LIMIT = 100_000;

/** How long an evaluation asked for by another player's visit is kept. */
const VISIT_MEMO_MS = 60_000;
const VISIT_MEMO_MAX = 20_000;

/**
 * The numbers every kind is measured on:
 *   pixels      lifetime pixels (User.pixelsPainted)
 *   streak      the best daily streak
 *   days        UTC days with at least one pixel (UserRegionStats)
 *   regions     different regions painted in (UserRegionStats)
 *   events      typed events that paid the player a reward (GameEventAward)
 *   event-wins  colour clash wins and treasures found (GameEventAward)
 *   donations   droplets given to alliance treasuries (AllianceLedger)
 *   friends     accepted friendships
 *   templates   templates published to the gallery and not removed (TemplateGalleryEntry)
 *   colors      different colours among the player's standing pixels
 *   color-master the player's standing pixels in their most used colour
 *   kudos       kudos received from other players (services/kudos.ts)
 * The two colour numbers read at most COLOR_SCAN_LIMIT of the player's pixels.
 */
export async function achievementProgress(prisma: PrismaClient, userId: number, now: Date = new Date()): Promise<AchievementProgress> {
	const [user, streak, stats, awards, donated, friends, templates, colors, kudos] = await Promise.all([
		prisma.user.findUnique({ where: { id: userId }, select: { pixelsPainted: true } }),
		syncStreak(prisma, userId, now),
		prisma.$queryRaw<{ days: unknown; regions: unknown }[]>(Prisma.sql`
			SELECT COUNT(DISTINCT timePeriod) AS days, COUNT(DISTINCT IF(regionCityId > 0, regionCityId, NULL)) AS regions
			FROM UserRegionStats WHERE userId = ${userId} AND pixelsPainted > 0
		`),
		prisma.$queryRaw<{ joined: unknown; wins: unknown }[]>(Prisma.sql`
			SELECT COUNT(DISTINCT eventId) AS joined,
				COALESCE(SUM((kind = 'clash' AND refKey = 'win') OR kind = 'treasure'), 0) AS wins
			FROM GameEventAward WHERE userId = ${userId}
		`),
		prisma.$queryRaw<{ total: unknown }[]>(Prisma.sql`
			SELECT COALESCE(SUM(amount), 0) AS total FROM AllianceLedger WHERE userId = ${userId} AND kind = 'donate'
		`),
		prisma.friendship.count({ where: { status: "accepted", OR: [{ requesterId: userId }, { addresseeId: userId }] } }),
		prisma.templateGalleryEntry.count({ where: { userId, removedAt: null } }),
		prisma.$queryRaw<{ n: unknown }[]>(Prisma.sql`
			SELECT COUNT(*) AS n FROM (SELECT colorId FROM Pixel WHERE paintedBy = ${userId} AND season = 0 LIMIT ${COLOR_SCAN_LIMIT}) AS mine
			GROUP BY colorId
		`),
		prisma.kudos.count({ where: { toId: userId } })
	]);
	const perColor = colors.map(row => Number(row.n));
	return {
		pixels: Math.max(0, user?.pixelsPainted ?? 0),
		streak: streak.best,
		days: Number(stats[0]?.days ?? 0),
		regions: Number(stats[0]?.regions ?? 0),
		events: Number(awards[0]?.joined ?? 0),
		"event-wins": Number(awards[0]?.wins ?? 0),
		donations: Math.max(0, Number(donated[0]?.total ?? 0)),
		friends,
		templates,
		colors: perColor.length,
		"color-master": perColor.length > 0 ? Math.max(...perColor) : 0,
		kudos
	};
}

/** How many tiers of a kind a number reaches. */
export function tiersReached(kind: AchievementKind, value: number): number {
	return kind.tiers.filter(goal => value >= goal).length;
}

function unlockText(unlocked: { kind: AchievementKind; tier: number }[]): string {
	const one = (entry: { kind: AchievementKind; tier: number }) => `${entry.kind.name} (${TIER_NAMES[entry.tier - 1] ?? `tier ${entry.tier}`})`;
	if (unlocked.length === 1) return `You reached ${one(unlocked[0]!)}.`;
	// The highest new tier of each kind, so a first look does not list fifteen lines.
	const best = new Map<string, { kind: AchievementKind; tier: number }>();
	for (const entry of unlocked) {
		if ((best.get(entry.kind.code)?.tier ?? 0) < entry.tier) best.set(entry.kind.code, entry);
	}
	return `You reached ${[...best.values()].map(one)
		.join(", ")}.`;
}

/**
 * Stores every tier the player has reached and not stored yet, and sends ONE
 * notification for all of them. Safe to call again and at the same time: the
 * unique key (player, code, tier) lets one caller write each row, and only
 * that caller announces it. Returns the numbers it measured.
 */
export async function evaluateAchievements(prisma: PrismaClient, userId: number, now: Date = new Date()): Promise<AchievementProgress> {
	const progress = await achievementProgress(prisma, userId, now);
	const stored = await prisma.userAchievement.findMany({ where: { userId }, select: { code: true, tier: true } });
	const have = new Set(stored.map(row => `${row.code}|${row.tier}`));
	const unlocked: { kind: AchievementKind; tier: number }[] = [];
	for (const kind of ACHIEVEMENTS) {
		const reached = tiersReached(kind, progress[kind.code] ?? 0);
		for (let tier = 1; tier <= reached; tier++) {
			if (have.has(`${kind.code}|${tier}`)) continue;
			try {
				await prisma.userAchievement.create({ data: { userId, code: kind.code, tier, unlockedAt: now } });
				unlocked.push({ kind, tier });
			} catch (error) {
				// Another evaluation stored (and announces) it.
				if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")) throw error;
			}
		}
	}
	if (unlocked.length > 0) {
		try {
			await new NotificationService(prisma)
				.create(userId, "achievement", unlocked.length === 1 ? "Achievement unlocked" : "Achievements unlocked", unlockText(unlocked));
		} catch (error) {
			console.error(`[Achievements] notification for user ${userId} failed:`, error);
		}
	}
	return progress;
}

/** Evaluates without making the caller wait or fail. */
export function evaluateAchievementsLater(prisma: PrismaClient, userId: number): void {
	void evaluateAchievements(prisma, userId)
		.catch(error => console.error(`[Achievements] evaluation of user ${userId} failed:`, error));
}

const visited = new Map<number, number>();

/** Tests: forget which profiles were evaluated lately. */
export function resetAchievementMemo(): void {
	visited.clear();
}

export interface AchievementView {
	code: string;
	tiers: readonly number[];
	/** Tiers reached: 0 = locked. */
	tier: number;
	/** When the highest reached tier was stored, or null. */
	unlockedAt: string | null;
	/** The measured number; only on the player's own view. */
	progress?: number;
}

/**
 * The achievements of a profile. The owner's view is always evaluated and
 * carries the progress; another visitor's view evaluates the player at most
 * once per VISIT_MEMO_MS and shows the stored tiers only.
 */
export async function achievementsView(prisma: PrismaClient, userId: number, own: boolean): Promise<AchievementView[]> {
	let progress: AchievementProgress | null = null;
	const last = visited.get(userId);
	if (own || last === undefined || Date.now() - last >= VISIT_MEMO_MS) {
		if (visited.size >= VISIT_MEMO_MAX) visited.clear();
		visited.set(userId, Date.now());
		progress = await evaluateAchievements(prisma, userId);
	}
	const rows = await prisma.userAchievement.findMany({ where: { userId }, select: { code: true, tier: true, unlockedAt: true } });
	return ACHIEVEMENTS.map((kind) => {
		const mine = rows.filter(row => row.code === kind.code && row.tier <= kind.tiers.length);
		const top = mine.toSorted((a, b) => b.tier - a.tier)[0];
		return {
			code: kind.code,
			tiers: kind.tiers,
			tier: top?.tier ?? 0,
			unlockedAt: top?.unlockedAt.toISOString() ?? null,
			...(own && progress && { progress: progress[kind.code] ?? 0 })
		};
	});
}
