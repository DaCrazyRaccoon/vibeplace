import { App } from "@tinyhttp/app";
import { prisma } from "../config/database.js";
import { authMiddleware } from "../middleware/auth.js";
import { handleServiceError } from "../middleware/errorHandler.js";
import {
	allianceTemplateImage,
	AllianceTemplateSourceError,
	allianceTemplateView,
	removeAllianceTemplate,
	setAllianceTemplate
} from "../services/alliance-template.js";
import { rateLimiter } from "../services/rate-limiter.js";
import { AuthenticatedRequest } from "../types/index.js";
import { createErrorResponse, HTTP_STATUS } from "../utils/response.js";
import { parsePositiveInt } from "../validators/common.js";

/**
 * The template of the caller's alliance (services/alliance-template.ts).
 * Every route needs a session and a membership: a player in no alliance gets
 * 403. Setting and removing is for alliance admins.
 */

/** Sets and removals per account in ALLIANCE_TEMPLATE_WRITE_WINDOW_MS. */
export const ALLIANCE_TEMPLATE_WRITE_LIMIT = 10;
export const ALLIANCE_TEMPLATE_WRITE_WINDOW_MS = 60_000;

export default function (app: App) {
	app.get("/alliance/template", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			return res.json(await allianceTemplateView(prisma, req.user!.id));
		} catch (error) {
			return handleServiceError(error as Error, res);
		}
	});

	// The picture as the admin's account template had it. Like
	// /me/templates/:id/image: never a document the browser opens. The client
	// asks with ?h=<hash> so a changed picture has a new address.
	app.get("/alliance/template/image", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const row = await allianceTemplateImage(prisma, req.user!.id);
			if (!row) {
				return res.status(HTTP_STATUS.NOT_FOUND)
					.json(createErrorResponse("Not Found", HTTP_STATUS.NOT_FOUND));
			}
			res.setHeader("Content-Type", row.imageMime);
			res.setHeader("X-Content-Type-Options", "nosniff");
			res.setHeader("Content-Disposition", "attachment");
			res.setHeader("ETag", `"${row.imageHash}"`);
			// With ?h=<hash> the address names these bytes for good; without it
			// the picture can change, so the browser asks again.
			res.setHeader("Cache-Control", req.query["h"] === row.imageHash ? "private, max-age=31536000, immutable" : "private, no-cache");
			return res.send(Buffer.from(row.image));
		} catch (error) {
			return handleServiceError(error as Error, res);
		}
	});

	app.put("/alliance/template", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const templateId = parsePositiveInt(req.body?.templateId);
			if (templateId === null) {
				return res.status(HTTP_STATUS.BAD_REQUEST)
					.json(createErrorResponse("Bad Request", HTTP_STATUS.BAD_REQUEST));
			}
			const limit = rateLimiter.checkRateLimit(String(req.user!.id), ALLIANCE_TEMPLATE_WRITE_LIMIT, ALLIANCE_TEMPLATE_WRITE_WINDOW_MS, "alliance-template");
			if (!limit.allowed) {
				return res.status(429)
					.json(createErrorResponse("Too many template changes. Please try again later.", 429));
			}
			return res.json(await setAllianceTemplate(prisma, req.user!.id, templateId));
		} catch (error) {
			if (error instanceof AllianceTemplateSourceError) {
				return res.status(HTTP_STATUS.NOT_FOUND)
					.json(createErrorResponse(error.message, HTTP_STATUS.NOT_FOUND));
			}
			return handleServiceError(error as Error, res);
		}
	});

	app.delete("/alliance/template", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			return res.json(await removeAllianceTemplate(prisma, req.user!.id));
		} catch (error) {
			return handleServiceError(error as Error, res);
		}
	});
}
