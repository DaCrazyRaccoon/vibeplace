import { App, NextFunction, Response } from "@tinyhttp/app";
import { prisma } from "../config/database.js";
import { authMiddleware } from "../middleware/auth.js";
import { linkedForSocial } from "../middleware/linked.js";
import { handleServiceError } from "../middleware/errorHandler.js";
import { evaluateAchievementsLater } from "../services/achievements.js";
import { acceptFriend, declineFriend, friendsView, removeFriend, requestFriend } from "../services/friends.js";
import { giveKudos } from "../services/kudos.js";
import { pathUserId, publicProfile, removeShowcase, setShowcase, showcasePicture, slotOf } from "../services/profile.js";
import { rateLimiter } from "../services/rate-limiter.js";
import { claimStreak, setSocialSettings, SocialError } from "../services/streak.js";
import { maySeeWrapped, wrappedFor, wrappedYear } from "../services/wrapped.js";
import { AuthenticatedRequest } from "../types/index.js";
import { createErrorResponse, HTTP_STATUS } from "../utils/response.js";

/**
 * Profiles and social: public profiles and their showcase, friends, the
 * daily streak reward and the yearly wrap-up (services/profile.ts,
 * friends.ts, streak.ts, achievements.ts, wrapped.ts).
 */

/** Friend and showcase writes of one account per minute. */
const SOCIAL_WRITES_PER_MINUTE = 30;
/** Profiles and showcase pictures one address may ask for per minute. */
const PROFILE_READS_PER_MINUTE = 120;

function fail(error: unknown, res: Response) {
	if (error instanceof SocialError) {
		return res.status(error.status)
			.json(createErrorResponse(error.message, error.status));
	}
	return handleServiceError(error as Error, res);
}

const notFound = (res: Response) => res.status(HTTP_STATUS.NOT_FOUND)
	.json(createErrorResponse("Not Found", HTTP_STATUS.NOT_FOUND));

const tooMany = (res: Response) => res.status(HTTP_STATUS.TOO_MANY_REQUESTS)
	.json(createErrorResponse("Too many requests. Please try again later.", HTTP_STATUS.TOO_MANY_REQUESTS));

/** Sets req.user when the request carries a valid session; goes on without one otherwise. */
async function optionalAuth(req: AuthenticatedRequest, _res: Response, next?: NextFunction) {
	let signedIn = false;
	const quiet = { status: () => ({ json: () => null }) } as unknown as Response;
	await authMiddleware(req, quiet, () => {
		signedIn = true;
	});
	if (!signedIn) delete req.user;
	return next?.();
}

/** Counts a social write of the caller; answers 429 over the limit. */
function writeLimit(req: AuthenticatedRequest, res: Response, next?: NextFunction) {
	const limit = rateLimiter.checkRateLimit(String(req.user!.id), SOCIAL_WRITES_PER_MINUTE, 60_000, "social-write");
	if (!limit.allowed) return tooMany(res);
	return next?.();
}

/** Suspended (banned or timed-out) accounts send nothing other players see. */
function refuseSuspended(req: AuthenticatedRequest, res: Response, next?: NextFunction) {
	if (req.user?.suspended) {
		return res.status(HTTP_STATUS.FORBIDDEN)
			.json(createErrorResponse("Suspended accounts cannot do this", HTTP_STATUS.FORBIDDEN));
	}
	return next?.();
}

function readLimit(req: AuthenticatedRequest, res: Response, next?: NextFunction) {
	const limit = rateLimiter.checkRateLimit(req.ip ?? "unknown", PROFILE_READS_PER_MINUTE, 60_000, "profile-read");
	if (!limit.allowed) return tooMany(res);
	return next?.();
}

