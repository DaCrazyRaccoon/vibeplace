import { Prisma, type PrismaClient } from "@prisma/client";
import { allianceLevel } from "./alliance-levels.js";
import { emitToUser, hasLiveStream } from "./live.js";
import { NotificationService } from "./notification.js";

/**
 * The alliance activity feed (table AllianceActivity) and the two helpers the
 * other alliance services share: the live signal to the members who are
 * online, and the notice to the leaders. This file imports no other alliance
 * service (they all import it).
 */

export type ActivityKind =
	| "join"
	| "leave"
	| "removed"
	| "restored"
	| "promoted"
	| "claim"
	| "level"
	| "template-set"
	| "template-removed"
	| "request-approved"
	| "treasury"
	| "renamed";

/** Rows an alliance keeps, and for how long. */
export const ACTIVITY_KEEP_ROWS = 500;
export const ACTIVITY_KEEP_MS = 90 * 24 * 60 * 60 * 1000;
/** Rows GET /alliance/activity sends per page. */
export const ACTIVITY_PAGE = 50;
/** Old rows are removed on one write in this many. */
const PRUNE_EVERY = 20;

type Db = PrismaClient | Prisma.TransactionClient;

/** Markdown characters of a name, escaped: notification texts are rendered as markdown. */
export function plainName(name: string): string {
	return name.replaceAll(/[!#()*+.<>[\\\]_`{|}~-]/g, String.raw`\$&`);
}

/**
 * Writes one row of the feed. `userId` is the player the row is about;
 * `data` holds small extras (the leader who acted as `by`, a reward, a level).
 * Works inside a transaction or outside one.
 */
export async function logActivity(db: Db, allianceId: number, kind: ActivityKind, userId: number | null, data: Record<string, string | number> = {}): Promise<void> {
	const row = await db.allianceActivity.create({
		data: {
			allianceId,
			kind,
			userId,
			data: JSON.stringify(data)
				.slice(0, 255)
		},
		select: { id: true }
	});
	if (row.id % PRUNE_EVERY === 0) {
		await pruneActivity(db, allianceId);
	}
}

/** The same, for a change that is committed already: a failed row is logged, never answered as an error. */
export async function logActivitySafe(db: Db, allianceId: number, kind: ActivityKind, userId: number | null, data: Record<string, string | number> = {}): Promise<void> {
	try {
		await logActivity(db, allianceId, kind, userId, data);
	} catch (error) {
		console.error(`[Alliance] activity row "${kind}" of alliance ${allianceId} not written:`, error);
	}
}

/** Removes the rows of an alliance past ACTIVITY_KEEP_ROWS or older than ACTIVITY_KEEP_MS. Returns the rows removed. */
export async function pruneActivity(db: Db, allianceId: number, now: Date = new Date()): Promise<number> {
	const [edge] = await db.$queryRaw<{ id: number }[]>(
		Prisma.sql`SELECT id FROM AllianceActivity WHERE allianceId = ${allianceId} ORDER BY id DESC LIMIT 1 OFFSET ${ACTIVITY_KEEP_ROWS}`
	);
	const removed = await db.allianceActivity.deleteMany({
		where: {
			allianceId,
			OR: [
				{ createdAt: { lt: new Date(now.getTime() - ACTIVITY_KEEP_MS) } },
				...(edge ? [{ id: { lte: edge.id } }] : [])
			]
		}
	});
	return removed.count;
}

/** Sends a live signal to every member of the alliance who has a tab open. */
export async function signalMembers(prisma: PrismaClient, allianceId: number, event: string): Promise<void> {
	try {
		const members = await prisma.user.findMany({ where: { allianceId }, select: { id: true } });
		for (const member of members) {
			if (hasLiveStream(member.id)) emitToUser(member.id, event);
		}
	} catch (error) {
		console.error(`[Alliance] live signal "${event}" of alliance ${allianceId} not sent:`, error);
	}
}

/** A notification to every leader of the alliance. Failures are logged. */
export async function notifyLeaders(prisma: PrismaClient, allianceId: number, icon: string, title: string, message: string): Promise<void> {
	try {
		const leaders = await prisma.user.findMany({ where: { allianceId, allianceRole: "admin" }, select: { id: true } });
		if (leaders.length === 0) return;
		await new NotificationService(prisma)
			.createMany(leaders.map(leader => ({ userId: leader.id, icon, title, message })));
	} catch (error) {
		console.error(`[Alliance] leaders of alliance ${allianceId} not notified:`, error);
	}
}

/**
 * Announces a level the alliance reached, once: AllianceExtra.levelSeen moves
 * up in one conditional UPDATE, so two requests at the same moment write one
 * activity row and one notice. Called where the level is read (the alliance
 * view, the goals, a claim). Never throws.
 */
export async function announceLevel(prisma: PrismaClient, allianceId: number, pixels: number): Promise<void> {
	const level = allianceLevel(pixels);
	if (level <= 1) return;
	try {
		const seen = await prisma.allianceExtra.findUnique({ where: { allianceId }, select: { levelSeen: true } });
		if (seen && seen.levelSeen >= level) return;
		const alliance = await prisma.alliance.findUnique({ where: { id: allianceId }, select: { name: true } });
		if (!alliance) return;
		await prisma.$executeRaw`INSERT IGNORE INTO AllianceExtra (allianceId) VALUES (${allianceId})`;
		const moved = await prisma.$executeRaw`UPDATE AllianceExtra SET levelSeen = ${level} WHERE allianceId = ${allianceId} AND levelSeen < ${level}`;
		if (moved === 0) return;
		await logActivity(prisma, allianceId, "level", null, { level });
		await notifyLeaders(prisma, allianceId, "info", `Alliance level ${level}`, `${plainName(alliance.name)} reached level ${level}.`);
	} catch (error) {
		console.error(`[Alliance] level of alliance ${allianceId} not announced:`, error);
	}
}

/** The rows of an alliance that is being deleted. */
export async function deleteAllianceActivity(tx: Prisma.TransactionClient, allianceId: number): Promise<void> {
	await tx.allianceActivity.deleteMany({ where: { allianceId } });
}
