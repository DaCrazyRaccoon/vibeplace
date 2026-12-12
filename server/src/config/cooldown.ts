import { envNumber } from "./env.js";

/**
 * Faster recharge for accounts that proved who they are. Each is the recharge
 * interval in milliseconds for such an account; unset or 0 = no special
 * interval. A player gets the fastest interval that applies to them: the one
 * stored on the account (COOLDOWN_MS at registration, or a Discord role) or
 * one of these, so these never slow anyone down.
 */
export const EMAIL_VERIFIED_COOLDOWN_MS = envNumber("EMAIL_VERIFIED_COOLDOWN_MS", 0, 1);
export const DISCORD_LINKED_COOLDOWN_MS = envNumber("DISCORD_LINKED_COOLDOWN_MS", 0, 1);

/** The fastest verified interval the account has a right to; Infinity = none. */
export function verifiedCooldownCapMs(emailVerified: boolean, discordLinked: boolean, emailMs = EMAIL_VERIFIED_COOLDOWN_MS, discordMs = DISCORD_LINKED_COOLDOWN_MS): number {
	return Math.min(
		emailVerified && emailMs > 0 ? emailMs : Number.POSITIVE_INFINITY,
		discordLinked && discordMs > 0 ? discordMs : Number.POSITIVE_INFINITY
	);
}

/**
 * Quiet-server boost: the fewer players online, the faster everyone
 * recharges. QUIET_BOOST_PLAYERS is the count of players online at which the
 * boost is gone (0 = no boost at all); alone on the server the interval is
 * multiplied by QUIET_BOOST_FACTOR, and it eases back to 1 in steps of 5%.
 */
export const QUIET_BOOST_PLAYERS = envNumber("QUIET_BOOST_PLAYERS", 0, 0);
export const QUIET_BOOST_FACTOR = Math.min(1, envNumber("QUIET_BOOST_FACTOR", 0.5, 0.1));
/**
 * Streak boost: each day of the daily streak (services/streak.ts) takes
 * STREAK_BOOST_PERCENT off the interval, up to STREAK_BOOST_MAX_DAYS days.
 * 0 = no boost.
 */
export const STREAK_BOOST_PERCENT = Math.min(50, envNumber("STREAK_BOOST_PERCENT", 0, 0));
export const STREAK_BOOST_MAX_DAYS = envNumber("STREAK_BOOST_MAX_DAYS", 6, 1);
/** The two boosts together never bring an interval under this (events can). */
export const BOOST_FLOOR_MS = envNumber("BOOST_FLOOR_MS", 5000, 1);

/** The quiet-server multiplier for a count of players online: QUIET_BOOST_FACTOR to 1. */
export function quietFactorFor(online: number, players = QUIET_BOOST_PLAYERS, fastest = QUIET_BOOST_FACTOR): number {
	if (players <= 0 || fastest >= 1) return 1;
	const share = players <= 1 ? 1 : Math.min(1, Math.max(0, (online - 1) / (players - 1)));
	return Math.round((fastest + (1 - fastest) * share) * 20) / 20;
}

/** The streak multiplier for a live streak of `days`. */
export function streakFactorFor(days: number, percent = STREAK_BOOST_PERCENT, maxDays = STREAK_BOOST_MAX_DAYS): number {
	if (percent <= 0 || days <= 0) return 1;
	return 1 - Math.min(Math.floor(days), maxDays) * percent / 100;
}

// The multiplier in force. services/quiet-boost.ts keeps it up to date; it
// stays 1 in a process that never starts that timer (tests, scripts).
let quietFactor = 1;

export function currentQuietFactor(): number {
	return quietFactor;
}

export function setQuietFactor(value: number): void {
	quietFactor = value;
}

/** An interval with both boosts applied: never under BOOST_FLOOR_MS, never slower than it was. */
export function boostedCooldownMs(intervalMs: number, streakDays: number, quiet = quietFactor, floorMs = BOOST_FLOOR_MS): number {
	const factor = quiet * streakFactorFor(streakDays);
	if (factor >= 1) return intervalMs;
	return Math.min(intervalMs, Math.max(floorMs, Math.round(intervalMs * factor)));
}

/**
 * The account's own recharge interval, before any event (services/game-event.ts
 * effectiveCooldownMs). `streakDays`: the live daily streak, 0 when unknown.
 */
export function accountCooldownMs(storedMs: number, emailVerified: boolean, discordLinked: boolean, streakDays = 0): number {
	return boostedCooldownMs(Math.min(storedMs, verifiedCooldownCapMs(emailVerified, discordLinked)), streakDays);
}
