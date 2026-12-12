import { App, Request, Response } from "@tinyhttp/app";
import { Prisma } from "@prisma/client";
import { prisma } from "../config/database.js";
import { chatReportContext } from "../services/alliance-social.js";
import { ANNOUNCEMENT_MESSAGE_MAX, ANNOUNCEMENT_TITLE_MAX, createAnnouncement, readAnnouncement } from "../services/announcement.js";
import { ALERTS_DEFAULT_LIMIT, ALERTS_MAX_LIMIT, alertsAfter, currentAlertCursor, FEED_SETTLE_MS, formatAlertCursor, mapUrl, parseAlertCursor, siteOrigin } from "../services/bot-alerts.js";
import { accountCooldownMs } from "../config/cooldown.js";
import { digestDay, digestFor } from "../services/digest.js";
import { effectiveCooldownMs } from "../services/game-event.js";
import { isFormLinked } from "../services/link.js";
import { readMaintenanceInput, setMaintenance } from "../services/maintenance.js";
import { logModAction } from "../services/moderation-log.js";
import { NotificationService } from "../services/notification.js";
import {
	isLockConflict,
	MAX_ROLLBACK_PIXELS,
	previewAreaRollback,
	restoreBatch,
	rollbackArea,
	rollbackBounds,
	RollbackInput,
	RollbackTooLargeError,
	validateClearArea
} from "../services/pixel-moderation.js";
import { rateLimiter } from "../services/rate-limiter.js";
import { liveStreakDays } from "../services/streak.js";
import { TicketService, TicketStateError } from "../services/ticket.js";
import { UserService } from "../services/user.js";
import { maySeeWrapped, wrappedFor, wrappedYear } from "../services/wrapped.js";
import { BanReason, TicketResolution } from "../types/index.js";
import { actRefusal, isAdminRole, isBlockedRole, isStaffRole, mayActOn } from "../utils/roles.js";
import { parsePositiveInt } from "../validators/common.js";
import { badRequest, botRoute, DISCORD_ID, serverError } from "./bot.js";
import { isRollbackRefusal, readRollbackInput, readRollbackUserId, readRollbackWindow, rollbackOwnerRule } from "./rollback.js";

/**
 * Staff features of the outside Discord bot (`/bot/*`, behind the key check
 * of routes/bot.ts). See protocol-spa-patch.md, section "Discord bot: staff".
 *
 * The bot is never trusted with a role. A route that changes something takes
 * `actorDiscordId`: the site finds the account linked to that Discord account
 * (User.discordUserId), checks ITS stored role and suspension the way the
 * website's staff gate does, and runs the action as that account through the
 * service the website uses. The limits, the staff protections and the
 * moderation log are therefore the website's own.
 *
 * No answer holds an IP address, an email, a password hash, session data or
 * a device id.
 */

const ticketService = new TicketService(prisma);
const userService = new UserService(prisma);
const notifications = new NotificationService(prisma);

/** The website's timeout is always three days (UserService.timeout). */
export const TIMEOUT_MINUTES = 3 * 24 * 60;
export const REPORTS_DEFAULT_LIMIT = 20;
export const REPORTS_MAX_LIMIT = 50;
/** Longest reporter note in an answer; the website shows the whole text. */
const NOTES_LENGTH = 1000;
const UUID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;

/** Limits per staff account and minute (ten minutes for announcements). */
export const BOT_STAFF_LIMITS = {
	write: { max: 30, windowMs: 60_000 },
	preview: { max: 30, windowMs: 60_000 },
	rollback: { max: 6, windowMs: 60_000 },
	announce: { max: 5, windowMs: 10 * 60_000 },
	maintenance: { max: 10, windowMs: 60_000 }
} as const;

interface Actor {
	id: number;
	name: string;
	role: string;
}

function refuse(res: Response, status: number, error: string, extra: Record<string, unknown> = {}) {
	return res.status(status)
		.json({ error, status, ...extra });
}

