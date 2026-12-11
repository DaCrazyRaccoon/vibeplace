import { App, NextFunction, Response } from "@tinyhttp/app";
import { prisma } from "../config/database.js";
import { ReportRejectedError, TicketService } from "../services/ticket.js";
import { AuthenticatedRequest, BanReason, TicketResolution } from "../types/index.js";
import { authMiddleware } from "../middleware/auth.js";
import { singleUpload } from "../middleware/errorHandler.js";
import { adminMiddleware } from "./admin.js";
import { isOwnerRole, OWNER_PROTECTED } from "../utils/roles.js";
import { Prisma, Ticket } from "@prisma/client";
import multer from "multer";

const ticketService = new TicketService(prisma);

const MAX_USER_ID = 2_147_483_647;

/** The answer for a report about an account that does not exist (audit B-19; it was a foreign-key 500). */
function answerUnknownUser(res: Response) {
	res.status(404)
		.json({ error: "User not found", status: 404 });
}

/**
 * Banned accounts cannot file reports (audit X-18: reports were a harassment
 * channel towards staff and players). Runs before the upload is read.
 */
async function refuseBanned(req: AuthenticatedRequest, res: Response, next?: NextFunction) {
	try {
		const reporter = await prisma.user.findUnique({
			where: { id: req.user!.id },
			select: { banned: true }
		});
		if (!reporter || reporter.banned) {
			return res.status(403)
				.json({ error: "Banned accounts cannot report players", status: 403 });
		}
		return next?.();
	} catch (error) {
		console.error("Error checking the reporter:", error);
		return res.status(500)
			.json({ error: "Internal Server Error", status: 500 });
	}
}

async function makeTicket(req: AuthenticatedRequest, res: Response, options: { playerLimits?: boolean; sanction?: boolean } = {}): Promise<Ticket | undefined> {
	// A request that is not multipart has no parsed body (audit B-19).
	const body = req.body ?? {};
	const reportedUserId = Number.parseInt(body.reportedUserId ?? "");
	const latitude = Number.parseFloat(body.latitude ?? "");
	const longitude = Number.parseFloat(body.longitude ?? "");
	const zoom = Number.parseFloat(body.zoom ?? "");
	const reason = body.reason;
	const notes = body.notes;
	const image = req.file;

	// 0 is a valid coordinate and zoom (audit B2-26): only absent values are missing.
	if (Number.isNaN(reportedUserId) || reportedUserId === 0 || Number.isNaN(latitude) || Number.isNaN(longitude) || Number.isNaN(zoom) || !reason) {
		res.status(400)
			.json({ error: "Parameters missing", status: 400 });
		return;
	}

	// negative user ids can correlate to the suspended account user or a system account. so we are going to block those requests.
	if (reportedUserId < 0) {
		res.status(400)
			.json({ error: "You cannot report a user id with a negative integer.", status: 400 });
		return;
	}

	if (typeof notes !== "string" || notes.length < 5) {
		res.status(400)
			.json({ error: "Note must be at least 5 characters", status: 400 });
		return;
	}
	// TEXT column since Batch 6 (audit D19); the cap keeps reports readable.
	if (notes.length > 2000) {
		res.status(400)
			.json({ error: "Note must be at most 2000 characters", status: 400 });
		return;
	}

	if (!image) {
		res.status(400)
			.json({ error: "Image is required", status: 400 });
		return;
	}

	if (!Object.values(BanReason)
		.includes(reason)) {
		res.status(400)
			.json({ error: "Invalid ban reason", status: 400 });
		return;
	}

	// User.id is a signed 32-bit INT: a bigger id is no account either.
	const reported = reportedUserId <= MAX_USER_ID && await prisma.user.findUnique({
		where: { id: reportedUserId },
		select: { id: true, role: true }
	});
	if (!reported) {
		answerUnknownUser(res);
		return;
	}
	// A direct ban or timeout of the owner is refused before a ticket exists.
	if (options.sanction && isOwnerRole(reported.role)) {
		res.status(403)
			.json({ error: OWNER_PROTECTED, status: 403 });
		return;
	}

	try {
		return await ticketService.reportUser({
			reportingUserId: req.user!.id,
			reportedUserId,
			latitude,
			longitude,
			zoom,
			reason,
			notes,
			image
		}, options);
	} catch (error) {
		// Image rules (audit X-4) and report limits (audit X-10).
		if (error instanceof ReportRejectedError) {
			res.status(error.status)
				.json({ error: error.message, status: error.status });
			return;
		}
		// The account was deleted after the check above (foreign key).
		if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2003") {
			answerUnknownUser(res);
			return;
		}
		throw error;
	}
}

export default function (app: App) {
	// No filter on the declared type: the ticket service accepts PNG, JPEG and
	// WebP by content (audit X-4).
	const imageUpload = multer({
		storage: multer.memoryStorage(),
		limits: {
			fileSize: 10 * 1024 * 1024, // 10MB
			files: 1,
			// busboy defaults are unlimited fields of 1 MB each, held in memory.
			fields: 20,
			fieldSize: 16 * 1024,
			parts: 21
		}
	});

	// Upload errors answer JSON 400, or 413 for a file over 10 MB (audit B-19).
	const reportImage = singleUpload(imageUpload, "image", "Image file too large (max 10 MB)");

	app.post("/report-user", authMiddleware, refuseBanned, reportImage, async (req: AuthenticatedRequest, res) => {
		try {
			const ticket = await makeTicket(req, res, { playerLimits: true });
			if (!ticket) {
				return;
			}

			return res.status(200)
				.json({});
		} catch (error) {
			console.error("Error reporting user:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});

	// The caller's own reports and what became of them, 20 a page (?page=1).
	app.get("/report-user/mine", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const raw = req.query["page"];
			const page = raw === undefined ? 1 : (typeof raw === "string" && /^[1-9]\d{0,5}$/.test(raw) ? Number(raw) : Number.NaN);
			if (Number.isNaN(page)) {
				return res.status(400)
					.json({ error: "Bad Request", status: 400 });
			}
			return res.json(await ticketService.listMine(req.user!.id, page));
		} catch (error) {
			console.error("Error listing the caller's reports:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});

	app.post("/admin/ban-user", authMiddleware, adminMiddleware, reportImage, async (req: AuthenticatedRequest, res) => {
		try {
			const ticket = await makeTicket(req, res, { sanction: true });
			if (!ticket) {
				return;
			}

			await ticketService.resolve(ticket.id, req.user!.id, TicketResolution.Ban);

			return res.status(200)
				.json({});
		} catch (error) {
			console.error("Error reporting user:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});

	app.post("/moderator/timeout-user", authMiddleware, adminMiddleware, reportImage, async (req: AuthenticatedRequest, res) => {
		try {
			const ticket = await makeTicket(req, res, { sanction: true });
			if (!ticket) {
				return;
			}

			await ticketService.resolve(ticket.id, req.user!.id, TicketResolution.Timeout);

			return res.status(200)
				.json({});
		} catch (error) {
			console.error("Error reporting user:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});
}
