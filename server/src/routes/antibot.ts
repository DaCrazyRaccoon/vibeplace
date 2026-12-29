import { App } from "@tinyhttp/app";
import { prisma } from "../config/database.js";
import { authMiddleware, requireRole } from "../middleware/auth.js";
import {
	antibotEnabled,
	flagListeners,
	flagNote,
	flagPartnerIds,
	forgetFlagCache,
	HUMAN_CHECK_FAILED,
	issuePaintTicket,
	markVerified,
	paintTicketRequired,
	stepUpEnabled,
	turnstileSiteKey,
	verifyTurnstile
} from "../services/antibot.js";
import { lastPixelsOf } from "../services/last-pixel.js";
import { emitToStaff } from "../services/live.js";
import { logModAction } from "../services/moderation-log.js";
import { rateLimiter } from "../services/rate-limiter.js";
import { UserService } from "../services/user.js";
import { AuthenticatedRequest, BanReason } from "../types/index.js";
import { isAdminRole, isStaffRole, mayActOn } from "../utils/roles.js";

const staffMiddleware = requireRole(isStaffRole);
const userService = new UserService(prisma);
const FLAG_STATUSES = new Set(["open", "cleared", "timeout", "actioned"]);

// A new flag reaches the staff pages live (the review queue badge).
flagListeners.push(({ userId, kind }) => {
	void emitToStaff("botflag", { userId, kind });
});

function parseDetails(text: string | null): unknown {
	if (!text) return null;
	try {
		return JSON.parse(text);
	} catch {
		return null;
	}
}

