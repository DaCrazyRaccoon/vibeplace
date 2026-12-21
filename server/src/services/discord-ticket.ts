import { type DiscordTicket, type DiscordTicketMessage, PrismaClient } from "@prisma/client";
import { ValidationError } from "../utils/error.js";
import { isFileKey, removeDiscordFiles, saveReplyPicture } from "./discord-file.js";
import { emitToStaff } from "./live.js";
import { type Transcript, when } from "./ticket-transcript.js";

/**
 * Tickets of the Discord server on the website. The bot copies each ticket
 * and its messages here (POST /bot/tickets/sync); staff read them and write
 * replies, which wait as "pending" until the bot posts them in the ticket's
 * channel and confirms. The ticket's private staff-notes thread is copied both
 * ways too: "note" rows come from it, "webnote" rows go to it. Nothing of the website's own tickets goes to Discord.
 */

/** Messages one sync call may carry. */
export const DISCORD_SYNC_MESSAGES = 20;
/** Closed Discord tickets are kept this long, as the bot keeps its transcripts. */
export const DISCORD_TICKET_KEEP_DAYS = 365;
export const DISCORD_TICKETS_PAGE = 20;
const OUTBOX_LIMIT = 20;

const KINDS = new Set(["opener", "member", "staff", "bot", "note"]);
/** Rows written on the website; what the bot copies never changes them. */
const FROM_SITE = ["web", "webnote"];
/** Rows that are no answer to anybody. */
const NO_ANSWER = new Set(["bot", "note", "webnote"]);

function text(value: unknown, max: number): string {
	return typeof value === "string"
		? [...value].slice(0, max)
				.join("")
		: "";
}

function optional(value: unknown, max: number): string | null {
	return text(value, max) || null;
}

function date(value: unknown): Date | null {
	const parsed = typeof value === "string" ? new Date(value) : null;
	return parsed && !Number.isNaN(parsed.getTime()) ? parsed : null;
}

function pairs(value: unknown, keys: [string, string], max: number): Record<string, string>[] {
	if (!Array.isArray(value)) return [];
	return value.slice(0, max)
		.map((entry: Record<string, unknown> | null) => ({ [keys[0]]: text(entry?.[keys[0]], 200), [keys[1]]: text(entry?.[keys[1]], 2000) }));
}

const DISCORD_ID = /^\d{15,22}$/;

function readTicket(raw: unknown): DiscordTicket {
	const body = (raw ?? {}) as Record<string, unknown>;
	const createdAt = date(body["createdAt"]);
	const openerId = text(body["openerId"], 32);
	if (!Number.isInteger(body["id"]) || (body["id"] as number) < 1 || !createdAt || !DISCORD_ID.test(openerId) || (body["status"] !== "open" && body["status"] !== "closed")) {
		throw new ValidationError("Bad Request");
	}
	return {
		id: body["id"] as number,
		category: text(body["category"], 40),
		site: optional(body["site"], 100),
		openerId,
		openerName: text(body["openerName"], 100),
		siteUserId: Number.isInteger(body["siteUserId"]) ? body["siteUserId"] as number : null,
		answers: JSON.stringify(pairs(body["answers"], ["label", "value"], 10)),
		status: body["status"],
		claimedBy: optional(body["claimedBy"], 100),
		closedBy: optional(body["closedBy"], 100),
		closeReason: optional(body["closeReason"], 300),
		createdAt,
		closedAt: date(body["closedAt"])
	};
}

interface DiscordFile {
	key: string;
	name: string;
	type: string;
	size: number;
	/** large: over MAX_DISCORD_FILE; missing: Discord no longer had it. */
	state: "ok" | "large" | "missing";
	sticker?: true;
	spoiler?: true;
}

interface DiscordEmbed {
	title: string | null;
	url: string | null;
	description: string | null;
	fields: { name: string; value: string }[];
	footer: string | null;
	gif: boolean;
	file: DiscordFile | null;
}

function readFile(raw: unknown): DiscordFile {
	const file = (raw ?? {}) as Record<string, unknown>;
	if (!isFileKey(file["key"])) throw new ValidationError("Bad Request");
	return {
		key: file["key"],
		name: text(file["name"], 200) || "file",
		type: text(file["type"], 100),
		size: Number.isSafeInteger(file["size"]) ? Math.max(0, file["size"] as number) : 0,
		state: file["state"] === "large" || file["state"] === "missing" ? file["state"] : "ok",
		...(file["sticker"] === true ? { sticker: true } : {}),
		...(file["spoiler"] === true ? { spoiler: true } : {})
	};
}

