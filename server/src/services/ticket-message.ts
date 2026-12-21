import { Prisma, PrismaClient } from "@prisma/client";
import { ValidationError } from "../utils/error.js";
import { plainName } from "./alliance-activity.js";
import { logModAction } from "./moderation-log.js";
import { NotificationService } from "./notification.js";

/**
 * The conversation of a ticket: staff write to the player who made the
 * report (a notification carries the text), the player answers while the
 * report is open, and staff keep notes the player never sees. A warning goes
 * to the reported player instead, who cannot answer and is never told who
 * reported. No player is told which staff member wrote.
 */

export type TicketMessageKind = "staff" | "player" | "note" | "warning";

/** Longest message, in characters. */
export const TICKET_MESSAGE_MAX = 1000;
/** Messages a player may send in a row before staff answer. */
export const PLAYER_MESSAGES_IN_A_ROW = 3;

/** The message as it is stored; throws ValidationError with the text the writer sees. */
export function readTicketMessage(raw: unknown): string {
	if (typeof raw !== "string") throw new ValidationError("Write a message");
	const body = raw.replaceAll(/\r\n?/g, "\n")
		.replaceAll(/[^\P{Cc}\n]/gu, " ")
		.replaceAll(/\n{3,}/g, "\n\n")
		.trim();
	if (body === "") throw new ValidationError("Write a message");
	if ([...body].length > TICKET_MESSAGE_MAX) throw new ValidationError(`The message can be at most ${TICKET_MESSAGE_MAX} characters`);
	return body;
}

/** Plain text as markdown that renders back to that text (notices are markdown). */
export function plainMarkdown(text: string): string {
	return text.split(/\n{2,}/)
		.map(paragraph => paragraph.split("\n")
			.map(line => plainName(line.trim())
				.replaceAll("&", "&amp;")
				.replaceAll("=", String.raw`\=`))
			.join("\\\n"))
		.join("\n\n");
}

export async function addTicketMessage(prisma: PrismaClient, ticketId: string, authorId: number, kind: TicketMessageKind, body: string): Promise<void> {
	await prisma.ticketMessage.create({ data: { ticketId, authorId, kind, body } });
}

/** Sends a staff message to the player who made the report. */
export async function replyToReporter(prisma: PrismaClient, ticket: { id: string; userId: number; reportedUserId: number }, staffId: number, body: string): Promise<void> {
	await addTicketMessage(prisma, ticket.id, staffId, "staff", body);
	if (ticket.userId === staffId) return;
	const reported = await prisma.user.findUnique({ where: { id: ticket.reportedUserId }, select: { name: true, nickname: true } });
	const about = reported ? ` about ${plainName(reported.nickname || reported.name)}` : "";
	await new NotificationService(prisma)
		.create(ticket.userId, "report", "Staff replied to your report", `Your report${about}:\n\n${plainMarkdown(body)}`, staffId);
}

/** Sends a staff message to the reported player, without a word about the reporter. */
export async function warnReported(prisma: PrismaClient, ticket: { id: string; reportedUserId: number }, staffId: number, body: string): Promise<void> {
	await addTicketMessage(prisma, ticket.id, staffId, "warning", body);
	await logModAction(prisma, { actorId: staffId, action: "ticket-warn", targetUserId: ticket.reportedUserId, details: { ticketId: ticket.id, message: body } });
	await new NotificationService(prisma)
		.create(ticket.reportedUserId, "moderation", "Message from staff", `About your account:\n\n${plainMarkdown(body)}`, staffId);
}

/** What the reporter and staff said to each other: no notes, no warnings. */
function inConversation(kind: string): boolean {
	return kind === "staff" || kind === "player";
}

/** Account deletion (services/user.ts): what the player wrote goes with the account, and their Discord tickets lose the link to it. */
export async function deletePlayerMessages(tx: Prisma.TransactionClient, userId: number): Promise<void> {
	await tx.ticketMessage.deleteMany({ where: { authorId: userId, kind: "player" } });
	await tx.discordTicket.updateMany({ where: { siteUserId: userId }, data: { siteUserId: null } });
}

/** How many messages the player sent since staff last wrote. */
export function playerMessagesInARow(kinds: string[]): number {
	const shown = kinds.filter(kind => inConversation(kind));
	const last = shown.lastIndexOf("staff");
	return shown.length - 1 - last;
}

export interface StaffThreadMessage {
	id: number;
	kind: TicketMessageKind;
	author: { userId: number; name: string };
	body: string;
	createdAt: string;
}

/** The whole conversation for staff, oldest first. */
export async function staffThread(prisma: PrismaClient, ticketId: string): Promise<StaffThreadMessage[]> {
	const rows = await prisma.ticketMessage.findMany({ where: { ticketId }, orderBy: { id: "asc" } });
	const authors = await prisma.user.findMany({ where: { id: { in: [...new Set(rows.map(row => row.authorId))] } }, select: { id: true, name: true, nickname: true } });
	const names = new Map(authors.map(author => [author.id, author.nickname || author.name]));
	return rows.map(row => ({
		id: row.id,
		kind: row.kind as TicketMessageKind,
		author: { userId: row.authorId, name: names.get(row.authorId) ?? `#${row.authorId}` },
		body: row.body,
		createdAt: row.createdAt.toISOString()
	}));
}

export interface PlayerThreadMessage {
	id: number;
	from: "staff" | "you";
	body: string;
	createdAt: string;
}

/** The conversations of the player's own tickets: no notes and no staff names. */
export async function playerThreads(prisma: PrismaClient, ticketIds: string[]): Promise<Map<string, PlayerThreadMessage[]>> {
	const threads = new Map<string, PlayerThreadMessage[]>();
	if (ticketIds.length === 0) return threads;
	const rows = await prisma.ticketMessage.findMany({ where: { ticketId: { in: ticketIds }, kind: { in: ["staff", "player"] } }, orderBy: { id: "asc" } });
	for (const row of rows) {
		const thread = threads.get(row.ticketId) ?? [];
		thread.push({ id: row.id, from: row.kind === "staff" ? "staff" : "you", body: row.body, createdAt: row.createdAt.toISOString() });
		threads.set(row.ticketId, thread);
	}
	return threads;
}

export interface ThreadSummary {
	/** Messages, warnings and notes together. */
	count: number;
	/** The player wrote last. */
	waiting: boolean;
}

export async function threadSummaries(prisma: PrismaClient, ticketIds: string[]): Promise<Map<string, ThreadSummary>> {
	const summaries = new Map<string, ThreadSummary>();
	if (ticketIds.length === 0) return summaries;
	const rows = await prisma.ticketMessage.findMany({ where: { ticketId: { in: ticketIds } }, orderBy: { id: "asc" }, select: { ticketId: true, kind: true } });
	for (const { ticketId, kind } of rows) {
		const summary = summaries.get(ticketId) ?? { count: 0, waiting: false };
		summary.count += 1;
		if (inConversation(kind)) summary.waiting = kind === "player";
		summaries.set(ticketId, summary);
	}
	return summaries;
}

/** The tickets whose last message is the player's. */
export async function waitingTicketIds(prisma: PrismaClient): Promise<string[]> {
	const rows = await prisma.$queryRaw<{ ticketId: string }[]>(Prisma.sql`
		SELECT m.ticketId FROM TicketMessage m
		JOIN (SELECT MAX(id) AS id FROM TicketMessage WHERE kind IN ('staff', 'player') GROUP BY ticketId) last ON last.id = m.id
		WHERE m.kind = 'player'`);
	return rows.map(row => row.ticketId);
}
