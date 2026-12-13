import { PrismaClient } from "@prisma/client";
import { renderArea } from "./event-history.js";
import { lngLatToWorld } from "./link-preview.js";

const WORLD_PIXELS = 2_048_000;

/** Side of the canvas picture of a report, in canvas pixels. */
export const EVIDENCE_AREA = 96;
/** Chat messages kept before and after a reported message. */
export const EVIDENCE_CHAT_AROUND = 5;

export interface EvidenceChatLine {
	id: number;
	userId: number;
	name: string;
	body: string;
	at: string;
	/** The reported message. */
	reported: boolean;
}

/** What the server saw when the report was made. A later rename, repaint or deleted message does not change it. */
export interface TicketEvidence {
	/** The reported player's name at that moment. */
	name: string;
	/** PNG of the canvas around the reported place, base64; left out for a report without a place. */
	area?: string;
	/** Side of that picture in canvas pixels. */
	areaSize?: number;
	/** The reported chat message with the messages around it, oldest first. */
	chat?: EvidenceChatLine[];
}

export interface EvidenceInput {
	reportedUserId: number;
	latitude: number;
	longitude: number;
	/** A report of an alliance chat message. */
	chat?: { messageId: number; allianceId: number };
	/** False when the report has no place on the canvas (a chat message, a gallery entry). */
	place?: boolean;
}

async function areaOf(prisma: PrismaClient, latitude: number, longitude: number): Promise<string | undefined> {
	const { x, y } = lngLatToWorld(longitude, latitude);
	const half = EVIDENCE_AREA / 2;
	// X goes round the world, so the place stays in the middle next to its edge too.
	const left = (((Math.floor(x) - half) % WORLD_PIXELS) + WORLD_PIXELS) % WORLD_PIXELS;
	const { png } = await renderArea(prisma, { left, top: Math.max(0, Math.floor(y) - half), width: EVIDENCE_AREA, height: EVIDENCE_AREA });
	return png.toString("base64");
}

async function chatOf(prisma: PrismaClient, chat: { messageId: number; allianceId: number }): Promise<EvidenceChatLine[]> {
	const shown = { allianceId: chat.allianceId, deletedBy: null };
	const select = { id: true, userId: true, body: true, createdAt: true };
	const [before, after] = await Promise.all([
		prisma.allianceMessage.findMany({ where: { ...shown, id: { lte: chat.messageId } }, orderBy: { id: "desc" }, take: EVIDENCE_CHAT_AROUND + 1, select }),
		prisma.allianceMessage.findMany({ where: { ...shown, id: { gt: chat.messageId } }, orderBy: { id: "asc" }, take: EVIDENCE_CHAT_AROUND, select })
	]);
	const rows = [...before.toReversed(), ...after];
	const authors = await prisma.user.findMany({ where: { id: { in: [...new Set(rows.map(row => row.userId))] } }, select: { id: true, name: true } });
	const names = new Map(authors.map(author => [author.id, author.name]));
	return rows.map(row => ({
		id: row.id,
		userId: row.userId,
		name: names.get(row.userId) ?? `#${row.userId}`,
		body: row.body,
		at: row.createdAt.toISOString(),
		reported: row.id === chat.messageId
	}));
}

/**
 * The evidence of a new report, as the text stored on the ticket. Each part
 * is best effort: a part that fails is left out, the report is still made.
 */
export async function collectEvidence(prisma: PrismaClient, input: EvidenceInput): Promise<string | null> {
	try {
		const user = await prisma.user.findUnique({ where: { id: input.reportedUserId }, select: { name: true } });
		const evidence: TicketEvidence = { name: user?.name ?? "" };
		if (input.chat) {
			evidence.chat = await chatOf(prisma, input.chat)
				.catch(() => []);
		} else if (input.place !== false) {
			const area = await areaOf(prisma, input.latitude, input.longitude)
				.catch(() => undefined as string | undefined);
			if (area) {
				evidence.area = area;
				evidence.areaSize = EVIDENCE_AREA;
			}
		}
		return JSON.stringify(evidence);
	} catch (error) {
		console.warn("[Ticket] evidence was not collected:", error);
		return null;
	}
}

/** `{ evidence }` of a ticket for the staff lists, nothing when it has none. */
export function evidenceField(stored: string | null | undefined, withArea = true): { evidence?: TicketEvidence } {
	if (!stored) return {};
	try {
		const evidence = JSON.parse(stored) as TicketEvidence;
		if (!withArea) {
			delete evidence.area;
			delete evidence.areaSize;
		}
		return { evidence };
	} catch {
		return {};
	}
}
