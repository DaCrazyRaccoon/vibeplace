import { App, NextFunction, Response } from "@tinyhttp/app";
import { envNumber } from "../config/env.js";
import { authMiddleware } from "../middleware/auth.js";
import { handleServiceError } from "../middleware/errorHandler.js";
import { pixelService } from "../services/pixel.js";
import { getOverviewTile, validateOverviewCoords } from "../services/overview.js";
import { validateSeason, validateTileCoordinates } from "../validators/common.js";
import { validatePaintPixels, validatePixelInfo } from "../validators/pixel.js";
import { createErrorResponse, HTTP_STATUS } from "../utils/response.js";
import { prisma } from "../config/database.js";
import { UserService } from "../services/user.js";
import { AuthenticatedRequest } from "../types/index.js";
import { rateLimiter } from "../services/rate-limiter.js";
import { isLinkedUser, LINK_REQUIRED_CODE, LINK_REQUIRED_MESSAGE, requireLinkedToPaint } from "../services/link.js";
import { isStaffRole } from "../utils/roles.js";
import { checkPaintTicket, cleanCommitId, ensureDeviceId, paintTicketRequired, recordPaint, requiresChallenge, turnstileSiteKey } from "../services/antibot.js";

// Minimum 1: "0" keeps meaning the default (audit R-54).
const PAINT_RATE_LIMIT_ATTEMPTS = envNumber("PAINT_RATE_LIMIT_ATTEMPTS", 60, 1);
const PAINT_RATE_LIMIT_MS = envNumber("PAINT_RATE_LIMIT_MS", 10_000, 1);

const userService = new UserService(prisma);

/** Strong validator of a tile PNG: the tile row's updatedAt in milliseconds (audit B-20). */
export function tileEtag(updatedAt: Date): string {
	return `"${updatedAt.getTime()}"`;
}

/**
 * If-None-Match against one ETag, with the weak comparison RFC 9110 13.1.2
 * asks for (a proxy may send W/"…" back for our strong tag).
 */
