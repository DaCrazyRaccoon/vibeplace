import { PrismaClient } from "@prisma/client";
import { NotificationService } from "./notification.js";
import { UserService } from "./user.js";

/**
 * Account deletion with a grace period. DELETE /me records the request and
 * signs the account out everywhere; signing in again before the period ends
 * cancels it; afterwards the sweep deletes the account (UserService.deleteAccount:
 * pixels stay, everything personal goes).
 *
 * ACCOUNT_DELETE_GRACE_DAYS: days to wait, default 7. 0 deletes at once.
 */
export function deleteGraceDays(): number {
	const raw = process.env["ACCOUNT_DELETE_GRACE_DAYS"];
	if (raw === undefined || raw.trim() === "") return 7;
	const days = Number(raw);
	return Number.isFinite(days) && days >= 0 ? Math.min(days, 90) : 7;
}

/** Records the request and ends every session. Returns when the account goes. */
export async function requestAccountDeletion(prisma: PrismaClient, userId: number, now = new Date()): Promise<Date> {
	await prisma.$transaction([
		prisma.user.update({ where: { id: userId }, data: { deletionRequestedAt: now } }),
		prisma.session.deleteMany({ where: { userId } })
	]);
	return new Date(now.getTime() + deleteGraceDays() * 24 * 60 * 60 * 1000);
}

/** Signing in cancels a pending request. True when there was one. */
export async function cancelAccountDeletion(prisma: PrismaClient, userId: number): Promise<boolean> {
	const changed = await prisma.user.updateMany({ where: { id: userId, deletionRequestedAt: { not: null } }, data: { deletionRequestedAt: null } });
	if (changed.count === 0) return false;
	try {
		await new NotificationService(prisma)
			.create(userId, "account", "Account deletion cancelled", "You signed in, so your account was not deleted.", userId);
	} catch (error) {
		console.error("Account deletion: the cancel notice failed:", error);
	}
	return true;
}

/** Deletes the accounts whose grace period is over. Returns how many. */
export async function sweepAccountDeletions(prisma: PrismaClient, now = new Date()): Promise<number> {
	const before = new Date(now.getTime() - deleteGraceDays() * 24 * 60 * 60 * 1000);
	const due = await prisma.user.findMany({
		where: { deletionRequestedAt: { lte: before }, role: { not: "deleted" } },
		select: { id: true },
		take: 100
	});
	let deleted = 0;
	for (const { id } of due) {
		try {
			// A sign-in may have cancelled it a moment ago: only a still-pending request deletes.
			const still = await prisma.user.findFirst({ where: { id, deletionRequestedAt: { lte: before } }, select: { id: true } });
			if (!still) continue;
			await new UserService(prisma)
				.deleteAccount(id);
			await prisma.user.update({ where: { id }, data: { deletionRequestedAt: null } });
			deleted++;
		} catch (error) {
			console.error(`Account deletion sweep: account ${id} failed:`, error);
		}
	}
	return deleted;
}
