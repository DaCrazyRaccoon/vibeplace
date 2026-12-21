import { PrismaClient } from "@prisma/client";
import { logModAction } from "./moderation-log.js";

export interface TicketClaim {
	id: number;
	name: string;
	discordUserId: string | null;
	at: string;
}

interface ClaimTicket { id: string; reportedUserId: number; createdAt: Date }

/** The log rows that make and end a claim. */
const CLAIM = "ticket-claim";
const RELEASE = "ticket-release";

function ticketIdOf(details: string): string | null {
	try {
		const { ticketId } = JSON.parse(details) as { ticketId?: unknown };
		return typeof ticketId === "string" ? ticketId : null;
	} catch {
		return null;
	}
}

/**
 * Who is looking at which ticket. A claim, from the website or from Discord,
 * is a "ticket-claim" row of the moderation log: the first one counts until a
 * "ticket-release" row ends it.
 */
export async function claimsOf(prisma: PrismaClient, tickets: ClaimTicket[]): Promise<Map<string, TicketClaim>> {
	const claims = new Map<string, TicketClaim>();
	if (tickets.length === 0) return claims;
	const wanted = new Set(tickets.map(ticket => ticket.id));
	const oldest = new Date(Math.min(...tickets.map(ticket => ticket.createdAt.getTime())));
	const rows = await prisma.moderationLog.findMany({
		where: { action: { in: [CLAIM, RELEASE] }, targetUserId: { in: [...new Set(tickets.map(ticket => ticket.reportedUserId))] }, createdAt: { gte: oldest } },
		orderBy: { id: "asc" },
		take: 5000,
		select: { action: true, actorId: true, details: true, createdAt: true }
	});
	const held = new Map<string, { actorId: number; at: Date }>();
	for (const row of rows) {
		const ticketId = ticketIdOf(row.details);
		if (ticketId === null || !wanted.has(ticketId)) continue;
		if (row.action === RELEASE) held.delete(ticketId);
		else if (!held.has(ticketId)) held.set(ticketId, { actorId: row.actorId, at: row.createdAt });
	}
	if (held.size === 0) return claims;
	const staff = await prisma.user.findMany({
		where: { id: { in: [...new Set([...held.values()].map(claim => claim.actorId))] } },
		select: { id: true, name: true, nickname: true, discordUserId: true }
	});
	const staffOf = new Map(staff.map(user => [user.id, user]));
	for (const [ticketId, claim] of held) {
		const user = staffOf.get(claim.actorId);
		claims.set(ticketId, { id: claim.actorId, name: user ? user.nickname || user.name : `#${claim.actorId}`, discordUserId: user?.discordUserId ?? null, at: claim.at.toISOString() });
	}
	return claims;
}

/** Claims an open ticket; returns the claim that holds, which is someone else's when they were first. */
export async function claimTicket(prisma: PrismaClient, ticket: ClaimTicket, actorId: number, via: "site" | "discord"): Promise<TicketClaim | undefined> {
	const before = (await claimsOf(prisma, [ticket])).get(ticket.id);
	if (before) return before;
	await prisma.moderationLog.create({
		data: { actorId, action: CLAIM, targetUserId: ticket.reportedUserId, details: JSON.stringify({ ticketId: ticket.id, via }) }
	});
	// Of two parallel claims the first row wins.
	return (await claimsOf(prisma, [ticket])).get(ticket.id);
}

export async function releaseTicket(prisma: PrismaClient, ticket: ClaimTicket, actorId: number): Promise<void> {
	await logModAction(prisma, { actorId, action: RELEASE, targetUserId: ticket.reportedUserId, details: { ticketId: ticket.id } });
}

/** The open tickets the staff member holds. */
export async function claimedOpenTicketIds(prisma: PrismaClient, actorId: number): Promise<string[]> {
	const rows = await prisma.moderationLog.findMany({ where: { action: CLAIM, actorId }, select: { details: true }, orderBy: { id: "desc" }, take: 2000 });
	const ids = [...new Set(rows.flatMap(row => ticketIdOf(row.details) ?? []))];
	if (ids.length === 0) return [];
	const open = await prisma.ticket.findMany({ where: { id: { in: ids }, resolution: null }, select: { id: true, reportedUserId: true, createdAt: true } });
	const claims = await claimsOf(prisma, open);
	return open.filter(ticket => claims.get(ticket.id)?.id === actorId)
		.map(ticket => ticket.id);
}
