import { App } from "@tinyhttp/app";
import { prisma } from "../config/database.js";
import { rateLimiter } from "../services/rate-limiter.js";
import { getStatusSummary } from "../services/uptime.js";
import { createErrorResponse, HTTP_STATUS } from "../utils/response.js";
import { authMiddleware, requireRole } from "../middleware/auth.js";
import { isAdminRole } from "../utils/roles.js";
import { logModAction } from "../services/moderation-log.js";
import type { AuthenticatedRequest } from "../types/index.js";

const adminOnly = requireRole(isAdminRole);
const KNOWN_ISSUES_MAX = 20;

async function knownIssues() {
	const rows = await prisma.knownIssue.findMany({ orderBy: { createdAt: "desc" }, take: KNOWN_ISSUES_MAX });
	return rows.map(r => ({ id: r.id, title: r.title, createdAt: r.createdAt.toISOString() }));
}

/** Requests per address per minute; the page asks once a minute. */
const STATUS_PER_MINUTE = 30;

/**
 * The public status page's numbers (services/uptime.ts). No login. The page
 * itself is the SPA route /status; this path is one level deeper so the two
 * never meet. The answer is kept 60 s in memory and is not for shared caches:
 * a proxy must not go on saying "operational" for a stopped server.
 */
export default function (app: App) {
	app.get("/status/summary", async (req, res) => {
		const limit = rateLimiter.checkRateLimit(req.ip!, STATUS_PER_MINUTE, 60_000, "status");
		if (!limit.allowed) {
			return res.status(HTTP_STATUS.TOO_MANY_REQUESTS)
				.json(createErrorResponse("Too Many Requests", HTTP_STATUS.TOO_MANY_REQUESTS));
		}
		try {
			res.setHeader("Cache-Control", "no-store");
			return res.json({ ...await getStatusSummary(prisma), knownIssues: await knownIssues() });
		} catch (error) {
			console.error("Error reading the status summary:", error);
			return res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR)
				.json(createErrorResponse("Internal Server Error", HTTP_STATUS.INTERNAL_SERVER_ERROR));
		}
	});

	// Admins add and remove the status page's known issues.
	app.post("/admin/known-issues", authMiddleware, adminOnly, async (req: AuthenticatedRequest, res) => {
		const title = typeof req.body?.title === "string" ? req.body.title.trim() : "";
		if (title.length < 3 || title.length > 200) {
			return res.status(HTTP_STATUS.BAD_REQUEST)
				.json(createErrorResponse("A known issue is 3 to 200 characters", HTTP_STATUS.BAD_REQUEST));
		}
		if (await prisma.knownIssue.count() >= KNOWN_ISSUES_MAX) {
			return res.status(HTTP_STATUS.BAD_REQUEST)
				.json(createErrorResponse(`At most ${KNOWN_ISSUES_MAX} known issues; remove one first`, HTTP_STATUS.BAD_REQUEST));
		}
		const row = await prisma.knownIssue.create({ data: { title } });
		await logModAction(prisma, { actorId: req.user!.id, action: "known-issue-add", details: { id: row.id, title } });
		return res.json({ knownIssues: await knownIssues() });
	});

	app.post("/admin/known-issues/:id/remove", authMiddleware, adminOnly, async (req: AuthenticatedRequest, res) => {
		const id = Number(req.params["id"]);
		if (!Number.isSafeInteger(id) || id <= 0) {
			return res.status(HTTP_STATUS.BAD_REQUEST)
				.json(createErrorResponse("Bad id", HTTP_STATUS.BAD_REQUEST));
		}
		const row = await prisma.knownIssue.findUnique({ where: { id } });
		if (row) {
			await prisma.knownIssue.delete({ where: { id } });
			await logModAction(prisma, { actorId: req.user!.id, action: "known-issue-remove", details: { id, title: row.title } });
		}
		return res.json({ knownIssues: await knownIssues() });
	});
}
