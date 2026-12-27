import { App } from "@tinyhttp/app";
import { prisma } from "../config/database.js";
import { authMiddleware } from "../middleware/auth.js";
import { linkedForSocial } from "../middleware/linked.js";
import { AllianceActionError } from "../services/alliance-additions.js";
import {
	activityPage,
	CHAT_RATE_LIMIT,
	CHAT_RATE_WINDOW_MS,
	chatPage,
	chatReportTarget,
	contributions,
	createJoinRequest,
	declineJoinRequest,
	deleteChat,
	getInvite,
	listJoinRequests,
	myJoinRequests,
	parseBefore,
	postChat,
	publicAlliance,
	regenerateInvite,
	setAcceptRequests,
	setTemplateHidden,
	templatePlacement,
	updateInvite,
	withdrawJoinRequest
} from "../services/alliance-social.js";
import type { AllianceService } from "../services/alliance.js";
import { rateLimiter } from "../services/rate-limiter.js";
import { ReportRejectedError, TicketService } from "../services/ticket.js";
import { AuthenticatedRequest, BanReason } from "../types/index.js";
import { createErrorResponse, HTTP_STATUS } from "../utils/response.js";
import { parsePositiveInt } from "../validators/common.js";
import { handleAllianceError } from "./alliance-additions.js";

/**
 * Alliance social routes (services/alliance-social.ts): chat, activity feed,
 * contribution table, join requests, invite link limits, the member's
 * alliance template on the map and the public alliance page. Every route
 * needs a session, and all but the join-request routes of a player a
 * membership (403 without one); GET /alliances/:id is public.
 */

/** Other writes of this file per account in WRITE_WINDOW_MS. */
export const SOCIAL_WRITE_LIMIT = 20;
export const SOCIAL_WRITE_WINDOW_MS = 60_000;
/** Public page reads per address and minute. */
const PUBLIC_PAGE_PER_MINUTE = 120;

function tooMany(message: string): AllianceActionError {
	return new AllianceActionError(message, 429);
}

/** Counts one write of the account; throws the 429 refusal past the limit. */
function countWrite(req: AuthenticatedRequest, scope = "alliance-social", limit = SOCIAL_WRITE_LIMIT, windowMs = SOCIAL_WRITE_WINDOW_MS, message = "Too many changes. Please try again later."): void {
	if (!rateLimiter.checkRateLimit(String(req.user!.id), limit, windowMs, scope).allowed) {
		throw tooMany(message);
	}
}

const ticketService = new TicketService(prisma);

