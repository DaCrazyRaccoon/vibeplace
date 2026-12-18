import { Prisma, type PrismaClient } from "@prisma/client";
import { isHiddenPixel, loadBlindAreas } from "./blind-canvas.js";
import { isBlockedRole } from "../utils/roles.js";
import { evaluateAchievementsLater } from "./achievements.js";
import { emitToUser, hasLiveStream } from "./live.js";
import { NotificationService } from "./notification.js";
import { RegionService } from "./region.js";
import { SocialError } from "./streak.js";

/**
 * Friends (routes/users.ts). Table Friendship holds one row per pair of
 * players: "pending" (requesterId asked addresseeId) or "accepted". Table
 * UserSocialSettings holds the two privacy switches (services/streak.ts
 * reads and writes them).
 *
 * Every write locks the two user rows in id order, so two requests about
 * the same pair run one after the other. Both players get the live signal
 * "friends" after a change and refetch GET /friends.
 *
 * This file must not import user.ts (it loads this file to clean up).
 */

export const MAX_FRIENDS = 200;
export const MAX_OUTGOING_REQUESTS = 50;
/** One "friend request" notification per sender and receiver in this time. */
export const REQUEST_NOTICE_QUIET_MS = 24 * 60 * 60 * 1000;

const MAX_USER_ID = 2_147_483_647;
const TX = { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted } as const;

const PERSON_SELECT = { id: true, name: true, nickname: true, picture: true, equippedFlag: true, banned: true, role: true, showLastPixel: true } satisfies Prisma.UserSelect;
type Person = Prisma.UserGetPayload<{ select: typeof PERSON_SELECT }>;

export type FriendState = "none" | "friends" | "outgoing" | "incoming";

const pairOf = (a: number, b: number) => ({ userLow: Math.min(a, b), userHigh: Math.max(a, b) });

/** A player id from a request body, or a 400. */
export function userIdOf(value: unknown): number {
	if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > MAX_USER_ID) {
		throw new SocialError("userId must be a player id", 400);
	}
	return value;
}

function card(user: Person) {
	return {
		id: user.id,
		name: user.nickname || user.name,
		...(user.picture && { picture: user.picture }),
		equippedFlag: user.equippedFlag
	};
}

/** Accounts that are shown and can be friends: not banned, deleted or disabled. */
const usable = (user: Person | undefined): user is Person => user !== undefined && !user.banned && !isBlockedRole(user.role);

function signal(...userIds: number[]): void {
	for (const userId of userIds) emitToUser(userId, "friends");
}

/** Locks both user rows, lower id first. */
async function lockPair(tx: Prisma.TransactionClient, a: number, b: number): Promise<void> {
	const { userLow, userHigh } = pairOf(a, b);
	await tx.$queryRaw(Prisma.sql`SELECT id FROM User WHERE id IN (${userLow}, ${userHigh}) ORDER BY id FOR UPDATE`);
}

const friendCount = (tx: Prisma.TransactionClient, userId: number) => tx.friendship.count({
	where: { status: "accepted", OR: [{ requesterId: userId }, { addresseeId: userId }] }
});

/** How the caller stands to another player. */
export async function friendState(prisma: PrismaClient, viewerId: number, otherId: number): Promise<FriendState> {
	if (viewerId === otherId) return "none";
	const row = await prisma.friendship.findUnique({ where: { userLow_userHigh: pairOf(viewerId, otherId) }, select: { status: true, requesterId: true } });
	if (!row) return "none";
	if (row.status === "accepted") return "friends";
	return row.requesterId === viewerId ? "outgoing" : "incoming";
}