export default function (app: App) {
	// Public. A signed-in caller also learns how the two stand as friends.
	app.get("/users/:id", readLimit, optionalAuth, async (req: AuthenticatedRequest, res) => {
		try {
			const userId = pathUserId(req.params["id"]);
			const profile = userId === null ? null : await publicProfile(prisma, userId, req.user?.id ?? null);
			if (!profile) return notFound(res);
			res.setHeader("Cache-Control", "private, no-store");
			return res.json(profile);
		} catch (error) {
			return fail(error, res);
		}
	});

	// Thanks another player: a count and an achievement (services/kudos.ts).
	app.post("/users/:id/kudos", authMiddleware, linkedForSocial, refuseSuspended, writeLimit, async (req: AuthenticatedRequest, res) => {
		try {
			const userId = pathUserId(req.params["id"]);
			if (userId === null) return notFound(res);
			return res.json({ success: true, ...await giveKudos(prisma, req.user!.id, userId) });
		} catch (error) {
			return fail(error, res);
		}
	});

	// Public: the picture of one showcase slot, cut from the live canvas ("/users/12/showcase/0.png").
	app.get("/users/:id/showcase/:file", readLimit, async (req, res) => {
		try {
			const userId = pathUserId(req.params["id"]);
			const slot = /^([0-2])\.png$/.exec(req.params["file"] ?? "")?.[1];
			const image = userId === null || slot === undefined ? null : await showcasePicture(prisma, userId, Number(slot));
			if (!image) return notFound(res);
			res.setHeader("Content-Type", "image/png");
			res.setHeader("X-Content-Type-Options", "nosniff");
			res.setHeader("Cache-Control", "public, max-age=60");
			return res.send(image);
		} catch (error) {
			return fail(error, res);
		}
	});

	app.put("/me/showcase/:slot", authMiddleware, linkedForSocial, refuseSuspended, writeLimit, async (req: AuthenticatedRequest, res) => {
		try {
			return res.json(await setShowcase(prisma, req.user!.id, slotOf(req.params["slot"]), req.body));
		} catch (error) {
			return fail(error, res);
		}
	});

	app.delete("/me/showcase/:slot", authMiddleware, writeLimit, async (req: AuthenticatedRequest, res) => {
		try {
			return res.json(await removeShowcase(prisma, req.user!.id, slotOf(req.params["slot"])));
		} catch (error) {
			return fail(error, res);
		}
	});

	app.get("/friends", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			return res.json(await friendsView(prisma, req.user!.id));
		} catch (error) {
			return fail(error, res);
		}
	});

	app.post("/friends/request", authMiddleware, linkedForSocial, refuseSuspended, writeLimit, async (req: AuthenticatedRequest, res) => {
		try {
			return res.json(await requestFriend(prisma, req.user!.id, req.body?.userId));
		} catch (error) {
			return fail(error, res);
		}
	});

	app.post("/friends/accept", authMiddleware, refuseSuspended, writeLimit, async (req: AuthenticatedRequest, res) => {
		try {
			return res.json(await acceptFriend(prisma, req.user!.id, req.body?.userId));
		} catch (error) {
			return fail(error, res);
		}
	});

	app.post("/friends/decline", authMiddleware, writeLimit, async (req: AuthenticatedRequest, res) => {
		try {
			return res.json(await declineFriend(prisma, req.user!.id, req.body?.userId));
		} catch (error) {
			return fail(error, res);
		}
	});

	app.post("/friends/remove", authMiddleware, writeLimit, async (req: AuthenticatedRequest, res) => {
		try {
			return res.json(await removeFriend(prisma, req.user!.id, req.body?.userId));
		} catch (error) {
			return fail(error, res);
		}
	});

	// The two switches of the friends list: { showOnline?, allowFriendRequests? }.
	app.post("/me/social-settings", authMiddleware, writeLimit, async (req: AuthenticatedRequest, res) => {
		try {
			return res.json({ success: true, social: await setSocialSettings(prisma, req.user!.id, req.body) });
		} catch (error) {
			return fail(error, res);
		}
	});

	// Today's streak reward, once a UTC day, after painting that day.
	app.post("/me/streak/claim", authMiddleware, refuseSuspended, writeLimit, async (req: AuthenticatedRequest, res) => {
		try {
			const result = await claimStreak(prisma, req.user!.id);
			evaluateAchievementsLater(prisma, req.user!.id);
			return res.json(result);
		} catch (error) {
			return fail(error, res);
		}
	});

	// The yearly wrap-up of the caller (?year=2026). Outside the audience of
	// services/wrapped.ts the route answers 404, as an unknown one does.
	app.get("/me/wrapped", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			if (!maySeeWrapped(req.user!.role)) return notFound(res);
			const year = wrappedYear(req.query["year"]);
			if (year === null) {
				return res.status(HTTP_STATUS.BAD_REQUEST)
					.json(createErrorResponse("Bad Request", HTTP_STATUS.BAD_REQUEST));
			}
			return res.json(await wrappedFor(prisma, req.user!.id, year));
		} catch (error) {
			return fail(error, res);
		}
	});
}
