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

/** The account's own recharge interval, before any event (services/game-event.ts effectiveCooldownMs). */
export function accountCooldownMs(storedMs: number, emailVerified: boolean, discordLinked: boolean): number {
	return Math.min(storedMs, verifiedCooldownCapMs(emailVerified, discordLinked));
}