/**
 * The staff account behind `actorDiscordId`, or null after the refusal was
 * sent: 400 without a Discord id, 403 when no account is linked to it, when
 * the account is not staff (or not an admin, for `need: "admin"`) or is
 * itself banned or timed out, 429 over the limit of `bucket`.
 */
async function actorOf(req: Request, res: Response, need: "staff" | "admin", bucket: keyof typeof BOT_STAFF_LIMITS): Promise<Actor | null> {
	const discordId: unknown = req.body?.actorDiscordId;
	if (typeof discordId !== "string" || !DISCORD_ID.test(discordId)) {
		badRequest(res);
		return null;
	}
	const staff = await prisma.user.findUnique({
		where: { discordUserId: discordId },
		select: { id: true, name: true, nickname: true, role: true, banned: true, timeoutUntil: true }
	});
	if (!staff) {
		refuse(res, 403, "Link your staff account to Discord first");
		return null;
	}
	// The gate of requireRole: a staff role, not suspended.
	const suspended = staff.banned || staff.timeoutUntil.getTime() > Date.now();
	if (!isStaffRole(staff.role) || isBlockedRole(staff.role) || suspended) {
		refuse(res, 403, "Forbidden");
		return null;
	}
	if (need === "admin" && !isAdminRole(staff.role)) {
		refuse(res, 403, "Only admins can do this");
		return null;
	}
	const limit = BOT_STAFF_LIMITS[bucket];
	if (!rateLimiter.checkRateLimit(`staff-${staff.id}`, limit.max, limit.windowMs, `bot-${bucket}`).allowed) {
		refuse(res, 429, "Too Many Requests");
		return null;
	}
	return { id: staff.id, name: staff.nickname || staff.name, role: staff.role };
}

/** `?limit=`: 1 to `max`, `fallback` when left out, null when it is anything else. */
function readLimit(raw: unknown, fallback: number, max: number): number | null {
	if (raw === undefined) return fallback;
	if (typeof raw !== "string" || !/^\d{1,4}$/.test(raw)) return null;
	const limit = Number(raw);
	return limit >= 1 && limit <= max ? limit : null;
}

/* ------------------------------------------------------------------ */
/* A. Recap                                                            */
/* ------------------------------------------------------------------ */

/** GET /bot/recap/:userId: the wrap-up of GET /me/wrapped for one player. */
async function recap(req: Request, res: Response) {
	try {
		const userId = /^\d{1,10}$/.test(req.params["userId"] ?? "") ? parsePositiveInt(req.params["userId"]) : null;
		const year = wrappedYear(req.query["year"]);
		if (userId === null || year === null) return badRequest(res);
		const user = await prisma.user.findUnique({ where: { id: userId }, select: { role: true } });
		if (!user || isBlockedRole(user.role)) return refuse(res, 404, "User not found");
		// The audience switch of services/wrapped.ts, asked for the PLAYER.
		if (!maySeeWrapped(user.role)) return refuse(res, 403, "The recap is not open to this player yet");
		return res.json(await wrappedFor(prisma, userId, year));
	} catch (error) {
		return serverError(res, "recap", error);
	}
}

/**
 * GET /bot/users/:userId/cooldown: the recharge interval the site uses for
 * one player right now (verified tier, quiet-server and streak boosts,
 * events), as GET /me reports it in charges.cooldownMs.
 */
async function cooldown(req: Request, res: Response) {
	try {
		const userId = /^\d{1,10}$/.test(req.params["userId"] ?? "") ? parsePositiveInt(req.params["userId"]) : null;
		if (userId === null) return badRequest(res);
		const user = await prisma.user.findUnique({ where: { id: userId }, select: { role: true, chargesCooldownMs: true, emailVerified: true, discordUserId: true } });
		if (!user || isBlockedRole(user.role)) return refuse(res, 404, "User not found");
		const own = accountCooldownMs(user.chargesCooldownMs, user.emailVerified || await isFormLinked(prisma, userId), user.discordUserId != null, await liveStreakDays(prisma, userId));
		return res.json({ cooldownMs: await effectiveCooldownMs(prisma, own) });
	} catch (error) {
		return serverError(res, "cooldown", error);
	}
}

