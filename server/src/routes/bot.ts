import { App, NextFunction, Request, Response } from "@tinyhttp/app";
import { prisma } from "../config/database.js";
import { brandName } from "../config/env.js";
import { discordBot } from "../discord/bot.js";
import { authMiddleware } from "../middleware/auth.js";
import { listSnapshots } from "../services/archive.js";
import { milestoneFor, MILESTONES, topPainterId } from "../services/badges.js";
import { CLAIM_DEFAULT_LIMIT, CLAIM_MAX_LIMIT, claimChargesFull } from "../services/charges-full.js";
import { botLinkEnabled, createLinkCode, isBotAuthorization, peekLinkCode, takeLinkCode } from "../services/bot-link.js";
import DiscordService from "../services/discord.js";
import { serialize } from "../services/game-event.js";
import { ClashConfig, ClashState, publicEventView, teamColors, teamName } from "../services/game-event-types.js";
import { logModAction } from "../services/moderation-log.js";
import { NotificationService } from "../services/notification.js";
import { UserService } from "../services/user.js";
import { AuthenticatedRequest, UserRole } from "../types/index.js";
import { isBlockedRole, isOwnerRole, isStaffRole, OWNER_PROTECTED } from "../utils/roles.js";
import { parsePositiveInt } from "../validators/common.js";
import { resolveRefusal, suspensionChangedSince } from "./appeal.js";
import { uploadTimelapse } from "./event-extra.js";
import { timelapseInfo } from "../services/event-history.js";

/**
 * Routes for the outside Discord bot (`/bot/*`) and the player's link code
 * (`/discord/bot-link`). See protocol-spa-patch.md, section "Discord bot".
 *
 * Off unless BOT_API_KEY holds 32 or more characters: the `/bot/*` paths then
 * answer like any path no route serves. The bot calls over the private Docker
 * network, so a request that came through Cloudflare gets the same answer.
 */
const discordService = new DiscordService();
const userService = new UserService(prisma);
const notifications = new NotificationService(prisma);

export const DISCORD_ID = /^\d{15,22}$/;
/** Longest Discord name kept in User.discord. */
const DISCORD_NAME_LENGTH = 32;
const NOTE_LENGTH = 1000;
const EVENTS_DEFAULT_DAYS = 7;
const EVENTS_MAX_DAYS = 30;
const EVENTS_LIMIT = 50;
/** Most participants of one ended event in the answer. */
const PARTICIPANTS_LIMIT = 100;
const DAY_MS = 24 * 60 * 60 * 1000;
const BADGES_DEFAULT_LIMIT = 500;
const BADGES_MAX_LIMIT = 1000;

type Handler = (req: Request, res: Response) => unknown;

/**
 * Wraps a `/bot/*` handler with the key check. Without a configured key, or
 * for a request that came through Cloudflare, the route steps aside and the
 * app answers as it does for an unknown path. The Authorization header is
 * never logged.
 */
export function botRoute(handler: Handler) {
	return (req: Request, res: Response, next?: NextFunction) => {
		if (!botLinkEnabled() || req.get("cf-connecting-ip") !== undefined || req.get("cf-ray") !== undefined) {
			return next?.();
		}
		if (!isBotAuthorization(req.get("authorization") as string | undefined)) {
			return res.status(401)
				.json({ error: "Unauthorized", status: 401 });
		}
		return handler(req, res);
	};
}

export function badRequest(res: Response) {
	return res.status(400)
		.json({ error: "Bad Request", status: 400 });
}

export function serverError(res: Response, what: string, error: unknown) {
	console.error(`[Bot API] ${what} failed:`, error);
	return res.status(500)
		.json({ error: "Internal Server Error", status: 500 });
}