/** The caller's friends (online first, then by name), and the open requests both ways. */
export async function friendsView(prisma: PrismaClient, userId: number) {
	const rows = await prisma.friendship.findMany({
		where: { OR: [{ requesterId: userId }, { addresseeId: userId }] },
		orderBy: { id: "desc" }
	});
	const otherOf = (row: typeof rows[number]) => (row.requesterId === userId ? row.addresseeId : row.requesterId);
	const ids = [...new Set(rows.map(otherOf))];
	const [users, settings] = ids.length === 0
		? [[], []]
		: await Promise.all([
			prisma.user.findMany({ where: { id: { in: ids } }, select: PERSON_SELECT }),
			prisma.userSocialSettings.findMany({ where: { userId: { in: ids }, showOnline: false }, select: { userId: true } })
		]);
	const people = new Map(users.map(user => [user.id, user]));
	const hidden = new Set(settings.map(row => row.userId));

	const accepted = rows.filter(row => row.status === "accepted" && usable(people.get(otherOf(row))));
	// The last pixel of each friend who shows it: one backward index read per friend.
	const lastPixels = new Map<number, { latitude: number; longitude: number }>();
	const shown = accepted.map(otherOf)
		.filter(id => people.get(id)!.showLastPixel);
	if (shown.length > 0) {
		const lasts = await prisma.$queryRaw<{ paintedBy: unknown; tileX: number; tileY: number; x: number; y: number }[]>(Prisma.join(
			shown.map(id => Prisma.sql`(SELECT paintedBy, tileX, tileY, x, y FROM Pixel WHERE paintedBy = ${id} ORDER BY paintedAt DESC, id DESC LIMIT 1)`),
			" UNION ALL "
		));
		const blind = await loadBlindAreas(prisma);
		for (const last of lasts) {
			// Not inside a running blind canvas (services/blind-canvas.ts).
			if (isHiddenPixel(blind, last.tileX, last.tileY, last.x, last.y)) continue;
			lastPixels.set(Number(last.paintedBy), RegionService.pixelsToCoordinates([last.tileX, last.tileY], [last.x, last.y]));
		}
	}

	const friends = accepted.map((row) => {
		const user = people.get(otherOf(row))!;
		const lastPixel = lastPixels.get(user.id);
		return {
			...card(user),
			online: !hidden.has(user.id) && hasLiveStream(user.id),
			since: (row.acceptedAt ?? row.createdAt).toISOString(),
			...(lastPixel && { lastPixel })
		};
	})
		.sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name) || a.id - b.id);
	const pending = (incoming: boolean) => rows
		.filter(row => row.status === "pending" && (row.addresseeId === userId) === incoming && usable(people.get(otherOf(row))))
		.map(row => ({ ...card(people.get(otherOf(row))!), createdAt: row.createdAt.toISOString() }));
	return {
		friends,
		incoming: pending(true),
		outgoing: pending(false),
		limits: { friends: MAX_FRIENDS, outgoing: MAX_OUTGOING_REQUESTS }
	};
}

/** Turns a pending row into a friendship, inside a transaction that holds the pair lock. */
async function acceptRow(tx: Prisma.TransactionClient, rowId: number, a: number, b: number): Promise<void> {
	if (await friendCount(tx, a) >= MAX_FRIENDS) {
		throw new SocialError(`Your friends list is full (${MAX_FRIENDS})`, 409);
	}
	if (await friendCount(tx, b) >= MAX_FRIENDS) {
		throw new SocialError("This player's friends list is full", 409);
	}
	await tx.friendship.update({ where: { id: rowId }, data: { status: "accepted", acceptedAt: new Date() } });
}

async function afterAccept(prisma: PrismaClient, accepterId: number, requesterId: number): Promise<void> {
	signal(accepterId, requesterId);
	try {
		const accepter = await prisma.user.findUnique({ where: { id: accepterId }, select: { name: true, nickname: true } });
		await new NotificationService(prisma)
			.create(requesterId, "friend", "Friend request accepted", `${accepter?.nickname || accepter?.name || "A player"} is now your friend.`, accepterId);
	} catch (error) {
		console.error(`[Friends] accept notification for user ${requesterId} failed:`, error);
	}
	evaluateAchievementsLater(prisma, accepterId);
	evaluateAchievementsLater(prisma, requesterId);
}

/** A deadlock or write conflict the database asks the caller to retry (Prisma P2034, MariaDB 1213 or 1205). */
function isWriteConflict(error: unknown): boolean {
	if (!(error instanceof Prisma.PrismaClientKnownRequestError)) {
		return false;
	}
	return error.code === "P2034" || /\b(1213|1205)\b|deadlock|lock wait timeout/i.test(error.message);
}

/**
 * Asks another player to be friends. When that player already asked the
 * caller, the two become friends at once. Answers the new state.
 */
