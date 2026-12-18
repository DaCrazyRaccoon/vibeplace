/**
 * Alliance levels (no imports: alliance-additions.ts and alliance-social.ts
 * both read this). The level comes from the lifetime pixels of the alliance
 * and is never stored. A level only adds benefits: a discount on the
 * treasury prices and, at the top level, double payback and a crest.
 */

/** Lifetime pixels an alliance needs for level 1, 2, ... 10. */
export const ALLIANCE_LEVELS: readonly number[] = [0, 10_000, 50_000, 150_000, 400_000, 1_000_000, 2_500_000, 5_000_000, 10_000_000, 25_000_000];
/** Treasury discount per level above 1, in percent, and its cap. */
export const LEVEL_DISCOUNT_STEP = 5;
export const LEVEL_DISCOUNT_MAX = 40;

/** The top level: double payback (HQ and held regions) and a crest by the name. */
export const TOP_LEVEL = ALLIANCE_LEVELS.length;
export const TOP_LEVEL_PAYBACK = 2;

/** How many times the normal payback a level earns. */
export function paybackMultiplier(level: number): number {
	return level >= TOP_LEVEL ? TOP_LEVEL_PAYBACK : 1;
}

/** The level (1 to 10) of an alliance with this many lifetime pixels. */
export function allianceLevel(pixels: number): number {
	let level = 1;
	for (const [index, threshold] of ALLIANCE_LEVELS.entries()) {
		if (pixels >= threshold) level = index + 1;
	}
	return level;
}

/** The treasury discount of a level, in percent. */
export function levelDiscount(level: number): number {
	return Math.min(LEVEL_DISCOUNT_MAX, Math.max(0, level - 1) * LEVEL_DISCOUNT_STEP);
}

/** A treasury price at this level: the base price less the discount, a whole number. */
export function discountedCost(base: number, level: number): number {
	return Math.ceil((base * (100 - levelDiscount(level))) / 100);
}

/** What the clients show: the level, where the next one starts and the discount. */
export function levelView(pixels: number) {
	const level = allianceLevel(pixels);
	return {
		level,
		levelStart: ALLIANCE_LEVELS[level - 1]!,
		nextLevelAt: ALLIANCE_LEVELS[level] ?? null,
		discountPercent: levelDiscount(level),
		paybackMultiplier: paybackMultiplier(level),
		levels: ALLIANCE_LEVELS.map((pixelsNeeded, index) => ({
			level: index + 1,
			pixels: pixelsNeeded,
			discountPercent: levelDiscount(index + 1),
			paybackMultiplier: paybackMultiplier(index + 1),
			crest: index + 1 >= TOP_LEVEL
		}))
	};
}
