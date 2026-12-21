import { PrismaClient } from "@prisma/client";
import { UserRole } from "../types/index.js";
import { NotificationService } from "./notification.js";
import { claimsOf } from "./ticket-claim.js";

/**
 * Tells staff about tickets that wait for them longer than
 * TICKET_REMIND_HOURS (24 by default, 0 turns it off): one notification with
 * all of them, again each day while they wait. A claimed report reminds only
 * the staff member who claimed it.
 */

const HOUR = 3_600_000;

export function remindHours(): number {
	const hours = Number(process.env["TICKET_REMIND_HOURS"] || 24);
	return Number.isFinite(hours) && hours > 0 ? hours : 0;
}

/**
 * Since when a ticket waits: the first player message after staff last wrote,
 * or its opening when staff never did. Null when staff wrote last.
 */
export function waitingSince(openedAt: Date, messages: { fromStaff: boolean; createdAt: Date }[]): Date | null {
	let since: Date | null = openedAt;
	for (const { fromStaff, createdAt } of messages) since = fromStaff ? null : (since ?? createdAt);
	return since;
}

function grouped<K, T extends { ticketId: K }>(rows: T[]): Map<K, T[]> {
	const groups = new Map<K, T[]>();
	for (const row of rows) groups.set(row.ticketId, [...(groups.get(row.ticketId) ?? []), row]);
	return groups;
}

interface Waiting { key: string; since: Date; claimedBy: number | null }

async function waitingTickets(prisma: PrismaClient): Promise<Waiting[]> {
	const [reports, discord] = await Promise.all([
		prisma.ticket.findMany({ where: { resolution: null }, select: { id: true, reportedUserId: true, createdAt: true }, take: 5000 }),
		prisma.discordTicket.findMany({ where: { status: "open" }, select: { id: true, createdAt: true } })
	]);
	const [messages, posts, claims] = await Promise.all([
		prisma.ticketMessage.findMany({ where: { ticketId: { in: reports.map(report => report.id) }, kind: { in: ["staff", "player"] } }, orderBy: { id: "asc" }, select: { ticketId: true, kind: true, createdAt: true } }),
		prisma.discordTicketMessage.findMany({ where: { ticketId: { in: discord.map(ticket => ticket.id) }, kind: { in: ["opener", "member", "staff", "web"] } }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { ticketId: true, kind: true, createdAt: true } }),
		claimsOf(prisma, reports)
	]);
	const threads = grouped(messages);
	const channels = grouped(posts);
	return [
		...reports.map(report => ({
			key: `site:${report.id}`,
			since: waitingSince(report.createdAt, (threads.get(report.id) ?? []).map(({ kind, createdAt }) => ({ fromStaff: kind === "staff", createdAt }))),
			claimedBy: claims.get(report.id)?.id ?? null
		})),
		...discord.map(ticket => ({
			key: `discord:${ticket.id}`,
			since: waitingSince(ticket.createdAt, (channels.get(ticket.id) ?? []).map(({ kind, createdAt }) => ({ fromStaff: kind === "staff" || kind === "web", createdAt }))),
			claimedBy: null
		}))
	].filter((ticket): ticket is Waiting => ticket.since !== null);
}

function counted(count: number, one: string, many: string): string[] {
	return count === 0 ? [] : [`${count} ${count === 1 ? one : many}`];
}

export function reminderText(keys: string[], hours: number): string {
	const discord = keys.filter(key => key.startsWith("discord:")).length;
	const reports = keys.length - discord;
	const what = [...counted(reports, "report", "reports"), ...counted(discord, "Discord ticket", "Discord tickets")].join(" and ");
	const links = [...(reports > 0 ? ["[Reports](/moderation)"] : []), ...(discord > 0 ? ["[Discord tickets](/moderation/discord-tickets)"] : [])];
	return `${what} ${keys.length === 1 ? "has" : "have"} waited more than ${hours} ${hours === 1 ? "hour" : "hours"} for an answer.\n\n${links.join(" · ")}`;
}

export async function remindWaitingTickets(prisma: PrismaClient, now = Date.now()): Promise<void> {
	const hours = remindHours();
	if (hours === 0) return;
	const waiting = await waitingTickets(prisma);
	// A ticket that was answered or closed starts over.
	await prisma.ticketReminder.deleteMany({ where: { key: { notIn: waiting.map(ticket => ticket.key) } } });
	const reminders = new Map((await prisma.ticketReminder.findMany()).map(row => [row.key, row.remindedAt.getTime()]));
	const repeat = Math.max(hours, 24) * HOUR;
	const due = waiting.filter(ticket => ticket.since.getTime() <= now - hours * HOUR && (reminders.get(ticket.key) ?? 0) <= now - repeat);
	if (due.length === 0) return;

	const remindedAt = new Date(now);
	for (const { key } of due) await prisma.ticketReminder.upsert({ where: { key }, create: { key, remindedAt }, update: { remindedAt } });
	const staff = await prisma.user.findMany({ where: { role: { in: [UserRole.Moderator, UserRole.Admin, UserRole.Owner] }, banned: false }, select: { id: true } });
	const staffIds = new Set(staff.map(user => user.id));
	const notifications = new NotificationService(prisma);
	for (const id of staffIds) {
		// A claim of someone who left the staff counts for everyone.
		const keys = due.filter(ticket => ticket.claimedBy === null || ticket.claimedBy === id || !staffIds.has(ticket.claimedBy))
			.map(ticket => ticket.key);
		if (keys.length > 0) await notifications.create(id, "moderation", "Tickets are waiting", reminderText(keys, hours));
	}
}