/* ------------------------------------------------------------------ */
/* B. Reports                                                          */
/* ------------------------------------------------------------------ */

interface ReportRow {
	id: string;
	userId: number;
	reportedUserId: number;
	latitude: number;
	longitude: number;
	zoom: number;
	reason: string;
	notes: string;
	resolution: string | null;
	createdAt: Date;
	updatedAt: Date;
	hasImage: number | bigint | boolean;
	reportedName: string;
	reportedNickname: string | null;
	reporterName: string;
	reporterNickname: string | null;
	moderatorId: number | null;
	moderatorName: string | null;
	moderatorNickname: string | null;
}

/** The picture stays in the database: it can be megabytes, and the bot links to the website instead. */
const REPORT_COLUMNS = Prisma.sql`
	t.id, t.userId, t.reportedUserId, t.latitude, t.longitude, t.zoom, t.reason, t.notes, t.resolution, t.createdAt, t.updatedAt,
	(t.image IS NOT NULL) AS hasImage,
	reported.name AS reportedName, reported.nickname AS reportedNickname,
	reporter.name AS reporterName, reporter.nickname AS reporterNickname,
	moderator.id AS moderatorId, moderator.name AS moderatorName, moderator.nickname AS moderatorNickname`;
const REPORT_TABLES = Prisma.sql`
	Ticket t
	JOIN User reported ON reported.id = t.reportedUserId
	JOIN User reporter ON reporter.id = t.userId
	LEFT JOIN User moderator ON moderator.id = t.moderatorUserId`;

interface Claim {
	id: number;
	name: string;
	discordUserId: string | null;
	at: string;
}

/**
 * Who claimed which report. The website has no ticket claim; a claim made
 * from Discord is a "ticket-claim" moderation log row, and the first row of a
 * ticket is its claim.
 */
async function claimsOf(reports: { id: string; reportedUserId: number; createdAt: Date }[]): Promise<Map<string, Claim>> {
	const claims = new Map<string, Claim>();
	if (reports.length === 0) return claims;
	const wanted = new Set(reports.map(report => report.id));
	const oldest = new Date(Math.min(...reports.map(report => report.createdAt.getTime())));
	const rows = await prisma.moderationLog.findMany({
		where: { action: "ticket-claim", targetUserId: { in: [...new Set(reports.map(report => report.reportedUserId))] }, createdAt: { gte: oldest } },
		orderBy: { id: "asc" },
		take: 2000,
		select: { actorId: true, details: true, createdAt: true }
	});
	const first = new Map<string, { actorId: number; at: Date }>();
	for (const row of rows) {
		let ticketId: unknown;
		try {
			ticketId = (JSON.parse(row.details) as { ticketId?: unknown }).ticketId;
		} catch {
			continue;
		}
		if (typeof ticketId === "string" && wanted.has(ticketId) && !first.has(ticketId)) first.set(ticketId, { actorId: row.actorId, at: row.createdAt });
	}
	if (first.size === 0) return claims;
	const staff = await prisma.user.findMany({
		where: { id: { in: [...new Set([...first.values()].map(claim => claim.actorId))] } },
		select: { id: true, name: true, nickname: true, discordUserId: true }
	});
	const staffOf = new Map(staff.map(user => [user.id, user]));
	for (const [ticketId, claim] of first) {
		const user = staffOf.get(claim.actorId);
		claims.set(ticketId, { id: claim.actorId, name: user ? user.nickname || user.name : `#${claim.actorId}`, discordUserId: user?.discordUserId ?? null, at: claim.at.toISOString() });
	}
	return claims;
}

function reportState(resolution: string | null): "open" | "dismissed" | "timeout" | "ban" {
	if (resolution === null) return "open";
	if (resolution === TicketResolution.Ignore) return "dismissed";
	return resolution === TicketResolution.Ban ? "ban" : "timeout";
}

