import { App, Response } from "@tinyhttp/app";
import { prisma } from "../config/database.js";
import { authMiddleware, requireRole } from "../middleware/auth.js";
import { getGriefHeatmap } from "../services/grief-heatmap.js";
import { rateLimiter } from "../services/rate-limiter.js";
import {
	createRestoreRequest,
	dismissRestoreRequest,
	listRestoreRequests,
	openRestoreRequestCount,
	previewRestoreRequest,
	readRestoreRequest,
	restoreRequestImage,
	type RestoreRequestStatus,
	runRestoreRequest
} from "../services/restore-request.js";
import { AuthenticatedRequest } from "../types/index.js";
import { ValidationError } from "../utils/error.js";
import { isStaffRole } from "../utils/roles.js";
import { answerRestoreError, previewRefusal, readConfirmCount, refuse, runRefusal } from "./template-restore.js";

/**
 * Restore requests (services/restore-request.ts). Previews and runs count
 * towards the same limits as the template restore (routes/template-restore.ts).
 *   POST /restore-requests                         a player files one
 *   GET  /moderator/restore-requests?status=open   the staff list
 *   GET  /moderator/restore-requests/count         { count } of the open ones
 *   GET  /moderator/restore-requests/:id/image     the snapshot picture
 *   POST /moderator/restore-requests/:id/preview   what a restore would do
 *   POST /moderator/restore-requests/:id/restore   paints it back { confirmCount? }
 *   POST /moderator/restore-requests/:id/dismiss
 *   GET  /moderator/grief-heatmap                   where reports and rollbacks cluster this week
 */
const moderatorMiddleware = requireRole(isStaffRole);

/** Requests a player may file in a day. */
export const RESTORE_REQUESTS_PER_DAY = 5;

const STATUSES: ReadonlySet<string> = new Set<RestoreRequestStatus>(["open", "restored", "dismissed"]);

function idOf(req: AuthenticatedRequest): number {
	const id = Number(req.params["id"]);
	if (!Number.isInteger(id) || id <= 0) throw new ValidationError("Bad id");
	return id;
}

function answer(error: unknown, res: Response, what: string) {
	if (error instanceof ValidationError) return refuse(res, 400, error.message);
	return answerRestoreError(error, res, what);
}

export default function (app: App) {
	app.post("/restore-requests", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const user = await prisma.user.findUnique({ where: { id: req.user!.id }, select: { banned: true } });
			if (!user || user.banned) return refuse(res, 403, "Banned accounts cannot file restore requests");
			if (!rateLimiter.checkRateLimit(String(req.user!.id), RESTORE_REQUESTS_PER_DAY, 24 * 60 * 60_000, "restore-request").allowed) {
				return refuse(res, 429, `You can file ${RESTORE_REQUESTS_PER_DAY} restore requests a day.`);
			}
			const created = await createRestoreRequest(prisma, req.user!.id, readRestoreRequest(req.body));
			return res.json({ success: true, id: created.id });
		} catch (error) {
			return answer(error, res, "filing a restore request");
		}
	});

	app.get("/moderator/grief-heatmap", authMiddleware, moderatorMiddleware, async (_req: AuthenticatedRequest, res) => {
		try {
			res.setHeader("Cache-Control", "private, max-age=300");
			return res.json(await getGriefHeatmap(prisma));
		} catch (error) {
			return answer(error, res, "reading the grief heatmap");
		}
	});

	app.get("/moderator/restore-requests", authMiddleware, moderatorMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const raw = String(req.query["status"] ?? "open");
			const status = STATUSES.has(raw) ? raw as RestoreRequestStatus : "open";
			return res.json({ requests: await listRestoreRequests(prisma, status) });
		} catch (error) {
			return answer(error, res, "listing restore requests");
		}
	});

	app.get("/moderator/restore-requests/count", authMiddleware, moderatorMiddleware, async (_req: AuthenticatedRequest, res) => {
		try {
			return res.json({ count: await openRestoreRequestCount(prisma) });
		} catch (error) {
			return answer(error, res, "counting restore requests");
		}
	});

	app.get("/moderator/restore-requests/:id/image", authMiddleware, moderatorMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const image = await restoreRequestImage(prisma, idOf(req));
			if (!image) return refuse(res, 404, "Restore request not found");
			res.setHeader("Content-Type", "image/png");
			res.setHeader("Cache-Control", "private, max-age=3600");
			return res.send(image);
		} catch (error) {
			return answer(error, res, "reading a restore request picture");
		}
	});

	app.post("/moderator/restore-requests/:id/preview", authMiddleware, moderatorMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const id = idOf(req);
			const refusal = previewRefusal(req.user!.id);
			if (refusal) return refuse(res, 429, refusal);
			return res.json(await previewRestoreRequest(prisma, id, { id: req.user!.id, role: req.user!.role! }));
		} catch (error) {
			return answer(error, res, "previewing a restore request");
		}
	});

	app.post("/moderator/restore-requests/:id/restore", authMiddleware, moderatorMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const id = idOf(req);
			const confirmCount = readConfirmCount(req.body);
			if (confirmCount === null) return refuse(res, 400, "Bad confirmCount");
			const refusal = runRefusal(req.user!);
			if (refusal) return refuse(res, 429, refusal);
			return res.json(await runRestoreRequest(prisma, id, { id: req.user!.id, role: req.user!.role! }, confirmCount));
		} catch (error) {
			return answer(error, res, "running a restore request");
		}
	});

	app.post("/moderator/restore-requests/:id/dismiss", authMiddleware, moderatorMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			await dismissRestoreRequest(prisma, idOf(req), req.user!.id);
			return res.json({ success: true });
		} catch (error) {
			return answer(error, res, "dismissing a restore request");
		}
	});
}
