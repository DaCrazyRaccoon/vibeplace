import { App } from "@tinyhttp/app";
import { authMiddleware } from "../middleware/auth.js";
import { handleServiceError } from "../middleware/errorHandler.js";
import { NotificationService } from "../services/notification.js";
import { createErrorResponse, HTTP_STATUS } from "../utils/response.js";
import { AuthenticatedRequest } from "../types/index.js";
import { prisma } from "../config/database.js";

const notificationService = new NotificationService(prisma);

/** Most ids one mark-read or delete call takes (audit X-30); a page shows 10. */
export const MAX_NOTIFICATION_IDS = 100;

/** The 400 message for an unusable `notificationIds` value, or null. */
function notificationIdsError(notificationIds: unknown): string | null {
	if (!Array.isArray(notificationIds)) {
		return "notificationIds must be an array";
	}
	if (notificationIds.length > MAX_NOTIFICATION_IDS) {
		return `At most ${MAX_NOTIFICATION_IDS} notification IDs per request`;
	}
	if (!notificationIds.every(id => Number.isInteger(id))) {
		return "Invalid notification IDs";
	}
	return null;
}

export default function (app: App) {
	app.get("/notification/count", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const count = await notificationService.getUnreadCount(req.user!.id);
			return res.json({ count });
		} catch (error) {
			return handleServiceError(error as Error, res);
		}
	});

	app.get("/notification/page", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const result = await notificationService.getPage(req.user!.id);
			return res.json(result);
		} catch (error) {
			return handleServiceError(error as Error, res);
		}
	});

	app.post("/notification/mark-read", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			// No body at all is a 400 like a wrong one, not a TypeError 500 (audit B-19).
			const { notificationIds } = req.body ?? {};

			const invalid = notificationIdsError(notificationIds);
			if (invalid) {
				return res.status(HTTP_STATUS.BAD_REQUEST)
					.json(createErrorResponse(invalid, HTTP_STATUS.BAD_REQUEST));
			}

			await notificationService.markAsRead(req.user!.id, notificationIds);
			return res.json({ success: true });
		} catch (error) {
			return handleServiceError(error as Error, res);
		}
	});

	app.post("/notification/delete", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			// No body at all is a 400 like a wrong one, not a TypeError 500 (audit B-19).
			const { notificationIds } = req.body ?? {};

			const invalid = notificationIdsError(notificationIds);
			if (invalid) {
				return res.status(HTTP_STATUS.BAD_REQUEST)
					.json(createErrorResponse(invalid, HTTP_STATUS.BAD_REQUEST));
			}

			await notificationService.deleteNotifications(req.user!.id, notificationIds);
			return res.json({ success: true });
		} catch (error) {
			return handleServiceError(error as Error, res);
		}
	});

	app.post("/notification/delete/all", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			await notificationService.deleteAll(req.user!.id);
			return res.json({ success: true });
		} catch (error) {
			return handleServiceError(error as Error, res);
		}
	});

	app.post("/notification/mark-read/all", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			await notificationService.markAllAsRead(req.user!.id);
			return res.json({ success: true });
		} catch (error) {
			return handleServiceError(error as Error, res);
		}
	});
}
