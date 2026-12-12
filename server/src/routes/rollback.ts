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

/** Why a rollback body is refused: the HTTP status and the error text. */
export interface RollbackRefusal {
	status: 400 | 403;
	error: string;
}

const refuse = (status: 400 | 403, error: string): RollbackRefusal => ({ status, error });

export function isRollbackRefusal(value: unknown): value is RollbackRefusal {
	return typeof value === "object" && value !== null && "status" in value && "error" in value;
}

/** The time window of a rollback body. */
export function readRollbackWindow(body: Record<string, unknown>): { from: Date; to: Date } | RollbackRefusal {
	const from = new Date(typeof body["from"] === "string" ? body["from"] : Number.NaN);
	const to = new Date(typeof body["to"] === "string" ? body["to"] : Number.NaN);
	if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) return refuse(400, "Bad time window");
	if (from >= to) return refuse(400, "The window must end after it starts");
	if (from.getTime() > Date.now()) return refuse(400, "The window starts in the future");
	return { from, to };
}

/** The optional `userId` of a rollback body. */
export function readRollbackUserId(body: Record<string, unknown>): { userId: number | undefined } | RollbackRefusal {
	if (body["userId"] === undefined || body["userId"] === null) return { userId: undefined };
	if (!Number.isInteger(body["userId"]) || (body["userId"] as number) <= 0) return refuse(400, "Bad userId");
	return { userId: body["userId"] as number };
}

/**
 * The owner rule: only the owner rolls the owner's pixels back. For any other
 * actor a rollback of everyone's pixels keeps the owner's (`excludeUserIds`),
 * and one of the owner's own pixels is refused.
 */
export async function rollbackOwnerRule(actorRole: string, userId: number | undefined): Promise<{ excludeUserIds?: number[] } | RollbackRefusal> {
	if (isOwnerRole(actorRole)) return {};
	const owners = await prisma.user.findMany({ where: { role: UserRole.Owner }, select: { id: true } });
	if (userId !== undefined && owners.some(owner => owner.id === userId)) return refuse(403, OWNER_PROTECTED);
	if (userId === undefined && owners.length > 0) return { excludeUserIds: owners.map(owner => owner.id) };
	return {};
}

/**
 * Reads and checks a rollback body for an actor of `actorRole`. The website
 * routes below and the Discord bot's routes (routes/bot-staff.ts) share it,
 * so both have the same limits.
 */
export async function readRollbackInput(rawBody: unknown, actorRole: string): Promise<RollbackInput | RollbackRefusal> {
	const body = (rawBody ?? {}) as Record<string, unknown>;
	const season = Number.parseInt(String(body["season"] ?? "0")) || 0;
	const [x0, y0, x1, y1] = ["x0", "y0", "x1", "y1"].map(key => Number(body[key])) as [number, number, number, number];
	const rectError = validateClearArea({ x0, y0, x1, y1 });
	if (rectError) return refuse(400, rectError);
	const window = readRollbackWindow(body);
	if (isRollbackRefusal(window)) return window;
	const painter = readRollbackUserId(body);
	if (isRollbackRefusal(painter)) return painter;
	const { userId } = painter;
	const owner = await rollbackOwnerRule(actorRole, userId);
	if (isRollbackRefusal(owner)) return owner;
	return { season, x0, y0, x1, y1, ...window, ...(userId === undefined ? {} : { userId }), ...(owner.excludeUserIds ? { excludeUserIds: owner.excludeUserIds } : {}) };
}

/** Reads and checks the body; answers 400 or 403 and returns null when it is refused. */
async function readInput(req: AuthenticatedRequest, res: Response): Promise<RollbackInput | null> {
	const input = await readRollbackInput(req.body, req.user!.role ?? "");
	if (isRollbackRefusal(input)) {
		res.status(input.status)
			.json({ error: input.error, status: input.status });
		return null;
	}
	return input;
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
