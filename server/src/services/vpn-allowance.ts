import { Prisma, PrismaClient } from "@prisma/client";

type Db = PrismaClient | Prisma.TransactionClient;

/**
 * Accounts that staff let paint from an address on the VPN list, for players
 * whose provider blocks the site. Only the list is skipped: account bans,
 * the addresses of banned players and BLOCK_TOR still apply.
 */
export async function isVpnAllowed(db: Db, userId: number): Promise<boolean> {
	return await db.vpnAllowance.count({ where: { userId } }) > 0;
}

/** Answers false when nothing changed. */
export async function setVpnAllowed(db: Db, actorId: number, userId: number, allowed: boolean): Promise<boolean> {
	if (!allowed) return (await db.vpnAllowance.deleteMany({ where: { userId } })).count > 0;
	return (await db.vpnAllowance.createMany({ data: [{ userId, allowedById: actorId }], skipDuplicates: true })).count > 0;
}
