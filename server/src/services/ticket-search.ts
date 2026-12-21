import { PrismaClient } from "@prisma/client";
import { ValidationError } from "../utils/error.js";
import { evidenceField } from "./ticket-evidence.js";

/** One search over website and Discord tickets: words of the report and its conversation, player names, and ids. */

const HITS = 50;
/** Newest messages looked at for a word. */
const MESSAGES = 1000;
const SNIPPET = 160;

/** The text as a LIKE pattern means it: % and _ are plain characters. */
function literal(text: string): string {
	return text.replaceAll(/[%\\_]/g, String.raw`\$&`);
}

/** The part of a text around the match, on one line; null without a match. */
function snippet(text: string, wanted: string): string | null {
	const line = text.replaceAll(/\s+/g, " ")
		.trim();
	const at = line.toLowerCase()
		.indexOf(wanted.toLowerCase());
	if (at === -1) return null;
	const start = Math.max(0, at - 40);
	const cut = line.slice(start, start + SNIPPET);
	return `${start > 0 ? "…" : ""}${cut}${start + SNIPPET < line.length ? "…" : ""}`;
}

function firstSnippet(texts: string[], wanted: string): string | null {
	for (const text of texts) {
		const found = snippet(text, wanted);
		if (found) return found;
	}
	return null;
}

function shown(user: { id: number; name: string; nickname: string | null }) {
	return { userId: user.id, name: user.nickname || user.name };
}

export async function searchTickets(prisma: PrismaClient, raw: unknown) {
	const q = typeof raw === "string"
		? raw.replaceAll(/\s+/g, " ")
			.trim()
		: "";
	if (q.length === 0 || q.length > 100) throw new ValidationError("Enter up to 100 characters");
	const number = /^#?\d{1,9}$/.test(q) ? Number(q.replace("#", "")) : null;
	if (q.length < 2 && number === null) throw new ValidationError("Enter at least 2 characters");
	const contains = literal(q);

	const [siteMessages, discordMessages, players] = await Promise.all([
		prisma.ticketMessage.findMany({ where: { body: { contains } }, orderBy: { id: "desc" }, take: MESSAGES, select: { ticketId: true, body: true } }),
		prisma.discordTicketMessage.findMany({ where: { OR: [{ body: { contains } }, { authorName: { contains } }] }, orderBy: { id: "desc" }, take: MESSAGES, select: { ticketId: true, body: true } }),
		prisma.user.findMany({ where: { OR: [{ name: { contains } }, { nickname: { contains } }, ...(number === null ? [] : [{ id: number }])] }, select: { id: true }, take: MESSAGES })
	]);
	const playerIds = players.map(player => player.id);
	const user = { select: { id: true, name: true, nickname: true } };

	const [site, discord] = await Promise.all([
		prisma.ticket.findMany({
			where: {
				OR: [
					{ notes: { contains } },
					{ id: { in: siteMessages.map(message => message.ticketId) } },
					{ userId: { in: playerIds } },
					{ reportedUserId: { in: playerIds } },
					{ notes: { startsWith: "Alliance chat #" }, evidence: { contains } },
					...(/^[\da-f-]{6,36}$/i.test(q) ? [{ id: { startsWith: q } }] : [])
				]
			},
			orderBy: { createdAt: "desc" },
			take: HITS + 1,
			select: { id: true, reason: true, notes: true, evidence: true, resolution: true, createdAt: true, user, reportedUser: user }
		}),
		prisma.discordTicket.findMany({
			where: {
				OR: [
					{ id: { in: [...new Set(discordMessages.map(message => message.ticketId)), ...(number === null ? [] : [number])] } },
					{ siteUserId: { in: playerIds } },
					{ openerName: { contains } },
					{ openerId: q },
					{ answers: { contains } },
					{ closeReason: { contains } }
				]
			},
			orderBy: { createdAt: "desc" },
			take: HITS + 1,
			select: { id: true, category: true, openerName: true, answers: true, closeReason: true, status: true, createdAt: true }
		})
	]);

	const bodies = <T>(messages: { ticketId: T; body: string }[], id: T) => messages.filter(message => message.ticketId === id)
		.map(message => message.body);
	const answersOf = (stored: string) => (JSON.parse(stored) as { value: string }[]).map(answer => answer.value);
	return {
		site: site.slice(0, HITS)
			.map((ticket) => {
				const chat = ticket.notes.startsWith("Alliance chat #") ? evidenceField(ticket.evidence, false).evidence?.chat ?? [] : [];
				return {
					id: ticket.id,
					reason: ticket.reason,
					resolution: ticket.resolution,
					createdAt: ticket.createdAt,
					author: shown(ticket.user),
					reportedUser: shown(ticket.reportedUser),
					snippet: firstSnippet([ticket.notes, ...bodies(siteMessages, ticket.id), ...chat.map(line => `${line.name}: ${line.body}`)], q)
				};
			}),
		discord: discord.slice(0, HITS)
			.map(ticket => ({
				id: ticket.id,
				category: ticket.category,
				openerName: ticket.openerName,
				status: ticket.status,
				createdAt: ticket.createdAt,
				snippet: firstSnippet([...bodies(discordMessages, ticket.id), ...answersOf(ticket.answers), ticket.closeReason ?? ""], q)
			})),
		/** More matches than are listed. */
		more: site.length > HITS || discord.length > HITS
	};
}