/** POST /bot/lift-suspension: a staff member lifts a ban or timeout from Discord. */
async function liftSuspension(req: Request, res: Response) {
	try {
		const userId = typeof req.body?.userId === "number" || typeof req.body?.userId === "string" ? parsePositiveInt(req.body.userId) : null;
		const staffDiscordId = req.body?.staffDiscordId;
		const note = typeof req.body?.note === "string"
			? req.body.note.trim()
				.slice(0, NOTE_LENGTH)
			: "";
		if (userId === null || typeof staffDiscordId !== "string" || !DISCORD_ID.test(staffDiscordId)) {
			return badRequest(res);
		}
		const forbidden = (error = "Forbidden") => res.status(403)
			.json({ error, status: 403 });

		// The staff member is the site account linked to the Discord account.
		// Same gate as requireRole: a staff role, not suspended.
		const staff = await prisma.user.findUnique({
			where: { discordUserId: staffDiscordId },
			select: { id: true, name: true, role: true, banned: true, timeoutUntil: true }
		});
		if (!staff) return forbidden("Link your staff account to Discord first");
		const staffSuspended = staff.banned || staff.timeoutUntil.getTime() > Date.now();
		if (!isStaffRole(staff.role) || isBlockedRole(staff.role) || staffSuspended) return forbidden();

		const target = await prisma.user.findUnique({
			where: { id: userId },
			select: { role: true, banned: true, timeoutUntil: true, suspendedAt: true }
		});
		if (!target) {
			return res.status(404)
				.json({ error: "User not found", status: 404 });
		}

		// The rules of POST /appeal/:id/resolve: nobody lifts their own
		// suspension; a staff target or an admin-issued ban needs an admin;
		// only the owner acts on the owner.
		if (staff.id === userId) return forbidden("You cannot lift your own suspension");
		if (isOwnerRole(target.role) && !isOwnerRole(staff.role)) return forbidden(OWNER_PROTECTED);
		const refusal = await resolveRefusal(staff, userId);
		if (refusal) return forbidden(refusal);

		const timedOut = target.timeoutUntil.getTime() > Date.now();
		if (!target.banned && !timedOut) {
			return res.status(409)
				.json({ error: "This player is not suspended", status: 409 });
		}
		const lifted: "ban" | "timeout" = target.banned ? "ban" : "timeout";
		const answer = (appealId: string | null) => res.json({ success: true, lifted, appealId, staff: { id: staff.id, name: staff.name } });

		// A pending site appeal about THIS suspension is decided as approved,
		// exactly as the resolve route does.
		const pending = await prisma.appeal.findFirst({
			where: { userId, status: "pending" },
			orderBy: { createdAt: "desc" }
		});
		if (pending && pending.suspension === lifted && !suspensionChangedSince(pending, target)) {
			const reviewedAt = new Date();
			const decided = await prisma.appeal.updateMany({
				where: { id: pending.id, status: "pending" },
				data: { status: "approved", reviewedById: staff.id, reviewedAt, reviewNote: note || null }
			});
			if (decided.count === 0) {
				return res.status(409)
					.json({ error: "This appeal is already resolved", status: 409 });
			}
			try {
				await (lifted === "ban" ? userService.ban(userId, false, null, false, staff.id) : userService.timeout(userId, false));
			} catch (error) {
				// The player is still suspended: reopen the appeal for a retry.
				await prisma.appeal.updateMany({
					where: { id: pending.id, status: "approved", reviewedById: staff.id, reviewedAt },
					data: { status: "pending", reviewedById: null, reviewedAt: null, reviewNote: null }
				});
				throw error;
			}
			void notifications.create(
				userId,
				"info",
				"Appeal approved",
				`Your appeal has been approved and your suspension lifted. Welcome back!${note ? ` Moderator note: ${note}` : ""}`,
				staff.id
			)
				.catch(error => console.error("Appeal outcome notification failed:", error));
			void logModAction(prisma, {
				actorId: staff.id,
				action: "appeal-approve",
				targetUserId: userId,
				details: { appealId: pending.id, suspension: pending.suspension, ...(note ? { reviewNote: note } : {}), via: "discord" }
			});
			return answer(pending.id);
		}

		const details = { via: "discord", ...(note ? { note } : {}) };
		if (lifted === "ban") {
			// ban() writes the "unban" row itself and restores the player's
			// pixels in the background; that row gets the Discord mark.
			const newest = await prisma.moderationLog.findFirst({ orderBy: { id: "desc" }, select: { id: true } });
			await userService.ban(userId, false, null, false, staff.id);
			await markUnbanLog(newest?.id ?? 0, staff.id, userId, details);
		} else {
			await userService.timeout(userId, false);
			void logModAction(prisma, { actorId: staff.id, action: "remove-timeout", targetUserId: userId, details });
		}
		void notifications.create(
			userId,
			"info",
			"Suspension lifted",
			`Your ${lifted} has been lifted. Welcome back!${note ? ` Moderator note: ${note}` : ""}`,
			staff.id
		)
			.catch(error => console.error("Suspension lifted notification failed:", error));
		return answer(null);
	} catch (error) {
		return serverError(res, "lift-suspension", error);
	}
}

