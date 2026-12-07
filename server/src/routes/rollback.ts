import { App, Response } from "@tinyhttp/app";
import { prisma } from "../config/database.js";
import { authMiddleware } from "../middleware/auth.js";
import { isLockConflict, previewAreaRollback, rollbackArea, RollbackInput, RollbackTooLargeError, validateClearArea } from "../services/pixel-moderation.js";
import { AuthenticatedRequest, UserRole } from "../types/index.js";
import { isOwnerRole, OWNER_PROTECTED } from "../utils/roles.js";
import { adminMiddleware } from "./admin.js";

/**
 * Area rollback (services/pixel-moderation.ts): admins and the owner only.
 *   POST /admin/pixels/rollback/preview  the counts, nothing changes
 *   POST /admin/pixels/rollback          runs it
 * Body: { season?, x0, y0, x1, y1, from, to, userId? } with world pixel
 * coordinates and ISO-8601 times.
 */

function bad(res: Response, error: string) {
	return res.status(400)
		.json({ error, status: 400 });
}

/** Reads and checks the body; answers 400 or 403 and returns null when it is refused. */
async function readInput(req: AuthenticatedRequest, res: Response): Promise<RollbackInput | null> {
	const body = (req.body ?? {}) as Record<string, unknown>;
	const season = Number.parseInt(String(body["season"] ?? "0")) || 0;
	const [x0, y0, x1, y1] = ["x0", "y0", "x1", "y1"].map(key => Number(body[key])) as [number, number, number, number];
	const rectError = validateClearArea({ x0, y0, x1, y1 });
	if (rectError) {
		bad(res, rectError);
		return null;
	}
	const from = new Date(typeof body["from"] === "string" ? body["from"] : Number.NaN);
	const to = new Date(typeof body["to"] === "string" ? body["to"] : Number.NaN);
	if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) {
		bad(res, "Bad time window");
		return null;
	}
	if (from >= to) {
		bad(res, "The window must end after it starts");
		return null;
	}
	if (from.getTime() > Date.now()) {
		bad(res, "The window starts in the future");
		return null;
	}
	let userId: number | undefined;
	if (body["userId"] !== undefined && body["userId"] !== null) {
		if (!Number.isInteger(body["userId"]) || (body["userId"] as number) <= 0) {
			bad(res, "Bad userId");
			return null;
		}
		userId = body["userId"] as number;
	}

	// The owner rule: only the owner rolls the owner's pixels back.
	let excludeUserIds: number[] | undefined;
	if (!isOwnerRole(req.user!.role)) {
		const owners = await prisma.user.findMany({ where: { role: UserRole.Owner }, select: { id: true } });
		if (userId !== undefined && owners.some(owner => owner.id === userId)) {
			res.status(403)
				.json({ error: OWNER_PROTECTED, status: 403 });
			return null;
		}
		if (userId === undefined && owners.length > 0) excludeUserIds = owners.map(owner => owner.id);
	}
	return { season, x0, y0, x1, y1, from, to, ...(userId === undefined ? {} : { userId }), ...(excludeUserIds ? { excludeUserIds } : {}) };
}

export default function (app: App) {
	app.post("/admin/pixels/rollback/preview", authMiddleware, adminMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const input = await readInput(req, res);
			if (!input) return;
			return res.json(await previewAreaRollback(prisma, input));
		} catch (error) {
			console.error("Error previewing area rollback:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});

	app.post("/admin/pixels/rollback", authMiddleware, adminMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const input = await readInput(req, res);
			if (!input) return;
			return res.json(await rollbackArea(prisma, { ...input, actorId: req.user!.id }));
		} catch (error) {
			if (error instanceof RollbackTooLargeError) {
				return res.status(400)
					.json({ error: `${error.message}. Use a smaller area or a shorter window.`, status: 400, ...error.preview });
			}
			if (isLockConflict(error)) {
				return res.status(409)
					.json({ error: "Another pixel operation is running for one of these players. Try again.", status: 409 });
			}
			console.error("Error running area rollback:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});
}
