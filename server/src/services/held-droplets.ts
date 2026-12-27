import { Prisma, PrismaClient } from "@prisma/client";
import { isStaffRole } from "../utils/roles.js";
import { isLinkedAccount, requireLinkedForSocial } from "./link.js";
import { emitToUser } from "./live.js";
import { NotificationService } from "./notification.js";

/**
 * Event droplets of accounts that are not linked (REQUIRE_LINKED_FOR_SOCIAL):
 * they are written down instead of paid, so alt accounts cannot collect extra
 * shares. The event sweep (index.ts, every 30 s) pays them out once the
 * account is linked, whichever way it was, or once the rule is off.
 */

type Db = PrismaClient | Prisma.TransactionClient;

/** The line a payout notice adds while its droplets are held. */
export const HELD_LINE = "**On hold** Link your account to receive these droplets.";

/** Which of these accounts are neither linked nor staff. */
async function notLinked(db: Db, userIds: number[]): Promise<Set<number>> {
	if (userIds.length === 0) return new Set();
	const [users, forms] = await Promise.all([
		db.user.findMany({ where: { id: { in: userIds } }, select: { id: true, role: true, emailVerified: true, discordUserId: true } }),
		db.userLink.findMany({ where: { userId: { in: userIds } }, select: { userId: true } })
	]);
	const formLinked = new Set(forms.map(form => form.userId));
	return new Set(users.filter(user => !isStaffRole(user.role) && !isLinkedAccount(user, formLinked.has(user.id)))
		.map(user => user.id));
}

/** Pays event droplets, or holds them for an account that must link first. Call inside the payout transaction. */
export async function payEventDroplets(tx: Prisma.TransactionClient, eventId: number, payouts: { userId: number; droplets: number }[]): Promise<void> {
	const due = payouts.filter(payout => payout.droplets > 0);
	if (due.length === 0) return;
	const waiting = requireLinkedForSocial() ? await notLinked(tx, [...new Set(due.map(payout => payout.userId))]) : new Set<number>();
	const held = due.filter(payout => waiting.has(payout.userId));
	if (held.length > 0) {
		await tx.heldDroplets.createMany({ data: held.map(({ userId, droplets }) => ({ userId, eventId, droplets })) });
	}
	// In id order, so two transactions never wait for each other's rows.
	for (const { userId, droplets } of due.filter(payout => !waiting.has(payout.userId))
		.toSorted((a, b) => a.userId - b.userId)) {
		await tx.user.update({ where: { id: userId }, data: { droplets: { increment: droplets } } });
	}
}

/** The players whose droplets of this event are still held. */
export async function heldPlayers(db: Db, eventId: number): Promise<Set<number>> {
	const rows = await db.heldDroplets.findMany({ where: { eventId, paidAt: null }, select: { userId: true }, distinct: ["userId"] });
	return new Set(rows.map(row => row.userId));
}

/** Everything held for one account. */
export async function heldTotal(db: Db, userId: number): Promise<number> {
	const sum = await db.heldDroplets.aggregate({ where: { userId, paidAt: null }, _sum: { droplets: true } });
	return sum._sum.droplets ?? 0;
}

/** Pays what is held for accounts that are linked by now. */
export async function releaseHeldDroplets(prisma: PrismaClient): Promise<void> {
	const rows = await prisma.heldDroplets.findMany({ where: { paidAt: null }, select: { userId: true }, distinct: ["userId"] });
	if (rows.length === 0) return;
	const userIds = rows.map(row => row.userId);
	const waiting = requireLinkedForSocial() ? await notLinked(prisma, userIds) : new Set<number>();
	for (const userId of userIds) {
		if (waiting.has(userId)) continue;
		try {
			const paid = await prisma.$transaction(async (tx) => {
				// The row locks make a second sweep wait, and then find nothing.
				const held = await tx.$queryRaw<{ id: number; droplets: number }[]>(
					Prisma.sql`SELECT id, droplets FROM HeldDroplets WHERE userId = ${userId} AND paidAt IS NULL FOR UPDATE`
				);
				const total = held.reduce((sum, row) => sum + row.droplets, 0);
				if (total === 0) return 0;
				await tx.heldDroplets.updateMany({ where: { id: { in: held.map(row => row.id) } }, data: { paidAt: new Date() } });
				await tx.user.update({ where: { id: userId }, data: { droplets: { increment: total } } });
				return total;
			}, { isolationLevel: "ReadCommitted" });
			if (paid === 0) continue;
			await new NotificationService(prisma)
				.create(userId, "event", "Your event droplets are here", `The **${paid.toLocaleString()} droplets** held from events are in your balance now.`);
			// The open page reads the profile again: the balance changed.
			emitToUser(userId, "link");
		} catch (error) {
			console.error(`[HeldDroplets] paying user ${userId} failed:`, error);
		}
	}
}
