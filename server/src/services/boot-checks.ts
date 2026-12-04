import { PrismaClient } from "@prisma/client";
import { emailCryptoConfigured, encryptLegacyEmails } from "./account-security.js";

export interface BootCheckReport {
	/** Accounts whose email is still plaintext because EMAIL_ENCRYPTION_KEY is unset. */
	plaintextEmails: number;
	/** Accounts whose legacy email the sweep left as plaintext (logged; audit D-6). */
	legacyEmailsSkipped: number[];
	/** Sentinel user ids (-1 System, -2 Deleted Account) that `npm run setup` has not created. */
	missingSentinelUsers: number[];
	/** Renamed players (UserNameChange) who got their one notification at this start. */
	renameNotificationsSent: number;
}

export const SENTINEL_USER_IDS = [-1, -2] as const;

export const RENAME_NOTIFICATION_TITLE = "Your login name changed";

/** Backslash-escapes every ASCII punctuation character, so a name shows as typed in the Markdown message. */
export function escapeMarkdown(text: string): string {
	return text.replaceAll(/[!-/:-@[-`{-~]/g, String.raw`\$&`);
}

export function renameNotificationMessage(oldName: string, newName: string): string {
	const before = escapeMarkdown(oldName);
	const after = escapeMarkdown(newName);
	return `Login names are unique now, and another account also used the name **${before}**. `
		+ `Your login name is now **${after}**. Sign in with **${after}** from now on. `
		+ "Your pixels, droplets, alliance and history did not change.";
}

/** The notice a player gets when staff change the login name (routes/admin.ts set-login-name). */
export function staffRenameNotificationMessage(oldName: string, newName: string): string {
	const before = escapeMarkdown(oldName);
	const after = escapeMarkdown(newName);
	return `Staff changed your login name from **${before}** to **${after}**. `
		+ `Sign in with **${after}** from now on. Your password did not change.`;
}

/**
 * One in-app notification per renamed player (audit D-18): the upgrade
 * migration 20260905000000 gave the name `<name>_<id>` to every account but
 * one of a shared name and recorded each rename in UserNameChange. Each row
 * is claimed (notifiedAt set), its notification written and its id recorded
 * in one transaction, so a player gets exactly one. It never throws: a
 * failure is logged and the row is tried again at the next start.
 */
export async function notifyRenamedPlayers(prisma: PrismaClient, log: Pick<Console, "error"> = console): Promise<number> {
	let sent = 0;
	try {
		const pending = await prisma.userNameChange.findMany({ where: { notifiedAt: null }, orderBy: { id: "asc" } });
		if (pending.length === 0) return 0;
		const system = await prisma.user.findUnique({ where: { id: SENTINEL_USER_IDS[0] }, select: { id: true } });
		for (const change of pending) {
			try {
				const claimed = await prisma.$transaction(async (tx) => {
					const claim = await tx.userNameChange.updateMany({
						where: { id: change.id, notifiedAt: null },
						data: { notifiedAt: new Date() }
					});
					if (claim.count !== 1) return false;
					const notification = await tx.notification.create({
						data: {
							userId: change.userId,
							// Without the -1 sentinel the recipient is the sender (services/notification.ts).
							sendingUserId: system?.id ?? change.userId,
							icon: "info",
							title: RENAME_NOTIFICATION_TITLE,
							message: renameNotificationMessage(change.oldName, change.newName)
						},
						select: { id: true }
					});
					// The migration's rollback.sql archives this notification with the rename.
					await tx.userNameChange.update({ where: { id: change.id }, data: { notificationId: notification.id } });
					return true;
				});
				if (claimed) sent++;
			} catch (error) {
				log.error(`[Boot] rename notification for user ${change.userId} failed (tried again at the next start):`, error);
			}
		}
	} catch (error) {
		log.error("[Boot] rename notifications skipped (tried again at the next start):", error);
	}
	if (sent > 0) console.log(`[Boot] sent ${sent} renamed player(s) a notification about the new login name`);
	return sent;
}

/**
 * Checks that run BEFORE the server listens (audit B5-30, D20).
 *
 * - The legacy-email sweep (plaintext → encrypted + hash) is awaited, so no
 *   request sees a half-migrated table. It never throws (audit D-6): a row
 *   it cannot convert stays as it is and is logged.
 * - Without EMAIL_ENCRYPTION_KEY the sweep cannot run; the accounts that
 *   still hold a plaintext email cannot use self-service password reset,
 *   and the operator is told so loudly.
 * - The -1/-2 sentinel users are checked; system notifications fall back to
 *   the recipient as sender when they are missing (services/notification.ts).
 * - Players renamed by the upgrade get their one notification (audit D-18).
 */
export async function runBootChecks(
	prisma: PrismaClient,
	log: Pick<Console, "error" | "warn"> = console
): Promise<BootCheckReport> {
	const sweep = await encryptLegacyEmails(prisma, log);

	const plaintextEmails = emailCryptoConfigured()
		? 0
		: await prisma.user.count({
			where: { email: { not: null }, NOT: { email: { startsWith: "enc:v1:" } } }
		});
	if (plaintextEmails > 0) {
		log.error(
			`[Boot] ${plaintextEmails} account(s) hold a plaintext email and EMAIL_ENCRYPTION_KEY is not set: `
			+ "these players cannot use self-service password reset until the key is configured and the server restarts."
		);
	}

	const present = await prisma.user.findMany({
		where: { id: { in: [...SENTINEL_USER_IDS] } },
		select: { id: true }
	});
	const missingSentinelUsers = SENTINEL_USER_IDS.filter(id => !present.some(row => row.id === id));
	if (missingSentinelUsers.length > 0) {
		log.warn(
			`[Boot] sentinel user(s) ${missingSentinelUsers.join(", ")} are missing: run \`npm run setup\` `
			+ "(system notifications fall back to the recipient as sender until then)."
		);
	}

	const renameNotificationsSent = await notifyRenamedPlayers(prisma, log);

	return { plaintextEmails, legacyEmailsSkipped: sweep.skipped, missingSentinelUsers, renameNotificationsSent };
}