function readEmbed(raw: unknown): DiscordEmbed {
	const embed = (raw ?? {}) as Record<string, unknown>;
	return {
		title: optional(embed["title"], 300),
		url: optional(embed["url"], 2000),
		description: optional(embed["description"], 4096),
		fields: pairs(embed["fields"], ["name", "value"], 25) as { name: string; value: string }[],
		footer: optional(embed["footer"], 2048),
		gif: embed["gif"] === true,
		file: embed["file"] ? readFile(embed["file"]) : null
	};
}

function list<T>(raw: unknown, max: number, read: (entry: unknown) => T): string | null {
	const entries = Array.isArray(raw) ? raw.slice(0, max) : [];
	return entries.length > 0 ? JSON.stringify(entries.map(entry => read(entry))) : null;
}

function readMessages(ticketId: number, raw: unknown) {
	if (raw === undefined) return [];
	if (!Array.isArray(raw) || raw.length > DISCORD_SYNC_MESSAGES) throw new ValidationError("Bad Request");
	return raw.map((entry: Record<string, unknown> | null) => {
		const discordId = text(entry?.["id"], 32);
		const createdAt = date(entry?.["createdAt"]);
		const kind = text(entry?.["kind"], 16);
		if (!DISCORD_ID.test(discordId) || !createdAt || !KINDS.has(kind)) throw new ValidationError("Bad Request");
		const replyTo = text(entry?.["replyTo"], 32);
		return {
			ticketId,
			discordId,
			kind,
			authorName: text(entry?.["authorName"], 100),
			body: text(entry?.["body"], 4000),
			files: list(entry?.["files"], 20, readFile),
			embeds: list(entry?.["embeds"], 10, readEmbed),
			replyTo: DISCORD_ID.test(replyTo) ? replyTo : null,
			forwarded: entry?.["forwarded"] === true,
			editedAt: date(entry?.["editedAt"]),
			createdAt
		};
	});
}

function readDeleted(raw: unknown): string[] {
	if (raw === undefined) return [];
	if (!Array.isArray(raw) || raw.length > DISCORD_SYNC_MESSAGES || !raw.every(id => typeof id === "string" && DISCORD_ID.test(id))) throw new ValidationError("Bad Request");
	return raw as string[];
}

/**
 * Stores a ticket's state, its new and edited messages, and marks deleted
 * ones (staff still read them). Sending a message twice stores it once; a
 * reply written on the website keeps its own row.
 */
export async function syncDiscordTicket(prisma: PrismaClient, raw: unknown): Promise<void> {
	const body = (raw ?? {}) as Record<string, unknown>;
	const ticket = readTicket(body["ticket"]);
	const messages = readMessages(ticket.id, body["messages"]);
	const deleted = readDeleted(body["deleted"]);
	const { id, ...fields } = ticket;
	await prisma.discordTicket.upsert({ where: { id }, create: ticket, update: fields });
	if (messages.length > 0) {
		const known = new Set((await prisma.discordTicketMessage.findMany({ where: { discordId: { in: messages.map(message => message.discordId) } }, select: { discordId: true } })).map(row => row.discordId));
		await prisma.discordTicketMessage.createMany({ data: messages, skipDuplicates: true });
		for (const message of messages.filter(entry => known.has(entry.discordId))) {
			const { discordId, body: written, files, embeds, editedAt } = message;
			await prisma.discordTicketMessage.updateMany({ where: { discordId, ticketId: id, kind: { notIn: FROM_SITE } }, data: { body: written, files, embeds, editedAt } });
		}
	}
	if (deleted.length > 0) await prisma.discordTicketMessage.updateMany({ where: { ticketId: id, discordId: { in: deleted }, deletedAt: null }, data: { deletedAt: new Date() } });
	if (ticket.status === "closed") {
		// The channel is gone: a reply still waiting can no longer be posted.
		await prisma.discordTicketMessage.updateMany({ where: { ticketId: id, state: "pending" }, data: { state: "failed" } });
		await pruneDiscordTickets(prisma);
	}
	void emitToStaff("discord-ticket");
}

export async function pruneDiscordTickets(prisma: PrismaClient, now = Date.now()): Promise<void> {
	const old = await prisma.discordTicket.findMany({ where: { status: "closed", closedAt: { lt: new Date(now - DISCORD_TICKET_KEEP_DAYS * 86_400_000) } }, select: { id: true }, take: 200 });
	if (old.length === 0) return;
	const ids = old.map(ticket => ticket.id);
	const messages = await prisma.discordTicketMessage.findMany({ where: { ticketId: { in: ids } }, select: { files: true, embeds: true } });
	await removeDiscordFiles(messages.flatMap(message => [...parsed<DiscordFile>(message.files), ...parsed<DiscordEmbed>(message.embeds)
		.flatMap(embed => embed.file ?? [])].map(file => file.key)));
	await prisma.discordTicketMessage.deleteMany({ where: { ticketId: { in: ids } } });
	await prisma.discordTicket.deleteMany({ where: { id: { in: ids } } });
}

