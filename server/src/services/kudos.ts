import { Prisma, PrismaClient } from "@prisma/client";
import { evaluateAchievementsLater } from "./achievements.js";
import { NotificationService } from "./notification.js";
import { SocialError } from "./streak.js";

/**
 * Kudos: one player thanks another for helping. A count on the profile and
 * an achievement, nothing else, so there is nothing to farm. The limits
 * still keep friends from trading them:
 *   - KUDOS_PER_WEEK to give in any 7 days;
 *   - one kudos to the same player per KUDOS_PAIR_DAYS;
 *   - the giver's account is KUDOS_MIN_AGE_DAYS old with KUDOS_MIN_PIXELS;
 *   - never to a member of the giver's own alliance;
 *   - never between accounts that share an address or a registration device.
 */

export const KUDOS_PER_WEEK = 3;
export const KUDOS_PAIR_DAYS = 30;
export const KUDOS_MIN_AGE_DAYS = 7;
export const KUDOS_MIN_PIXELS = 500;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Why the viewer cannot give a kudos now; null when they can. */
export type KudosBlock = "self" | "new-account" | "weekly-limit" | "recently" | "same-alliance" | "related" | "suspended";

export interface KudosView {
	/** Kudos the player has received. */
	count: number;
	/** For a signed-in viewer on another player's profile. */
	canGive?: boolean;
	blocked?: KudosBlock | null;
	/** Kudos the viewer has left to give this week. */
	left?: number;
}

interface Party {
	id: number;
	createdAt: Date;
	pixelsPainted: number;
	allianceId: number | null;
	banned: boolean;
	timeoutUntil: Date | null;
	registrationIP: string | null;
	lastIP: string | null;
}

const PARTY_SELECT = {
	id: true, createdAt: true, pixelsPainted: true, allianceId: true, banned: true,
	timeoutUntil: true, registrationIP: true, lastIP: true
} as const;

type Db = PrismaClient | Prisma.TransactionClient;

async function sharesSignals(db: Db, from: Party, to: Party): Promise<boolean> {
	const mine = [from.registrationIP, from.lastIP].filter(Boolean);
	const theirs = new Set([to.registrationIP, to.lastIP].filter(Boolean));
	if (mine.some(ip => theirs.has(ip))) return true;
	const signals = await db.accountSignal.findMany({
		where: { userId: { in: [from.id, to.id] } },
		select: { userId: true, registrationDeviceId: true }
	});
	const devices = signals.map(row => row.registrationDeviceId)
		.filter(Boolean);
	return devices.length === 2 && devices[0] === devices[1];
}

async function blockOf(db: Db, from: Party, to: Party, now: Date): Promise<{ blocked: KudosBlock | null; left: number }> {
	const given = await db.kudos.count({ where: { fromId: from.id, createdAt: { gt: new Date(now.getTime() - 7 * DAY_MS) } } });
	const left = Math.max(0, KUDOS_PER_WEEK - given);
	if (from.id === to.id) return { blocked: "self", left };
	const suspended = (user: Party) => user.banned || (user.timeoutUntil !== null && user.timeoutUntil > now);
	if (suspended(from) || suspended(to)) return { blocked: "suspended", left };
	if (now.getTime() - from.createdAt.getTime() < KUDOS_MIN_AGE_DAYS * DAY_MS || from.pixelsPainted < KUDOS_MIN_PIXELS) {
		return { blocked: "new-account", left };
	}
	if (from.allianceId !== null && from.allianceId === to.allianceId) return { blocked: "same-alliance", left };
	const recent = await db.kudos.findFirst({
		where: { fromId: from.id, toId: to.id, createdAt: { gt: new Date(now.getTime() - KUDOS_PAIR_DAYS * DAY_MS) } },
		select: { id: true }
	});
	if (recent) return { blocked: "recently", left };
	if (left === 0) return { blocked: "weekly-limit", left };
	if (await sharesSignals(db, from, to)) return { blocked: "related", left };
	return { blocked: null, left };
}

/** The kudos line of a profile; with a viewer, whether they may give one. */
export async function kudosView(prisma: PrismaClient, userId: number, viewerId: number | null, now = new Date()): Promise<KudosView> {
	const count = await prisma.kudos.count({ where: { toId: userId } });
	if (viewerId === null || viewerId === userId) return { count };
	const [from, to] = await Promise.all([
		prisma.user.findUnique({ where: { id: viewerId }, select: PARTY_SELECT }),
		prisma.user.findUnique({ where: { id: userId }, select: PARTY_SELECT })
	]);
	if (!from || !to) return { count };
	const { blocked, left } = await blockOf(prisma, from, to, now);
	return { count, canGive: blocked === null, blocked, left };
}

const MESSAGES: Record<KudosBlock, string> = {
	self: "You cannot give yourself kudos",
	suspended: "Kudos are not available for suspended accounts",
	"new-account": `Your account needs to be ${KUDOS_MIN_AGE_DAYS} days old with ${KUDOS_MIN_PIXELS} pixels to give kudos`,
	"same-alliance": "Kudos are for players outside your alliance",
	recently: `You can thank the same player once every ${KUDOS_PAIR_DAYS} days`,
	"weekly-limit": `You can give ${KUDOS_PER_WEEK} kudos a week`,
	related: "Kudos cannot go between related accounts"
};

/** Gives one kudos; throws SocialError when a limit stops it. */
export async function giveKudos(prisma: PrismaClient, fromId: number, toId: number, now = new Date()): Promise<{ count: number; left: number }> {
	const result = await prisma.$transaction(async (tx) => {
		// The giver's row lock: two quick clicks cannot both pass the weekly check.
		await tx.$queryRaw(Prisma.sql`SELECT id FROM User WHERE id = ${fromId} FOR UPDATE`);
		const [from, to] = await Promise.all([
			tx.user.findUnique({ where: { id: fromId }, select: PARTY_SELECT }),
			tx.user.findUnique({ where: { id: toId }, select: { ...PARTY_SELECT, role: true } })
		]);
		if (!from || !to) throw new SocialError("Player not found", 404);
		const { blocked, left } = await blockOf(tx, from, to, now);
		if (blocked) throw new SocialError(MESSAGES[blocked], blocked === "weekly-limit" || blocked === "recently" ? 429 : 403);
		await tx.kudos.create({ data: { fromId, toId, createdAt: now } });
		return { left: left - 1, count: await tx.kudos.count({ where: { toId } }) };
	});
	try {
		const giver = await prisma.user.findUnique({ where: { id: fromId }, select: { name: true, nickname: true } });
		await new NotificationService(prisma)
			.create(toId, "friend", "You got kudos", `${giver?.nickname || giver?.name || "A player"} thanked you for your help.`, fromId);
	} catch (error) {
		console.error(`[Kudos] notification for user ${toId} failed:`, error);
	}
	evaluateAchievementsLater(prisma, toId);
	return result;
}
