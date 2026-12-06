import { App } from "@tinyhttp/app";
import { authMiddleware, requireRole } from "../middleware/auth.js";
import { AuthenticatedRequest } from "../types/index.js";
import { isAdminRole, isStaffRole, mayActOn } from "../utils/roles.js";
import { prisma } from "../config/database.js";
import { UserService } from "../services/user.js";
import { NotificationService } from "../services/notification.js";
import { logModAction } from "../services/moderation-log.js";
import { emitToStaff } from "../services/live.js";
import { Prisma } from "@prisma/client";

/**
 * On-site suspension appeals (the frontend's /appeal contract).
 *
 * A banned or timed-out player signs in (login permits banned sessions),
 * submits ONE appeal per suspension, and staff resolve it on the website.
 * The staff listing includes the ticket that caused the suspension.
 * Approving lifts the appealed ban or timeout, and only that one (the
 * unban hook restores binned pixels in the background); a suspension that
 * changed after the appeal was sent refuses the approval (409). Rejecting
 * is FINAL for that suspension — no
 * re-appeal until a new, separate suspension happens (and never more than
 * one pending appeal at a time). User.suspendedAt marks when the current
 * suspension began, so appeals from a previous, since-lifted suspension
 * don't count against the current one.
 */
const userService = new UserService(prisma);
const notifications = new NotificationService(prisma);

interface AppealRow {
	id: string;
	userId: number;
	suspension: string;
	suspensionReason: string | null;
	message: string;
	status: string;
	createdAt: Date;
	reviewedById: number | null;
	reviewedAt: Date | null;
	reviewNote: string | null;
}

async function serializeAppeals(rows: AppealRow[], includeTicket: boolean) {
	const userIds = [...new Set(rows.flatMap(r => [r.userId, r.reviewedById ?? 0])
		.filter(id => id > 0))];
	const users = userIds.length > 0
		? await prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true, nickname: true } })
		: [];
	const names = new Map(users.map(u => [u.id, u.nickname || u.name]));

	// The ticket that caused the suspension: the newest ban/timeout
	// resolution against the appellant. One read for all appellants, without
	// the report image (audit P-21: one read per appellant, each with its
	// image of up to 335 KB).
	const tickets = new Map<number, unknown>();
	if (includeTicket) {
		const appellants = [...new Set(rows.map(row => row.userId))];
		const resolved = appellants.length > 0
			? await prisma.ticket.findMany({
				where: { reportedUserId: { in: appellants }, resolution: { in: ["ban", "timeout"] } },
				orderBy: { updatedAt: "desc" },
				select: {
					id: true,
					reportedUserId: true,
					reason: true,
					resolution: true,
					updatedAt: true,
					latitude: true,
					longitude: true,
					zoom: true,
					moderatorUser: { select: { name: true, nickname: true } }
				}
			})
			: [];
		for (const ticket of resolved) {
			if (tickets.has(ticket.reportedUserId)) continue; // an older one
			tickets.set(ticket.reportedUserId, {
				id: ticket.id,
				reason: ticket.reason,
				resolution: ticket.resolution,
				moderatorName: ticket.moderatorUser ? (ticket.moderatorUser.nickname || ticket.moderatorUser.name) : null,
				resolvedAt: ticket.updatedAt,
				latitude: ticket.latitude,
				longitude: ticket.longitude,
				zoom: ticket.zoom
			});
		}
	}

	return rows.map(row => ({
		id: row.id,
		userId: row.userId,
		userName: names.get(row.userId) ?? `#${row.userId}`,
		suspension: row.suspension,
		suspensionReason: row.suspensionReason,
		message: row.message,
		status: row.status,
		createdAt: row.createdAt,
		...(row.reviewedById
			? {
					reviewedById: row.reviewedById,
					reviewedByName: names.get(row.reviewedById) ?? `#${row.reviewedById}`,
					reviewedAt: row.reviewedAt,
					reviewNote: row.reviewNote ?? undefined
				}
			: {}),
		...(includeTicket ? { ticket: tickets.get(row.userId) ?? null } : {})
	}));
}

