import { prisma } from "../config/database.js";

/**
 * Player badges: one milestone badge for lifetime pixels painted, and one
 * "top painter" badge for the player at the head of the all-time board.
 *
 * MILESTONES is the one list of the ladder. The site's player cards, GET /me
 * and the Discord bot's GET /bot/badges all take it from here; to extend the
 * ladder, add a number.
 */
export const MILESTONES: readonly number[] = [
	1000,
	10_000,
	100_000,
	500_000,
	1_000_000,
	2_500_000,
	5_000_000,
	10_000_000,
	25_000_000,
	50_000_000,
	100_000_000
];

/** The highest milestone a lifetime pixel count has reached, or null. */
export function milestoneFor(pixelsPainted: number): number | null {
	let reached: number | null = null;
	for (const milestone of MILESTONES) {
		if (pixelsPainted >= milestone) reached = milestone;
	}
	return reached;
}

/** How long the top painter is kept before the next look at the table. */
export const TOP_PAINTER_TTL_MS = 60_000;

let cached: { id: number | null; at: number } | null = null;
let loading: Promise<number | null> | null = null;

/**
 * The player at the head of the all-time player board (the same rule as the
 * board: role "user", at least one pixel; the lower id wins a tie), or null.
 * Kept for a minute: every player card asks for it.
 */
export async function topPainterId(now = Date.now()): Promise<number | null> {
	if (cached && now - cached.at < TOP_PAINTER_TTL_MS) return cached.id;
	loading ??= prisma.user.findFirst({
		where: { role: "user", pixelsPainted: { gt: 0 } },
		orderBy: [{ pixelsPainted: "desc" }, { id: "asc" }],
		select: { id: true }
	})
		.then((user) => {
			cached = { id: user?.id ?? null, at: Date.now() };
			return cached.id;
		})
		.finally(() => {
			loading = null;
		});
	return await loading;
}

/** Tests: forget the kept top painter. */
export function resetBadgeCache(): void {
	cached = null;
}

export interface BadgeFields {
	/** The highest milestone reached (a number of MILESTONES); left out below the first. */
	milestone?: number;
	/** Present (true) only for the top painter. */
	topPainter?: true;
}

/** The badge fields of one player card. `pixelsPainted` is the LIFETIME count. */
export function badgeFields(userId: number, pixelsPainted: number, topId: number | null): BadgeFields {
	const milestone = milestoneFor(pixelsPainted);
	return {
		...(milestone !== null && { milestone }),
		...(topId !== null && userId === topId && { topPainter: true as const })
	};
}