function reportView(row: ReportRow, claim: Claim | undefined) {
	const hasImage = Boolean(Number(row.hasImage));
	const chat = chatReportContext({ notes: row.notes, hasImage });
	// A chat report stands at the alliance headquarters, or at 0,0 when there is none.
	const placed = !(chat && row.latitude === 0 && row.longitude === 0);
	const state = reportState(row.resolution);
	const origin = siteOrigin();
	return {
		id: row.id,
		kind: chat ? "alliance_chat" : "player",
		reason: row.reason,
		/** What the reporter wrote (for a chat report: their own note, without the quoted message). */
		notes: (chat ? chat.notes : row.notes).slice(0, NOTES_LENGTH),
		reported: { id: row.reportedUserId, name: row.reportedNickname || row.reportedName },
		reporter: { id: row.userId, name: row.reporterNickname || row.reporterName },
		place: placed
			? { latitude: row.latitude, longitude: row.longitude, zoom: row.zoom, url: mapUrl(row.latitude, row.longitude, row.zoom) }
			: null,
		chat: chat ? { messageId: chat.messageId, allianceId: chat.allianceId, allianceName: chat.allianceName, message: chat.body } : null,
		hasImage,
		/** Where staff handle the report on the website; null without EXTERNAL_URL. */
		staffUrl: origin === null ? null : `${origin}/moderation`,
		createdAt: row.createdAt.toISOString(),
		state,
		claimedBy: claim ?? null,
		resolvedBy: row.resolution !== null && row.moderatorId !== null
			? { id: row.moderatorId, name: row.moderatorNickname || row.moderatorName || `#${row.moderatorId}` }
			: null,
		resolvedAt: row.resolution === null ? null : row.updatedAt.toISOString()
	};
}

async function reportById(id: string) {
	const [row] = await prisma.$queryRaw<ReportRow[]>(Prisma.sql`SELECT ${REPORT_COLUMNS} FROM ${REPORT_TABLES} WHERE t.id = ${id}`);
	if (!row) return null;
	return reportView(row, (await claimsOf([row])).get(row.id));
}

/** GET /bot/reports: the open reports after `after`, oldest first. */
async function listReports(req: Request, res: Response) {
	try {
		const after = req.query["after"];
		const limit = readLimit(req.query["limit"], REPORTS_DEFAULT_LIMIT, REPORTS_MAX_LIMIT);
		if (limit === null || (after !== undefined && (typeof after !== "string" || (after !== "now" && !UUID.test(after))))) return badRequest(res);
		const now = new Date();

		// "now": nothing, and the id to go on from (the newest report there is).
		if (after === "now") {
			const newest = await prisma.ticket.findFirst({ orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { id: true } });
			return res.json({ now: now.toISOString(), reports: [], next: newest?.id ?? null, more: false });
		}

		let position = Prisma.empty;
		if (after !== undefined) {
			const last = await prisma.ticket.findUnique({ where: { id: after }, select: { createdAt: true } });
			if (!last) return refuse(res, 400, "Unknown report id in after");
			position = Prisma.sql`AND (t.createdAt > ${last.createdAt} OR (t.createdAt = ${last.createdAt} AND t.id > ${after}))`;
		}
		const settled = new Date(now.getTime() - FEED_SETTLE_MS);
		const rows = await prisma.$queryRaw<ReportRow[]>(Prisma.sql`
			SELECT ${REPORT_COLUMNS} FROM ${REPORT_TABLES}
			WHERE t.resolution IS NULL AND t.createdAt <= ${settled} ${position}
			ORDER BY t.createdAt, t.id LIMIT ${limit + 1}
		`);
		const page = rows.slice(0, limit);
		const claims = await claimsOf(page);
		return res.json({
			now: now.toISOString(),
			reports: page.map(row => reportView(row, claims.get(row.id))),
			next: page.at(-1)?.id ?? after ?? null,
			more: rows.length > limit
		});
	} catch (error) {
		return serverError(res, "reports", error);
	}
}

/** GET /bot/reports/:id: one report with its current state. */
async function oneReport(req: Request, res: Response) {
	try {
		const id = req.params["id"] ?? "";
		if (!UUID.test(id)) return badRequest(res);
		const report = await reportById(id);
		return report ? res.json(report) : refuse(res, 404, "Ticket not found");
	} catch (error) {
		return serverError(res, "report", error);
	}
}