/**
 * The replies the bot still has to post, oldest first. `full` is asked by a
 * bot that knows notes and pictures; an older one would post a note where the
 * player reads it, so it never gets one.
 */
export async function discordOutbox(prisma: PrismaClient, full: boolean) {
	const rows = await prisma.discordTicketMessage.findMany({ where: { state: "pending", ...(full ? {} : { kind: "web", files: null }) }, orderBy: { id: "asc" }, take: OUTBOX_LIMIT, select: { id: true, ticketId: true, kind: true, authorName: true, body: true, files: true } });
	return rows.map(row => ({
		id: row.id,
		ticketId: row.ticketId,
		author: row.authorName,
		body: row.body,
		...(full
			? {
					note: row.kind === "webnote", files: parsed<DiscordFile>(row.files)
						.map(({ key, name }) => ({ key, name })) 
				}
			: {})
	}));
}

/** The bot posted a reply (`discordId`), or could not (null). */
export async function settleDiscordReply(prisma: PrismaClient, id: number, discordId: string | null): Promise<void> {
	if (discordId !== null) {
		// The bot's own message may have been copied already: the reply row stands for it.
		await prisma.discordTicketMessage.deleteMany({ where: { discordId, id: { not: id } } });
	}
	await prisma.discordTicketMessage.updateMany({ where: { id, state: "pending" }, data: discordId === null ? { state: "failed" } : { state: "sent", discordId } });
	void emitToStaff("discord-ticket");
}

export interface DiscordReply {
	body: string;
	/** For the staff-notes thread instead of the player. */
	note: boolean;
	pictures: { bytes: Buffer; name: string }[];
}

/** Queues a staff reply or note. The bot posts it as "<name>: <text>". */
export async function replyOnDiscord(prisma: PrismaClient, ticketId: number, staff: { id: number; name: string }, { body, note, pictures }: DiscordReply): Promise<void> {
	const ticket = await prisma.discordTicket.findUnique({ where: { id: ticketId }, select: { status: true } });
	if (!ticket) throw new DiscordTicketError("Ticket not found", 404);
	if (ticket.status !== "open") throw new DiscordTicketError("This ticket is closed on Discord", 409);
	const files: DiscordFile[] = [];
	for (const { bytes, name } of pictures) files.push(await saveReplyPicture(bytes, name));
	await prisma.discordTicketMessage.create({ data: { ticketId, kind: note ? "webnote" : "web", files: files.length > 0 ? JSON.stringify(files) : null, authorName: staff.name.slice(0, 100), siteUserId: staff.id, body, state: "pending" } });
	void emitToStaff("discord-ticket");
}

export class DiscordTicketError extends Error {
	constructor(message: string, readonly status: 404 | 409) {
		super(message);
		this.name = "DiscordTicketError";
	}
}

function ticketView(ticket: DiscordTicket, player: string | null) {
	return {
		id: ticket.id,
		category: ticket.category,
		site: ticket.site,
		openerId: ticket.openerId,
		openerName: ticket.openerName,
		player: ticket.siteUserId === null ? null : { userId: ticket.siteUserId, name: player ?? `#${ticket.siteUserId}` },
		status: ticket.status,
		claimedBy: ticket.claimedBy,
		closedBy: ticket.closedBy,
		closeReason: ticket.closeReason,
		createdAt: ticket.createdAt,
		closedAt: ticket.closedAt
	};
}

async function playerNames(prisma: PrismaClient, tickets: DiscordTicket[]): Promise<Map<number, string>> {
	const ids = tickets.flatMap(ticket => ticket.siteUserId ?? []);
	const users = ids.length === 0 ? [] : await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, nickname: true } });
	return new Map(users.map(user => [user.id, user.nickname || user.name]));
}

function fromOpener(kind: string): boolean {
	return kind === "opener" || kind === "member";
}