/** Reads through the shared client or inside a transaction. */
type Db = Pick<Prisma.TransactionClient, "user" | "appeal">;

async function eligibility(userId: number, db: Db = prisma): Promise<{ canAppeal: boolean; reason?: string; lastAppealAt?: Date }> {
	const user = await db.user.findUnique({
		where: { id: userId },
		select: { banned: true, timeoutUntil: true, suspendedAt: true }
	});
	if (!user) return { canAppeal: false, reason: "Account not found" };
	const timedOut = Boolean(user.timeoutUntil) && user.timeoutUntil.getTime() > Date.now();
	if (!user.banned && !timedOut) {
		return { canAppeal: false, reason: "Your account is not suspended" };
	}
	const latest = await db.appeal.findFirst({
		where: { userId },
		orderBy: { createdAt: "desc" }
	});
	// Never more than one appeal in flight.
	if (latest?.status === "pending") {
		return { canAppeal: false, reason: "You already have a pending appeal", lastAppealAt: latest.createdAt };
	}
	// One appeal per SUSPENSION: an appeal counts against the current
	// suspension when it was submitted after it began. Appeals from an
	// earlier, since-lifted suspension don't block a fresh one. Rows
	// without a marker (suspensions predating the column) count as
	// current — the strict reading.
	const currentSuspension = latest
		&& (!user.suspendedAt || latest.createdAt.getTime() >= user.suspendedAt.getTime());
	if (latest && currentSuspension) {
		return {
			canAppeal: false,
			reason: latest.status === "rejected"
				? "Your appeal for this suspension was rejected. That decision is final — you get one appeal per suspension."
				: "You have already appealed this suspension.",
			lastAppealAt: latest.createdAt
		};
	}
	return { canAppeal: true };
}

// The shared staff allow-list and suspension check (audit X-1, X-2, R-56).
const staffMiddleware = requireRole(isStaffRole);

/** True when the newest "ban" audit row for the user names an admin as the actor. */
async function banIssuedByAdmin(userId: number): Promise<boolean> {
	const log = await prisma.moderationLog.findFirst({
		where: { action: "ban", targetUserId: userId },
		orderBy: { id: "desc" },
		select: { actorId: true }
	});
	if (!log || log.actorId <= 0) return false;
	const actor = await prisma.user.findUnique({ where: { id: log.actorId }, select: { role: true } });
	return isAdminRole(actor?.role);
}

/**
 * Why the actor may not resolve an appeal, or null (audit X-2, X-12, Q6):
 * nobody decides their own appeal; a staff member's appeal and the appeal
 * against a ban an admin issued need an admin (/admin/remove-ban is
 * admin-only too).
 */
export async function resolveRefusal(actor: { id: number; role?: string }, appellantId: number): Promise<string | null> {
	if (actor.id === appellantId) return "You cannot resolve your own appeal";
	if (isAdminRole(actor.role)) return null;
	const appellant = await prisma.user.findUnique({
		where: { id: appellantId },
		select: { role: true, banned: true, bannedViaUserId: true }
	});
	if (!appellant) return null;
	if (!mayActOn(actor.role, appellant.role)) return "Only admins can resolve the appeal of a staff member";
	// A same-IP cascade ban (actor 0) inherits the ban that caused it.
	if (appellant.banned && await banIssuedByAdmin(appellant.bannedViaUserId ?? appellantId)) {
		return "Only admins can resolve the appeal of a ban an admin issued";
	}
	return null;
}

/**
 * True when the player's suspension is no longer the one the appeal is
 * about (audit B-4, owner decision Q8j): a new suspension began after the
 * appeal was sent (the same rule as eligibility()), or a timeout appeal now
 * faces a ban. Approving it would lift a suspension nobody appealed.
 */
export function suspensionChangedSince(appeal: { suspension: string; createdAt: Date }, user: { banned: boolean; suspendedAt: Date | null }): boolean {
	if (appeal.suspension === "timeout" && user.banned) return true;
	return user.suspendedAt !== null && user.suspendedAt.getTime() > appeal.createdAt.getTime();
}

