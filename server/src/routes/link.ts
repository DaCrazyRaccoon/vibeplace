import { App, Response } from "@tinyhttp/app";
import { prisma } from "../config/database.js";
import { authMiddleware } from "../middleware/auth.js";
import {
	cleanStaffNote, decideLinkRequest, LinkError, linkFormView, linkMethodsOffered, LinkRequestFilter, listLinkRequests,
	pendingLinkRequests, removeFormLink, requireLinkedForSocial, requireLinkedToPaint, submitLinkRequest
} from "../services/link.js";
import { rateLimiter } from "../services/rate-limiter.js";
import { AuthenticatedRequest } from "../types/index.js";
import { adminMiddleware } from "./admin.js";

/** Form submissions per account and hour (a request needs an admin each time). */
const LINK_FORM_SUBMITS_PER_HOUR = 5;
const HOUR_MS = 60 * 60 * 1000;
const MAX_PAGE = 10_000;
const FILTERS = new Set<LinkRequestFilter>(["pending", "approved", "declined", "all"]);

function refuse(res: Response, status: number, error: string, extra: Record<string, unknown> = {}) {
	return res.status(status)
		.json({ error, status, ...extra });
}

function fail(res: Response, error: unknown, what: string) {
	if (error instanceof LinkError) return refuse(res, error.status, error.message, error.extra);
	console.error(`Error ${what}:`, error);
	return refuse(res, 500, "Internal Server Error");
}

/** A positive integer id from a path or body value, or null. */
function readId(raw: unknown): number | null {
	const text = typeof raw === "number" ? String(raw) : raw;
	if (typeof text !== "string" || !/^\d{1,9}$/.test(text)) return null;
	const id = Number(text);
	return id > 0 ? id : null;
}

export default function (app: App) {
	/** Public: whether painting needs a linked account and which ways to link exist. No secrets. */
	app.get("/link/config", (_req, res) => {
		res.setHeader("Cache-Control", "no-store");
		return res.json({ paintRequiresLink: requireLinkedToPaint(), socialRequiresLink: requireLinkedForSocial(), methods: linkMethodsOffered() });
	});

	app.get("/me/link-form", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			return res.json(await linkFormView(prisma, req.user!.id));
		} catch (error) {
			return fail(res, error, "reading the link form");
		}
	});

	app.post("/me/link-form", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			if (req.user?.suspended) return refuse(res, 403, "Suspended accounts cannot do this");
			const limit = rateLimiter.checkRateLimit(String(req.user!.id), LINK_FORM_SUBMITS_PER_HOUR, HOUR_MS, "link-form");
			if (!limit.allowed) return refuse(res, 429, "Too many requests. Please try again later.");
			await submitLinkRequest(prisma, req.user!.id, req.body?.answers);
			return res.json({ success: true, ...(await linkFormView(prisma, req.user!.id)) });
		} catch (error) {
			return fail(res, error, "sending a link request");
		}
	});

	/* ---------------- Admin ---------------- */

	app.get("/admin/link-requests", authMiddleware, adminMiddleware, async (req, res) => {
		try {
			const status = (req.query["status"] ?? "pending") as LinkRequestFilter;
			if (typeof status !== "string" || !FILTERS.has(status)) return refuse(res, 400, "Unknown status");
			const rawPage = req.query["page"];
			const page = rawPage === undefined ? 1 : readId(rawPage);
			if (page === null || page > MAX_PAGE) return refuse(res, 400, "Bad page");
			return res.json(await listLinkRequests(prisma, status, page));
		} catch (error) {
			return fail(res, error, "listing link requests");
		}
	});

	app.get("/admin/link-requests/pending-count", authMiddleware, adminMiddleware, async (_req, res) => {
		try {
			return res.json({ count: await pendingLinkRequests(prisma) });
		} catch (error) {
			return fail(res, error, "counting link requests");
		}
	});

	app.post("/admin/link-requests/:id/approve", authMiddleware, adminMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const id = readId(req.params["id"]);
			if (id === null) return refuse(res, 400, "Bad request id");
			return res.json(await decideLinkRequest(prisma, req.user!.id, id, true, null));
		} catch (error) {
			return fail(res, error, "approving a link request");
		}
	});

	app.post("/admin/link-requests/:id/decline", authMiddleware, adminMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const id = readId(req.params["id"]);
			if (id === null) return refuse(res, 400, "Bad request id");
			const note = cleanStaffNote(req.body?.note);
			return res.json(await decideLinkRequest(prisma, req.user!.id, id, false, note));
		} catch (error) {
			return fail(res, error, "declining a link request");
		}
	});

	app.post("/admin/users/unlink-form", authMiddleware, adminMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const userId = readId(req.body?.userId);
			if (userId === null) return refuse(res, 400, "Bad user id");
			return res.json(await removeFormLink(prisma, req.user!.id, userId));
		} catch (error) {
			return fail(res, error, "removing a form link");
		}
	});
}