/** One page of tickets, newest first, or only the one with `ticketId`; `waiting` when the opener wrote last. */
export async function listDiscordTickets(prisma: PrismaClient, status: "open" | "closed", page: number, ticketId: number | null = null) {
	const where = ticketId === null ? { status } : { id: ticketId };
	const [total, rows] = await Promise.all([
		prisma.discordTicket.count({ where }),
		prisma.discordTicket.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: (page - 1) * DISCORD_TICKETS_PAGE, take: DISCORD_TICKETS_PAGE })
	]);
	const [names, messages] = await Promise.all([
		playerNames(prisma, rows),
		prisma.discordTicketMessage.findMany({ where: { ticketId: { in: rows.map(row => row.id) }, kind: { not: "bot" } }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { ticketId: true, kind: true } })
	]);
	const threads = new Map<number, { count: number; waiting: boolean }>();
	for (const { ticketId, kind } of messages) {
		const thread = threads.get(ticketId) ?? { count: 0, waiting: true };
		threads.set(ticketId, { count: thread.count + 1, waiting: NO_ANSWER.has(kind) ? thread.waiting : fromOpener(kind) });
	}
	return {
		tickets: rows.map(row => ({
			...ticketView(row, names.get(row.siteUserId ?? 0) ?? null),
			messageCount: threads.get(row.id)?.count ?? 0,
			// A ticket nobody wrote in yet waits for its first answer.
			waiting: row.status === "open" && (threads.get(row.id)?.waiting ?? true)
		})),
		page,
		pageSize: DISCORD_TICKETS_PAGE,
		total
	};
}

function parsed<T>(stored: string | null): T[] {
	try {
		return JSON.parse(stored ?? "[]") as T[];
	} catch {
		return [];
	}
}

/** Discord text without its codes, for the transcript and the line above a reply. */
function plainText(body: string): string {
	return body.replaceAll(/<a?:(\w{2,32}):\d{15,22}>/g, ":$1:")
		.replaceAll(/<t:(\d{1,11})(?::[A-Za-z])?>/g, (_, seconds: string) => when(new Date(Number(seconds) * 1000)))
		.replaceAll(/\\([^\s\w])/g, "$1");
}

const QUOTE_LENGTH = 200;

function messageView(message: DiscordTicketMessage, answered: DiscordTicketMessage | undefined) {
	return {
		id: message.id,
		kind: message.kind,
		author: message.authorName,
		body: message.body,
		files: parsed<DiscordFile>(message.files),
		embeds: parsed<DiscordEmbed>(message.embeds),
		replyTo: answered ? { author: answered.authorName, body: text(plainText(answered.body), QUOTE_LENGTH) || (parsed<DiscordFile>(answered.files)[0]?.name ?? "") } : null,
		forwarded: message.forwarded,
		editedAt: message.editedAt,
		deletedAt: message.deletedAt,
		state: message.state,
		createdAt: message.createdAt
	};
}

export async function discordThread(prisma: PrismaClient, ticketId: number) {
	const ticket = await prisma.discordTicket.findUnique({ where: { id: ticketId } });
	if (!ticket) throw new DiscordTicketError("Ticket not found", 404);
	const [names, messages] = await Promise.all([
		playerNames(prisma, [ticket]),
		prisma.discordTicketMessage.findMany({ where: { ticketId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] })
	]);
	const byDiscordId = new Map(messages.map(message => [message.discordId, message]));
	return {
		ticket: ticketView(ticket, names.get(ticket.siteUserId ?? 0) ?? null),
		answers: parsed<{ label: string; value: string }>(ticket.answers),
		messages: messages.map(message => messageView(message, message.replyTo === null ? undefined : byDiscordId.get(message.replyTo)))
	};
}

const KIND_NOTE: Record<string, string> = { web: " (from the website)", note: " (staff note)", webnote: " (staff note, from the website)" };

export async function discordTranscript(prisma: PrismaClient, ticketId: number): Promise<Transcript> {
	const { ticket, answers, messages } = await discordThread(prisma, ticketId);
	const number = String(ticket.id)
		.padStart(4, "0");
	const lines = [
		`Discord ticket #${number}: ${ticket.category}`,
		`Opened by: ${ticket.openerName} (${ticket.openerId}), ${when(ticket.createdAt)}`,
		...(ticket.player ? [`Player: ${ticket.player.name} (#${ticket.player.userId})`] : []),
		...(ticket.closedAt ? [`Closed: ${when(ticket.closedAt)}${ticket.closedBy ? ` by ${ticket.closedBy}` : ""}${ticket.closeReason ? `, ${ticket.closeReason}` : ""}`] : ["State: open"]),
		"",
		...answers.map(answer => `${answer.label}: ${answer.value}`),
		"",
		"Conversation",
		...messages.map((message) => {
			const notes = [
				...message.files.map(file => `[file: ${file.name}]`),
				...message.embeds.flatMap(embed => (embed.title || embed.description
					? [`[preview: ${plainText([embed.title, embed.description].filter(Boolean)
							.join(", "))}]`]
					: [])),
				...(message.deletedAt ? ["[deleted on Discord]"] : []),
				...(message.state === "failed" ? ["[not delivered]"] : [])
			];
			return `[${when(message.createdAt)}] ${message.author}${KIND_NOTE[message.kind] ?? ""}: ${[plainText(message.body), ...notes].filter(Boolean)
				.join(" ")}`;
		})
	];
	return { name: `discord-ticket-${number}.txt`, text: `${lines.join("\n")}\n` };
}