/** GET /bot/events: running events and the results of those that ended lately. */
async function listEvents(req: Request, res: Response) {
	try {
		const asked = Number.parseInt(String(req.query["days"] ?? ""), 10);
		const days = Number.isInteger(asked) ? Math.min(EVENTS_MAX_DAYS, Math.max(1, asked)) : EVENTS_DEFAULT_DAYS;
		const now = new Date();
		const since = new Date(now.getTime() - days * DAY_MS);
		// Bounded by endsAt (indexed): running events, and events that
		// ended within the window. An event that was ended early keeps its
		// planned endsAt, so endedAt is tested as well.
		const rows = await prisma.gameEvent.findMany({
			where: {
				endsAt: { gte: since },
				startsAt: { lte: now },
				OR: [{ endedAt: null }, { endedAt: { gte: since } }]
			},
			orderBy: [{ startsAt: "desc" }, { id: "desc" }],
			take: EVENTS_LIMIT
		});
		const events = rows.map(serialize);

		const ended = events.filter(event => event.endedAt !== null);
		const shown = new Map(ended.map(event => [event.id, (event.payouts?.participants ?? []).slice(0, PARTICIPANTS_LIMIT)]));
		const userIds = [...new Set([...shown.values()].flatMap(list => list.map(p => p.userId)))];
		const linked = userIds.length > 0
			? await prisma.user.findMany({ where: { id: { in: userIds }, discordUserId: { not: null } }, select: { id: true, discordUserId: true } })
			: [];
		const discordIdOf = new Map(linked.map(user => [user.id, user.discordUserId]));

		const clashIds = ended.filter(event => event.type === "clash")
			.map(event => event.id);
		const wins = clashIds.length > 0
			? await prisma.gameEventAward.findMany({
				where: { eventId: { in: clashIds }, kind: "clash", refKey: "win" },
				orderBy: { id: "asc" },
				select: { eventId: true, userId: true }
			})
			: [];
		// Ended events whose timelapse video the site already holds.
		const withTimelapse = new Set((await Promise.all(ended.map(async event => (await timelapseInfo(event.id) ? event.id : null)))).filter(id => id !== null));

		return res.json({
			now: now.toISOString(),
			events: events.map((event) => {
				let result = null;
				if (event.endedAt !== null) {
					let clash: { scores: number[]; winners: number[]; teams: { name: string; colorId: number; colors: number[] }[] } | null = null;
					if (event.type === "clash") {
						const scores = ((event.state as ClashState).scores ?? []).map(Number);
						const best = Math.max(0, ...scores);
						clash = {
							scores,
							winners: best > 0 ? scores.flatMap((score, team) => (score === best ? [team] : [])) : [],
							// Added with team palettes: name, main colour and every colour of each team, by team index.
							teams: ((event.config as ClashConfig | null)?.teams ?? []).map((team, index) => ({ name: teamName(team, index), colorId: team.colorId, colors: teamColors(team) }))
						};
					}
					result = {
						totalPixels: event.payouts?.totalPixels ?? 0,
						noRewards: event.payouts?.noRewards === true,
						participantCount: event.payouts?.participants?.length ?? 0,
						participants: (shown.get(event.id) ?? []).map(p => ({
							userId: p.userId,
							name: p.name,
							pixels: p.pixels,
							percent: p.percent,
							droplets: p.droplets,
							// King of the hill only.
							...(p.points !== undefined && { points: p.points }),
							discordUserId: discordIdOf.get(p.userId) ?? null
						})),
						clash,
						winnerUserIds: wins.filter(win => win.eventId === event.id)
							.map(win => win.userId)
					};
				}
				return {
					id: event.id,
					title: event.title,
					message: event.message,
					type: event.type,
					rewardDroplets: event.rewardDroplets,
					lowerCooldown: event.lowerCooldown,
					cooldownMs: event.cooldownMs,
					startsAt: event.startsAt,
					endsAt: event.endsAt,
					endedAt: event.endedAt,
					// tiles, activeTiles, location, templateCode, play: the same
					// view as GET /event/active, so treasure coordinates and
					// later tour stops stay on the server.
					...publicEventView(event),
					timelapse: withTimelapse.has(event.id),
					result
				};
			})
		});
	} catch (error) {
		return serverError(res, "events", error);
	}
}

/**
 * Who may hold a badge role: not banned and not a blocked role. A timeout
 * does not take a badge away.
 */
const BADGE_HOLDER = { banned: false, role: { notIn: [UserRole.Deleted, UserRole.Disabled] as string[] } };

