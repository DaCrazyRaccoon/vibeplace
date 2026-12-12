import { Prisma, type PrismaClient } from "@prisma/client";
import { accountCooldownMs } from "../config/cooldown.js";
import { calculateChargeRecharge } from "../utils/charges.js";
import { effectiveCooldownMs } from "./game-event.js";
import { liveStreakSql } from "./streak.js";

interface Row {
	currentCharges: number;
	maxCharges: number;
	chargesLastUpdatedAt: Date;
	chargesCooldownMs: number;
	emailVerified: boolean | number;
	discordUserId: string | null;
	banned: boolean | number;
	timeoutUntil: Date;
	formLinked: boolean | number | bigint;
	streakDays: number | bigint;
}

/**
 * Stores the charges a player has right now and restarts the recharge clock.
 * UserService.ban/timeout call it BEFORE they change the suspension, so the
 * charges earned up to a ban or timeout are kept and none are earned during
 * it (calculateChargeRecharge stands still while suspended).
 */
export async function settleCharges(prisma: PrismaClient, userId: number): Promise<void> {
	// The event part of the cooldown, as the paint transaction reads it.
	const cap = await effectiveCooldownMs(prisma, Number.POSITIVE_INFINITY);
	await prisma.$transaction(async tx => {
		const rows = await tx.$queryRaw<Row[]>(
			Prisma.sql`SELECT currentCharges, maxCharges, chargesLastUpdatedAt, chargesCooldownMs, emailVerified, discordUserId, banned, timeoutUntil, EXISTS (SELECT 1 FROM UserLink WHERE UserLink.userId = User.id) AS formLinked, ${liveStreakSql()} AS streakDays FROM User WHERE id = ${userId} LIMIT 1 FOR UPDATE`
		);
		const u = rows[0];
		if (!u) return;
		const cooldownMs = Math.min(cap, accountCooldownMs(u.chargesCooldownMs, Boolean(Number(u.emailVerified)) || Boolean(Number(u.formLinked)), u.discordUserId != null, Number(u.streakDays)));
		const charges = calculateChargeRecharge(u.currentCharges, u.maxCharges, u.chargesLastUpdatedAt || new Date(), cooldownMs, u);
		await tx.$executeRaw(Prisma.sql`UPDATE User SET currentCharges = ${charges}, chargesLastUpdatedAt = ${new Date()} WHERE id = ${userId}`);
	});
}
