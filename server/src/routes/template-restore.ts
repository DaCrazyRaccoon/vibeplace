import { App, Response } from "@tinyhttp/app";
import { prisma } from "../config/database.js";
import { authMiddleware, requireRole } from "../middleware/auth.js";
import { isLockConflict } from "../services/pixel-moderation.js";
import { rateLimiter } from "../services/rate-limiter.js";
import {
	previewTemplateRestore,
	restoreFromTemplate,
	type RestoreTemplate,
	TemplateRestoreBusyError,
	TemplateRestoreDriftError,
	TemplateRestoreError,
	TemplateRestoreTooLargeError
} from "../services/template-restore.js";
import { AuthenticatedRequest } from "../types/index.js";
import { isAdminRole, isStaffRole } from "../utils/roles.js";
import { TEMPLATE_NOT_FOUND } from "./user-templates.js";

/**
 * Restore from template (services/template-restore.ts): moderators and up.
 *   POST /moderator/template-restore/preview  the counts, nothing changes
 *   POST /moderator/template-restore          runs it
 * Body: { templateId, confirmCount? }. The template is one of the caller's
 * own account templates; another account's answers like one that is missing.
 */

/** The staff gate of the moderator routes: banned and timed-out staff are refused. */
const moderatorMiddleware = requireRole(isStaffRole);

/** Counts per staff member in PREVIEW_WINDOW_MS. */
export const RESTORE_PREVIEW_LIMIT = 60;
export const RESTORE_PREVIEW_WINDOW_MS = 10 * 60_000;
/** Runs per moderator in an hour; admins and the owner have no limit. */
export const RESTORE_RUN_LIMIT = 20;
export const RESTORE_RUN_WINDOW_MS = 60 * 60_000;

function refuse(res: Response, status: number, error: string, extra: Record<string, unknown> = {}) {
	return res.status(status)
		.json({ error, status, ...extra });
}

/** The caller's template of the body; answers 400 or 404 and returns null when there is none. */
async function readTemplate(req: AuthenticatedRequest, res: Response): Promise<RestoreTemplate | null> {
	const id = (req.body as Record<string, unknown> | undefined)?.["templateId"];
	if (typeof id !== "number" || !Number.isInteger(id) || id <= 0) {
		refuse(res, 400, "Bad templateId");
		return null;
	}
	const row = await prisma.userTemplate.findFirst({
		where: { id, userId: req.user!.id },
		select: { id: true, name: true, image: true, gx: true, gy: true, w: true, h: true }
	});
	if (!row) {
		refuse(res, 404, TEMPLATE_NOT_FOUND);
		return null;
	}
	return row;
}

function answerError(error: unknown, res: Response, what: string) {
	if (error instanceof TemplateRestoreError) return refuse(res, 400, error.message);
	if (error instanceof TemplateRestoreTooLargeError) {
		return refuse(res, 400, `${error.message}. Use a smaller template.`, { ...error.preview });
	}
	if (error instanceof TemplateRestoreDriftError) return refuse(res, 409, error.message, { ...error.preview });
	if (error instanceof TemplateRestoreBusyError) return refuse(res, 429, error.message);
	if (isLockConflict(error)) return refuse(res, 503, "The canvas is busy here. Try again.");
	console.error(`Error ${what}:`, error);
	return refuse(res, 500, "Internal Server Error");
}

export default function (app: App) {
	app.post("/moderator/template-restore/preview", authMiddleware, moderatorMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const user = req.user!;
			if (!rateLimiter.checkRateLimit(String(user.id), RESTORE_PREVIEW_LIMIT, RESTORE_PREVIEW_WINDOW_MS, "template-restore-preview").allowed) {
				return refuse(res, 429, "Too many previews. Please try again later.");
			}
			const template = await readTemplate(req, res);
			if (!template) return;
			return res.json(await previewTemplateRestore(prisma, template, { id: user.id, role: user.role! }));
		} catch (error) {
			return answerError(error, res, "previewing a template restore");
		}
	});

	app.post("/moderator/template-restore", authMiddleware, moderatorMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const user = req.user!;
			const confirmCount = (req.body as Record<string, unknown> | undefined)?.["confirmCount"];
			if (confirmCount !== undefined && (typeof confirmCount !== "number" || !Number.isInteger(confirmCount) || confirmCount < 0)) {
				return refuse(res, 400, "Bad confirmCount");
			}
			const template = await readTemplate(req, res);
			if (!template) return;
			if (!isAdminRole(user.role) && !rateLimiter.checkRateLimit(String(user.id), RESTORE_RUN_LIMIT, RESTORE_RUN_WINDOW_MS, "template-restore").allowed) {
				return refuse(res, 429, `Too many restores (max ${RESTORE_RUN_LIMIT} an hour). Please try again later.`);
			}
			return res.json(await restoreFromTemplate(prisma, template, { id: user.id, role: user.role! }, confirmCount === undefined ? {} : { confirmCount }));
		} catch (error) {
			return answerError(error, res, "running a template restore");
		}
	});
}
