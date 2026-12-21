import { App } from "@tinyhttp/app";
import { prisma } from "../config/database.js";
import { authMiddleware, requireRole } from "../middleware/auth.js";
import { parsePositiveInt } from "../validators/common.js";
import { AuthenticatedRequest, BanReason, TicketResolution, UserRole } from "../types/index.js";
import { actRefusal, isAdminRole, isOwnerRole, isStaffRole, mayActOn } from "../utils/roles.js";
import { validatePixelInfo } from "../validators/pixel.js";
import { createErrorResponse, HTTP_STATUS } from "../utils/response.js";
import { pixelService } from "../services/pixel.js";
import { TicketService, TicketStateError } from "../services/ticket.js";
import { batchPreviewBounds, logModAction, renderBinPreview } from "../services/moderation-log.js";
import { UserService } from "../services/user.js";
import { Prisma } from "@prisma/client";
import { byPlayer, CLOSE_TOGETHER, openReports, relatedReports, type ReporterRecord, reporterRecords } from "../services/ticket-group.js";
import { assignNewTickets, chatField, conversationFields, openTicketsCount, severeOpenTicketsCount, ticketListReport, ticketListUser } from "./staff-tickets.js";
import { claimedOpenTicketIds, claimsOf } from "../services/ticket-claim.js";
import { readTicketMessage, threadSummaries, waitingTicketIds } from "../services/ticket-message.js";
import { ValidationError } from "../utils/error.js";
import { evidenceField } from "../services/ticket-evidence.js";
import {
	listAreaPainters,
	listAreaPixels,
	listDeletionBatches,
	MAX_AREA_PIXEL_USERS,
	PIXEL_APPEAL_DAYS,
	readOpProgress,
	restoreBatch,
	restoreUserPixels,
	validateClearArea,
	wipeAreaPixels,
	wipeUserPixels
} from "../services/pixel-moderation.js";

/** Client-supplied id for polling wipe/restore progress. */
function parseOpId(value: unknown): string | undefined {
	return typeof value === "string" && /^[\dA-Za-z-]{8,64}$/.test(value) ? value : undefined;
}

// The shared staff allow-list (audit X-1): the old deny-list (role !== user)
// let "deleted", "disabled" and any unknown role through. requireRole also
// refuses banned and timed-out staff (X-2) and leaves the actor's stored role
// on req.user.role for the staff-target rule (mayActOn, X-12).
const moderatorMiddleware = requireRole(isStaffRole);

/**
 * Why a non-admin may not restore this recycle-bin batch, or null (audit X-12):
 * erase batches come from the admin-only erase tool, and a ban batch goes
 * back only once its painter is unbanned (the unban restores it by itself).
 */
async function restoreRefusal(batchId: string): Promise<string | null> {
	const row = await prisma.deletedPixel.findFirst({ where: { batchId }, select: { cause: true, paintedBy: true } });
	if (!row) return null;
	if (row.cause === "erase") return "Only admins can restore an admin's erase";
	if (row.cause === "ban") {
		const painter = await prisma.user.findUnique({ where: { id: row.paintedBy }, select: { banned: true } });
		if (painter?.banned) return "Only admins can restore the pixels of a player who is still banned";
	}
	return null;
}

const ticketService = new TicketService(prisma);
/** One instance for the module (audit R-64: the punish route built one per request). */
const userService = new UserService(prisma);


// TODO: Split this up further. Just ignoring so I can actually read this file without zigzags for now
 
const MAX_USER_LOOKUP_IDS = 200;

/**
 * Standing-pixel counts of the ticket queue, kept 60 s per user (audit
 * P-17): each page counted every live pixel of up to 200 users (the 105
 * users of the open tickets hold 22.5 M lifetime pixels).
 */
const STANDING_PIXELS_TTL_MS = 60_000;
const STANDING_PIXELS_MAX_ENTRIES = 10_000;
const standingPixels = new Map<number, { count: number; at: number }>();

/** Empties the standing-pixel cache (tests reuse user ids after a reset). */
export function clearStandingPixelCache(): void {
	standingPixels.clear();
}

async function standingPixelCounts(userIds: number[]): Promise<Map<number, number>> {
	const now = Date.now();
	const counts = new Map<number, number>();
	const missing: number[] = [];
	for (const id of userIds) {
		const entry = standingPixels.get(id);
		if (entry && now - entry.at < STANDING_PIXELS_TTL_MS) {
			counts.set(id, entry.count);
		} else {
			missing.push(id);
		}
	}
	if (missing.length === 0) return counts;
	const groups = await prisma.pixel.groupBy({
		by: ["paintedBy"],
		_count: { id: true },
		where: { paintedBy: { in: missing } }
	});
	const counted = new Map(groups.map(g => [g.paintedBy, g._count.id]));
	for (const id of missing) {
		const count = counted.get(id) ?? 0;
		counts.set(id, count);
		standingPixels.set(id, { count, at: now });
	}
	if (standingPixels.size > STANDING_PIXELS_MAX_ENTRIES) {
		for (const [id, entry] of standingPixels) {
			if (now - entry.at >= STANDING_PIXELS_TTL_MS) standingPixels.delete(id);
		}
	}
	return counts;
}

function isBanReason(value: unknown): value is BanReason {
	return typeof value === "string" && (Object.values(BanReason) as string[]).includes(value);
}

/** A player none of whose reports was closed yet. */
const NO_RECORD: ReporterRecord = { right: 0, closed: 0 };