/** POST /bot/reports/:id/claim: marks who is looking at an open report. */
async function claimReport(req: Request, res: Response) {
	try {
		const id = req.params["id"] ?? "";
		if (!UUID.test(id)) return badRequest(res);
		const actor = await actorOf(req, res, "staff", "write");
		if (!actor) return;
		const ticket = await prisma.ticket.findUnique({ where: { id }, select: { id: true, reportedUserId: true, resolution: true, createdAt: true } });
		if (!ticket) return refuse(res, 404, "Ticket not found");
		if (ticket.resolution !== null) return refuse(res, 409, "Ticket already resolved");
		const taken = (claim: Claim) => refuse(res, 409, "Already claimed", { claimedBy: claim });

		const before = (await claimsOf([ticket])).get(id);
		if (before && before.id !== actor.id) return taken(before);
		if (!before) {
			await prisma.moderationLog.create({
				data: { actorId: actor.id, action: "ticket-claim", targetUserId: ticket.reportedUserId, details: JSON.stringify({ ticketId: id, via: "discord" }) }
			});
			// Of two parallel claims the first row wins.
			const winner = (await claimsOf([ticket])).get(id);
			if (winner && winner.id !== actor.id) return taken(winner);
		}
		return res.json({ success: true, report: await reportById(id) });
	} catch (error) {
		return serverError(res, "report claim", error);
	}
}

/** POST /bot/reports/:id/dismiss: the website's "ignore" resolution. */
async function dismissReport(req: Request, res: Response) {
	try {
		const id = req.params["id"] ?? "";
		if (!UUID.test(id)) return badRequest(res);
		const actor = await actorOf(req, res, "staff", "write");
		if (!actor) return;
		await ticketService.resolve(id, actor.id, TicketResolution.Ignore);
		return res.json({ success: true, report: await reportById(id) });
	} catch (error) {
		if (error instanceof TicketStateError) return refuse(res, error.status, error.message);
		return serverError(res, "report dismiss", error);
	}
}

/* ------------------------------------------------------------------ */
/* C. Timeout                                                          */
/* ------------------------------------------------------------------ */

/** The reasons staff pick on the website ("ip-list" belongs to the address import). */
function isStaffReason(value: unknown): value is BanReason {
	return typeof value === "string" && value !== BanReason.IPList && (Object.values(BanReason) as string[]).includes(value);
}

/** POST /bot/users/:id/timeout: the website's three-day timeout, alone or as the resolution of a report. */
async function timeoutUser(req: Request, res: Response) {
	try {
		const userId = /^\d{1,10}$/.test(req.params["id"] ?? "") ? parsePositiveInt(req.params["id"]) : null;
		if (userId === null) return badRequest(res);
		const actor = await actorOf(req, res, "staff", "write");
		if (!actor) return;

		const { minutes, reason, reportId } = (req.body ?? {}) as Record<string, unknown>;
		if (minutes !== undefined && minutes !== TIMEOUT_MINUTES) {
			return refuse(res, 400, "The site has one timeout length: 4320 minutes (3 days)", { allowedMinutes: [TIMEOUT_MINUTES] });
		}
		if (!isStaffReason(reason)) return refuse(res, 400, "Invalid reason");
		if (reportId !== undefined && (typeof reportId !== "string" || !UUID.test(reportId))) return badRequest(res);

		const target = await prisma.user.findUnique({ where: { id: userId }, select: { role: true } });
		if (!target) return refuse(res, 404, "User not found");
		// The rules of POST /moderator/users/punish and of a ticket's timeout:
		// administrators are never timed out, staff only by an admin.
		if (isAdminRole(target.role)) return refuse(res, 403, "Administrators cannot be banned or timed out");
		if (!mayActOn(actor.role, target.role)) return refuse(res, 403, actRefusal(target.role, "Only admins can punish staff"));

		if (typeof reportId === "string") {
			const ticket = await prisma.ticket.findUnique({ where: { id: reportId }, select: { reportedUserId: true } });
			if (!ticket) return refuse(res, 404, "Ticket not found");
			if (ticket.reportedUserId !== userId) return refuse(res, 400, "This report is about another player");
			// Resolves the report as "timeout": times the player out, writes the
			// "ticket-timeout" log row and tells the reporter.
			await ticketService.resolve(reportId, actor.id, TicketResolution.Timeout);
		} else {
			await userService.timeout(userId, true);
			void logModAction(prisma, { actorId: actor.id, action: "timeout", targetUserId: userId, details: { reason, days: 3, via: "discord" } });
		}
		const after = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { timeoutUntil: true } });
		return res.json({
			success: true,
			userId,
			minutes: TIMEOUT_MINUTES,
			timeoutUntil: after.timeoutUntil.toISOString(),
			report: typeof reportId === "string" ? await reportById(reportId) : null
		});
	} catch (error) {
		if (error instanceof TicketStateError) return refuse(res, error.status, error.message);
		return serverError(res, "timeout", error);
	}
}

