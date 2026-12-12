/** A ban or timeout stops the recharge: no charges are gained while it lasts. */
export interface ChargeSuspension {
	banned: boolean | number;
	timeoutUntil: Date | null;
}

/**
 * The charges a player has now. While banned or timed out the stored value
 * stands still. After a timeout that ran out by itself, the recharge counts
 * from its end (UserService.ban/timeout store the charges and restart the
 * clock on every other change, see services/charge-freeze.ts).
 */
export function calculateChargeRecharge(currentCharges: number, maxCharges: number, lastUpdate: Date, cooldownMs: number, suspension?: ChargeSuspension): number {
	if (currentCharges >= maxCharges) {
		return currentCharges;
	}

	const now = Date.now();
	let since = lastUpdate.getTime();
	if (suspension) {
		const timeoutEnd = suspension.timeoutUntil ? suspension.timeoutUntil.getTime() : 0;
		if (Boolean(Number(suspension.banned)) || timeoutEnd > now) {
			return currentCharges;
		}
		since = Math.max(since, timeoutEnd);
	}

	const timeSinceLastUpdate = now - since;
	const chargesGenerated = timeSinceLastUpdate / cooldownMs;

	return Math.min(maxCharges, currentCharges + chargesGenerated);
}