/** GET /bot/badges: the ladder, the top painter and the linked players with a milestone. */
async function listBadges(req: Request, res: Response) {
	try {
		const rawAfter = req.query["after"];
		const rawLimit = req.query["limit"];
		const after = rawAfter === undefined ? 0 : parsePositiveInt(String(rawAfter));
		const limit = rawLimit === undefined ? BADGES_DEFAULT_LIMIT : parsePositiveInt(String(rawLimit));
		if (after === null || limit === null || limit > BADGES_MAX_LIMIT) return badRequest(res);

		const topId = await topPainterId();
		const [top, rows] = await Promise.all([
			topId === null
				? null
				: prisma.user.findUnique({ where: { id: topId }, select: { id: true, name: true, nickname: true, pixelsPainted: true, discordUserId: true } }),
			prisma.user.findMany({
				where: { ...BADGE_HOLDER, id: { gt: after }, discordUserId: { not: null }, pixelsPainted: { gte: MILESTONES[0]! } },
				orderBy: { id: "asc" },
				take: limit + 1,
				select: { id: true, discordUserId: true, pixelsPainted: true }
			})
		]);
		const page = rows.slice(0, limit);
		return res.json({
			now: new Date()
				.toISOString(),
			milestones: MILESTONES,
			topPainter: top
				? { userId: top.id, name: top.nickname || top.name, pixelsPainted: top.pixelsPainted, discordUserId: top.discordUserId }
				: null,
			players: page.map(user => ({
				userId: user.id,
				discordUserId: user.discordUserId,
				pixelsPainted: user.pixelsPainted,
				milestone: milestoneFor(user.pixelsPainted)
			})),
			next: rows.length > limit ? page.at(-1)!.id : null
		});
	} catch (error) {
		return serverError(res, "badges", error);
	}
}

/** GET /bot/badges/:discordUserId: the badges of one linked player. */
async function playerBadges(req: Request, res: Response) {
	try {
		const discordUserId = req.params["discordUserId"];
		if (typeof discordUserId !== "string" || !DISCORD_ID.test(discordUserId)) return badRequest(res);
		const user = await prisma.user.findFirst({
			where: { ...BADGE_HOLDER, discordUserId },
			select: { id: true, pixelsPainted: true }
		});
		if (!user) {
			return res.status(404)
				.json({ error: "No player is linked to this Discord account", status: 404 });
		}
		return res.json({
			userId: user.id,
			discordUserId,
			pixelsPainted: user.pixelsPainted,
			milestone: milestoneFor(user.pixelsPainted),
			topPainter: user.id === await topPainterId()
		});
	} catch (error) {
		return serverError(res, "player badges", error);
	}
}

/** POST /bot/charges-full/claim: the opted-in players whose charges are full, each returned once per refill. */
async function claimFullCharges(req: Request, res: Response) {
	try {
		const raw: unknown = req.body?.limit;
		if (raw !== undefined && (typeof raw !== "number" || !Number.isInteger(raw) || raw < 1)) return badRequest(res);
		const limit = Math.min(CLAIM_MAX_LIMIT, (raw as number | undefined) ?? CLAIM_DEFAULT_LIMIT);
		return res.json({ players: await claimChargesFull(limit) });
	} catch (error) {
		return serverError(res, "charges-full claim", error);
	}
}