export default function (app: App) {
	app.get("/appeal/eligibility", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			return res.json(await eligibility(req.user!.id));
		} catch (error) {
			console.error("Error checking appeal eligibility:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});

	app.post("/appeal", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const message = typeof req.body?.message === "string" ? req.body.message.trim() : "";
			if (message.length < 10 || message.length > 2000) {
				return res.status(400)
					.json({ error: "Appeals must be 10–2000 characters", status: 400 });
			}
			const userId = req.user!.id;
			// The check and the insert run under the player's row lock (audit
			// B-3): two parallel submissions both passed the check and left two
			// pending appeals. READ COMMITTED: the second one, once it holds the
			// lock, sees the first one's appeal.
			const outcome = await prisma.$transaction(async (tx) => {
				await tx.$queryRaw(Prisma.sql`SELECT id FROM User WHERE id = ${userId} LIMIT 1 FOR UPDATE`);
				const check = await eligibility(userId, tx);
				if (!check.canAppeal) {
					return { refused: check.reason ?? "You can't appeal right now" };
				}
				const user = await tx.user.findUnique({
					where: { id: userId },
					select: { banned: true, suspensionReason: true }
				});
				const appeal = await tx.appeal.create({
					data: {
						userId,
						suspension: user?.banned ? "ban" : "timeout",
						suspensionReason: user?.suspensionReason ?? null,
						message
					}
				});
				return { appeal };
			}, { isolationLevel: "ReadCommitted" });
			if ("refused" in outcome) {
				return res.status(400)
					.json({ error: outcome.refused, status: 400 });
			}
			const { appeal } = outcome;
			// Staff appeal queues pick this up without a reload.
			void emitToStaff("appeal");
			const [serialized] = await serializeAppeals([appeal], false);
			return res.json(serialized);
		} catch (error) {
			console.error("Error submitting appeal:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});

	app.get("/appeal/mine", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const rows = await prisma.appeal.findMany({
				where: { userId: req.user!.id },
				orderBy: { createdAt: "desc" },
				take: 20
			});
			return res.json(await serializeAppeals(rows, false));
		} catch (error) {
			console.error("Error listing own appeals:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});

	/* ---------------- Staff ---------------- */

	app.get("/appeal", authMiddleware, staffMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const status = String(req.query["status"] ?? "pending");
			const rows = await prisma.appeal.findMany({
				where: status === "all" ? {} : { status },
				orderBy: { createdAt: status === "pending" ? "asc" : "desc" },
				take: 100
			});
			return res.json(await serializeAppeals(rows, true));
		} catch (error) {
			console.error("Error listing appeals:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});

	app.get("/appeal/pending-count", authMiddleware, staffMiddleware, async (_req: AuthenticatedRequest, res) => {
		try {
			return res.json({ count: await prisma.appeal.count({ where: { status: "pending" } }) });
		} catch (error) {
			console.error("Error counting appeals:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});

	/** Claim the oldest unclaimed pending appeals (15-minute claims). */
	app.post("/appeal/claim", authMiddleware, staffMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const count = Math.min(10, Math.max(1, Number.parseInt(req.body?.count ?? "") || 1));
			const staleBefore = new Date(Date.now() - 15 * 60 * 1000);
			const claimable: Prisma.AppealWhereInput = {
				status: "pending",
				OR: [{ claimedById: null }, { claimedAt: { lt: staleBefore } }, { claimedById: req.user!.id }]
			};
			const rows = await prisma.appeal.findMany({
				where: claimable,
				orderBy: { createdAt: "asc" },
				take: count
			});
			// Claims stay advisory (audit L-22: resolve does not check them), but
			// one claim goes to one moderator: each stamp repeats the condition,
			// so a row another moderator claimed since the read is skipped.
			const now = new Date();
			const claimed: typeof rows = [];
			for (const row of rows) {
				const stamped = await prisma.appeal.updateMany({
					where: { ...claimable, id: row.id },
					data: { claimedById: req.user!.id, claimedAt: now }
				});
				if (stamped.count === 1) claimed.push(row);
			}
			return res.json({ claimed: await serializeAppeals(claimed, true) });
		} catch (error) {
			console.error("Error claiming appeals:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});

	app.post("/appeal/:id/resolve", authMiddleware, staffMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const decision = req.body?.decision;
			const reviewNote = typeof req.body?.reviewNote === "string"
				? req.body.reviewNote.trim()
					.slice(0, 1000)
				: "";
			if (decision !== "approved" && decision !== "rejected") {
				return res.status(400)
					.json({ error: "Bad Request", status: 400 });
			}
			const appeal = await prisma.appeal.findUnique({ where: { id: String(req.params["id"]) } });
			if (!appeal) {
				return res.status(404)
					.json({ error: "Appeal not found", status: 404 });
			}
			if (appeal.status !== "pending") {
				return res.status(409)
					.json({ error: "This appeal is already resolved", status: 409 });
			}
			const refusal = await resolveRefusal(req.user!, appeal.userId);
			if (refusal) {
				return res.status(403)
					.json({ error: refusal, status: 403 });
			}

			const target = await prisma.user.findUnique({
				where: { id: appeal.userId },
				select: { banned: true, timeoutUntil: true, suspendedAt: true }
			});
			if (decision === "approved" && target && suspensionChangedSince(appeal, target)) {
				return res.status(409)
					.json({ error: "The suspension changed after this appeal was sent. Approving it would lift a different suspension.", status: 409 });
			}

			// Atomic claim (audit B-3): only a still-pending appeal is decided,
			// so of two parallel resolutions exactly one wins; the other gets 409.
			const reviewedAt = new Date();
			const decided = await prisma.appeal.updateMany({
				where: { id: appeal.id, status: "pending" },
				data: {
					status: decision,
					reviewedById: req.user!.id,
					reviewedAt,
					reviewNote: reviewNote || null
				}
			});
			if (decided.count === 0) {
				return res.status(409)
					.json({ error: "This appeal is already resolved", status: 409 });
			}

			if (decision === "approved" && target) {
				try {
					// Only the appealed suspension is lifted (audit B-4, owner
					// decision Q8j). Lifting the ban restores binned pixels in
					// the background.
					if (appeal.suspension === "ban") {
						if (target.banned) await userService.ban(appeal.userId, false, null, false, req.user!.id);
					} else if (target.timeoutUntil.getTime() > Date.now()) {
						await userService.timeout(appeal.userId, false);
					}
				} catch (error) {
					// The player is still suspended: reopen the appeal so a retry
					// can decide it again (audit B-3).
					await prisma.appeal.updateMany({
						where: { id: appeal.id, status: decision, reviewedById: req.user!.id, reviewedAt },
						data: { status: "pending", reviewedById: null, reviewedAt: null, reviewNote: null }
					});
					throw error;
				}
			}
			const updated = await prisma.appeal.findUniqueOrThrow({ where: { id: appeal.id } });

			void notifications.create(
				appeal.userId,
				decision === "approved" ? "info" : "moderation",
				decision === "approved" ? "Appeal approved" : "Appeal rejected",
				decision === "approved"
					? `Your appeal has been approved and your suspension lifted. Welcome back!${reviewNote ? ` Moderator note: ${reviewNote}` : ""}`
					: `Your appeal has been reviewed and rejected.${reviewNote ? ` Moderator note: ${reviewNote}` : ""} This decision is final — you get one appeal per suspension.`,
				req.user!.id
			)
				.catch(error => console.error("Appeal outcome notification failed:", error));

			void logModAction(prisma, {
				actorId: req.user!.id,
				action: decision === "approved" ? "appeal-approve" : "appeal-reject",
				targetUserId: appeal.userId,
				details: { appealId: appeal.id, suspension: appeal.suspension, ...(reviewNote ? { reviewNote } : {}) }
			});

			const [serialized] = await serializeAppeals([updated], false);
			return res.json(serialized);
		} catch (error) {
			console.error("Error resolving appeal:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});
}
