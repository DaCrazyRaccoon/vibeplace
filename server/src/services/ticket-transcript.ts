import { PrismaClient } from "@prisma/client";
import { evidenceField } from "./ticket-evidence.js";
import { staffThread } from "./ticket-message.js";

/** A ticket as a small text file. The ticket itself stays in the database, so the file can be made again at any time. */
export interface Transcript {
	name: string;
	text: string;
}

export function when(date: Date | string): string {
	return `${new Date(date)
		.toISOString()
		.slice(0, 16)
		.replace("T", " ")} UTC`;
}

function named(user: { id: number; name: string; nickname: string | null }): string {
	return `${user.nickname || user.name} (#${user.id})`;
}

const KIND_LABEL = { staff: "staff", player: "reporter", note: "staff note", warning: "staff, to the reported player" } as const;
const OUTCOME: Record<string, string> = { ignore: "no action", timeout: "timeout", ban: "ban" };

export async function ticketTranscript(prisma: PrismaClient, ticketId: string): Promise<Transcript> {
	const user = { select: { id: true, name: true, nickname: true } };
	const [ticket, messages] = await Promise.all([
		prisma.ticket.findUniqueOrThrow({
			where: { id: ticketId },
			select: { reason: true, notes: true, evidence: true, resolution: true, latitude: true, longitude: true, createdAt: true, updatedAt: true, user, reportedUser: user, moderatorUser: user }
		}),
		staffThread(prisma, ticketId)
	]);
	const { evidence } = evidenceField(ticket.evidence, false);
	const lines = [
		`Ticket ${ticketId}`,
		`Reported player: ${named(ticket.reportedUser)}${evidence?.name && evidence.name !== ticket.reportedUser.name ? `, named ${evidence.name} when reported` : ""}`,
		`Reported by: ${named(ticket.user)}`,
		`Reason: ${ticket.reason}`,
		`Opened: ${when(ticket.createdAt)}`,
		ticket.resolution === null
			? "State: open"
			: `Closed: ${when(ticket.updatedAt)}, ${OUTCOME[ticket.resolution] ?? ticket.resolution}${ticket.moderatorUser ? `, by ${named(ticket.moderatorUser)}` : ""}`,
		`Place: ${ticket.latitude}, ${ticket.longitude}`,
		"",
		"Report",
		ticket.notes
	];
	if (evidence?.chat?.length) {
		lines.push("", "Chat when reported", ...evidence.chat.map(line => `[${when(line.at)}] ${line.name} (#${line.userId})${line.reported ? " [reported]" : ""}: ${line.body}`));
	}
	lines.push("", "Conversation", ...messages.map(message => `[${when(message.createdAt)}] ${message.author.name} (${KIND_LABEL[message.kind]}): ${message.body}`));
	if (messages.length === 0) lines.push("No messages");
	return { name: `ticket-${ticketId.slice(0, 8)}.txt`, text: `${lines.join("\n")}\n` };
}