export async function requestFriend(prisma: PrismaClient, userId: number, target: unknown): Promise<{ success: true; state: FriendState }> {
	const otherId = userIdOf(target);
	if (otherId === userId) {
		throw new SocialError("You cannot add yourself", 400);
	}
	const outcome = await (async () => {
		// Two requests for one pair at the same instant can deadlock on the pair lock: the loser tries again.
		for (let attempt = 0; ; attempt++) {
			try {
				return await requestOnce();
			} catch (error) {
				if (attempt < 3 && isWriteConflict(error)) {
					continue;
				}
				throw error;
			}
		}
	})();
	async function requestOnce() {
		try {
			return await prisma.$transaction(async (tx) => {
				await lockPair(tx, userId, otherId);
				const other = await tx.user.findUnique({ where: { id: otherId }, select: PERSON_SELECT });
				if (!other || isBlockedRole(other.role)) {
					throw new SocialError("User not found", 404);
				}
				if (other.banned) {
					throw new SocialError("This player cannot be added", 403);
				}
				const pair = pairOf(userId, otherId);
				const existing = await tx.friendship.findUnique({ where: { userLow_userHigh: pair } });
				if (existing?.status === "accepted") {
					throw new SocialError("You are friends already", 409);
				}
				if (existing && existing.requesterId === userId) {
					throw new SocialError("Request already sent", 409);
				}
				if (existing) {
					await acceptRow(tx, existing.id, userId, otherId);
					return "friends" as const;
				}
				const settings = await tx.userSocialSettings.findUnique({ where: { userId: otherId }, select: { allowFriendRequests: true } });
				if (settings && !settings.allowFriendRequests) {
					throw new SocialError("This player does not take friend requests", 403);
				}
				if (await friendCount(tx, userId) >= MAX_FRIENDS) {
					throw new SocialError(`Your friends list is full (${MAX_FRIENDS})`, 409);
				}
				if (await tx.friendship.count({ where: { requesterId: userId, status: "pending" } }) >= MAX_OUTGOING_REQUESTS) {
					throw new SocialError(`You have ${MAX_OUTGOING_REQUESTS} open requests. Cancel one first.`, 409);
				}
				await tx.friendship.create({ data: { requesterId: userId, addresseeId: otherId, ...pair, status: "pending" } });
				return "outgoing" as const;
			}, TX);
		} catch (error) {
			if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
				throw new SocialError("Request already sent", 409);
			}
			throw error;
		}
	}

	if (outcome === "friends") {
		await afterAccept(prisma, userId, otherId);
		return { success: true, state: outcome };
	}
	signal(userId, otherId);
	// One notification per sender and receiver a day: cancel and ask again stays quiet.
	try {
		const recent = await prisma.notification.findFirst({
			where: { userId: otherId, sendingUserId: userId, icon: "friend", title: "Friend request", createdAt: { gte: new Date(Date.now() - REQUEST_NOTICE_QUIET_MS) } },
			select: { id: true }
		});
		if (!recent) {
			const sender = await prisma.user.findUnique({ where: { id: userId }, select: { name: true, nickname: true } });
			await new NotificationService(prisma)
				.create(otherId, "friend", "Friend request", `${sender?.nickname || sender?.name || "A player"} wants to be your friend.`, userId);
		}
	} catch (error) {
		console.error(`[Friends] request notification for user ${otherId} failed:`, error);
	}
	return { success: true, state: outcome };
}

/** Accepts the open request of `target`. */
export async function acceptFriend(prisma: PrismaClient, userId: number, target: unknown) {
	const otherId = userIdOf(target);
	await prisma.$transaction(async (tx) => {
		await lockPair(tx, userId, otherId);
		const row = await tx.friendship.findUnique({ where: { userLow_userHigh: pairOf(userId, otherId) } });
		if (!row || row.status !== "pending" || row.addresseeId !== userId) {
			throw new SocialError("No request from this player", 404);
		}
		const other = await tx.user.findUnique({ where: { id: otherId }, select: PERSON_SELECT });
		if (!usable(other ?? undefined)) {
			throw new SocialError("This player cannot be added", 403);
		}
		await acceptRow(tx, row.id, userId, otherId);
	}, TX);
	await afterAccept(prisma, userId, otherId);
	return { success: true, state: "friends" as const };
}

/** Declines the open request of `target`. No notification. */
export async function declineFriend(prisma: PrismaClient, userId: number, target: unknown) {
	const otherId = userIdOf(target);
	const removed = await prisma.friendship.deleteMany({ where: { ...pairOf(userId, otherId), status: "pending", addresseeId: userId } });
	if (removed.count === 0) {
		throw new SocialError("No request from this player", 404);
	}
	signal(userId, otherId);
	return { success: true, state: "none" as const };
}

/** Ends a friendship, or takes back the caller's own open request. No notification. */
export async function removeFriend(prisma: PrismaClient, userId: number, target: unknown) {
	const otherId = userIdOf(target);
	const removed = await prisma.friendship.deleteMany({
		where: { ...pairOf(userId, otherId), OR: [{ status: "accepted" }, { status: "pending", requesterId: userId }] }
	});
	if (removed.count === 0) {
		throw new SocialError("Not in your friends list", 404);
	}
	signal(userId, otherId);
	return { success: true, state: "none" as const };
}

/**
 * Every row of the profiles and social tables that belongs to an account
 * being deleted (UserService.deleteAccount). Returns the players whose
 * friends list changed.
 */
export async function deleteSocialRows(tx: Prisma.TransactionClient, userId: number): Promise<number[]> {
	const rows = await tx.friendship.findMany({ where: { OR: [{ requesterId: userId }, { addresseeId: userId }] }, select: { requesterId: true, addresseeId: true } });
	await tx.friendship.deleteMany({ where: { OR: [{ requesterId: userId }, { addresseeId: userId }] } });
	await tx.userSocialSettings.deleteMany({ where: { userId } });
	await tx.profileShowcase.deleteMany({ where: { userId } });
	await tx.userAchievement.deleteMany({ where: { userId } });
	await tx.userStreak.deleteMany({ where: { userId } });
	await tx.streakClaim.deleteMany({ where: { userId } });
	return rows.map(row => (row.requesterId === userId ? row.addresseeId : row.requesterId));
}