export default function (app: App) {
	app.get("/bot/ping", botRoute(async (_req, res) => {
		try {
			const snapshots = await listSnapshots();
			return res.json({
				ok: true,
				time: new Date()
					.toISOString(),
				brand: brandName(),
				archive: { snapshots: snapshots.length, lastTakenAt: snapshots.at(-1)?.takenAt ?? null }
			});
		} catch (error) {
			return serverError(res, "ping", error);
		}
	}));

	app.post("/bot/link", botRoute(async (req, res) => {
		try {
			const code = req.body?.code;
			const discordUserId = req.body?.discordUserId;
			const discordName = typeof req.body?.discordName === "string"
				? req.body.discordName.trim()
					.slice(0, DISCORD_NAME_LENGTH)
				: "";
			if (typeof code !== "string" || code.length > 64 || typeof discordUserId !== "string" || !DISCORD_ID.test(discordUserId) || !discordName) {
				return badRequest(res);
			}

			const unknownCode = () => res.status(404)
				.json({ error: "Unknown or expired code", status: 404 });
			const linkedElsewhere = () => res.status(409)
				.json({ error: "This Discord account is already linked to another player", status: 409 });

			const userId = peekLinkCode(code);
			if (userId === null) return unknownCode();

			// Refused before the code is used up, so the player can unlink the
			// other account and send the same code again.
			const holder = await prisma.user.findUnique({ where: { discordUserId }, select: { id: true } });
			if (holder && holder.id !== userId) return linkedElsewhere();

			const user = await prisma.user.findUnique({
				where: { id: userId },
				select: { id: true, name: true, nickname: true, role: true, discordUserId: true }
			});
			if (!user || isBlockedRole(user.role)) {
				takeLinkCode(code);
				return unknownCode();
			}
			// The account got another Discord account since the code was made.
			if (user.discordUserId && user.discordUserId !== discordUserId) {
				takeLinkCode(code);
				return res.status(409)
					.json({ error: "This player is already linked to another Discord account", status: 409 });
			}

			// Single use: of two parallel requests with one code, one gets it.
			if (takeLinkCode(code) !== userId) return unknownCode();

			try {
				await discordService.linkDiscordAccount(userId, { id: discordUserId, username: discordName, discriminator: "0" });
			} catch (error) {
				// The unique key on User.discordUserId (a parallel link) or the service's own check.
				const message = (error as Error).message ?? "";
				if (message.includes("already linked") || (error as { code?: string }).code === "P2002") return linkedElsewhere();
				throw error;
			}
			// Role-based cooldowns of the built-in bot; does nothing when it is not configured.
			await discordBot.updateUserId(discordUserId)
				.catch(() => null);

			return res.json({ userId: user.id, name: user.name, displayName: user.nickname || user.name });
		} catch (error) {
			return serverError(res, "link", error);
		}
	}));

	app.post("/bot/unlink", botRoute(async (req, res) => {
		try {
			const discordUserId = req.body?.discordUserId;
			if (typeof discordUserId !== "string" || !DISCORD_ID.test(discordUserId)) {
				return badRequest(res);
			}
			const user = await prisma.user.findUnique({ where: { discordUserId }, select: { id: true } });
			if (!user) {
				return res.status(404)
					.json({ error: "No player is linked to this Discord account", status: 404 });
			}
			await discordService.unlinkDiscordAccount(user.id);
			return res.json({ success: true, userId: user.id });
		} catch (error) {
			return serverError(res, "unlink", error);
		}
	}));

	app.post("/bot/lift-suspension", botRoute(liftSuspension));

	app.get("/bot/events", botRoute(listEvents));
	app.post("/bot/events/:id/timelapse", botRoute(uploadTimelapse));

	app.get("/bot/badges", botRoute(listBadges));
	app.get("/bot/badges/:discordUserId", botRoute(playerBadges));

	app.post("/bot/charges-full/claim", botRoute(claimFullCharges));

	/* ---------------- Player: link code ---------------- */

	app.get("/discord/bot-link", authMiddleware, (_req, res) => res.json({ enabled: botLinkEnabled() }));

	app.post("/discord/bot-link/code", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			if (!botLinkEnabled()) {
				return res.status(503)
					.json({ error: "Discord linking is not configured", status: 503 });
			}
			if (await discordService.isDiscordLinked(req.user!.id)) {
				return res.status(400)
					.json({ error: "Discord account is already linked", status: 400 });
			}
			const created = createLinkCode(req.user!.id);
			if (!created) {
				return res.status(429)
					.json({ error: "Too many codes. Try again in an hour.", status: 429 });
			}
			return res.json({ code: created.code, expiresAt: created.expiresAt.toISOString() });
		} catch (error) {
			return serverError(res, "link code", error);
		}
	});
}

/**
 * Adds the Discord mark to the "unban" row that UserService.ban just wrote.
 * Best effort; when that row is missing (its write failed), one is written here.
 */
async function markUnbanLog(afterId: number, actorId: number, targetUserId: number, details: Record<string, unknown>): Promise<void> {
	try {
		const row = await prisma.moderationLog.findFirst({
			where: { id: { gt: afterId }, action: "unban", targetUserId, actorId },
			orderBy: { id: "desc" },
			select: { id: true, details: true }
		});
		if (!row) {
			await logModAction(prisma, { actorId, action: "unban", targetUserId, details: { reason: null, viaIpCascade: false, ...details } });
			return;
		}
		let stored: Record<string, unknown> = {};
		try {
			stored = JSON.parse(row.details) as Record<string, unknown>;
		} catch { /* keep the mark only */ }
		await prisma.moderationLog.update({ where: { id: row.id }, data: { details: JSON.stringify({ ...stored, ...details }) } });
	} catch (error) {
		console.error("[Bot API] marking the unban log row failed:", error);
	}
}
