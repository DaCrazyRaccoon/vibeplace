import { Request, Response } from "@tinyhttp/app";
import { prisma } from "../config/database.js";
import { chatReportContext } from "../services/alliance-social.js";
import type { TicketClaim } from "../services/ticket-claim.js";
import type { ThreadSummary } from "../services/ticket-message.js";
import { evidenceField } from "../services/ticket-evidence.js";

/**
 * Ticket handlers and answer parts that the /admin/* and /moderator/* paths
 * share (audit S-11). Every path stays registered with its own gate
 * (adminMiddleware or the staff gate); only the code is shared, and the
 * answers are the same as before, key order included.
 */

/** `{ tickets: n }`: the open tickets. */
export async function openTicketsCount(_req: Request, res: Response) {
	try {
		const count = await prisma.ticket.count({
			where: { resolution: null }
		});
		return res.status(200)
			.json({ tickets: count });
	} catch (error) {
		console.error("Error counting open tickets:", error);
		return res.status(500)
			.json({ error: "Internal Server Error", status: 500 });
	}
}

/** `{ tickets: n }`: the open tickets marked severe. */
export async function severeOpenTicketsCount(_req: Request, res: Response) {
	try {
		const count = await prisma.ticket.count({
			where: {
				severe: true,
				resolution: null
			}
		});
		return res.status(200)
			.json({ tickets: count });
	} catch (error) {
		console.error("Error counting severe open tickets:", error);
		return res.status(500)
			.json({ error: "Internal Server Error", status: 500 });
	}
}

/** Legacy stub (audit L-23, owner decision Q17: stubs stay): no ticket assignment. */
export async function assignNewTickets(_req: Request, res: Response) {
	try {
		// TODO
		return res.json({
			newTicketsIds: []
		});
	} catch (error) {
		console.error("Error assigning new tickets:", error);
		return res.status(500)
			.json({ error: "Internal Server Error", status: 500 });
	}
}

/** The public fields of a ticket's author or reported player in the ticket lists. */
export function ticketListUser(user: { id: number; name: string; nickname: string | null; discord: string | null; country: string | null; banned: boolean }) {
	return {
		id: user.id,
		name: user.nickname || user.name,
		discord: user.discord || "",
		country: user.country,
		banned: user.banned
	};
}

/** A ticket's conversation in the staff lists: its length, whether the player waits for an answer, and who claimed it. */
export function conversationFields(thread: ThreadSummary | undefined, claim: TicketClaim | undefined) {
	return {
		messageCount: thread?.count ?? 0,
		waiting: thread?.waiting ?? false,
		claimedBy: claim ? { userId: claim.id, name: claim.name } : null
	};
}

/** `{ chat }` for the report of an alliance chat message, nothing for any other ticket. */
export function chatField(notes: string, hasImage: boolean) {
	const chat = chatReportContext({ notes, hasImage });
	return chat ? { chat } : {};
}

/** One report of the ticket lists, with its image as base64 ("" without one). */
export function ticketListReport(ticket: { id: string; latitude: number; longitude: number; zoom: number; reason: string; notes: string; image: Uint8Array | null; evidence?: string | null; createdAt: Date }) {
	return {
		id: ticket.id,
		latitude: ticket.latitude,
		longitude: ticket.longitude,
		zoom: ticket.zoom,
		reason: ticket.reason,
		notes: ticket.notes,
		// Only on the report of an alliance chat message: the message, read from the notes.
		...chatField(ticket.notes, ticket.image !== null),
		...evidenceField(ticket.evidence),
		image: ticket.image
			? Buffer.from(ticket.image)
				.toString("base64")
			: "",
		createdAt: ticket.createdAt
	};
}
