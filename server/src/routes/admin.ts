import { ANNOUNCEMENT_ICONS, createAnnouncement } from "../services/announcement.js";
import { App, Request, Response } from "@tinyhttp/app";
import { prisma } from "../config/database.js";
import { listModLogs, logModAction } from "../services/moderation-log.js";
import { NotificationService } from "../services/notification.js";
import { authMiddleware, requireRole } from "../middleware/auth.js";
import { parsePositiveInt } from "../validators/common.js";
import { AllianceService } from "../services/alliance.js";
import { adminRemoveAllianceImage, allianceAdditionsSummary } from "../services/alliance-additions.js";
import { AuthenticatedRequest, BanReason, UserRole } from "../types/index.js";
import { Prisma, Ticket } from "@prisma/client";
import fs from "fs/promises";
import bcrypt from "bcryptjs";
import { OFFENSIVE_USERNAME, UserService } from "../services/user.js";
import * as security from "../services/account-security.js";
import { setCanonicalEmail } from "../services/antibot.js";
import { normalizeRecoveryCode } from "../utils/recovery-code.js";
import { isAdminRole, isOwnerRole, mayActOn, OWNER_PROTECTED } from "../utils/roles.js";
import { RENAME_NOTIFICATION_TITLE, staffRenameNotificationMessage } from "../services/boot-checks.js";
import { emitToUser } from "../services/live.js";
import { isFormLinked } from "../services/link.js";
import { isVpnAllowed, setVpnAllowed } from "../services/vpn-allowance.js";
import { assignNewTickets, openTicketsCount, severeOpenTicketsCount, ticketListReport, ticketListUser } from "./staff-tickets.js";

const REPORT_REASONS = [
	{ key: "doxxing", label: "Doxxing" },
	{ key: "inappropriate_content", label: "Inappropriate Content" },
	{ key: "hate_speech", label: "Hate Speech" },
	{ key: "bot", label: "Bot" },
	{ key: "other", label: "Other" },
	{ key: "griefing", label: "Griefing" },
	{ key: "copyright", label: "Copyright" }
];

/** Rows of GET /admin/users/same-ip; the answer's total says when there are more. */
const SAME_IP_LIST_MAX = 100;
/** GET /admin/users/search: length of the text and rows in the answer. */
const USER_SEARCH_MIN = 2;
const USER_SEARCH_MAX = 32;
const USER_SEARCH_RESULTS = 20;

export const adminMiddleware = requireRole(isAdminRole);

/**
 * The owner rule for the admin tools: answers 403 and returns true when the
 * target is the owner and the actor is not. Every route that changes an
 * account calls it before the change.
 */
function refuseOwnerTarget(req: AuthenticatedRequest, res: Response, targetRole: string | null | undefined): boolean {
	if (mayActOn(req.user!.role, targetRole)) return false;
	res.status(403)
		.json({ error: OWNER_PROTECTED, status: 403 });
	return true;
}

/** True when the owner leads the alliance: its name and leadership are the owner's. */
async function ownerLeadsAlliance(allianceId: number): Promise<boolean> {
	return (await prisma.user.count({ where: { allianceId, allianceRole: "admin", role: UserRole.Owner } })) > 0;
}

const userService = new UserService(prisma);
const notificationService = new NotificationService(prisma);

// TODO: Split this up further. Just ignoring so I can actually read this file without zigzags for now
 
/** Largest droplet balance: User.droplets is a signed 32-bit INT. */
const MAX_DROPLETS = 2_147_483_647;
const DROPLETS_OUT_OF_RANGE = "The balance must stay between 0 and 2,147,483,647 droplets";

async function userExists(id: number): Promise<boolean> {
	return (await prisma.user.count({ where: { id } })) > 0;
}

/** Page size of a paged ticket list when only ?page is given. */
const DEFAULT_LIST_LIMIT = 50;
const MAX_LIST_LIMIT = 100;
const MAX_LIST_PAGE = 10_000;

/**
 * The optional ?page and ?limit of the admin ticket lists (audit P-20):
 * null when neither is given (the full list), "invalid" for a value that is
 * not a whole number in range.
 */
export function parseListPaging(rawPage: unknown, rawLimit: unknown): { page: number; limit: number } | null | "invalid" {
	if (rawPage === undefined && rawLimit === undefined) return null;
	const read = (raw: unknown, fallback: number, max: number): number | null => {
		if (raw === undefined) return fallback;
		if (typeof raw !== "string" || !/^\d+$/.test(raw)) return null;
		const value = Number(raw);
		return value >= 1 && value <= max ? value : null;
	};
	const page = read(rawPage, 1, MAX_LIST_PAGE);
	const limit = read(rawLimit, DEFAULT_LIST_LIMIT, MAX_LIST_LIMIT);
	return page === null || limit === null ? "invalid" : { page, limit };
}

/**
 * Open tickets per report reason, one key per preset reason (0 when none)
 * plus the sum under `totalKey` (audit S-11: /admin/count-all-tickets and
 * /admin/count-all-reports ran the same query).
 */
