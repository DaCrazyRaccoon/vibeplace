import { App, Response } from "@tinyhttp/app";
import { authMiddleware } from "../middleware/auth.js";
import { linkedForSocial } from "../middleware/linked.js";
import { handleServiceError } from "../middleware/errorHandler.js";
import { AllianceConflictError, AllianceService } from "../services/alliance.js";
import { parsePositiveInt, validatePaginationPage } from "../validators/common.js";
import { createErrorResponse, HTTP_STATUS } from "../utils/response.js";
import { prisma } from "../config/database.js";
import { AuthenticatedRequest } from "../types/index.js";
import { isCrossSiteRequest } from "../utils/cross-site.js";
import allianceTemplate from "./alliance-template.js";
import allianceAdditions, { handleAllianceError } from "./alliance-additions.js";
import allianceSocial from "./alliance-social.js";

const allianceService = new AllianceService(prisma);

export default function (app: App) {
	allianceTemplate(app);
	allianceAdditions(app);
	allianceSocial(app, allianceService);

	app.get("/alliance", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const result = await allianceService.getUserAlliance(req.user!.id);
			return res.json(result);
		} catch (error) {
			return handleServiceError(error as Error, res);
		}
	});

	app.post("/alliance", authMiddleware, linkedForSocial, async (req: AuthenticatedRequest, res) => {
		try {
			const { name } = req.body ?? {};
			if (typeof name !== "string") {
				return res.status(HTTP_STATUS.BAD_REQUEST)
					.json(createErrorResponse("Alliance name is required", HTTP_STATUS.BAD_REQUEST));
			}

			const result = await allianceService.createAlliance(req.user!.id, { name });
			return res.json(result);
		} catch (error) {
			// A parallel create took the name first (audit B-22).
			if (error instanceof AllianceConflictError) {
				return res.status(409)
					.json(createErrorResponse(error.message, 409));
			}
			return handleServiceError(error as Error, res);
		}
	});

	app.post("/alliance/update-description", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const { description } = req.body ?? {};
			const result = await allianceService.updateDescription(req.user!.id, { description });
			return res.json(result);
		} catch (error) {
			return handleServiceError(error as Error, res);
		}
	});

	app.post("/alliance/rename", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const { name } = req.body ?? {};
			return res.json(await allianceService.rename(req.user!.id, name));
		} catch (error) {
			return handleServiceError(error as Error, res);
		}
	});

	app.get("/alliance/invites", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const result = await allianceService.getInvites(req.user!.id);
			return res.json(result);
		} catch (error) {
			return handleServiceError(error as Error, res);
		}
	});

	const join = async (req: AuthenticatedRequest, res: Response) => {
		try {
			const invite = req.params["invite"] as string;
			const result = await allianceService.joinAlliance(req.user!.id, invite);
			return res.json(result);
		} catch (error) {
			// 410 with its own text for a link that expired or has no uses left.
			return handleAllianceError(error, res);
		}
	};
	// POST is the state-changing form; GET stays for the legacy frontend and
	// the userscript, but a cross-site navigation (a link on another site,
	// which the SameSite=Lax cookie would accompany) is refused (audit BUG-5).
	app.post("/alliance/join/:invite", authMiddleware, join);
	app.get("/alliance/join/:invite", authMiddleware, async (req: AuthenticatedRequest, res) => {
		if (isCrossSiteRequest(req)) {
			return res.status(HTTP_STATUS.FORBIDDEN)
				.json(createErrorResponse("Forbidden", HTTP_STATUS.FORBIDDEN));
		}
		return join(req, res);
	});

	app.post("/alliance/update-headquarters", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const { latitude, longitude } = req.body ?? {};
			if (typeof latitude !== "number" || typeof longitude !== "number") {
				return res.status(HTTP_STATUS.BAD_REQUEST)
					.json(createErrorResponse("Bad Request", HTTP_STATUS.BAD_REQUEST));
			}

			const result = await allianceService.updateHeadquarters(req.user!.id, { latitude, longitude });
			return res.json(result);
		} catch (error) {
			// 403 with its own text when the treasury cannot pay a move.
			return handleAllianceError(error, res);
		}
	});

	app.get("/alliance/members/:page", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const page = Number.parseInt(req.params["page"] as string) || 0;

			if (!validatePaginationPage(page)) {
				return res.status(HTTP_STATUS.BAD_REQUEST)
					.json(createErrorResponse("Bad Request", HTTP_STATUS.BAD_REQUEST));
			}

			const result = await allianceService.getMembers(req.user!.id, page);
			return res.json(result);
		} catch (error) {
			return handleServiceError(error as Error, res);
		}
	});

	app.get("/alliance/members/banned/:page", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const page = Number.parseInt(req.params["page"] as string) || 0;

			if (!validatePaginationPage(page)) {
				return res.status(HTTP_STATUS.BAD_REQUEST)
					.json(createErrorResponse("Bad Request", HTTP_STATUS.BAD_REQUEST));
			}

			const result = await allianceService.getBannedMembers(req.user!.id, page);
			return res.json(result);
		} catch (error) {
			return handleServiceError(error as Error, res);
		}
	});

	app.post("/alliance/leave", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const result = await allianceService.leaveAlliance(req.user!.id);
			return res.json(result);
		} catch (error) {
			return handleServiceError(error as Error, res);
		}
	});

	// User ids: a positive integer as a JSON number or a numeric string, the
	// same forms as every other route (audit B-27, parsePositiveInt).
	app.post("/alliance/give-admin", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const promotedUserId = parsePositiveInt(req.body?.promotedUserId);
			if (promotedUserId === null) {
				return res.status(HTTP_STATUS.BAD_REQUEST)
					.json(createErrorResponse("Bad Request", HTTP_STATUS.BAD_REQUEST));
			}
			await allianceService.promoteUser(req.user!.id, promotedUserId);
			return res.status(HTTP_STATUS.OK)
				.json({});
		} catch (error) {
			return handleServiceError(error as Error, res);
		}
	});

	app.post("/alliance/ban", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const bannedUserId = parsePositiveInt(req.body?.bannedUserId);
			if (bannedUserId === null) {
				return res.status(HTTP_STATUS.BAD_REQUEST)
					.json(createErrorResponse("Bad Request", HTTP_STATUS.BAD_REQUEST));
			}
			const result = await allianceService.banUser(req.user!.id, bannedUserId);
			return res.json(result);
		} catch (error) {
			return handleServiceError(error as Error, res);
		}
	});

	app.post("/alliance/unban", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const unbannedUserId = parsePositiveInt(req.body?.unbannedUserId);
			if (unbannedUserId === null) {
				return res.status(HTTP_STATUS.BAD_REQUEST)
					.json(createErrorResponse("Bad Request", HTTP_STATUS.BAD_REQUEST));
			}
			const result = await allianceService.unbanUser(req.user!.id, unbannedUserId);
			return res.json(result);
		} catch (error) {
			return handleServiceError(error as Error, res);
		}
	});

	app.get("/alliance/leaderboard/:mode", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			// Not validated (audit R-63, kept for legacy clients): an unknown
			// mode reads as all-time.
			const mode = req.params["mode"] as string;

			const result = await allianceService.getLeaderboard(req.user!.id, mode);
			return res.json(result);
		} catch (error) {
			return handleServiceError(error as Error, res);
		}
	});
}