/* ------------------------------------------------------------------ */
/* D. Alerts                                                           */
/* ------------------------------------------------------------------ */

/** GET /bot/alerts: anti-bot flags, same-address signups and raid alerts after the cursor. */
async function listAlerts(req: Request, res: Response) {
	try {
		const raw = req.query["after"];
		const limit = readLimit(req.query["limit"], ALERTS_DEFAULT_LIMIT, ALERTS_MAX_LIMIT);
		if (limit === null || (raw !== undefined && typeof raw !== "string")) return badRequest(res);
		const now = new Date();
		// Without a cursor: nothing, and the cursor of now. Old alerts are not replayed.
		if (raw === undefined || raw === "now") {
			return res.json({ now: now.toISOString(), items: [], cursor: formatAlertCursor(await currentAlertCursor(prisma)), more: false });
		}
		const after = parseAlertCursor(raw);
		if (!after) return badRequest(res);
		const page = await alertsAfter(prisma, after, limit, now.getTime());
		return res.json({ now: now.toISOString(), items: page.items, cursor: formatAlertCursor(page.cursor), more: page.more });
	} catch (error) {
		return serverError(res, "alerts", error);
	}
}

/* ------------------------------------------------------------------ */
/* E. Rollback                                                         */
/* ------------------------------------------------------------------ */

interface Box {
	x0: number;
	y0: number;
	x1: number;
	y1: number;
}

interface RollbackTarget {
	input: RollbackInput;
	/** The box around the pixels that would be removed; null when there are none. */
	bounds: Box | null;
	target: "area" | "player";
}

/**
 * The rollback a body asks for, with the website's own checks
 * (routes/rollback.ts): `area` (global pixels) with a window and an optional
 * `userId`, or a `userId` and a window alone. For a player alone the area is
 * the box around that player's pixels of the window, which must fit the
 * website's area limits. Answers the refusal and returns null.
 */