function openTicketsByReason(totalKey: "total_open_tickets" | "total_open_reports") {
	return async (_req: Request, res: Response) => {
		try {
			const results = await prisma.ticket.groupBy({
				by: ["reason"],
				where: {
					resolution: null
				},
				_count: {
					reason: true
				}
			});

			// Stored reasons use hyphens, the preset keys underscores (audit B1-26).
			const reasons = new Map<string, number>(REPORT_REASONS.map(item => [item.key, 0]));
			for (const item of results) {
				const key = item.reason.replaceAll("-", "_");
				reasons.set(key, (reasons.get(key) ?? 0) + item._count.reason);
			}

			const totalCount = [...reasons.values()].reduce((a, b) => a + b, 0);

			return res.status(200)
				.json({
					...Object.fromEntries(reasons),
					[totalKey]: totalCount
				});
		} catch (error) {
			console.error(`Error counting open tickets by reason (${totalKey}):`, error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	};
}

/** The `end` query day is inclusive (audit BUG-43): compare below the next midnight. */
function endOfDay(day: string): Date {
	return new Date(new Date(day)
		.getTime() + 24 * 60 * 60 * 1000);
}

export default function (app: App) {
	// /admin/users doubles as an SPA page (hard refresh) and an API lookup
	// (?id=). Browser navigations get the app shell — the SPA renders the
	// sign-in / 403 states itself; API requests fall through to the JSON route.
	app.get("/admin/users", async (req, res, next) => {
		if (!req.query["id"] && ((req.get("accept") as string) ?? "").includes("text/html")) {
			const html = await fs.readFile("./frontend/index.html", "utf8");
			return res.set("Content-Type", "text/html")
				.send(html);
		}
		return next?.();
	});

	app.get("/admin/users", authMiddleware, adminMiddleware, async (req, res) => {
		try {
			const idStr = req.query["id"] as string ?? "";
			const id = Number.parseInt(idStr);
			if (!Number.isInteger(id) || id <= 0 || id > Number.MAX_SAFE_INTEGER) {
				return res.status(400)
					.json({ error: "Bad Request", status: 400 });
			}
			const user = await prisma.user.findUnique({
				where: { id }
			});
			if (!user) {
				return res.status(404)
					.json({ error: "User not found", status: 404 });
			}

			// Either address of this account against either address of another
			// one: the pairwise check missed cross-column matches, which the
			// moderator ticket list already counted (audit, unlisted).
			const ips = [...new Set([user.lastIP, user.registrationIP].filter(Boolean) as string[])];
			const sameIPOr = ips.length > 0
				? [{ lastIP: { in: ips } }, { registrationIP: { in: ips } }]
				: [];
			// Four independent reads, one round trip (audit D9).
			const [alliance, reportedTimes, timeoutsCount, sameIPAccounts] = await Promise.all([
				user.allianceId
					? prisma.alliance.findFirst({ where: { id: user.allianceId } })
					: Promise.resolve(null),
				prisma.ticket.count({ where: { reportedUserId: id } }),
				prisma.ticket.count({ where: { reportedUserId: id, resolution: "timeout" } }),
				sameIPOr.length > 0
					? prisma.user.count({ where: { id: { not: id }, OR: sameIPOr } })
					: Promise.resolve(0)
			]);

			return res.status(200)
				.json({
					userId: user.id,
					id: user.id,
					name: user.nickname || user.name,
					droplets: user.droplets,
					picture: user.picture,
					login_name: user.name,
					email_verified: Boolean(user.email) && user.emailVerified,
					role: user.role,
					timeout_until: user.timeoutUntil,

					// TODO
					ban_reason: user.suspensionReason ?? null,
					reported_times: reportedTimes,
					timeouts_count: timeoutsCount,

					same_ip_accounts: sameIPAccounts,
					alliance_id: user.allianceId,
					alliance_name: alliance?.name,
					pixels_painted: user.pixelsPainted,
					phone_validated: false,
					// Only for an account an admin linked from its form (services/link.ts).
					...(await isFormLinked(prisma, user.id) ? { form_linked: true } : {}),
					vpn_allowed: await isVpnAllowed(prisma, user.id),
					discord: user.discord
				});
		} catch (error) {
			console.error("Error fetching users:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});

	// Find players by login name or display name. The exact login name comes
	// first, then names that start with the text, then names that contain it;
	// within a group, most pixels first.
	app.get("/admin/users/search", authMiddleware, adminMiddleware, async (req, res) => {
		try {
			const raw = req.query["q"];
			const query = typeof raw === "string" ? raw.trim() : "";
			if (query.length < USER_SEARCH_MIN || query.length > USER_SEARCH_MAX) {
				return res.status(400)
					.json({ error: `Search with ${USER_SEARCH_MIN} to ${USER_SEARCH_MAX} characters`, status: 400 });
			}
			// LIKE wildcards in the text are plain characters.
			const like = query.replaceAll(/[%\\_]/g, String.raw`\$&`);
			const select = {
				id: true, name: true, nickname: true, role: true, banned: true, timeoutUntil: true, pixelsPainted: true
			} as const;
			const orderBy = [{ pixelsPainted: "desc" as const }, { id: "asc" as const }];
			const [exact, prefix, contains] = await Promise.all([
				prisma.user.findMany({ where: { OR: [{ name: query }, { nickname: query }] }, select, orderBy, take: USER_SEARCH_RESULTS }),
				prisma.user.findMany({
					where: { OR: [{ name: { startsWith: like } }, { nickname: { startsWith: like } }] },
					select, orderBy, take: USER_SEARCH_RESULTS
				}),
				prisma.user.findMany({
					where: { OR: [{ name: { contains: like } }, { nickname: { contains: like } }] },
					select, orderBy, take: USER_SEARCH_RESULTS
				})
			]);
			const seen = new Set<number>();
			const results = [];
			for (const row of [...exact, ...prefix, ...contains]) {
				if (seen.has(row.id) || results.length >= USER_SEARCH_RESULTS) continue;
				seen.add(row.id);
				results.push({
					id: row.id,
					name: row.nickname || row.name,
					login_name: row.name,
					role: row.role,
					banned: row.banned,
					timeout_until: row.timeoutUntil,
					pixels_painted: row.pixelsPainted
				});
			}
			return res.status(200)
				.json({ results });
		} catch (error) {
			console.error("Error searching users:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});

	// The accounts behind the same-IP count of GET /admin/users?id=: either
	// address of this account against either address of another one. Names
	// and standing only; the addresses themselves are never sent.
	app.get("/admin/users/same-ip", authMiddleware, adminMiddleware, async (req, res) => {
		try {
			const id = parsePositiveInt(req.query["userId"]);
			if (id === null) {
				return res.status(400)
					.json({ error: "Bad Request", status: 400 });
			}
			const user = await prisma.user.findUnique({
				where: { id },
				select: { lastIP: true, registrationIP: true }
			});
			if (!user) {
				return res.status(404)
					.json({ error: "User not found", status: 404 });
			}
			const ips = [...new Set([user.lastIP, user.registrationIP].filter(Boolean) as string[])];
			if (ips.length === 0) {
				return res.status(200)
					.json({ total: 0, accounts: [] });
			}
			const where = { id: { not: id }, OR: [{ lastIP: { in: ips } }, { registrationIP: { in: ips } }] };
			const [total, rows] = await Promise.all([
				prisma.user.count({ where }),
				prisma.user.findMany({
					where,
					select: {
						id: true, name: true, nickname: true, role: true, banned: true, suspensionReason: true,
						timeoutUntil: true, pixelsPainted: true, lastIP: true, registrationIP: true
					},
					orderBy: [{ pixelsPainted: "desc" }, { id: "asc" }],
					take: SAME_IP_LIST_MAX
				})
			]);
			return res.status(200)
				.json({
					total,
					accounts: rows.map(row => ({
						id: row.id,
						name: row.nickname || row.name,
						login_name: row.name,
						role: row.role,
						banned: row.banned,
						ban_reason: row.banned ? row.suspensionReason ?? null : null,
						timeout_until: row.timeoutUntil,
						pixels_painted: row.pixelsPainted,
						// Which of the other account's addresses matched: its latest one, the one it signed up with, or both.
						match: row.lastIP !== null && ips.includes(row.lastIP)
							? (row.registrationIP !== null && ips.includes(row.registrationIP) ? "both" : "last")
							: "registration"
					}))
				});
		} catch (error) {
			console.error("Error listing same-IP accounts:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});

	app.get("/admin/users/notes", authMiddleware, adminMiddleware, async (req, res) => {
		try {
			const id = parsePositiveInt(req.query["userId"]);
			if (id === null) {
				return res.status(400)
					.json({ error: "Bad Request", status: 400 });
			}
			const user = await prisma.user.findUnique({
				where: { id },
				select: { id: true }
			});
			if (!user) {
				return res.status(404)
					.json({ error: "User not found", status: 404 });
			}

			// Only the author fields the answer shows (audit P-41): the full
			// row carried the password hash, the email and the picture.
			const notes = await prisma.userNote.findMany({
				where: { reportedUserId: id },
				select: {
					id: true,
					content: true,
					createdAt: true,
					user: { select: { id: true, role: true, name: true, nickname: true } }
				},
				orderBy: { createdAt: "desc" }
			});

			return res.status(200)
				.json({
					notes: notes.map(note => ({
						id: note.id,
						author: {
							role: note.user.role,
							id: note.user.id,
							name: note.user.nickname || note.user.name
						},
						note: note.content,
						createdAt: note.createdAt
					}))
				});
		} catch (error) {
			console.error("Error fetching notes:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});

	app.post("/admin/users/notes", authMiddleware, adminMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const id = parsePositiveInt(req.body["userId"]);
			const note = req.body["note"];
			// TEXT column since Batch 6 (audit D19); the cap keeps notes readable.
			if (id === null || typeof note !== "string" || note.length > 2000) {
				return res.status(400)
					.json({ error: "Bad Request", status: 400 });
			}

			const user = await prisma.user.findUnique({
				where: { id }
			});
			if (!user) {
				return res.status(404)
					.json({ error: "User not found", status: 404 });
			}

			await prisma.userNote.create({
				data: {
					userId: req.user!.id,
					reportedUserId: id,
					content: note
				}
			});

			return res.status(200)
				.json({});
		} catch (error) {
			console.error("Error adding note:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});

	app.get("/admin/users/tickets", authMiddleware, adminMiddleware, async (req, res) => {
		try {
			const id = parsePositiveInt(req.query["id"]);
			if (id === null) {
				return res.status(400)
					.json({ error: "Bad Request", status: 400 });
			}
			const user = await prisma.user.findUnique({
				where: { id },
				select: { id: true }
			});
			if (!user) {
				return res.status(404)
					.json({ error: "User not found", status: 404 });
			}

			// Two grouped counts instead of eight counts (audit P-41).
			const [globalGroups, reportedGroups] = await Promise.all([
				prisma.ticket.groupBy({ by: ["resolution"], where: { resolution: { not: null } }, _count: { _all: true } }),
				prisma.ticket.groupBy({ by: ["resolution"], where: { reportedUserId: id, resolution: { not: null } }, _count: { _all: true } })
			]);
			const tally = (groups: { resolution: string | null; _count: { _all: number } }[]) => {
				const of = (resolution: string) => groups.find(group => group.resolution === resolution)?._count._all ?? 0;
				return {
					closed: groups.reduce((sum, group) => sum + group._count._all, 0),
					ignored: of("ignore"),
					timeouts: of("timeout"),
					bans: of("ban")
				};
			};
			const global = tally(globalGroups);
			const reported = tally(reportedGroups);
			const [globalClosedTotal, globalIgnored, globalTimeouts, globalBans] = [global.closed, global.ignored, global.timeouts, global.bans];
			const [reportedClosedTotal, reportedIgnored, reportedTimeouts, reportedBans] = [reported.closed, reported.ignored, reported.timeouts, reported.bans];

			return res.status(200)
				.json({
					closedTotal: globalClosedTotal,
					ignored: globalIgnored,
					timeouts: globalTimeouts,
					bans: globalBans,
					rclosedTotal: reportedClosedTotal,
					rignored: reportedIgnored,
					rtimeouts: reportedTimeouts,
					rbans: reportedBans
				});
		} catch (error) {
			console.error("Error fetching tickets:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});

	app.get("/admin/users/purchases", authMiddleware, adminMiddleware, async (req, res) => {
		try {
			const id = parsePositiveInt(req.query["userId"]);
			if (id === null) {
				return res.status(400)
					.json({ error: "Bad Request", status: 400 });
			}
			const user = await prisma.user.findUnique({
				where: { id }
			});
			if (!user) {
				return res.status(404)
					.json({ error: "User not found", status: 404 });
			}

			// TODO
			return res.status(200)
				.json({});
		} catch (error) {
			console.error("Error fetching purchases:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});

	app.post("/admin/users/set-user-droplets", authMiddleware, adminMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const userId = parsePositiveInt(req.body["userId"]);
			// `|| 0` already maps NaN to 0 (the old Number.isNaN check was dead, audit R-55).
			const droplets = Number.parseInt(req.body["droplets"] as string ?? "") || 0;
			if (userId === null) {
				return res.status(400)
					.json({ error: "Bad Request", status: 400 });
			}
			// The balance is a signed 32-bit INT column.
			if (Math.abs(droplets) > MAX_DROPLETS) {
				return res.status(400)
					.json({ error: DROPLETS_OUT_OF_RANGE, status: 400 });
			}

			const user = await prisma.user.findUnique({
				where: { id: userId }
			});
			if (!user) {
				return res.status(404)
					.json({ error: "User not found", status: 404 });
			}
			if (refuseOwnerTarget(req, res, user.role)) return;

			// Atomic delta (audit D34): a read-modify-write lost concurrent changes.
			// updateMany skips Prisma's read-check-write, which trips on
			// concurrent updates of the same row ("record has changed").
			// The bound is part of the update (audit B-34, owner decision Q8l):
			// no negative balance and no INT overflow (it answered 500).
			const applied = await prisma.user.updateMany({
				where: {
					id: userId,
					droplets: droplets < 0 ? { gte: -droplets } : { lte: MAX_DROPLETS - droplets }
				},
				data: { droplets: { increment: droplets } }
			});
			if (applied.count === 0) {
				return res.status(400)
					.json({ error: DROPLETS_OUT_OF_RANGE, status: 400 });
			}
			const updated = await prisma.user.findUniqueOrThrow({
				where: { id: userId },
				select: { droplets: true }
			});

			void logModAction(prisma, {
				actorId: req.user!.id,
				action: "set-droplets",
				targetUserId: userId,
				details: { delta: droplets, before: updated.droplets - droplets, after: updated.droplets }
			});

			return res.status(200)
				.json({ success: true });
		} catch (error) {
			console.error("Error setting user droplets:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});

	// Let one account paint from an address on the VPN list, or stop it.
	app.post("/admin/users/set-vpn-allowed", authMiddleware, adminMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const userId = parsePositiveInt(req.body?.userId);
			const allowed: unknown = req.body?.allowed;
			if (userId === null || typeof allowed !== "boolean") {
				return res.status(400)
					.json({ error: "Bad Request", status: 400 });
			}
			const user = await prisma.user.findUnique({ where: { id: userId }, select: { role: true } });
			if (!user) {
				return res.status(404)
					.json({ error: "User not found", status: 404 });
			}
			if (refuseOwnerTarget(req, res, user.role)) return;
			if (await setVpnAllowed(prisma, req.user!.id, userId, allowed)) {
				void logModAction(prisma, {
					actorId: req.user!.id,
					action: allowed ? "vpn-allow" : "vpn-disallow",
					targetUserId: userId
				});
			}
			return res.status(200)
				.json({ success: true });
		} catch (error) {
			console.error("Error changing the VPN allowance:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});

	// Admin-only role management: promote/demote between user, moderator and
	// admin. Moderators cannot reach this route (adminMiddleware), and admins
	// cannot change their own role (prevents locking yourself out).
	// The owner role is out of reach here: nobody grants it and nobody but
	// the operator command changes the owner's role.
	app.post("/admin/users/set-role", authMiddleware, adminMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const { role } = req.body ?? {};
			const userId = parsePositiveInt(req.body?.userId);
			if (role === UserRole.Owner) {
				return res.status(403)
					.json({ error: "The owner role is set on the server, not on the site", status: 403 });
			}
			const assignable = ["user", "moderator", "admin"];
			if (userId === null || typeof role !== "string" || !assignable.includes(role)) {
				return res.status(400)
					.json({ error: "Bad Request", status: 400 });
			}
			if (userId === req.user!.id) {
				return res.status(400)
					.json({ error: "You cannot change your own role", status: 400 });
			}
			const user = await prisma.user.findUnique({
				where: { id: userId }
			});
			if (!user) {
				return res.status(404)
					.json({ error: "User not found", status: 404 });
			}
			if (refuseOwnerTarget(req, res, user.role)) return;
			await prisma.user.update({
				where: { id: userId },
				data: { role }
			});
			const date = new Date();
			console.log(`[${date.toISOString()}] [${req.ip}] admin #${req.user!.id} set role of ${user.name}#${userId} to ${role}`);
			void logModAction(prisma, {
				actorId: req.user!.id,
				action: "set-role",
				targetUserId: userId,
				details: { from: user.role, to: role }
			});
			return res.status(200)
				.json({ success: true });
		} catch (error) {
			console.error("Error setting user role:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});

	/**
	 * Set a user's display name to a chosen value (reset-name's big sibling).
	 * The name follows the player display name rule (audit B-27): the
	 * username pattern and the username word filter. Not unique.
	 */
	app.post("/admin/users/set-name", authMiddleware, adminMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const { name } = req.body ?? {};
			const userId = parsePositiveInt(req.body?.userId);
			if (userId === null) {
				return res.status(400)
					.json({ error: "Bad Request", status: 400 });
			}
			if (typeof name !== "string") {
				return res.status(400)
					.json({ error: "Invalid nickname format", status: 400 });
			}
			const trimmed = name.trim();
			const invalid = UserService.displayNameError(trimmed);
			if (invalid) {
				return res.status(400)
					.json({ error: invalid, status: 400 });
			}
			const user = await prisma.user.findUnique({
				where: { id: userId },
				select: { id: true, name: true, nickname: true, role: true }
			});
			if (!user) {
				return res.status(404)
					.json({ error: "User not found", status: 404 });
			}
			if (refuseOwnerTarget(req, res, user.role)) return;
			await prisma.user.update({ where: { id: userId }, data: { nickname: trimmed } });
			void logModAction(prisma, {
				actorId: req.user!.id,
				action: "name-set",
				targetUserId: userId,
				details: { from: user.nickname || user.name, to: trimmed }
			});
			return res.json({ success: true, name: trimmed });
		} catch (error) {
			console.error("Error setting user name:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});

	/**
	 * Set a user's LOGIN name (User.name, what they type to sign in). The
	 * sign-up rules apply: 3-16 letters, digits, _ or -, the word filter, and
	 * a name no other account has. The display name stays as it is. The
	 * player gets one notification with the new name; sessions are keyed on
	 * the user id and stay valid. UserNameChange is the undo record of the
	 * dedupe migration and is not written here; a pending row of it is
	 * marked as notified, because this notice replaces it.
	 */
	app.post("/admin/users/set-login-name", authMiddleware, adminMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const { name } = req.body ?? {};
			const userId = parsePositiveInt(req.body?.userId);
			if (userId === null) {
				return res.status(400)
					.json({ error: "Bad Request", status: 400 });
			}
			if (typeof name !== "string" || !UserService.isValidUsername(name)) {
				return res.status(400)
					.json({ error: "Username must be between 3 and 16 characters and cannot contain special characters.", status: 400 });
			}
			if (!UserService.isAcceptableUsername(name)) {
				return res.status(400)
					.json({ error: OFFENSIVE_USERNAME, status: 400 });
			}
			const user = await prisma.user.findUnique({
				where: { id: userId },
				select: { id: true, name: true, role: true }
			});
			if (!user) {
				return res.status(404)
					.json({ error: "User not found", status: 404 });
			}
			if (refuseOwnerTarget(req, res, user.role)) return;
			if (user.role === UserRole.Deleted || user.role === UserRole.Disabled) {
				return res.status(400)
					.json({ error: "This account is closed", status: 400 });
			}
			if (user.name === name) {
				return res.status(400)
					.json({ error: "That is already the login name", status: 400 });
			}
			// The same lookup as sign-up, so the same letter-case rule: the
			// unique index decides. Another spelling of the own name is fine.
			const taken = await prisma.user.findUnique({ where: { name }, select: { id: true } });
			if (taken && taken.id !== userId) {
				return res.status(409)
					.json({ error: "Username already exists", status: 409 });
			}
			try {
				await prisma.$transaction(async (tx) => {
					await tx.user.update({ where: { id: userId }, data: { name } });
					await tx.userNameChange.updateMany({ where: { userId, notifiedAt: null }, data: { notifiedAt: new Date() } });
					await tx.notification.create({
						data: {
							userId,
							sendingUserId: req.user!.id,
							icon: "info",
							title: RENAME_NOTIFICATION_TITLE,
							message: staffRenameNotificationMessage(user.name, name)
						}
					});
				});
			} catch (error) {
				// Taken between the check and the write (unique index).
				if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
					return res.status(409)
						.json({ error: "Username already exists", status: 409 });
				}
				throw error;
			}
			emitToUser(userId, "notification");
			console.log(`[${new Date()
				.toISOString()}] [${req.ip}] admin #${req.user!.id} changed the login name of #${userId} from ${user.name} to ${name}`);
			void logModAction(prisma, {
				actorId: req.user!.id,
				action: "login-name-set",
				targetUserId: userId,
				details: { from: user.name, to: name }
			});
			return res.json({ success: true, loginName: name });
		} catch (error) {
			console.error("Error setting user login name:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});

	/**
	 * Set or clear a user's email — players can only choose theirs ONCE, so
	 * changes go through staff. A new address restarts verification (the
	 * user must click the link sent to it).
	 */
	app.post("/admin/users/set-email", authMiddleware, adminMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const { email } = req.body ?? {};
			const userId = parsePositiveInt(req.body?.userId);
			if (userId === null) {
				return res.status(400)
					.json({ error: "Bad Request", status: 400 });
			}
			const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, role: true } });
			// The owner rule answers first, whatever the email setup is.
			if (user && refuseOwnerTarget(req, res, user.role)) return;
			if (!security.emailCryptoConfigured()) {
				return res.status(503)
					.json({ error: "Email linking is not configured on this server (EMAIL_ENCRYPTION_KEY missing)", status: 503 });
			}
			if (!user) {
				return res.status(404)
					.json({ error: "User not found", status: 404 });
			}

			const trimmed = typeof email === "string" ? email.trim() : "";
			if (trimmed === "") {
				await prisma.user.update({
					where: { id: userId },
					data: { email: null, emailHash: null, emailVerified: false }
				});
				await prisma.emailVerificationToken.deleteMany({ where: { userId } });
				await setCanonicalEmail(prisma, userId, null);
				void logModAction(prisma, {
					actorId: req.user!.id,
					action: "email-set",
					targetUserId: userId,
					details: { cleared: true }
				});
				return res.json({ success: true, cleared: true });
			}

			if (!security.isValidEmail(trimmed)) {
				return res.status(400)
					.json({ error: "Invalid email address", status: 400 });
			}
			if (security.isDisposableEmail(trimmed)) {
				return res.status(400)
					.json({ error: "Temporary email services can't be linked", status: 400 });
			}
			// Production without SMTP issues no verification token (audit X-14).
			if (!security.emailDeliveryAvailable()) {
				return res.status(503)
					.json({ error: security.EMAIL_DELIVERY_UNAVAILABLE, status: 503 });
			}
			const emailHash = security.hashEmail(trimmed);
			const taken = await prisma.user.findFirst({
				where: { emailHash, id: { not: userId } },
				select: { id: true }
			});
			if (taken) {
				return res.status(409)
					.json({ error: "This email is already linked to another account", status: 409 });
			}
			const previous = await prisma.user.findUniqueOrThrow({
				where: { id: userId },
				select: { email: true, emailHash: true, emailVerified: true }
			});
			await prisma.user.update({
				where: { id: userId },
				data: { email: security.encryptEmail(trimmed), emailHash, emailVerified: false }
			});
			let delivery;
			try {
				({ delivery } = await security.sendEmailVerification(prisma, userId));
				await setCanonicalEmail(prisma, userId, trimmed);
			} catch (error) {
				if (!(error instanceof security.EmailDeliveryUnavailableError)) throw error;
				// The send failed in production: put the previous address back.
				await prisma.user.update({ where: { id: userId }, data: previous });
				await prisma.emailVerificationToken.deleteMany({ where: { userId } });
				return res.status(503)
					.json({ error: security.EMAIL_DELIVERY_UNAVAILABLE, status: 503 });
			}
			void logModAction(prisma, {
				actorId: req.user!.id,
				action: "email-set",
				targetUserId: userId,
				details: { delivery }
			});
			return res.json({ success: true, delivery });
		} catch (error) {
			console.error("Error setting user email:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});

	/**
	 * Account recovery: check a secret code the player supplied against the
	 * hash stored at registration. Never reveals the code itself — only
	 * whether it matches (audit-logged either way, so misuse is visible).
	 */
	app.post("/admin/users/verify-recovery-code", authMiddleware, adminMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const { code } = req.body ?? {};
			const userId = parsePositiveInt(req.body?.userId);
			if (userId === null || typeof code !== "string" || code.trim().length === 0) {
				return res.status(400)
					.json({ error: "Bad Request", status: 400 });
			}
			const user = await prisma.user.findUnique({
				where: { id: userId },
				select: { id: true, recoveryCodeHash: true, role: true }
			});
			if (!user) {
				return res.status(404)
					.json({ error: "User not found", status: 404 });
			}
			if (refuseOwnerTarget(req, res, user.role)) return;
			const hasCode = Boolean(user.recoveryCodeHash);
			const match = hasCode
				? await bcrypt.compare(normalizeRecoveryCode(code), user.recoveryCodeHash!)
				: false;
			void logModAction(prisma, {
				actorId: req.user!.id,
				action: "recovery-code-check",
				targetUserId: userId,
				details: { match, hasCode }
			});
			return res.json({ match, hasCode });
		} catch (error) {
			console.error("Error verifying recovery code:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});

	// ---- Admin notifications (single user or broadcast) ----

	// Icon presets the frontend renders (warning/info/…). "event" is gone —
	// site events have their own system and never appear in notifications.
	const NOTIFICATION_ICONS = ANNOUNCEMENT_ICONS;

	app.post("/admin/notifications", authMiddleware, adminMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const { target, userId, icon, title, message } = req.body ?? {};
			if (
				!["user", "all"].includes(target) ||
				typeof icon !== "string" || !NOTIFICATION_ICONS.has(icon) ||
				typeof title !== "string" || title.trim().length === 0 || title.length > 120 ||
				typeof message !== "string" || message.trim().length === 0 || message.length > 4000
			) {
				return res.status(400)
					.json({ error: "Bad Request", status: 400 });
			}

			if (target === "user") {
				const id = Number.parseInt(String(userId)) || 0;
				const user = id > 0 ? await prisma.user.findUnique({ where: { id }, select: { id: true } }) : null;
				if (!user) {
					return res.status(404)
						.json({ error: "User not found", status: 404 });
				}
				await notificationService.create(id, icon, title.trim(), message.trim(), req.user!.id);
				void logModAction(prisma, {
					actorId: req.user!.id,
					action: "notify",
					targetUserId: id,
					details: { target: "user", icon, title: title.trim() }
				});
			} else {
				await createAnnouncement(prisma, notificationService, req.user!.id, { icon, title: title.trim(), message: message.trim() });
			}
			return res.json({ success: true });
		} catch (error) {
			console.error("Error sending admin notification:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});

	// Sticky notification events are GONE — site events live in their own
	// system (routes/game-event.ts, /admin/game-events) and never appear in
	// the notification panel. The old /admin/events API routes were removed
	// so the SPA's /admin/events tab resolves to the frontend.

	/**
	 * Admin-triggered password reset. Delivery order: the verified email
	 * (when SMTP is set up), a Discord DM to the linked account, an in-app
	 * notification with the link (dev and test only, never in production,
	 * audit X-14), else the link is returned for the admin to pass on.
	 */
	app.post("/admin/users/send-password-reset", authMiddleware, adminMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const userId = Number.parseInt(req.body?.userId ?? "") || 0;
			const user = userId > 0
				? await prisma.user.findUnique({ where: { id: userId }, select: { id: true, role: true } })
				: null;
			if (!user) {
				return res.status(404)
					.json({ error: "User not found", status: 404 });
			}
			// The reset link can come back to the admin: never for the owner.
			if (refuseOwnerTarget(req, res, user.role)) return;
			const result = await security.sendPasswordReset(prisma, userId, req.user!.id);
			return res.json(result);
		} catch (error) {
			console.error("Error sending password reset:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});

	// ---- Moderation audit log (admin-only) ----

	// Same SPA/API dual use as /admin/users: a hard refresh of the admin
	// "Moderation log" tab is a browser navigation (Accept: text/html) and
	// gets the app shell; the SPA's own fetches fall through to the JSON.
	app.get("/admin/moderation-logs", async (req, res, next) => {
		if (((req.get("accept") as string) ?? "").includes("text/html")) {
			const html = await fs.readFile("./frontend/index.html", "utf8");
			return res.set("Content-Type", "text/html")
				.send(html);
		}
		return next?.();
	});

	/** Paged staff-action log with filters. */
	app.get("/admin/moderation-logs", authMiddleware, adminMiddleware, async (req, res) => {
		try {
			const result = await listModLogs(prisma, {
				page: Number.parseInt(req.query["page"] as string) || 1,
				limit: Number.parseInt(req.query["limit"] as string) || 25,
				...(req.query["action"] ? { action: req.query["action"] as string } : {}),
				...(Number.parseInt(req.query["actorId"] as string) > 0
					? { actorId: Number.parseInt(req.query["actorId"] as string) }
					: {}),
				...(Number.parseInt(req.query["targetUserId"] as string) > 0
					? { targetUserId: Number.parseInt(req.query["targetUserId"] as string) }
					: {})
			});
			return res.json(result);
		} catch (error) {
			console.error("Error listing moderation logs:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});

	/** PNG preview attached to a log entry (area/user wipes and restores). */
	app.get("/admin/moderation-logs/:id/image", authMiddleware, adminMiddleware, async (req, res) => {
		try {
			const id = Number.parseInt(req.params["id"] as string) || 0;
			const row = id > 0
				? await prisma.moderationLog.findUnique({ where: { id }, select: { image: true } })
				: null;
			if (!row?.image) {
				return res.status(404)
					.json({ error: "Not Found", status: 404 });
			}
			res.setHeader("Content-Type", "image/png");
			res.setHeader("Cache-Control", "private, max-age=3600");
			return res.send(Buffer.from(row.image));
		} catch (error) {
			console.error("Error serving moderation log image:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});



	app.get(["/admin/tickets", "/admin/closed-tickets", "/admin/closed-reports"], authMiddleware, adminMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const resolved = req.path === "/admin/closed-tickets" || req.path === "/admin/closed-reports"; // TODO: Check if closed-reports is correct
			const startDate = req.query["start"] as string;
			const endDate = req.query["end"] as string;

			if (resolved && startDate && endDate) {
				// An unparsable window reached Prisma and answered 500 (audit, unlisted).
				if (Number.isNaN(new Date(startDate)
					.getTime()) || Number.isNaN(endOfDay(endDate)
					.getTime())) {
					return res.status(400)
						.json({ error: "Invalid date range", status: 400 });
				}
				let dateFilter = {};
				if (startDate && endDate) {
					dateFilter = {
						createdAt: {
							gte: new Date(startDate),
							lt: endOfDay(endDate)
						}
					};
				}

				// Every account that resolved a ticket in the window (audit B-28,
				// owner decision Q8u): admins too, not only
				// role "moderator" (production had none, so the page was empty).
				// One grouped count instead of four counts per moderator.
				const groups = await prisma.ticket.groupBy({
					by: ["moderatorUserId", "resolution"],
					where: {
						...dateFilter,
						moderatorUserId: { not: null },
						resolution: { not: null }
					},
					_count: { _all: true }
				});
				const counts = new Map<number, { total: number; ban: number; ignored: number; timeout: number }>();
				for (const group of groups) {
					const id = group.moderatorUserId!;
					const entry = counts.get(id) ?? { total: 0, ban: 0, ignored: 0, timeout: 0 };
					const n = group._count._all;
					entry.total += n;
					switch (group.resolution) {
					case "ban":
						entry.ban += n;
						break;
					case "ignore":
						entry.ignored += n;
						break;
					case "timeout":
						entry.timeout += n;
						break;
					}
					counts.set(id, entry);
				}
				const resolvers = counts.size > 0
					? await prisma.user.findMany({
						where: { id: { in: [...counts.keys()] } },
						orderBy: { id: "asc" },
						select: {
							id: true,
							name: true,
							nickname: true,
							role: true
						}
					})
					: [];

				const items = resolvers.map(mod => {
					const { total, ban, ignored, timeout } = counts.get(mod.id)!;
					return {
						user: {
							id: mod.id,
							name: mod.nickname || mod.name,
							role: mod.role
						},
						total,
						ban,
						ignored,
						timeout,
						suspensionRate: (ban + timeout) / total
					};
				});

				return res.json({ items });
			}

			// Optional paging (audit P-20, owner decision Q8s): without ?page
			// and ?limit the answer is the full list, as before.
			const paging = parseListPaging(req.query["page"], req.query["limit"]);
			if (paging === "invalid") {
				return res.status(400)
					.json({ error: "Bad Request", status: 400 });
			}
			const listWhere = { resolution: resolved ? { not: null } : null };
			const [tickets, total] = await Promise.all([
				prisma.ticket.findMany({
					where: listWhere,
					orderBy: { createdAt: "desc" },
					...(paging ? { skip: (paging.page - 1) * paging.limit, take: paging.limit } : {})
				}),
				paging ? prisma.ticket.count({ where: listWhere }) : Promise.resolve(0)
			]);

			// Get all reported users
			const reportedUserIds = tickets.map(ticket => ticket.reportedUserId);
			const reportedUsers = await prisma.user.findMany({
				where: { id: { in: reportedUserIds } },
				select: {
					id: true,
					name: true,
					nickname: true,
					discord: true,
					country: true,
					banned: true
				}
			});

			const userMap = new Map(reportedUsers.map(user => [user.id, user]));

			// Group tickets by reported user
			const ticketsByUser = new Map<number, Ticket[]>();
			for (const ticket of tickets) {
				const userId = ticket.reportedUserId;
				if (!ticketsByUser.has(userId)) {
					ticketsByUser.set(userId, []);
				}
				ticketsByUser.get(userId)!.push(ticket);
			}

			const formattedTickets = [...ticketsByUser.entries()].map(([userId, userTickets]) => {
				const reportedUser = userMap.get(userId);
				return {
					id: userId,
					reportedUser: reportedUser ? ticketListUser(reportedUser) : null,
					createdAt: userTickets[0]?.createdAt,
					reports: userTickets.map(ticket => ticketListReport(ticket))
				};
			});

			return res.status(200)
				.json({
					tickets: formattedTickets,
					...(paging
						? { pagination: { page: paging.page, limit: paging.limit, total, totalPages: Math.ceil(total / paging.limit) } }
						: {}),
					status: 200
				});
		} catch (error) {
			console.error("Error listing admin tickets:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});

	// Same handlers as the /moderator/* paths (audit S-11).
	app.get("/admin/open-tickets-count", authMiddleware, adminMiddleware, openTicketsCount);
	app.post("/admin/severe-open-tickets-count", authMiddleware, adminMiddleware, severeOpenTicketsCount);
	app.post("/admin/assign-new-tickets", authMiddleware, adminMiddleware, assignNewTickets);

	// Two paths, one query (audit S-11); only the name of the total differs.
	app.get("/admin/count-all-tickets", authMiddleware, adminMiddleware, openTicketsByReason("total_open_tickets"));
	app.get("/admin/count-all-reports", authMiddleware, adminMiddleware, openTicketsByReason("total_open_reports"));

	app.get(["/admin/alliances/:id", "/admin/alliances/:id/full"], authMiddleware, adminMiddleware, async (req, res, next) => {
		try {
			// This param route is registered before /admin/alliances/search,
			// so a non-numeric segment ("search") must fall through to the
			// next matching handler rather than 400.
			const raw = req.params["id"] as string ?? "";
			if (!/^\d+$/.test(raw)) {
				return next?.();
			}
			const id = parsePositiveInt(raw);
			if (id === null) {
				return res.status(400)
					.json({ error: "Bad Request", status: 400 });
			}

			const isFull = req.path.endsWith("/full");
			const alliance = await prisma.alliance.findUnique({
				where: { id },
				select: {
					id: true,
					name: true,
					description: isFull,
					hqLatitude: isFull,
					hqLongitude: isFull,
					pixelsPainted: true,
					// A safe projection (audit BUG-10): full User rows carried
					// password hashes, recovery secrets, emails and IPs.
					members: isFull
						? {
								select: {
									id: true,
									name: true,
									nickname: true,
									role: true,
									allianceRole: true,
									allianceJoinedAt: true,
									pixelsPainted: true,
									banned: true,
									createdAt: true
								}
							}
						: false,
					bannedUsers: isFull,
					createdAt: isFull,
					updatedAt: isFull
				}
			});
			if (!alliance) {
				return res.status(404)
					.json({ error: "Alliance not found", status: 404 });
			}

			// The owner is the member holding alliance leadership
			// (allianceRole "admin"); fall back to the first member.
			const owner = alliance.members?.find(m => m.allianceRole === "admin") ?? alliance.members?.[0];

			// The pictures staff can remove (POST /admin/alliances/image-delete).
			const additions = isFull ? await allianceAdditionsSummary(prisma, id) : null;

			const result = {
				...alliance,
				...(additions && { treasury: additions.treasury, hqPublic: additions.hqPublic, avatarHash: additions.avatarHash, bannerHash: additions.bannerHash }),
				membersCount: alliance.members?.length || 0,
				ownerId: owner?.id,
				ownerName: owner?.nickname || owner?.name
			};

			return res.status(200)
				.json(result);
		} catch (error) {
			console.error("Error fetching alliance:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});

	app.get("/admin/alliances/search", authMiddleware, adminMiddleware, async (req, res) => {
		try {
			const query = req.query["q"] as string ?? "";
			const queryId = Number.parseInt(query) || 0;

			let where: Prisma.AllianceWhereInput = {
				name: {
					contains: query
				}
			};

			if (queryId !== 0) {
				where = {
					id: queryId
				};
			}

			const results = await prisma.alliance.findMany({
				where,
				take: 20,
				orderBy: { createdAt: "desc" },
				select: {
					id: true,
					name: true,
					pixelsPainted: true
				}
			});

			return res.status(200)
				.json({ results });
		} catch (error) {
			console.error("Error searching alliances:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});

	/** Rename an alliance (unique, word filter, the 1-16 characters of a new alliance: audit B-27). */
	app.post("/admin/alliances/rename", authMiddleware, adminMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const { name } = req.body ?? {};
			const allianceId = parsePositiveInt(req.body?.allianceId);
			const trimmed = typeof name === "string" ? name.trim() : "";
			if (allianceId === null || !AllianceService.isValidAllianceName(trimmed)) {
				return res.status(400)
					.json({ error: "Name must be 1-16 characters", status: 400 });
			}
			if (!UserService.isAcceptableUsername(trimmed)) {
				return res.status(400)
					.json({ error: "That name contains blocked words", status: 400 });
			}
			const alliance = await prisma.alliance.findUnique({ where: { id: allianceId }, select: { id: true, name: true } });
			if (!alliance) {
				return res.status(404)
					.json({ error: "Alliance not found", status: 404 });
			}
			if (!isOwnerRole(req.user!.role) && await ownerLeadsAlliance(allianceId)) {
				return res.status(403)
					.json({ error: OWNER_PROTECTED, status: 403 });
			}
			const clash = await prisma.alliance.findUnique({ where: { name: trimmed }, select: { id: true } });
			if (clash && clash.id !== allianceId) {
				return res.status(409)
					.json({ error: "An alliance with that name already exists", status: 409 });
			}
			try {
				await prisma.alliance.update({ where: { id: allianceId }, data: { name: trimmed } });
			} catch (error) {
				// The name was taken after the check (P2002), or the alliance
				// was removed meanwhile (P2025): client errors, not 500 (audit B-19).
				if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
					return res.status(409)
						.json({ error: "An alliance with that name already exists", status: 409 });
				}
				if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025") {
					return res.status(404)
						.json({ error: "Alliance not found", status: 404 });
				}
				throw error;
			}
			void logModAction(prisma, {
				actorId: req.user!.id,
				action: "alliance-rename",
				details: { allianceId, from: alliance.name, to: trimmed }
			});
			return res.json({ success: true, name: trimmed });
		} catch (error) {
			console.error("Error renaming alliance:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});

	/** Ban every member of an alliance (confirmation happens client-side). */
	app.post("/admin/alliances/ban-all", authMiddleware, adminMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const allianceId = parsePositiveInt(req.body?.allianceId);
			const reason = req.body?.reason ?? "griefing";
			if (allianceId === null) {
				return res.status(400)
					.json({ error: "Bad Request", status: 400 });
			}
			// Only known reasons are persisted (audit B1-13).
			if (!(Object.values(BanReason) as string[]).includes(reason)) {
				return res.status(400)
					.json({ error: "Invalid ban reason", status: 400 });
			}
			const members = await prisma.user.findMany({
				where: { allianceId, banned: false },
				select: { id: true, role: true }
			});
			const targets = members.filter(m => m.role === UserRole.User);
			// One member at a time; a failure is counted and reported instead
			// of aborting the whole sweep (audit D33). The pixel wipes run
			// serialized in the background (services/pixel-moderation.ts).
			let banned = 0;
			const failed: number[] = [];
			for (const member of targets) {
				try {
					await userService.ban(member.id, true, reason as never, false, req.user!.id);
					banned++;
				} catch (error) {
					console.error(`[Admin] ban-all: banning user ${member.id} failed:`, error);
					failed.push(member.id);
				}
			}
			const skipped = members.length - targets.length;
			void logModAction(prisma, {
				actorId: req.user!.id,
				action: "alliance-ban-all",
				details: { allianceId, banned, skipped, failed, reason }
			});
			return res.json({ success: failed.length === 0, banned, skipped, failed });
		} catch (error) {
			console.error("Error banning alliance members:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});

	/** Transfer alliance leadership: the chosen member becomes the sole admin. */
	app.post("/admin/alliances/set-owner", authMiddleware, adminMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const allianceId = parsePositiveInt(req.body?.allianceId);
			const userId = parsePositiveInt(req.body?.userId);
			if (allianceId === null || userId === null) {
				return res.status(400)
					.json({ error: "Bad Request", status: 400 });
			}
			const member = await prisma.user.findUnique({
				where: { id: userId },
				select: { id: true, allianceId: true, name: true, nickname: true }
			});
			if (!member || member.allianceId !== allianceId) {
				return res.status(400)
					.json({ error: "That user is not a member of this alliance", status: 400 });
			}
			if (!isOwnerRole(req.user!.role) && await ownerLeadsAlliance(allianceId)) {
				return res.status(403)
					.json({ error: OWNER_PROTECTED, status: 403 });
			}
			await prisma.$transaction([
				prisma.user.updateMany({ where: { allianceId }, data: { allianceRole: "member" } }),
				prisma.user.update({ where: { id: userId }, data: { allianceRole: "admin" } })
			]);
			void logModAction(prisma, {
				actorId: req.user!.id,
				action: "alliance-set-owner",
				targetUserId: userId,
				details: { allianceId }
			});
			return res.json({ success: true });
		} catch (error) {
			console.error("Error setting alliance owner:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});

	/** Removes the avatar or banner of an alliance (no refund to its treasury). */
	app.post("/admin/alliances/image-delete", authMiddleware, adminMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const allianceId = parsePositiveInt(req.body?.allianceId);
			const kind = req.body?.kind;
			if (allianceId === null || (kind !== "avatar" && kind !== "banner")) {
				return res.status(400)
					.json({ error: "Bad Request", status: 400 });
			}
			const alliance = await prisma.alliance.findUnique({ where: { id: allianceId }, select: { id: true, name: true } });
			if (!alliance) {
				return res.status(404)
					.json({ error: "Alliance not found", status: 404 });
			}
			const hash = await adminRemoveAllianceImage(prisma, allianceId, kind);
			if (hash === null) {
				return res.status(404)
					.json({ error: "Image not found", status: 404 });
			}
			void logModAction(prisma, {
				actorId: req.user!.id,
				action: "alliance-image-delete",
				details: { allianceId, name: alliance.name, kind, hash }
			});
			return res.json({ success: true });
		} catch (error) {
			console.error("Error deleting alliance image:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});

	app.post("/admin/remove-ban", authMiddleware, adminMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const userId = parsePositiveInt(req.body["userId"]);
			if (userId === null) {
				return res.status(400)
					.json({ error: "Bad Request", status: 400 });
			}

			// An unknown user is a 404, not a Prisma P2025 500 (audit B-19).
			if (!await userExists(userId)) {
				return res.status(404)
					.json({ error: "User not found", status: 404 });
			}

			const removeBanOpId = typeof req.body?.opId === "string" && /^[\dA-Za-z-]{8,64}$/.test(req.body.opId) ? req.body.opId : undefined;
			await userService.ban(userId, false, null, false, req.user!.id, removeBanOpId);
			return res.status(200)
				.json({});
		} catch (error) {
			console.error("Error removing ban:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});

	app.post("/moderator/remove-timeout", authMiddleware, adminMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const userId = parsePositiveInt(req.body["userId"]);
			if (userId === null) {
				return res.status(400)
					.json({ error: "Bad Request", status: 400 });
			}

			// An unknown user is a 404, not a Prisma P2025 500 (audit B-19).
			if (!await userExists(userId)) {
				return res.status(404)
					.json({ error: "User not found", status: 404 });
			}

			await userService.timeout(userId, false);
			void logModAction(prisma, { actorId: req.user!.id, action: "remove-timeout", targetUserId: userId, details: {} });
			return res.status(200)
				.json({});
		} catch (error) {
			console.error("Error removing timeout:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});

	app.post("/admin/remove-timeout", authMiddleware, adminMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const userId = parsePositiveInt(req.body["userId"]);
			if (userId === null) {
				return res.status(400)
					.json({ error: "Bad Request", status: 400 });
			}

			// An unknown user is a 404, not a Prisma P2025 500 (audit B-19).
			if (!await userExists(userId)) {
				return res.status(404)
					.json({ error: "User not found", status: 404 });
			}

			await userService.timeout(userId, false);
			void logModAction(prisma, { actorId: req.user!.id, action: "remove-timeout", targetUserId: userId, details: {} });
			return res.status(200)
				.json({});
		} catch (error) {
			console.error("Error removing timeout:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});

	// The legacy multi-page frontend served ./frontend/admin.html here. The
	// SPA build routes /admin/* client-side (static fallback in app.ts);
	// every admin API call above stays role-gated.
}