export function etagMatches(header: string, etag: string): boolean {
	if (header.trim() === "*") return true;
	return header.split(",")
		.some(tag => tag.trim()
			.replace(/^W\//, "") === etag);
}

/**
 * True when the client's copy of an image last changed at `updatedAt` is
 * still current. If-None-Match wins when present (RFC 9110 13.1.3): the
 * one-second resolution of If-Modified-Since answered 304 for a change in
 * the same second as the client's copy (audit B-20).
 */
export function notModified(ifNoneMatch: string | undefined, ifModifiedSince: string | undefined, updatedAt: Date): boolean {
	if (ifNoneMatch) {
		return etagMatches(ifNoneMatch, tileEtag(updatedAt));
	}
	if (ifModifiedSince) {
		const ifModifiedSinceDate = new Date(ifModifiedSince);
		return Math.floor(updatedAt.getTime() / 1000) <= Math.floor(ifModifiedSinceDate.getTime() / 1000);
	}
	return false;
}

/** Reads the session when there is one; a visitor goes on without (pixel info in a blind canvas). */
async function optionalViewer(req: AuthenticatedRequest, _res: Response, next?: NextFunction) {
	let signedIn = false;
	const quiet = { status: () => ({ json: () => null }) } as unknown as Response;
	await authMiddleware(req, quiet, () => {
		signedIn = true;
	});
	if (!signedIn) delete req.user;
	return next?.();
}

export default function (app: App) {
	app.get("/:season/tile/random", async (req, res) => {
		try {
			const season = req.params["season"] as string;
			if (!validateSeason(season)) {
				return res.status(HTTP_STATUS.BAD_REQUEST)
					.json(createErrorResponse("Bad Request", HTTP_STATUS.BAD_REQUEST));
			}

			const result = await pixelService.getRandomTile();
			return res.json(result);
		} catch (error) {
			console.error("Error getting random tile:", error);
			return res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR)
				.json(createErrorResponse("Internal Server Error", HTTP_STATUS.INTERNAL_SERVER_ERROR));
		}
	});

	app.get("/:season/pixel/:tileX/:tileY", optionalViewer, async (req: AuthenticatedRequest, res) => {
		try {
			const season = req.params["season"] as string;
			const tileX = Number.parseInt(req.params["tileX"] as string);
			const tileY = Number.parseInt(req.params["tileY"] as string);
			const x = Number.parseInt(req.query["x"] as string);
			const y = Number.parseInt(req.query["y"] as string);

			const validationError = validatePixelInfo({ season, tileX, tileY, x, y });
			if (validationError) {
				return res.status(HTTP_STATUS.BAD_REQUEST)
					.json(createErrorResponse(validationError, HTTP_STATUS.BAD_REQUEST));
			}

			const result = await pixelService.getPixelInfo({ season: 0, tileX, tileY, x, y, viewerId: req.user?.id, viewerStaff: isStaffRole(req.user?.role) && !req.user?.suspended });
			return res.json({
				region: result.region,
				paintedBy: result.paintedBy?.[0]
			});
		} catch (error) {
			console.error("Error getting pixel info:", error);
			return res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR)
				.json(createErrorResponse("Internal Server Error", HTTP_STATUS.INTERNAL_SERVER_ERROR));
		}
	});

	/**
	 * Region under one pixel, without the painter lookup (audit P20): the SPA's
	 * region readout asks after every pan, and the full pixel-info answer
	 * joined pixel, user and alliance for a name it never showed.
	 */
	app.get("/:season/region/:tileX/:tileY", async (req, res) => {
		try {
			const season = req.params["season"] as string;
			const tileX = Number.parseInt(req.params["tileX"] as string);
			const tileY = Number.parseInt(req.params["tileY"] as string);
			const x = Number.parseInt(req.query["x"] as string);
			const y = Number.parseInt(req.query["y"] as string);

			const validationError = validatePixelInfo({ season, tileX, tileY, x, y });
			if (validationError) {
				return res.status(HTTP_STATUS.BAD_REQUEST)
					.json(createErrorResponse(validationError, HTTP_STATUS.BAD_REQUEST));
			}

			const region = await pixelService.getRegionAt(tileX, tileY, x, y);
			res.setHeader("Cache-Control", "public, max-age=3600");
			return res.json({ region });
		} catch (error) {
			console.error("Error getting region:", error);
			return res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR)
				.json(createErrorResponse("Internal Server Error", HTTP_STATUS.INTERNAL_SERVER_ERROR));
		}
	});

	app.get("/files/:season/tiles/:tileX/:tileY.png", async (req, res) => {
		try {
			const season = req.params["season"] as string;
			const tileX = Number.parseInt(req.params["tileX"] as string);
			const tileY = Number.parseInt(req.params["tileY"] as string);

			if (!validateSeason(season)) {
				return res.status(HTTP_STATUS.BAD_REQUEST)
					.json(createErrorResponse("Bad Request", HTTP_STATUS.BAD_REQUEST));
			}

			if (!validateTileCoordinates(tileX, tileY)) {
				return res.status(HTTP_STATUS.BAD_REQUEST)
					.json(createErrorResponse("Bad Request", HTTP_STATUS.BAD_REQUEST));
			}

			// Answer 304 from the timestamp alone; the PNG blob is read only on a
			// miss (audit P0a/P2). A tile row without an image falls through to
			// getTileImage, which renders it. A request without validators cannot
			// get a 304, so it reads the image at once (one query, audit P-46).
			const ifNoneMatch = req.get("if-none-match") as string | undefined;
			const ifModifiedSince = req.get("if-modified-since") as string | undefined;
			if (ifNoneMatch || ifModifiedSince) {
				const meta = await pixelService.getTileUpdatedAt(tileX, tileY);
				if (!meta.exists || meta.hasImage) {
					res.setHeader("ETag", tileEtag(meta.updatedAt));
					res.setHeader("Last-Modified", meta.updatedAt.toUTCString());
					// The ETag has millisecond resolution (audit B-20).
					if (notModified(ifNoneMatch, ifModifiedSince, meta.updatedAt)) {
						return res.status(304)
							.send("");
					}
				}
			}

			const { buffer, updatedAt } = await pixelService.getTileImage(tileX, tileY);
			// The validators of the image actually sent (a draw can land between the two reads).
			res.setHeader("ETag", tileEtag(updatedAt));
			res.setHeader("Last-Modified", updatedAt.toUTCString());

			res.setHeader("Content-Type", "image/png");
			res.setHeader("Cache-Control", "private, must-revalidate");
			res.setHeader("Pragma", "no-cache");
			res.setHeader("Expires", "0");
			return res.send(buffer);
		} catch (error) {
			console.error("Error generating tile image:", error);
			return res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR)
				.json(createErrorResponse("Internal Server Error", HTTP_STATUS.INTERNAL_SERVER_ERROR));
		}
	});

	/**
	 * Zoomed-out pixel pyramid: overview level 1..7 tiles (2^level native
	 * tiles per edge, painted-pixel-preserving downsample). The server keeps
	 * a rendered tile until a native tile below changes (version check;
	 * OVERVIEW_TTL_MS, 1 day by default, is only a safety net); a render
	 * slower than OVERVIEW_WAIT_MS answers the previous image. Browsers
	 * and proxies may keep it 60 s (Cache-Control) and revalidate with the
	 * ETag (304).
	 */
	app.get("/files/:season/overview/:level/:tileX/:tileY.png", async (req, res) => {
		try {
			const season = req.params["season"] as string;
			const level = Number.parseInt(req.params["level"] as string);
			const tileX = Number.parseInt(req.params["tileX"] as string);
			const tileY = Number.parseInt(req.params["tileY"] as string);
			if (!validateSeason(season) || !validateOverviewCoords(level, tileX, tileY)) {
				return res.status(HTTP_STATUS.BAD_REQUEST)
					.json(createErrorResponse("Bad Request", HTTP_STATUS.BAD_REQUEST));
			}
			const { buffer, updatedAt, stale } = await getOverviewTile(prisma, level, tileX, tileY);
			// The row's updatedAt changes with every render and only then, so it
			// validates the image (audit P-42: the route sent Last-Modified but
			// never answered 304).
			res.setHeader("ETag", tileEtag(updatedAt));
			res.setHeader("Last-Modified", updatedAt.toUTCString());
			// The previous image of a tile that is being rendered is kept briefly only.
			res.setHeader("Cache-Control", stale ? "public, max-age=5" : "public, max-age=60");
			if (notModified(req.get("if-none-match") as string | undefined, req.get("if-modified-since") as string | undefined, updatedAt)) {
				return res.status(304)
					.send("");
			}
			res.setHeader("Content-Type", "image/png");
			return res.send(buffer);
		} catch (error) {
			console.error("Error generating overview tile:", error);
			return res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR)
				.json(createErrorResponse("Internal Server Error", HTTP_STATUS.INTERNAL_SERVER_ERROR));
		}
	});

	/**
	 * All region sites as [lat, lng] pairs — the client draws region borders
	 * as the Voronoi of these points (regions ARE nearest-site cells; the
	 * assignment metric is plain lat/lng Euclidean, so a client Voronoi in
	 * the same space reproduces the server's borders exactly). Regions never
	 * change after setup, so the payload is built once and cached hard.
	 */
	let regionPointsCache: string | null = null;
	app.get("/region/points", async (_req, res) => {
		try {
			if (!regionPointsCache) {
				const rows = await prisma.region.findMany({ select: { latitude: true, longitude: true } });
				regionPointsCache = JSON.stringify({
					points: rows.map(r => [Math.round(r.latitude * 1e5) / 1e5, Math.round(r.longitude * 1e5) / 1e5])
				});
			}
			res.setHeader("Content-Type", "application/json; charset=UTF-8");
			res.setHeader("Cache-Control", "public, max-age=86400");
			return res.send(regionPointsCache);
		} catch (error) {
			console.error("Error serving region points:", error);
			return res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR)
				.json(createErrorResponse("Internal Server Error", HTTP_STATUS.INTERNAL_SERVER_ERROR));
		}
	});

	app.post("/:season/pixel/:tileX/:tileY", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const rateLimit = rateLimiter.checkRateLimit(req.ip!, PAINT_RATE_LIMIT_ATTEMPTS, PAINT_RATE_LIMIT_MS, "paint");
			if (!rateLimit.allowed) {
				return res.status(429)
					.json({ error: "Too many requests. Please slow down." });
			}

			const season = req.params["season"] as string;
			const tileX = Number.parseInt(req.params["tileX"] as string);
			const tileY = Number.parseInt(req.params["tileY"] as string);
			// A request without a body is a client error, not a 500 (audit B-19).
			const { colors, coords } = req.body ?? {};

			const validationError = validatePaintPixels({ season, tileX, tileY, colors, coords });
			if (validationError) {
				return res.status(HTTP_STATUS.BAD_REQUEST)
					.json(createErrorResponse(validationError, HTTP_STATUS.BAD_REQUEST));
			}

			// One narrow read instead of the full profile (3 relation reads,
			// an email decrypt and a charge write per paint — audit P3/D5),
			// shared with paintPixels (audit P-16, S-1).
			const userRow = await pixelService.getPaintUser(req.user!.id)
				.catch(() => null);
			if (userRow) {
				if (userRow.banned) {
					const reason = userRow.suspensionReason ?? "other";
					const date = new Date();
					console.log(`[${date.toISOString()}] [${req.ip}] ${userRow.name}#${userRow.id} attempted to paint ${colors.length} pixels at tile (${tileX}, ${tileY}) while banned.`);
					return res.status(451)
						.json({ err: reason, suspension: "ban" });
				}

				if (new Date(userRow.timeoutUntil) > new Date()) {
					const reason = userRow.suspensionReason ?? "other";
					const date = new Date();
					console.log(`[${date.toISOString()}] [${req.ip}] ${userRow.name}#${userRow.id} attempted to paint ${colors.length} pixels at tile (${tileX}, ${tileY}) while timed out.`);
					return res.status(451)
						.json({ err: reason, suspension: "timeout" });
				}

				// REQUIRE_LINKED_TO_PAINT: only linked accounts and staff paint. The
				// row holds the email and Discord columns; the form link is one
				// primary key lookup, and only for an account without both.
				if (requireLinkedToPaint() && !isStaffRole(userRow.role) && !await isLinkedUser(prisma, userRow)) {
					return res.status(HTTP_STATUS.FORBIDDEN)
						.json({ error: LINK_REQUIRED_MESSAGE, code: LINK_REQUIRED_CODE, status: HTTP_STATUS.FORBIDDEN });
				}
			}

			// Anti-bot (services/antibot.ts; every check is off unless configured).
			const deviceId = ensureDeviceId(req, res);
			if (paintTicketRequired() && !checkPaintTicket(req.get("x-paint-ticket"), req.user!.id, req.user!.sessionId)) {
				return res.status(428)
					.json({ error: "Your session needs a refresh. Please try again.", code: "ticket" });
			}
			if (userRow && await requiresChallenge(prisma, userRow)) {
				return res.status(428)
					.json({ error: "Please confirm that you are human to keep painting.", code: "challenge", siteKey: turnstileSiteKey() });
			}

			const account = {
				userId: req.user!.id,
				ip: req.ip!,
				country: req.get("cf-ipcountry") as string ?? null
			};
			const result = await pixelService.paintPixels(account, { tileX, tileY, colors, coords }, 0, userRow ?? undefined);
			void recordPaint(prisma, {
				userId: req.user!.id,
				role: userRow?.role ?? "user",
				ip: req.ip,
				deviceId,
				commitId: cleanCommitId(req.get("x-paint-commit")),
				tileX,
				tileY,
				coords,
				pixels: result.painted
			});
			const name = userRow?.nickname ?? `user:${req.user!.id}`;
			const date = new Date();
			console.log(`[${date.toISOString()}] [${req.ip}] ${name}#${req.user!.id} painted ${colors.length} pixels at tile (${tileX}, ${tileY})`);
			if (req.ip && req.ip !== userRow?.lastIP) {
				await userService.setLastIP(req.user!.id, req.ip);
			}

			return res.json(result);
		} catch (error) {
			return handleServiceError(error as Error, res);
		}
	});
}