async function rollbackTarget(req: Request, res: Response, actor: Actor): Promise<RollbackTarget | null> {
	const body = (req.body ?? {}) as Record<string, unknown>;
	const season = 0;
	const refused = (refusal: { status: number; error: string }, extra: Record<string, unknown> = {}) => {
		refuse(res, refusal.status, refusal.error, extra);
		return null;
	};
	if (body["season"] !== undefined && body["season"] !== 0) return refused({ status: 400, error: "Bad season" });

	const area = body["area"];
	if (area !== undefined && area !== null) {
		if (typeof area !== "object") return refused({ status: 400, error: "Bad area" });
		const { x0, y0, x1, y1 } = area as Record<string, unknown>;
		const input = await readRollbackInput({ x0, y0, x1, y1, from: body["from"], to: body["to"], userId: body["userId"], season }, actor.role);
		if (isRollbackRefusal(input)) return refused(input);
		const found = await rollbackBounds(prisma, { ...input, rect: { x0: input.x0, y0: input.y0, x1: input.x1, y1: input.y1 } });
		return { input, bounds: found ? { x0: found.x0, y0: found.y0, x1: found.x1, y1: found.y1 } : null, target: "area" };
	}

	// A player alone.
	const window = readRollbackWindow(body);
	if (isRollbackRefusal(window)) return refused(window);
	const painter = readRollbackUserId(body);
	if (isRollbackRefusal(painter)) return refused(painter);
	if (painter.userId === undefined) return refused({ status: 400, error: "Give an area, a userId, or both" });
	const userId = painter.userId;
	const owner = await rollbackOwnerRule(actor.role, userId);
	if (isRollbackRefusal(owner)) return refused(owner);
	if (!await prisma.user.findUnique({ where: { id: userId }, select: { id: true } })) return refused({ status: 404, error: "User not found" });

	// Counted first on the index (paintedBy, paintedAt): a player with more
	// pixels than one rollback may remove is refused before their rows are read.
	const painted = await prisma.pixel.count({ where: { season, paintedBy: userId, paintedAt: { gte: window.from, lte: window.to } } });
	if (painted > MAX_ROLLBACK_PIXELS) {
		return refused(
			{ status: 400, error: `Too many pixels (${painted}; max ${MAX_ROLLBACK_PIXELS}). Use a shorter window or an area.` },
			{ painted, max: MAX_ROLLBACK_PIXELS }
		);
	}
	const found = await rollbackBounds(prisma, { season, ...window, userId });
	// Nothing to remove: any small area does for the (empty) run.
	const box: Box = found ? { x0: found.x0, y0: found.y0, x1: found.x1, y1: found.y1 } : { x0: 0, y0: 0, x1: 0, y1: 0 };
	const tooWide = validateClearArea(box);
	if (tooWide) {
		return refused({ status: 400, error: `This player's pixels of the window are spread too wide for one rollback (${tooWide}). Give an area.` }, { painted, bounds: box });
	}
	return { input: { season, ...box, ...window, userId }, bounds: found ? box : null, target: "player" };
}

/** What the bot shows before and after a rollback: the selection as the site understood it. */
function selectionOf(target: RollbackTarget) {
	const { input } = target;
	return {
		target: target.target,
		userId: input.userId ?? null,
		area: { x0: input.x0, y0: input.y0, x1: input.x1, y1: input.y1 },
		from: input.from.toISOString(),
		to: input.to.toISOString()
	};
}

/** POST /bot/rollback/preview: the counts and the box; nothing changes. */
async function rollbackPreview(req: Request, res: Response) {
	try {
		const actor = await actorOf(req, res, "admin", "preview");
		if (!actor) return;
		const target = await rollbackTarget(req, res, actor);
		if (!target) return;
		const preview = await previewAreaRollback(prisma, target.input);
		return res.json({ ...preview, tooMany: preview.painted > preview.max, bounds: target.bounds, ...selectionOf(target) });
	} catch (error) {
		return serverError(res, "rollback preview", error);
	}
}

/** POST /bot/rollback: runs it through the website's area rollback. */
async function rollbackRun(req: Request, res: Response) {
	try {
		const actor = await actorOf(req, res, "admin", "rollback");
		if (!actor) return;
		const target = await rollbackTarget(req, res, actor);
		if (!target) return;
		const result = await rollbackArea(prisma, { ...target.input, actorId: actor.id });
		return res.json({ ...result, bounds: target.bounds, ...selectionOf(target), by: { id: actor.id, name: actor.name } });
	} catch (error) {
		if (error instanceof RollbackTooLargeError) {
			return refuse(res, 400, `${error.message}. Use a smaller area or a shorter window.`, { ...error.preview });
		}
		if (isLockConflict(error)) return refuse(res, 409, "Another pixel operation is running for one of these players. Try again.");
		return serverError(res, "rollback", error);
	}
}