export default function (app: App) {
	app.get("/moderator/tickets", authMiddleware, moderatorMiddleware, async (req, res) => {
		try {
			const page = Number.parseInt(req.query["page"] as string) || 1;
			const limit = Number.parseInt(req.query["limit"] as string) || 20;

			// Validate pagination parameters
			if (!Number.isInteger(page) || page < 1 || page > 10_000) {
				return res.status(400)
					.json({ error: "Bad Request", status: 400 });
			}
			if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
				return res.status(400)
					.json({ error: "Bad Request", status: 400 });
			}

			// The open reports about one player are one ticket: one entry and one decision.
			const open = await openReports(prisma);
			const players = byPlayer(open);
			const groups = players.slice((page - 1) * limit, page * limit)
				.map(group => group.slice(0, CLOSE_TOGETHER));

			const tickets = await prisma.ticket.findMany({
				where: {
					id: {
						in: groups.flat()
							.map(report => report.id) 
					} 
				},
				select: {
					id: true,
					latitude: true,
					longitude: true,
					zoom: true,
					reason: true,
					notes: true,
					image: true,
					evidence: true,
					resolution: true,
					severe: true,
					createdAt: true,
					user: {
						select: {
							id: true,
							name: true,
							nickname: true,
							discord: true,
							country: true,
							banned: true,
							role: true,
							picture: true
						}
					},
					reportedUser: {
						select: {
							id: true,
							name: true,
							nickname: true,
							discord: true,
							country: true,
							banned: true,
							role: true,
							picture: true,
							allianceId: true,
							alliance: { select: { name: true } }
						}
					}
				}
			});

			const userIds = [...new Set([
				...tickets.map(t => t.user.id),
				...tickets.map(t => t.reportedUser.id)
			])];

			// One standing-pixel lookup serves both the reported users and the
			// reporting authors (audit P31), cached 60 s (audit P-17); the total
			// runs in the same round trip.
			const [threads, claims, reportedCounts, timeoutCounts, pixelsCountMap, authorReportedCounts, sameIpData, records] = await Promise.all([
				threadSummaries(prisma, tickets.map(t => t.id)),
				claimsOf(prisma, tickets.map(t => ({ id: t.id, reportedUserId: t.reportedUser.id, createdAt: t.createdAt }))),
				prisma.ticket.groupBy({
					by: ["reportedUserId"],
					_count: { id: true },
					where: { reportedUserId: { in: userIds } }
				}),
				prisma.ticket.groupBy({
					by: ["reportedUserId"],
					_count: { id: true },
					where: { reportedUserId: { in: userIds }, resolution: TicketResolution.Timeout }
				}),
				standingPixelCounts(userIds),
				prisma.ticket.groupBy({
					by: ["userId"],
					_count: { id: true },
					where: { userId: { in: userIds } }
				}),
				prisma.user.findMany({
					where: { id: { in: userIds } },
					select: { id: true, lastIP: true, registrationIP: true }
				}),
				reporterRecords(prisma, tickets.map(t => t.user.id))
			]);

			const reportedCountMap = new Map(reportedCounts.map(r => [r.reportedUserId, r._count.id]));
			const timeoutCountMap = new Map(timeoutCounts.map(t => [t.reportedUserId, t._count.id]));
			const authorReportedCountMap = new Map(authorReportedCounts.map(a => [a.userId, a._count.id]));
			const authorPixelsCountMap = pixelsCountMap;

			const sameIpCountMap = new Map<number, number>();
			const allIps = new Set<string>();
			const userIpMap = new Map<number, string[]>();

			for (const user of sameIpData) {
				const ips: string[] = [];
				if (user.lastIP) {
					ips.push(user.lastIP);
					allIps.add(user.lastIP);
				}
				if (user.registrationIP) {
					ips.push(user.registrationIP);
					allIps.add(user.registrationIP);
				}
				userIpMap.set(user.id, ips);
			}

			if (allIps.size > 0) {
				const sameIpUsers = await prisma.user.findMany({
					where: {
						id: { notIn: userIds },
						OR: [
							{ lastIP: { in: [...allIps] } },
							{ registrationIP: { in: [...allIps] } }
						]
					},
					select: { id: true, lastIP: true, registrationIP: true }
				});

				for (const user of sameIpData) {
					const userIps = userIpMap.get(user.id) ?? [];
					const count = sameIpUsers.filter(otherUser =>
						userIps.includes(otherUser.lastIP || "") ||
						userIps.includes(otherUser.registrationIP || "")
					).length;
					sameIpCountMap.set(user.id, count);
				}
			} else {
				for (const user of sameIpData) {
					sameIpCountMap.set(user.id, 0);
				}
			}


			const ticketById = new Map(tickets.map(ticket => [ticket.id, ticket]));
			const formattedTickets = groups.flatMap((group) => {
				const members = group.flatMap(report => ticketById.get(report.id) ?? []);
				const ticket = members[0];
				if (!ticket) return [];
				const reportedUser = ticket.reportedUser;
				const author = ticket.user;

				const reportedCount = reportedCountMap.get(reportedUser.id) ?? 0;
				const timeoutCount = timeoutCountMap.get(reportedUser.id) ?? 0;
				const pixelsPainted = pixelsCountMap.get(reportedUser.id) ?? 0;
				const authorReportedCount = authorReportedCountMap.get(author.id) ?? 0;
				const authorPixelsPainted = authorPixelsCountMap.get(author.id) ?? 0;

				const sameIpAccounts = sameIpCountMap.get(reportedUser.id) ?? 0;

				return [{
					id: ticket.id,
					...conversationFields(threads.get(ticket.id), claims.get(ticket.id)),
					author: author
						? {
								userId: author.id,
								name: author.nickname || author.name,
								discord: author.discord,
								country: author.country,
								banned: author.banned,
								role: author.role,
								reportedCount: authorReportedCount,
								pixelsPainted: authorPixelsPainted
							}
						: null,
					reportedUser: reportedUser
						? {
								userId: reportedUser.id,
								id: reportedUser.id,
								name: reportedUser.nickname || reportedUser.name,
								discord: reportedUser.discord,
								country: reportedUser.country,
								banned: reportedUser.banned,
								role: reportedUser.role,
								picture: reportedUser.picture,
								reportedCount,
								timeoutCount,
								pixelsPainted,
								lastTimeoutReason: null
							}
						: null,
					createdAt: ticket.createdAt,
					/** Open reports about other players at the same place. */
					nearby: relatedReports(group[0]!, open).place.length,
					reports: members.map((report) => {
						const reporter = report.user;
						return {
							id: report.id,
							reportedLatitude: report.latitude,
							reportedLongitude: report.longitude,
							zoom: report.zoom,
							reason: report.reason,
							notes: report.notes,
							// Only on the report of an alliance chat message.
							...chatField(report.notes, report.image !== null),
							...evidenceField(report.evidence),
							imageUrl: report.image
								? `data:image/jpeg;base64,${Buffer.from(report.image)
									.toString("base64")}`
								: "",
							createdAt: report.createdAt,
							userId: reportedUser.id,
							...conversationFields(threads.get(report.id), claims.get(report.id)),
							author: { userId: reporter.id, name: reporter.nickname || reporter.name, record: records.get(reporter.id) ?? NO_RECORD },
							reportedByName: reporter.nickname || reporter.name,
							reportedByPicture: reporter.picture,
							reportedBy: reporter.id,
							reportedCount,
							timeoutCount,
							lastTimeoutReason: null,
							sameIpAccounts,
							pixelsPainted,
							allianceId: reportedUser.allianceId ?? 0,
							allianceName: reportedUser.alliance?.name ?? ""
						};
					})
				}];
			});

			return res.status(200)
				.json({
					tickets: formattedTickets,
					pagination: {
						page,
						limit,
						total: players.length,
						totalPages: Math.ceil(players.length / limit)
					},
					status: 200
				});
		} catch (error) {
			console.error("Error fetching moderator tickets:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});

	app.post("/moderator/users", authMiddleware, moderatorMiddleware, async (req, res) => {
		try {
			// A bounded list of positive integers (audit B1-R-2).
			const idArr = req.body?.userIds;
			if (!Array.isArray(idArr) || idArr.length > MAX_USER_LOOKUP_IDS || !idArr.every(item => Number.isInteger(item) && item > 0)) {
				return res.status(HTTP_STATUS.BAD_REQUEST)
					.json(createErrorResponse("Bad Request", HTTP_STATUS.BAD_REQUEST));
			}
			const ids = idArr as number[];

			const users = await prisma.user.findMany({
				where: { id: { in: ids } },
				select: {
					id: true,
					name: true,
					nickname: true,
					discord: true,
					country: true,
					banned: true,
					role: true,
					picture: true
				}
			});

			return res.json({
				users: users.map(user => ({
					userId: user.id,
					id: user.id,
					name: user.nickname || user.name,
					banned: user.banned,
					picture: user.picture
				}))
			});
		} catch (error) {
			console.error("Error fetching users:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});

	app.get("/moderator/users/tickets", authMiddleware, moderatorMiddleware, async (req, res) => {
		try {
			const userId = parsePositiveInt(req.query["userId"]);
			if (userId === null) {
				return res.status(400)
					.json({ error: "Bad Request", status: 400 });
			}

			const reportedUser = await prisma.user.findUnique({
				where: { id: userId },
				select: {
					id: true,
					name: true,
					nickname: true,
					discord: true,
					country: true,
					banned: true
				}
			});
			if (!reportedUser) {
				return res.status(404)
					.json({ error: "User not found", status: 404 });
			}

			const tickets = await prisma.ticket.findMany({
				where: { reportedUserId: userId }
			});

			// One read for every author (audit P-20: one read per ticket, since
			// the dedupe check ran before the await).
			const authorIds = [...new Set(tickets.map(ticket => ticket.userId))];
			const authorRows = authorIds.length > 0
				? await prisma.user.findMany({
					where: { id: { in: authorIds } },
					select: { id: true, name: true, nickname: true, discord: true, country: true, banned: true }
				})
				: [];
			const authors = new Map(authorRows.map(author => [author.id, author]));

			const formattedTickets = tickets.map(ticket => {
				const author = authors.get(ticket.userId);
				return {
					id: userId,
					author: author ? ticketListUser(author) : null,
					reportedUser: reportedUser ? ticketListUser(reportedUser) : null,
					createdAt: ticket.createdAt,
					reports: [ticketListReport(ticket)]
				};
			});

			return res.status(200)
				.json({ tickets: formattedTickets, status: 200 });
		} catch (error) {
			console.error("Error fetching the tickets of a user:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});

	// Same handlers as the /admin/* paths (audit S-11).
	app.get("/moderator/open-tickets-count", authMiddleware, moderatorMiddleware, openTicketsCount);
	app.post("/moderator/severe-open-tickets-count", authMiddleware, moderatorMiddleware, severeOpenTicketsCount);
	app.post("/moderator/assign-new-tickets", authMiddleware, moderatorMiddleware, assignNewTickets);

	app.post("/moderator/set-ticket-status", authMiddleware, moderatorMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const { ticketId, status, assignedReason, message, alsoClose } = req.body ?? {};
			if (typeof ticketId !== "string" || ticketId.length === 0) {
				return res.status(HTTP_STATUS.BAD_REQUEST)
					.json(createErrorResponse("Bad Request", HTTP_STATUS.BAD_REQUEST));
			}

			let resolution: TicketResolution | null = null;
			switch (status) {
			case "ignore":
				resolution = TicketResolution.Ignore;
				break;
			case "timeout":
				resolution = TicketResolution.Timeout;
				break;
			case "ban":
				resolution = TicketResolution.Ban;
				break;
			}

			if (!resolution) {
				return res.status(HTTP_STATUS.BAD_REQUEST)
					.json(createErrorResponse("Invalid status", HTTP_STATUS.BAD_REQUEST));
			}

			// Other open reports that get the same decision (services/ticket-group.ts).
			const others: unknown[] = Array.isArray(alsoClose) ? alsoClose : [];
			if ((alsoClose !== undefined && !Array.isArray(alsoClose)) || others.length > CLOSE_TOGETHER || !others.every(id => typeof id === "string")) {
				return res.status(HTTP_STATUS.BAD_REQUEST)
					.json(createErrorResponse("Bad Request", HTTP_STATUS.BAD_REQUEST));
			}

			const ticketFields = { id: true, resolution: true, reportedUserId: true, reportedUser: { select: { role: true } } } as const;
			const ticket = await prisma.ticket.findUnique({ where: { id: ticketId }, select: ticketFields });
			if (!ticket) {
				return res.status(404)
					.json({ error: "Ticket not found", status: 404 });
			}
			if (ticket.resolution !== null) {
				return res.status(409)
					.json({ error: "Ticket already resolved", status: 409 });
			}
			// A ban/timeout resolution against an administrator would silently
			// no-op in the service guard — tell the moderator up front instead.
			const together = others.length === 0
				? []
				: await prisma.ticket.findMany({ where: { id: { in: others as string[], not: ticketId }, resolution: null }, select: ticketFields });
			const targets = [ticket, ...together];
			if (resolution !== TicketResolution.Ignore && targets.some(target => isAdminRole(target.reportedUser?.role))) {
				return res.status(403)
					.json({ error: "Administrators cannot be banned or timed out", status: 403 });
			}
			// Sanctioning staff through a ticket needs an admin, like
			// /moderator/users/punish (audit B1-24, X-12).
			if (resolution !== TicketResolution.Ignore && targets.some(target => target.reportedUser && !mayActOn(req.user!.role, target.reportedUser.role))) {
				return res.status(403)
					.json({ error: "Only admins can punish staff", status: 403 });
			}
			// Only known reasons are persisted (audit B1-13).
			if (assignedReason !== undefined && assignedReason !== null && !isBanReason(assignedReason)) {
				return res.status(HTTP_STATUS.BAD_REQUEST)
					.json(createErrorResponse("Invalid ban reason", HTTP_STATUS.BAD_REQUEST));
			}

			const reply = message === undefined || message === null || message === "" ? undefined : readTicketMessage(message);

			// The claim writes the chosen reason (audit B-19): written before
			// it, the loser of two parallel resolutions changed the winner's.
			await ticketService.resolve(ticketId, req.user!.id, resolution, parseOpId(req.body?.opId), isBanReason(assignedReason) ? assignedReason : undefined, reply);
			const punished = new Set([ticket.reportedUserId]);
			for (const other of together) {
				try {
					await ticketService.resolve(other.id, req.user!.id, resolution, undefined, isBanReason(assignedReason) ? assignedReason : undefined, reply, punished.has(other.reportedUserId));
					punished.add(other.reportedUserId);
				} catch (error) {
					// Closed by someone else in the meantime: that decision stands.
					if (!(error instanceof TicketStateError)) throw error;
				}
			}
			return res.status(200)
				.json({});
		} catch (error) {
			if (error instanceof ValidationError) {
				return res.status(400)
					.json({ error: error.message, status: 400 });
			}
			// Another moderator resolved it first: a conflict, not a 500 (audit B-19).
			if (error instanceof TicketStateError) {
				return res.status(error.status)
					.json({ error: error.message, status: error.status });
			}
			console.error("Error setting ticket status:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});

	app.get("/moderator/count-my-tickets", authMiddleware, moderatorMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			return res.json((await claimedOpenTicketIds(prisma, req.user!.id)).length);
		} catch (error) {
			console.error("Error counting my tickets:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});

	// The legacy multi-page frontend served ./frontend/moderation.html here.
	// The SPA build routes /moderation client-side (static fallback in
	// app.ts); every moderator API call below stays role-gated.

	app.get("/moderator/:season/pixel/:tileX/:tileY", async (req, res) => {
		// Temporary redirect to the non-moderator route. Built from req.url,
		// the path after the /api strip (audit B-31): originalUrl can still
		// carry the prefix, and then the anchored replace missed and the
		// redirect pointed back at itself.
		const redirectUrl = req.url.replace(/^\/moderator(?=\/)/, "");
		return res.redirect(redirectUrl);
	});

	app.get("/moderator/pixel-area/:season/:tileX/:tileY", authMiddleware, moderatorMiddleware, async (req, res) => {
		try {
			const x0 = Number.parseInt(req.query["x0"] as string);
			const y0 = Number.parseInt(req.query["y0"] as string);
			const x1 = Number.parseInt(req.query["x1"] as string);
			const y1 = Number.parseInt(req.query["y1"] as string);
			const season = req.params["season"] as string;
			const tileX = Number.parseInt(req.params["tileX"] as string);
			const tileY = Number.parseInt(req.params["tileY"] as string);

			if (y1 < y0 || x1 < x0) {
				return res.status(HTTP_STATUS.BAD_REQUEST)
					.json(createErrorResponse("Bad Request", HTTP_STATUS.BAD_REQUEST));
			}

			const validationError = validatePixelInfo({ season, tileX, tileY, x: x0, y: y0 }) ??
				validatePixelInfo({ season, tileX, tileY, x: x1, y: y1 });
			if (validationError) {
				return res.status(HTTP_STATUS.BAD_REQUEST)
					.json(createErrorResponse(validationError, HTTP_STATUS.BAD_REQUEST));
			}

			// One uint32 painter id per pixel, row by row (audit P-12: the ids
			// straight from the Pixel rows, no profile objects per cell).
			const ids = await pixelService.getAreaPainterIds(0, tileX, tileY, { x0, y0, x1, y1 });

			return res.status(HTTP_STATUS.OK)
				.setHeader("Content-Type", "application/octet-stream")
				.send(ids);
		} catch (error) {
			console.error("Error getting the painters of a pixel area:", error);
			return res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR)
				.json(createErrorResponse("Internal Server Error", HTTP_STATUS.INTERNAL_SERVER_ERROR));
		}
	});

	// ---- Pixel deletion tools (recycle bin, services/pixel-moderation.ts) ----
	// Deletions are recoverable for the appeal window (PIXEL_APPEAL_DAYS, 90 by
	// default, matching the ban-appeal cooldown), then purged permanently. Lifting a ban auto-restores the
	// ban-caused batch; these routes cover the manual tools.

	/**
	 * Clear every pixel in a global-coordinate rectangle — or, with
	 * `userIds`, only the pixels painted by those users.
	 */
	app.post("/moderator/pixels/clear-area", authMiddleware, moderatorMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const season = Number.parseInt(req.body?.season ?? "0") || 0;
			const x0 = Number(req.body?.x0);
			const y0 = Number(req.body?.y0);
			const x1 = Number(req.body?.x1);
			const y1 = Number(req.body?.y1);
			const rawUserIds = req.body?.userIds;

			const validationError = validateClearArea({ x0, y0, x1, y1 });
			if (validationError) {
				return res.status(HTTP_STATUS.BAD_REQUEST)
					.json(createErrorResponse(validationError, HTTP_STATUS.BAD_REQUEST));
			}
			let userIds: number[] | undefined;
			if (rawUserIds !== undefined) {
				if (!Array.isArray(rawUserIds) || rawUserIds.length === 0 || rawUserIds.length > 100 ||
					rawUserIds.some((id: unknown) => !Number.isInteger(id) || (id as number) <= 0)) {
					return res.status(HTTP_STATUS.BAD_REQUEST)
						.json(createErrorResponse("Bad userIds", HTTP_STATUS.BAD_REQUEST));
				}
				userIds = rawUserIds as number[];
			}

			// Moderators act on players only (audit X-12): a staff account in
			// userIds needs an admin, and a moderator's area wipe keeps the
			// pixels staff painted there. The owner's pixels are kept from
			// admins the same way. The staff filter is part of the move
			// itself (excludeUserIds, Batch 4), so a painter cannot slip between
			// a painter list and the wipe.
			let excludeUserIds: number[] | undefined;
			if (!isOwnerRole(req.user!.role)) {
				if (userIds) {
					const targets = await prisma.user.findMany({ where: { id: { in: userIds } }, select: { role: true } });
					const refused = targets.find(target => !mayActOn(req.user!.role, target.role));
					if (refused) {
						return res.status(403)
							.json({ error: actRefusal(refused.role, "Only admins can wipe staff pixels"), status: 403 });
					}
				} else {
					const staff = await prisma.user.findMany({
						where: { role: { in: isAdminRole(req.user!.role) ? [UserRole.Owner] : [UserRole.Moderator, UserRole.Admin, UserRole.Owner] } },
						select: { id: true, role: true }
					});
					excludeUserIds = staff.filter(account => !mayActOn(req.user!.role, account.role))
						.map(account => account.id);
				}
			}

			const result = await wipeAreaPixels(prisma, {
				season, x0, y0, x1, y1, deletedBy: req.user!.id,
				...(userIds ? { userIds } : {}),
				...(excludeUserIds && excludeUserIds.length > 0 ? { excludeUserIds } : {})
			});
			const keptStaffPixels = result.kept ?? 0;
			if (result.deleted === 0 && keptStaffPixels > 0) {
				return res.json({ cleared: 0, batchId: null, tiles: 0, keptStaffPixels });
			}
			console.log(`[${new Date()
				.toISOString()}] moderator#${req.user!.id} cleared area (${x0},${y0})–(${x1},${y1})${userIds ? ` for users [${userIds.join(",")}]` : ""}: ${result.deleted} pixel(s)`);
			return res.json({ cleared: result.deleted, batchId: result.batchId, tiles: result.tiles, ...(keptStaffPixels > 0 ? { keptStaffPixels } : {}) });
		} catch (error) {
			console.error("Error clearing pixel area:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});

	/** Who painted inside a rectangle (for selective area deletion). */
	app.post("/moderator/pixels/area-painters", authMiddleware, moderatorMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const season = Number.parseInt(req.body?.season ?? "0") || 0;
			const x0 = Number(req.body?.x0);
			const y0 = Number(req.body?.y0);
			const x1 = Number(req.body?.x1);
			const y1 = Number(req.body?.y1);
			const validationError = validateClearArea({ x0, y0, x1, y1 });
			if (validationError) {
				return res.status(HTTP_STATUS.BAD_REQUEST)
					.json(createErrorResponse(validationError, HTTP_STATUS.BAD_REQUEST));
			}
			const painters = await listAreaPainters(prisma, { season, x0, y0, x1, y1 });
			return res.json({ painters });
		} catch (error) {
			console.error("Error listing area painters:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});

	/** Where given painters have pixels inside a rectangle (the staff outline of the select area tool). */
	app.post("/moderator/pixels/area-pixels", authMiddleware, moderatorMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const season = Number.parseInt(req.body?.season ?? "0") || 0;
			const x0 = Number(req.body?.x0);
			const y0 = Number(req.body?.y0);
			const x1 = Number(req.body?.x1);
			const y1 = Number(req.body?.y1);
			const userIds: unknown = req.body?.userIds;
			const validationError = validateClearArea({ x0, y0, x1, y1 });
			if (validationError) {
				return res.status(HTTP_STATUS.BAD_REQUEST)
					.json(createErrorResponse(validationError, HTTP_STATUS.BAD_REQUEST));
			}
			if (!Array.isArray(userIds) || userIds.length === 0 || userIds.length > MAX_AREA_PIXEL_USERS ||
				userIds.some((id: unknown) => !Number.isInteger(id) || (id as number) <= 0)) {
				return res.status(HTTP_STATUS.BAD_REQUEST)
					.json(createErrorResponse("Bad userIds", HTTP_STATUS.BAD_REQUEST));
			}
			return res.json(await listAreaPixels(prisma, { season, x0, y0, x1, y1, userIds: userIds as number[] }));
		} catch (error) {
			console.error("Error listing area pixels:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});

	/** Move ALL pixels painted by a user into the recycle bin. */
	app.post("/moderator/pixels/wipe-user", authMiddleware, moderatorMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const userId = Number.parseInt(req.body?.userId ?? "") || 0;
			if (userId <= 0) {
				return res.status(400)
					.json({ error: "Bad Request", status: 400 });
			}

			const target = await prisma.user.findUnique({ where: { id: userId }, select: { role: true, name: true } });
			if (!target) {
				return res.status(404)
					.json({ error: "User not found", status: 404 });
			}
			// Moderators can only wipe regular players; staff targets need an admin.
			if (!mayActOn(req.user!.role, target.role)) {
				return res.status(403)
					.json({ error: actRefusal(target.role, "Only admins can wipe staff pixels"), status: 403 });
			}

			const opId = parseOpId(req.body?.opId);
			const result = await wipeUserPixels(prisma, { userId, deletedBy: req.user!.id, cause: "user-wipe", ...(opId ? { opId } : {}) });
			console.log(`[${new Date()
				.toISOString()}] moderator#${req.user!.id} wiped ${result.deleted} pixel(s) of ${target.name}#${userId}`);
			return res.json({ deleted: result.deleted, batchId: result.batchId, tiles: result.tiles });
		} catch (error) {
			console.error("Error wiping user pixels:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});

	/**
	 * Unified ticket browser: ALL tickets (open + closed) with filters, plus
	 * each reported user's recycle-bin state (pixels erased? appeal time left)
	 * so staff can restore straight from the list.
	 */
	app.get("/moderator/tickets/browse", authMiddleware, moderatorMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const page = Number.parseInt(req.query["page"] as string) || 1;
			const limit = Math.min(100, Math.max(1, Number.parseInt(req.query["limit"] as string) || 20));
			const status = (req.query["status"] as string) || "all";
			const resolution = req.query["resolution"] as string | undefined;
			const reason = req.query["reason"] as string | undefined;
			const reportedUserId = Number.parseInt(req.query["reportedUserId"] as string) || 0;
			const reporterId = Number.parseInt(req.query["reporterId"] as string) || 0;
			const ticketId = req.query["ticketId"];
			if (!Number.isInteger(page) || page < 1 || page > 10_000 || !["all", "open", "closed", "waiting", "mine"].includes(status)) {
				return res.status(400)
					.json({ error: "Bad Request", status: 400 });
			}

			const where: Record<string, unknown> = {};
			switch (status) {
			case "open":
				where["resolution"] = null;
				break;
			case "closed":
				where["resolution"] = { not: null };
				break;
			// Open tickets whose player wrote last.
			case "waiting":
				Object.assign(where, { resolution: null, id: { in: await waitingTicketIds(prisma) } });
				break;
			// Open tickets the caller claimed.
			case "mine":
				where["id"] = { in: await claimedOpenTicketIds(prisma, req.user!.id) };
				break;
			}
			if (resolution && ["ignore", "timeout", "ban"].includes(resolution)) where["resolution"] = resolution;
			if (reason) where["reason"] = reason;
			if (reportedUserId > 0) where["reportedUserId"] = reportedUserId;
			if (reporterId > 0) where["userId"] = reporterId;
			if (typeof ticketId === "string" && ticketId !== "") where["id"] = ticketId;

			const [total, tickets] = await Promise.all([
				prisma.ticket.count({ where }),
				prisma.ticket.findMany({
					where,
					orderBy: { createdAt: "desc" },
					skip: (page - 1) * limit,
					take: limit,
					select: {
						id: true,
						latitude: true,
						longitude: true,
						zoom: true,
						reason: true,
						notes: true,
						resolution: true,
						severe: true,
						createdAt: true,
						updatedAt: true,
						user: { select: { id: true, name: true, nickname: true } },
						reportedUser: { select: { id: true, name: true, nickname: true, banned: true, timeoutUntil: true } },
						moderatorUser: { select: { id: true, name: true, nickname: true } }
					}
				})
			]);

			const [threads, claims, open, records] = await Promise.all([
				threadSummaries(prisma, tickets.map(t => t.id)),
				claimsOf(prisma, tickets.map(t => ({ id: t.id, reportedUserId: t.reportedUser.id, createdAt: t.createdAt }))),
				tickets.some(t => t.resolution === null) ? openReports(prisma) : [],
				reporterRecords(prisma, tickets.map(t => t.user.id))
			]);

			// The image is not read for this list; a ticket without one may be the
			// report of an alliance chat message (chatReportContext).
			const chatCandidates = tickets.filter(t => t.notes.startsWith("Alliance chat #"))
				.map(t => t.id);
			const withoutImage = new Set(chatCandidates.length > 0
				? (await prisma.ticket.findMany({ where: { id: { in: chatCandidates }, image: null }, select: { id: true } })).map(t => t.id)
				: []);

			// Recycle-bin state per reported user on this page.
			const reportedIds = [...new Set(tickets.map(t => t.reportedUser.id))];
			const binGroups = reportedIds.length > 0
				? await prisma.deletedPixel.groupBy({
					by: ["paintedBy"],
					where: { paintedBy: { in: reportedIds } },
					_count: { id: true },
					_min: { expiresAt: true }
				}) as unknown as { paintedBy: number; _count: { id: number }; _min: { expiresAt: Date | null } }[]
				: [];
			const binByUser = new Map(binGroups.map(g => [g.paintedBy, { count: g._count.id, expiresAt: g._min.expiresAt }]));

			return res.json({
				tickets: tickets.map(ticket => {
					const bin = binByUser.get(ticket.reportedUser.id);
					const related = ticket.resolution === null ? relatedReports({ ...ticket, reportedUserId: ticket.reportedUser.id }, open) : null;
					return {
						id: ticket.id,
						...conversationFields(threads.get(ticket.id), claims.get(ticket.id)),
						reason: ticket.reason,
						notes: ticket.notes,
						...chatField(ticket.notes, !withoutImage.has(ticket.id)),
						severe: ticket.severe,
						resolution: ticket.resolution,
						createdAt: ticket.createdAt,
						resolvedAt: ticket.resolution ? ticket.updatedAt : null,
						latitude: ticket.latitude,
						longitude: ticket.longitude,
						zoom: ticket.zoom,
						author: { userId: ticket.user.id, name: ticket.user.nickname || ticket.user.name, record: records.get(ticket.user.id) ?? NO_RECORD },
						/** Other open reports: about the same player, and about others at the same place. */
						related: { player: related?.player.length ?? 0, place: related?.place.length ?? 0 },
						reportedUser: {
							userId: ticket.reportedUser.id,
							name: ticket.reportedUser.nickname || ticket.reportedUser.name,
							banned: ticket.reportedUser.banned,
							timedOut: ticket.reportedUser.timeoutUntil > new Date()
						},
						moderator: ticket.moderatorUser
							? { userId: ticket.moderatorUser.id, name: ticket.moderatorUser.nickname || ticket.moderatorUser.name }
							: null,
						pixelsErased: bin?.count ?? 0,
						/** End of the appeal window for the user's binned pixels. */
						appealExpiresAt: bin?.expiresAt ?? null
					};
				}),
				pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
				status: 200
			});
		} catch (error) {
			console.error("Error browsing tickets:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});

	// ---- Profile moderation (pfp + display name) ----
	// Staff can inspect a user's saved profile pictures (incl. soft-deleted
	// ones), delete/restore them, and reset the current pfp or display name to
	// defaults — droplets spent by the user are NOT refunded. Ban/timeout for
	// inappropriate profiles is available from the same panel.

	/** A user's profile as staff sees it (incl. deleted picture history). */
	app.get("/moderator/users/profile", authMiddleware, moderatorMiddleware, async (req, res) => {
		try {
			const userId = Number.parseInt(req.query["userId"] as string ?? "") || 0;
			if (userId <= 0) {
				return res.status(400)
					.json({ error: "Bad Request", status: 400 });
			}
			const user = await prisma.user.findUnique({
				where: { id: userId },
				select: { id: true, name: true, nickname: true, picture: true, banned: true, timeoutUntil: true, role: true }
			});
			if (!user) {
				return res.status(404)
					.json({ error: "User not found", status: 404 });
			}
			const pictures = await prisma.profilePicture.findMany({
				where: { userId },
				orderBy: { id: "desc" },
				select: { id: true, url: true, deletedAt: true }
			});
			return res.json({
				userId: user.id,
				loginName: user.name,
				nickname: user.nickname,
				displayName: user.nickname || user.name,
				picture: user.picture,
				banned: user.banned,
				timedOut: user.timeoutUntil > new Date(),
				role: user.role,
				pictures: pictures.map(p => ({ id: p.id, url: p.url, deleted: p.deletedAt !== null }))
			});
		} catch (error) {
			console.error("Error fetching staff user profile:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});

	/** Soft-delete a saved picture; clears it from the profile if in use. */
	app.post("/moderator/users/pfp/delete", authMiddleware, moderatorMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const pictureId = Number.parseInt(req.body?.pictureId ?? "") || 0;
			const picture = pictureId > 0
				? await prisma.profilePicture.findUnique({ where: { id: pictureId } })
				: null;
			if (!picture) {
				return res.status(404)
					.json({ error: "Picture not found", status: 404 });
			}
			const owner = await prisma.user.findUnique({ where: { id: picture.userId }, select: { picture: true, role: true } });
			// A staff member's pictures need an admin (audit X-12).
			if (owner && !mayActOn(req.user!.role, owner.role)) {
				return res.status(403)
					.json({ error: actRefusal(owner.role, "Only admins can moderate staff profiles"), status: 403 });
			}
			await prisma.profilePicture.update({
				where: { id: pictureId },
				data: { deletedAt: new Date(), deletedBy: req.user!.id }
			});
			if (owner?.picture === picture.url) {
				await prisma.user.update({ where: { id: picture.userId }, data: { picture: null } });
			}
			void logModAction(prisma, {
				actorId: req.user!.id,
				action: "pfp-delete",
				targetUserId: picture.userId,
				details: { pictureId }
			});
			return res.json({ success: true });
		} catch (error) {
			console.error("Error deleting profile picture:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});

	/** Restore a soft-deleted picture (does not re-equip it). */
	app.post("/moderator/users/pfp/restore", authMiddleware, moderatorMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const pictureId = Number.parseInt(req.body?.pictureId ?? "") || 0;
			const picture = pictureId > 0
				? await prisma.profilePicture.findUnique({ where: { id: pictureId } })
				: null;
			if (!picture) {
				return res.status(404)
					.json({ error: "Picture not found", status: 404 });
			}
			const owner = await prisma.user.findUnique({ where: { id: picture.userId }, select: { role: true } });
			if (owner && !mayActOn(req.user!.role, owner.role)) {
				return res.status(403)
					.json({ error: actRefusal(owner.role, "Only admins can moderate staff profiles"), status: 403 });
			}
			await prisma.profilePicture.update({
				where: { id: pictureId },
				data: { deletedAt: null, deletedBy: null }
			});
			void logModAction(prisma, {
				actorId: req.user!.id,
				action: "pfp-restore",
				targetUserId: picture.userId,
				details: { pictureId }
			});
			return res.json({ success: true });
		} catch (error) {
			console.error("Error restoring profile picture:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});

	/** Reset the CURRENT pfp to the default avatar (no refund). */
	app.post("/moderator/users/reset-pfp", authMiddleware, moderatorMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const userId = Number.parseInt(req.body?.userId ?? "") || 0;
			const user = userId > 0
				? await prisma.user.findUnique({ where: { id: userId }, select: { id: true, role: true } })
				: null;
			if (!user) {
				return res.status(404)
					.json({ error: "User not found", status: 404 });
			}
			if (!mayActOn(req.user!.role, user.role)) {
				return res.status(403)
					.json({ error: actRefusal(user.role, "Only admins can moderate staff profiles"), status: 403 });
			}
			await prisma.user.update({ where: { id: userId }, data: { picture: null } });
			void logModAction(prisma, { actorId: req.user!.id, action: "pfp-reset", targetUserId: userId, details: {} });
			return res.json({ success: true });
		} catch (error) {
			console.error("Error resetting profile picture:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});

	/** Reset the display name to a neutral default (masks the login name too). */
	app.post("/moderator/users/reset-name", authMiddleware, moderatorMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const userId = Number.parseInt(req.body?.userId ?? "") || 0;
			const user = userId > 0
				? await prisma.user.findUnique({ where: { id: userId }, select: { id: true, name: true, nickname: true, role: true } })
				: null;
			if (!user) {
				return res.status(404)
					.json({ error: "User not found", status: 404 });
			}
			if (!mayActOn(req.user!.role, user.role)) {
				return res.status(403)
					.json({ error: actRefusal(user.role, "Only admins can moderate staff profiles"), status: 403 });
			}
			const defaultName = `user${userId}`;
			await prisma.user.update({ where: { id: userId }, data: { nickname: defaultName } });
			void logModAction(prisma, {
				actorId: req.user!.id,
				action: "name-reset",
				targetUserId: userId,
				details: { from: user.nickname || user.name, to: defaultName }
			});
			return res.json({ success: true, name: defaultName });
		} catch (error) {
			console.error("Error resetting name:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});

	/** Direct punish (no ticket): timeout (3 days) or ban with a reason. */
	app.post("/moderator/users/punish", authMiddleware, moderatorMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const userId = Number.parseInt(req.body?.userId ?? "") || 0;
			const action = req.body?.action;
			const reason = req.body?.reason ?? "inappropriate-content";
			if (userId <= 0 || !["timeout", "ban"].includes(action)) {
				return res.status(400)
					.json({ error: "Bad Request", status: 400 });
			}
			// Only known reasons are persisted (audit B1-13).
			if (!isBanReason(reason)) {
				return res.status(400)
					.json({ error: "Invalid ban reason", status: 400 });
			}
			const target = await prisma.user.findUnique({ where: { id: userId }, select: { role: true } });
			if (!target) {
				return res.status(404)
					.json({ error: "User not found", status: 404 });
			}
			// Administrators can never be banned or timed out — by anyone.
			// Moderators can, but only an admin may do it.
			if (isAdminRole(target.role)) {
				return res.status(403)
					.json({ error: "Administrators cannot be banned or timed out", status: 403 });
			}
			if (!mayActOn(req.user!.role, target.role)) {
				return res.status(403)
					.json({ error: "Only admins can punish staff", status: 403 });
			}
			if (action === "ban") {
				await userService.ban(userId, true, reason as never, false, req.user!.id, parseOpId(req.body?.opId));
			} else {
				await userService.timeout(userId, true);
				void logModAction(prisma, {
					actorId: req.user!.id,
					action: "timeout",
					targetUserId: userId,
					details: { reason, days: 3 }
				});
			}
			return res.json({ success: true });
		} catch (error) {
			console.error("Error punishing user:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});

	/** Recent recycle-bin batches (optionally only those holding a user's pixels). */
	app.get("/moderator/pixels/deletions", authMiddleware, moderatorMiddleware, async (req, res) => {
		try {
			const userId = Number.parseInt(req.query["userId"] as string ?? "") || 0;
			const batches = await listDeletionBatches(prisma, userId > 0 ? { userId } : {});
			return res.json({ batches, appealDays: PIXEL_APPEAL_DAYS });
		} catch (error) {
			console.error("Error listing pixel deletions:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});

	/** Small PNG preview of one recycle-bin batch (area wipes in the bin UI). */
	app.get("/moderator/pixels/batch-preview", authMiddleware, moderatorMiddleware, async (req, res) => {
		try {
			const batchId = req.query["batchId"];
			if (typeof batchId !== "string" || batchId.length === 0 || batchId.length > 64) {
				return res.status(400)
					.json({ error: "Bad Request", status: 400 });
			}
			// The recorded box contains the rows left after partial restores
			// (audit P-38): a small batch skips the box check.
			const png = await renderBinPreview(prisma, Prisma.sql`batchId = ${batchId}`, await batchPreviewBounds(prisma, batchId, false));
			if (!png) {
				return res.status(404)
					.json({ error: "No preview available", status: 404 });
			}
			res.setHeader("Content-Type", "image/png");
			res.setHeader("Cache-Control", "private, max-age=300");
			return res.end(png);
		} catch (error) {
			console.error("Error rendering batch preview:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});

	/** Restore one recycle-bin batch (skips pixels painted over since). */
	app.post("/moderator/pixels/restore", authMiddleware, moderatorMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const batchId = req.body?.batchId;
			if (typeof batchId !== "string" || batchId.length === 0 || batchId.length > 64) {
				return res.status(400)
					.json({ error: "Bad Request", status: 400 });
			}
			if (!isAdminRole(req.user!.role)) {
				const refusal = await restoreRefusal(batchId);
				if (refusal) {
					return res.status(403)
						.json({ error: refusal, status: 403 });
				}
			}
			const result = await restoreBatch(prisma, batchId, req.user!.id, parseOpId(req.body?.opId));
			console.log(`[${new Date()
				.toISOString()}] moderator#${req.user!.id} restored batch ${batchId}: ${result.restored} pixel(s), ${result.skipped} skipped`);
			return res.json(result);
		} catch (error) {
			console.error("Error restoring pixel batch:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});

	/** Progress of a running wipe/restore (client-generated opId). */
	app.get("/moderator/pixels/progress", authMiddleware, moderatorMiddleware, async (req: AuthenticatedRequest, res) => {
		const opId = parseOpId(req.query["opId"]);
		if (!opId) {
			return res.status(400)
				.json({ error: "Bad Request", status: 400 });
		}
		return res.json(readOpProgress(opId));
	});

	/** Restore all of a user's wiped/ban-wiped pixels still in the bin. */
	app.post("/moderator/pixels/restore-user", authMiddleware, moderatorMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const userId = Number.parseInt(req.body?.userId ?? "") || 0;
			if (userId <= 0) {
				return res.status(400)
					.json({ error: "Bad Request", status: 400 });
			}
			// Same rules as a single batch (audit X-12): a staff member's pixels,
			// and the ban batches of a player who is still banned, need an admin.
			if (!isAdminRole(req.user!.role)) {
				const target = await prisma.user.findUnique({ where: { id: userId }, select: { role: true, banned: true } });
				if (target && !mayActOn(req.user!.role, target.role)) {
					return res.status(403)
						.json({ error: "Only admins can restore staff pixels", status: 403 });
				}
				if (target?.banned) {
					return res.status(403)
						.json({ error: "Only admins can restore the pixels of a player who is still banned", status: 403 });
				}
			}
			const opId = parseOpId(req.body?.opId);
			const result = await restoreUserPixels(prisma, { userId, causes: ["ban", "user-wipe"], actorId: req.user!.id, ...(opId ? { opId } : {}) });
			console.log(`[${new Date()
				.toISOString()}] moderator#${req.user!.id} restored user#${userId} pixels: ${result.restored}, ${result.skipped} skipped`);
			return res.json(result);
		} catch (error) {
			console.error("Error restoring user pixels:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});
}
