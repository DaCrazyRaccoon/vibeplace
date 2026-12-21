import { App, Response } from "@tinyhttp/app";
import { prisma } from "../config/database.js";
import { authMiddleware, requireRole } from "../middleware/auth.js";
import { emitToStaff } from "../services/live.js";
import { claimsOf, claimTicket, releaseTicket } from "../services/ticket-claim.js";
import { evidenceField } from "../services/ticket-evidence.js";
import { addTicketMessage, readTicketMessage, replyToReporter, staffThread } from "../services/ticket-message.js";
import { TicketService, TicketStateError } from "../services/ticket.js";
import { ticketTranscript } from "../services/ticket-transcript.js";
import { AuthenticatedRequest } from "../types/index.js";
import { ValidationError } from "../utils/error.js";
import { isAdminRole, isStaffRole } from "../utils/roles.js";
import { parsePositiveInt } from "../validators/common.js";

const ticketService = new TicketService(prisma);
const staffOnly = requireRole(isStaffRole);

function refuse(res: Response, status: number, error: string) {
	return res.status(status)
		.json({ error, status });
}

function answerError(res: Response, error: unknown, what: string) {
	if (error instanceof ValidationError) return refuse(res, 400, error.message);
	if (error instanceof TicketStateError) return refuse(res, error.status, error.message);
	console.error(`Error with the ${what}:`, error);
	return refuse(res, 500, "Internal Server Error");
}

async function ticketById(id: string | undefined) {
	const ticket = await prisma.ticket.findUnique({
		where: { id: id ?? "" },
		select: { id: true, userId: true, reportedUserId: true, resolution: true, createdAt: true }
	});
	if (!ticket) throw new TicketStateError("Ticket not found", 404);
	return ticket;
}

const PROFILE_REPORTS = 10;

/** The newest reports of one side of a player's account, and how many there are. */
async function reportsWhere(where: { reportedUserId: number } | { userId: number }) {
	const name = { select: { id: true, name: true, nickname: true } };
	const [total, rows] = await Promise.all([
		prisma.ticket.count({ where }),
		prisma.ticket.findMany({ where, orderBy: { createdAt: "desc" }, take: PROFILE_REPORTS, select: { id: true, reason: true, resolution: true, createdAt: true, user: name, reportedUser: name } })
	]);
	return {
		total,
		reports: rows.map(row => {
			const other = "userId" in where ? row.reportedUser : row.user;
			return { id: row.id, reason: row.reason, resolution: row.resolution, createdAt: row.createdAt, other: { userId: other.id, name: other.nickname || other.name } };
		})
	};
}

export default function (app: App) {
	// The conversation of one ticket, with what the lists leave out: the
	// screenshot and what the server kept when the report was made.
	app.get("/moderator/tickets/:id/thread", authMiddleware, staffOnly, async (req, res) => {
		try {
			const ticket = await ticketById(req.params["id"]);
			const [messages, claims, stored] = await Promise.all([
				staffThread(prisma, ticket.id),
				claimsOf(prisma, [ticket]),
				prisma.ticket.findUnique({ where: { id: ticket.id }, select: { image: true, evidence: true } })
			]);
			const claim = claims.get(ticket.id);
			return res.json({
				messages,
				claimedBy: claim ? { userId: claim.id, name: claim.name } : null,
				imageUrl: stored?.image
					? `data:image/jpeg;base64,${Buffer.from(stored.image)
						.toString("base64")}`
					: "",
				...evidenceField(stored?.evidence)
			});
		} catch (error) {
			return answerError(res, error, "ticket conversation");
		}
	});

	// { body, note? }: a message to the reporter, or a note only staff see.
	app.post("/moderator/tickets/:id/messages", authMiddleware, staffOnly, async (req: AuthenticatedRequest, res) => {
		try {
			const body = readTicketMessage(req.body?.body);
			const ticket = await ticketById(req.params["id"]);
			await (req.body?.note === true
				? addTicketMessage(prisma, ticket.id, req.user!.id, "note", body)
				: replyToReporter(prisma, ticket, req.user!.id, body));
			void emitToStaff("ticket");
			return res.json({ messages: await staffThread(prisma, ticket.id) });
		} catch (error) {
			return answerError(res, error, "ticket message");
		}
	});

	// { claimed }: take an open ticket, or let it go (your own; an admin any).
	app.post("/moderator/tickets/:id/claim", authMiddleware, staffOnly, async (req: AuthenticatedRequest, res) => {
		try {
			const ticket = await ticketById(req.params["id"]);
			if (req.body?.claimed === false) {
				const claim = (await claimsOf(prisma, [ticket])).get(ticket.id);
				if (claim && claim.id !== req.user!.id && !isAdminRole(req.user!.role)) {
					return refuse(res, 403, `${claim.name} is on this ticket`);
				}
				if (claim) await releaseTicket(prisma, ticket, req.user!.id);
				void emitToStaff("ticket");
				return res.json({ claimedBy: null });
			}
			if (ticket.resolution !== null) return refuse(res, 409, "Ticket already resolved");
			const claim = await claimTicket(prisma, ticket, req.user!.id, "site");
			if (claim && claim.id !== req.user!.id) return refuse(res, 409, `${claim.name} is on this ticket`);
			void emitToStaff("ticket");
			return res.json({ claimedBy: claim ? { userId: claim.id, name: claim.name } : null });
		} catch (error) {
			return answerError(res, error, "ticket claim");
		}
	});

	app.post("/moderator/tickets/:id/reopen", authMiddleware, staffOnly, async (req: AuthenticatedRequest, res) => {
		try {
			await ticketService.reopen(req.params["id"] ?? "", req.user!.id);
			return res.json({ success: true });
		} catch (error) {
			return answerError(res, error, "ticket reopening");
		}
	});

	// { name, text }: the whole ticket as a text file to keep.
	app.get("/moderator/tickets/:id/transcript", authMiddleware, staffOnly, async (req, res) => {
		try {
			const ticket = await ticketById(req.params["id"]);
			return res.json(await ticketTranscript(prisma, ticket.id));
		} catch (error) {
			return answerError(res, error, "ticket transcript");
		}
	});

	// The reports about a player and the ones they made, newest first.
	app.get("/moderator/users/:id/reports", authMiddleware, staffOnly, async (req, res) => {
		try {
			const userId = parsePositiveInt(req.params["id"]);
			if (userId === null) return refuse(res, 400, "Bad Request");
			const [about, filed] = await Promise.all([reportsWhere({ reportedUserId: userId }), reportsWhere({ userId })]);
			return res.json({ about, filed });
		} catch (error) {
			return answerError(res, error, "player's reports");
		}
	});

	// The reporter's answer on their own open report.
	app.post("/report-user/:id/messages", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			return res.json({ messages: await ticketService.answer(req.params["id"] ?? "", req.user!.id, readTicketMessage(req.body?.body)) });
		} catch (error) {
			return answerError(res, error, "report answer");
		}
	});
}