export default function (app: App, allianceService: AllianceService) {
	/* Chat */
	app.get("/alliance/chat", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			return res.json(await chatPage(prisma, req.user!.id, parseBefore(req.query["before"])));
		} catch (error) {
			return handleAllianceError(error, res);
		}
	});

	app.post("/alliance/chat", authMiddleware, linkedForSocial, async (req: AuthenticatedRequest, res) => {
		try {
			countWrite(req, "alliance-chat", CHAT_RATE_LIMIT, CHAT_RATE_WINDOW_MS, "You are sending messages too fast. Wait a few seconds.");
			return res.json(await postChat(prisma, req.user!.id, req.body?.body, req.user!.suspended !== false));
		} catch (error) {
			return handleAllianceError(error, res);
		}
	});

	app.delete("/alliance/chat/:id", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const id = parsePositiveInt(req.params["id"]);
			if (id === null) {
				return res.status(HTTP_STATUS.BAD_REQUEST)
					.json(createErrorResponse("Bad Request", HTTP_STATUS.BAD_REQUEST));
			}
			countWrite(req);
			return res.json(await deleteChat(prisma, req.user!.id, id));
		} catch (error) {
			return handleAllianceError(error, res);
		}
	});

	// A report is a ticket about the author of the message, in the queue of
	// the pixel reports: the message, its id and the alliance are in the notes
	// (services/alliance-social.ts chatReportNotes), there is no image. The
	// limits of a player report apply (services/ticket.ts), and a player
	// reports a message once.
	app.post("/alliance/chat/:id/report", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const id = parsePositiveInt(req.params["id"]);
			if (id === null) {
				return res.status(HTTP_STATUS.BAD_REQUEST)
					.json(createErrorResponse("Bad Request", HTTP_STATUS.BAD_REQUEST));
			}
			countWrite(req);
			const reason = req.body?.reason ?? BanReason.InappropriateContent;
			if (typeof reason !== "string" || reason === BanReason.IPList || !Object.values(BanReason)
				.includes(reason as BanReason)) {
				throw new AllianceActionError("Invalid reason", 400);
			}
			const target = await chatReportTarget(prisma, req.user!.id, id, req.body?.notes, req.user!.suspended !== false);
			try {
				await ticketService.reportUser({
					reportingUserId: req.user!.id,
					...target,
					zoom: 11,
					reason: reason as BanReason
				}, { playerLimits: true });
			} catch (error) {
				if (error instanceof ReportRejectedError) {
					throw new AllianceActionError(error.message, error.status);
				}
				throw error;
			}
			return res.json({ success: true });
		} catch (error) {
			return handleAllianceError(error, res);
		}
	});

	/* Activity and contributions */
	app.get("/alliance/activity", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			return res.json(await activityPage(prisma, req.user!.id, parseBefore(req.query["before"])));
		} catch (error) {
			return handleAllianceError(error, res);
		}
	});

	app.get("/alliance/contributions", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			return res.json(await contributions(prisma, req.user!.id, req.query["sort"]));
		} catch (error) {
			return handleAllianceError(error, res);
		}
	});

	/* Invite link (leaders) */
	app.get("/alliance/invite", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			return res.json(await getInvite(prisma, req.user!.id));
		} catch (error) {
			return handleAllianceError(error, res);
		}
	});

	app.put("/alliance/invite", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			countWrite(req);
			return res.json(await updateInvite(prisma, req.user!.id, req.body));
		} catch (error) {
			return handleAllianceError(error, res);
		}
	});

	app.post("/alliance/invite/regenerate", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			countWrite(req);
			return res.json(await regenerateInvite(prisma, req.user!.id, req.body));
		} catch (error) {
			return handleAllianceError(error, res);
		}
	});

	/* Join requests: the leaders' side */
	app.get("/alliance/requests", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			return res.json(await listJoinRequests(prisma, req.user!.id));
		} catch (error) {
			return handleAllianceError(error, res);
		}
	});

	for (const action of ["approve", "decline"] as const) {
		app.post(`/alliance/requests/${action}`, authMiddleware, async (req: AuthenticatedRequest, res) => {
			try {
				const requesterId = parsePositiveInt(req.body?.userId);
				if (requesterId === null) {
					return res.status(HTTP_STATUS.BAD_REQUEST)
						.json(createErrorResponse("Bad Request", HTTP_STATUS.BAD_REQUEST));
				}
				return res.json(action === "approve"
					? await allianceService.approveJoinRequest(req.user!.id, requesterId)
					: await declineJoinRequest(prisma, req.user!.id, requesterId));
			} catch (error) {
				return handleAllianceError(error, res);
			}
		});
	}

	app.put("/alliance/requests/settings", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			countWrite(req);
			return res.json(await setAcceptRequests(prisma, req.user!.id, req.body?.acceptRequests));
		} catch (error) {
			return handleAllianceError(error, res);
		}
	});

	/* Join requests: the player's side */
	app.get("/alliance/requests/mine", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			return res.json(await myJoinRequests(prisma, req.user!.id));
		} catch (error) {
			return handleAllianceError(error, res);
		}
	});

	app.post("/alliances/:id/requests", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const allianceId = parsePositiveInt(req.params["id"]);
			if (allianceId === null) {
				return res.status(HTTP_STATUS.BAD_REQUEST)
					.json(createErrorResponse("Bad Request", HTTP_STATUS.BAD_REQUEST));
			}
			countWrite(req, "alliance-request", 10, 10 * 60_000, "Too many join requests. Please try again later.");
			return res.json(await createJoinRequest(prisma, req.user!.id, allianceId, req.body?.message, req.user!.suspended !== false));
		} catch (error) {
			return handleAllianceError(error, res);
		}
	});

	app.delete("/alliances/:id/requests", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const allianceId = parsePositiveInt(req.params["id"]);
			if (allianceId === null) {
				return res.status(HTTP_STATUS.BAD_REQUEST)
					.json(createErrorResponse("Bad Request", HTTP_STATUS.BAD_REQUEST));
			}
			return res.json(await withdrawJoinRequest(prisma, req.user!.id, allianceId));
		} catch (error) {
			return handleAllianceError(error, res);
		}
	});

	/* The alliance template on the member's map */
	app.get("/alliance/template/placement", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			return res.json(await templatePlacement(prisma, req.user!.id));
		} catch (error) {
			return handleAllianceError(error, res);
		}
	});

	app.put("/alliance/template/hidden", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			countWrite(req);
			return res.json(await setTemplateHidden(prisma, req.user!.id, req.body?.hidden));
		} catch (error) {
			return handleAllianceError(error, res);
		}
	});

	// Public: what everyone may see of an alliance. Registered after
	// /alliances/hq (routes/alliance-additions.ts), which is not an id.
	app.get("/alliances/:id", async (req, res) => {
		try {
			const id = /^\d{1,10}$/.test(req.params["id"] ?? "") ? Number(req.params["id"]) : 0;
			if (!rateLimiter.checkRateLimit(req.ip!, PUBLIC_PAGE_PER_MINUTE, 60_000, "alliance-page").allowed) {
				return res.status(429)
					.json(createErrorResponse("Too many requests. Please try again later.", 429));
			}
			const page = id > 0 ? await publicAlliance(prisma, id) : null;
			if (!page) {
				return res.status(HTTP_STATUS.NOT_FOUND)
					.json(createErrorResponse("Not Found", HTTP_STATUS.NOT_FOUND));
			}
			res.setHeader("Cache-Control", "public, max-age=60");
			return res.json(page);
		} catch (error) {
			return handleAllianceError(error, res);
		}
	});
}