export default function (app: App) {
	/** What the SPA needs to show the human check (public; no secrets). */
	app.get("/antibot/config", (_req, res) => {
		res.setHeader("Cache-Control", "no-store");
		return res.json({
			turnstileSiteKey: turnstileSiteKey(),
			stepUp: stepUpEnabled(),
			paintTicket: paintTicketRequired()
		});
	});

	/** A short-lived signed paint ticket for the signed-in session. */
	app.get("/antibot/ticket", authMiddleware, (req: AuthenticatedRequest, res) => {
		res.setHeader("Cache-Control", "no-store");
		return res.json(issuePaintTicket(req.user!.id, req.user!.sessionId));
	});

	/**
	 * The step-up human check: a valid Turnstile token lets this account
	 * paint for ANTIBOT_VERIFY_MINUTES. Cloudflare not answering counts as a
	 * pass (a Cloudflare outage must not freeze the canvas); it is logged.
	 */
	app.post("/antibot/verify", authMiddleware, async (req: AuthenticatedRequest, res) => {
		const limit = rateLimiter.checkRateLimit(req.ip!, 20, 60_000, "antibot-verify");
		if (!limit.allowed) {
			return res.status(429)
				.json({ error: "Too many attempts. Please try again later." });
		}
		const result = await verifyTurnstile(req.body?.token, req.ip);
		if (result === "invalid") {
			return res.status(400)
				.json({ error: HUMAN_CHECK_FAILED, code: "turnstile" });
		}
		if (result === "unavailable") {
			console.warn(`[antibot] step-up for user ${req.user!.id} passed without Cloudflare (siteverify unavailable)`);
		}
		const until = markVerified(req.user!.id);
		return res.json({ ok: true, verifiedUntil: until });
	});

	/** Staff review queue: newest first, 50 per page. */
	app.get("/moderator/bot-flags", authMiddleware, staffMiddleware, async (req: AuthenticatedRequest, res) => {
		const status = typeof req.query["status"] === "string" ? req.query["status"] : "open";
		const page = Math.max(1, Number.parseInt(String(req.query["page"] ?? "1")) || 1);
		const limit = Math.min(100, Math.max(1, Number.parseInt(String(req.query["limit"] ?? "50")) || 50));
		if (status !== "all" && !FLAG_STATUSES.has(status)) {
			return res.status(400)
				.json({ error: "Bad Request" });
		}
		const where = status === "all" ? {} : { status };
		const [rows, total] = await Promise.all([
			prisma.botFlag.findMany({ where, orderBy: [{ updatedAt: "desc" }, { id: "desc" }], skip: (page - 1) * limit, take: limit }),
			prisma.botFlag.count({ where })
		]);
		const ids = [...new Set(rows.flatMap(row => [row.userId, row.resolvedById ?? 0, ...partnerIds(row.details)])
			.filter(id => id > 0))];
		const users = ids.length > 0
			? await prisma.user.findMany({
				where: { id: { in: ids } },
				select: { id: true, name: true, nickname: true, banned: true, timeoutUntil: true, pixelsPainted: true, createdAt: true, role: true }
			})
			: [];
		const byId = new Map(users.map(user => [user.id, user]));
		const lastPixels = await lastPixelsOf(prisma, rows.map(row => row.userId));
		const brief = (id: number | null) => {
			if (!id) return null;
			const user = byId.get(id);
			return user ? { id, name: user.nickname || user.name } : { id, name: `#${id}` };
		};
		return res.json({
			total,
			page,
			limit,
			flags: rows.map((row) => {
				const user = byId.get(row.userId);
				const details = parseDetails(row.details) as Record<string, unknown> | null;
				return {
					id: row.id,
					kind: row.kind,
					status: row.status,
					hits: row.hits,
					details,
					partners: partnerIds(row.details)
						.map(brief),
					createdAt: row.createdAt,
					updatedAt: row.updatedAt,
					resolvedBy: brief(row.resolvedById),
					resolvedAt: row.resolvedAt,
					note: row.note,
					location: lastPixels.get(row.userId) ?? null,
					user: user
						? {
								id: user.id,
								name: user.nickname || user.name,
								role: user.role,
								banned: user.banned,
								timedOut: user.timeoutUntil.getTime() > Date.now(),
								pixelsPainted: user.pixelsPainted,
								createdAt: user.createdAt
							}
						: { id: row.userId, name: `#${row.userId}` }
				};
			})
		});
	});

	app.get("/moderator/bot-flags/count", authMiddleware, staffMiddleware, async (_req, res) => {
		return res.json({ open: await prisma.botFlag.count({ where: { status: "open" } }), enabled: antibotEnabled() });
	});

	/**
	 * Staff decision on a flag: "cleared" (dismissed; the step-up stops; with
	 * `record: true` a staff note about it goes on the account), "timeout"
	 * (the regular 3-day timeout, always with that staff note) or "actioned"
	 * (a bot). A confirmed bot gets the regular staff ban, reason
	 * "bot": the ban moves the account's pixels to the recycle bin, and an
	 * unban brings back what has not expired or been painted over. Its other
	 * open flags close with this one, also after a timeout. Only a staff
	 * decision punishes; a detector never does.
	 */
	app.post("/moderator/bot-flags/:id/resolve", authMiddleware, staffMiddleware, async (req: AuthenticatedRequest, res) => {
		const id = Number.parseInt(req.params["id"] as string);
		const status = req.body?.status;
		const note = typeof req.body?.note === "string"
			? req.body.note.trim()
				.slice(0, 500)
			: "";
		if (!Number.isInteger(id) || id <= 0 || (status !== "cleared" && status !== "timeout" && status !== "actioned")) {
			return res.status(400)
				.json({ error: "Bad Request" });
		}
		const punish = status !== "cleared";
		if (punish) {
			const flag = await prisma.botFlag.findUnique({ where: { id }, select: { userId: true, status: true } });
			if (!flag) {
				return res.status(404)
					.json({ error: "Not Found" });
			}
			if (flag.status !== "open") {
				return res.status(409)
					.json({ error: "This flag was already resolved" });
			}
			const target = await prisma.user.findUnique({ where: { id: flag.userId }, select: { role: true } });
			if (target && isAdminRole(target.role)) {
				return res.status(403)
					.json({ error: "Administrators cannot be banned or timed out" });
			}
			if (target && !mayActOn(req.user!.role, target.role)) {
				return res.status(403)
					.json({ error: "Only admins can punish staff" });
			}
			if (target && status === "timeout") {
				await userService.timeout(flag.userId, true);
			} else if (target) {
				await userService.ban(flag.userId, true, BanReason.Bot, false, req.user!.id);
			}
		}
		const updated = await prisma.botFlag.updateMany({
			where: { id, status: "open" },
			data: { status, resolvedById: req.user!.id, resolvedAt: new Date(), note: note || null }
		});
		if (updated.count === 0) {
			const exists = await prisma.botFlag.findUnique({ where: { id }, select: { id: true } });
			return res.status(exists ? 409 : 404)
				.json({ error: exists ? "This flag was already resolved" : "Not Found" });
		}
		const row = await prisma.botFlag.findUnique({ where: { id }, select: { userId: true, kind: true, details: true } });
		if (row) {
			if (punish) {
				// The account is punished: its other open flags are settled too.
				await prisma.botFlag.updateMany({
					where: { userId: row.userId, status: "open" },
					data: { status, resolvedById: req.user!.id, resolvedAt: new Date(), note: note || null }
				});
			}
			const record = status === "timeout" || (status === "cleared" && req.body?.record === true);
			if (record) {
				const partners = await prisma.user.findMany({ where: { id: { in: partnerIds(row.details) } }, select: { id: true, name: true, nickname: true } });
				await prisma.userNote.create({
					data: {
						userId: req.user!.id,
						reportedUserId: row.userId,
						content: flagNote(row.kind, partners.map(user => ({ id: user.id, name: user.nickname || user.name })), status, note)
					}
				});
			}
			forgetFlagCache(row.userId);
			await logModAction(prisma, {
				actorId: req.user!.id,
				action: status === "cleared" ? "botflag-clear" : (status === "timeout" ? "timeout" : "botflag-action"),
				targetUserId: row.userId,
				details: { ...(status === "timeout" ? { reason: BanReason.Bot, days: 3 } : {}), flagId: id, kind: row.kind, ...(record ? { recorded: true } : {}), ...(note ? { note } : {}) }
			});
		}
		void emitToStaff("botflag", { id, status });
		return res.json({ success: true, banned: status === "actioned" });
	});
}

/** The partner account ids that a ring or farm flag names. */
function partnerIds(details: string | null): number[] {
	return flagPartnerIds(parseDetails(details));
}
