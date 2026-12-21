import { App, Response } from "@tinyhttp/app";
import { prisma } from "../config/database.js";
import { authMiddleware, requireRole } from "../middleware/auth.js";
import { emitToStaff } from "../services/live.js";
import { claimsOf, claimTicket, releaseTicket } from "../services/ticket-claim.js";
import { evidenceField } from "../services/ticket-evidence.js";
import { CLOSE_TOGETHER, openReports, relatedReports, reporterRecords } from "../services/ticket-group.js";
import { addTicketMessage, readTicketMessage, replyToReporter, staffThread, warnReported } from "../services/ticket-message.js";
import { searchTickets } from "../services/ticket-search.js";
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
		select: { id: true, userId: true, reportedUserId: true, resolution: true, createdAt: true, latitude: true, longitude: true, notes: true }
	});
	if (!ticket) throw new TicketStateError("Ticket not found", 404);
	return ticket;
}

const PROFILE_REPORTS = 10;
/** Related reports listed under a ticket. */
const RELATED_SHOWN = CLOSE_TOGETHER;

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

	// The other open reports that belong to this one: about the same player, and about others at the same place.
	app.get("/moderator/tickets/:id/related", authMiddleware, staffOnly, async (req, res) => {
		try {
			const ticket = await ticketById(req.params["id"]);
			const related = relatedReports(ticket, await openReports(prisma));
			const ids = [...related.player, ...related.place].slice(0, RELATED_SHOWN)
				.map(report => report.id);
			const name = { select: { id: true, name: true, nickname: true } };
			const rows = await prisma.ticket.findMany({ where: { id: { in: ids } }, orderBy: { createdAt: "desc" }, select: { id: true, reason: true, createdAt: true, user: name, reportedUser: name } });
			const view = (reports: { id: string }[]) => {
				const wanted = new Set(reports.map(report => report.id));
				return rows.filter(row => wanted.has(row.id))
					.map(row => ({
						id: row.id,
						reason: row.reason,
						createdAt: row.createdAt,
						author: { userId: row.user.id, name: row.user.nickname || row.user.name },
						reportedUser: { userId: row.reportedUser.id, name: row.reportedUser.nickname || row.reportedUser.name }
					}));
			};
			return res.json({ player: view(related.player), place: view(related.place) });
		} catch (error) {
			return answerError(res, error, "related reports");
		}
	});

	// Website and Discord tickets that match ?q= (words, a player, an id).
	app.get("/moderator/ticket-search", authMiddleware, staffOnly, async (req, res) => {
		try {
			return res.json(await searchTickets(prisma, req.query["q"]));
		} catch (error) {
			return answerError(res, error, "ticket search");
		}
	});

	// { body, note?, to? }: a message to the reporter, a note only staff see, or (to: "reported") a message to the reported player.
	app.post("/moderator/tickets/:id/messages", authMiddleware, staffOnly, async (req: AuthenticatedRequest, res) => {
		try {
			const body = readTicketMessage(req.body?.body);
			const ticket = await ticketById(req.params["id"]);
			if (req.body?.note === true) await addTicketMessage(prisma, ticket.id, req.user!.id, "note", body);
			else if (req.body?.to === "reported") await warnReported(prisma, ticket, req.user!.id, body);
			else await replyToReporter(prisma, ticket, req.user!.id, body);
			void emitToStaff("ticket");
			return res.json({ messages: await staffThread(prisma, ticket.id) });
		} catch (error) {
			return answerError(res, error, "ticket message");
		}
	});

	// { claimed }: take an open ticket with the other open reports about that player, or let them go (your own; an admin any).
	app.post("/moderator/tickets/:id/claim", authMiddleware, staffOnly, async (req: AuthenticatedRequest, res) => {
		try {
			const ticket = await ticketById(req.params["id"]);
			const group = await prisma.ticket.findMany({ where: { OR: [{ id: ticket.id }, { reportedUserId: ticket.reportedUserId, resolution: null }] }, select: { id: true, reportedUserId: true, createdAt: true }, take: CLOSE_TOGETHER });
			if (req.body?.claimed === false) {
				const claim = (await claimsOf(prisma, [ticket])).get(ticket.id);
				if (claim && claim.id !== req.user!.id && !isAdminRole(req.user!.role)) {
					return refuse(res, 403, `${claim.name} is on this ticket`);
				}
				const held = claim ? await claimsOf(prisma, group) : new Map();
				for (const report of claim ? group : []) {
					if (held.get(report.id)?.id === claim!.id) await releaseTicket(prisma, report, req.user!.id);
				}
				void emitToStaff("ticket");
				return res.json({ claimedBy: null });
			}
			if (ticket.resolution !== null) return refuse(res, 409, "Ticket already resolved");
			const claim = await claimTicket(prisma, ticket, req.user!.id, "site");
			if (claim && claim.id !== req.user!.id) return refuse(res, 409, `${claim.name} is on this ticket`);
			for (const report of group) await claimTicket(prisma, report, req.user!.id, "site");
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
			const [about, filed, records] = await Promise.all([reportsWhere({ reportedUserId: userId }), reportsWhere({ userId }), reporterRecords(prisma, [userId])]);
			return res.json({ about, filed: { ...filed, record: records.get(userId) ?? { right: 0, closed: 0 } } });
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