/** POST /bot/rollback/:batch/undo: restores the bin batch of a rollback. */
async function rollbackUndo(req: Request, res: Response) {
	try {
		const batchId = req.params["batch"] ?? "";
		if (!UUID.test(batchId)) return badRequest(res);
		const actor = await actorOf(req, res, "admin", "rollback");
		if (!actor) return;
		// Only the batches an area tool made: a ban's or an erase's batch has its own rules on the website.
		const batch = await prisma.deletionBatch.findUnique({ where: { id: batchId }, select: { cause: true, expiresAt: true } });
		if (!batch || batch.cause !== "area-wipe") return refuse(res, 404, "No rollback has this batch");
		if (batch.expiresAt <= new Date()) return refuse(res, 409, "This batch has expired and cannot be restored");
		const result = await restoreBatch(prisma, batchId, actor.id);
		return res.json({ ...result, batchId, by: { id: actor.id, name: actor.name } });
	} catch (error) {
		if (isLockConflict(error)) return refuse(res, 409, "Another pixel operation is running for one of these players. Try again.");
		return serverError(res, "rollback undo", error);
	}
}

/* ------------------------------------------------------------------ */
/* F. Announcements                                                    */
/* ------------------------------------------------------------------ */

/** POST /bot/announcements: a notification for every player, as the admin page sends it. */
async function announce(req: Request, res: Response) {
	try {
		const actor = await actorOf(req, res, "admin", "announce");
		if (!actor) return;
		const body = (req.body ?? {}) as Record<string, unknown>;
		// The site has no end time for an announcement: say so instead of dropping it silently.
		if (body["endsAt"] !== undefined && body["endsAt"] !== null) return refuse(res, 400, "Announcements have no end time on this site");
		const input = readAnnouncement(body["icon"] ?? "info", body["title"], body["message"]);
		if (!input) {
			return refuse(res, 400, "Bad Request", { limits: { title: ANNOUNCEMENT_TITLE_MAX, message: ANNOUNCEMENT_MESSAGE_MAX } });
		}
		const created = await createAnnouncement(prisma, notifications, actor.id, input, { via: "discord" });
		return res.json({ ...created, by: { id: actor.id, name: actor.name } });
	} catch (error) {
		return serverError(res, "announcement", error);
	}
}

/* ------------------------------------------------------------------ */
/* G. Digest                                                           */
/* ------------------------------------------------------------------ */

/** GET /bot/digest: the numbers of one UTC day. */
async function digest(req: Request, res: Response) {
	try {
		const day = digestDay(req.query["date"]);
		if (day === null) return badRequest(res);
		return res.json(await digestFor(prisma, day));
	} catch (error) {
		return serverError(res, "digest", error);
	}
}

/* ------------------------------------------------------------------ */
/* H. Maintenance banner                                               */
/* ------------------------------------------------------------------ */

/** POST /bot/maintenance: switches the banner (services/maintenance.ts). */
async function maintenance(req: Request, res: Response) {
	try {
		const actor = await actorOf(req, res, "admin", "maintenance");
		if (!actor) return;
		const input = readMaintenanceInput(req.body);
		if (typeof input === "string") return refuse(res, 400, input);
		return res.json({ ...await setMaintenance(prisma, actor.id, input, { via: "discord" }), by: { id: actor.id, name: actor.name } });
	} catch (error) {
		return serverError(res, "maintenance", error);
	}
}

export default function (app: App) {
	app.get("/bot/recap/:userId", botRoute(recap));
	app.get("/bot/users/:userId/cooldown", botRoute(cooldown));

	app.get("/bot/reports", botRoute(listReports));
	app.get("/bot/reports/:id", botRoute(oneReport));
	app.post("/bot/reports/:id/claim", botRoute(claimReport));
	app.post("/bot/reports/:id/dismiss", botRoute(dismissReport));

	app.post("/bot/users/:id/timeout", botRoute(timeoutUser));

	app.get("/bot/alerts", botRoute(listAlerts));

	app.post("/bot/rollback/preview", botRoute(rollbackPreview));
	app.post("/bot/rollback", botRoute(rollbackRun));
	app.post("/bot/rollback/:batch/undo", botRoute(rollbackUndo));

	app.post("/bot/announcements", botRoute(announce));

	app.get("/bot/digest", botRoute(digest));

	app.post("/bot/maintenance", botRoute(maintenance));
}
