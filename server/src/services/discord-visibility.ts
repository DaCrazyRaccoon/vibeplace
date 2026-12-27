import type { PrismaClient } from "@prisma/client";

/**
 * Of these players, the ones who turned "Show my Discord to other players"
 * off (UserSocialSettings.showDiscord). Their Discord name and id stay out of
 * what other players receive; staff still see them.
 */
export async function hiddenDiscordIds(prisma: PrismaClient, userIds: number[]): Promise<Set<number>> {
	if (userIds.length === 0) return new Set();
	const rows = await prisma.userSocialSettings.findMany({ where: { userId: { in: userIds }, showDiscord: false }, select: { userId: true } });
	return new Set(rows.map(row => row.userId));
}
