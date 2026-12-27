import type { PrismaClient } from "@prisma/client";

interface DiscordFields {
	id: number;
	discord: string | null;
	discordUserId?: string | null;
}

/**
 * The same players, without the Discord name and id of those who turned "Show
 * my Discord on my pixels" off (UserSocialSettings.showDiscord). Every list
 * that other players receive goes through here; staff views do not.
 */
export async function withoutHiddenDiscord<T extends DiscordFields>(prisma: PrismaClient, users: T[]): Promise<T[]> {
	const linked = users.filter(user => user.discord || user.discordUserId)
		.map(user => user.id);
	if (linked.length === 0) return users;
	const rows = await prisma.userSocialSettings.findMany({ where: { userId: { in: linked }, showDiscord: false }, select: { userId: true } });
	const hidden = new Set(rows.map(row => row.userId));
	return users.map(user => hidden.has(user.id) ? { ...user, discord: null, ...("discordUserId" in user && { discordUserId: null }) } : user);
}
