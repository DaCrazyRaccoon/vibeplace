import type { PrismaClient } from "@prisma/client";
import { currentQuietFactor, QUIET_BOOST_PLAYERS, quietFactorFor, setQuietFactor } from "../config/cooldown.js";
import { settleCharges } from "./charge-freeze.js";
import { emitToAll, liveUserCount } from "./live.js";

/** How often the count of players online is read again. */
export const QUIET_BOOST_INTERVAL_MS = 30_000;
/** Players whose charges are settled when the multiplier changes, at most. */
const SETTLE_LIMIT = 500;
/** Only players who changed their charges this recently can still be recharging. */
const SETTLE_WINDOW_MS = 12 * 60 * 60 * 1000;

/**
 * Quiet-server boost (config/cooldown.ts): reads the players online and sets
 * the multiplier every recharge uses. Charges are worked out from the time
 * since the last change at ONE interval, so before the multiplier moves the
 * charges of every player still recharging are stored at the old one:
 * nobody gains or loses charges for time that already passed.
 */
export async function refreshQuietBoost(prisma: PrismaClient): Promise<void> {
	if (QUIET_BOOST_PLAYERS <= 0) return;
	const next = quietFactorFor(liveUserCount());
	if (next === currentQuietFactor()) return;
	try {
		const rows = await prisma.$queryRaw<{ id: number }[]>`
			SELECT id FROM User
			WHERE currentCharges < maxCharges AND banned = false
				AND chargesLastUpdatedAt > ${new Date(Date.now() - SETTLE_WINDOW_MS)}
			ORDER BY chargesLastUpdatedAt DESC
			LIMIT ${SETTLE_LIMIT}
		`;
		for (const row of rows) await settleCharges(prisma, row.id);
	} finally {
		setQuietFactor(next);
		// Open pages read /me again: their recharge clock runs on the new interval.
		emitToAll("cooldown");
	}
}

/** Starts the timer; the first read comes right away. */
export function startQuietBoost(prisma: PrismaClient): NodeJS.Timeout {
	const run = () => {
		refreshQuietBoost(prisma)
			.catch(error => console.error("[QuietBoost] refresh failed:", error));
	};
	run();
	return setInterval(run, QUIET_BOOST_INTERVAL_MS);
}
