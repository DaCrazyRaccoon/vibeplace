import { App, NextFunction, Request, Response } from "@tinyhttp/app";
import { prisma } from "../config/database.js";
import { publicSnapshots } from "../services/archive.js";
import { HISTORY_DEFAULT_LIMIT, HISTORY_MAX_LIMIT, listHistory } from "../services/event-history.js";
import { getActiveEvents } from "../services/game-event.js";
import { publicEventView } from "../services/game-event-types.js";
import { getHeatmap, HEATMAP_WINDOWS, isHeatmapWindow } from "../services/heatmap.js";
import { leaderboardService } from "../services/leaderboard.js";
import { rateLimiter } from "../services/rate-limiter.js";
import { getStatusSummary, knownIssues } from "../services/uptime.js";

/**
 * The public read API: a small, stable, documented set of read-only JSON
 * endpoints for bots, overlays and fan sites. No account, no key; any site may
 * call it from a browser (CORS *). Each address gets PUBLIC_API_PER_MINUTE
 * requests a minute across all of it. Nothing here names who painted a pixel,
 * and a blind event's pixels stay hidden (the tile images already hide them).
 * The website's own routes may change; these keep their shape within v1.
 * Public URLs start with /api/v1; app.ts strips /api before routing, so the
 * routes below are /v1.
 */

export const PUBLIC_API_PER_MINUTE = 60;
const MODES = new Set(["today", "week", "month", "all-time"]);
const BOARDS = new Set(["player", "alliance", "country"]);

const ENDPOINTS = [
	{ path: "/api/v1/status", about: "Whether the game is up, recent uptime and known issues" },
	{ path: "/api/v1/events/active", about: "Events running now, with their area and rules" },
	{ path: "/api/v1/events/history?limit=20&before=<ISO date>", about: "Ended events, newest first" },
	{ path: "/api/v1/leaderboard/{player|alliance|country}/{today|week|month|all-time}", about: "Top 50 by pixels painted" },
	{ path: "/api/v1/heatmap?window={1h|24h|7d}", about: "Pixels painted per 100 × 100 cell" },
	{ path: "/api/v1/archive/snapshots", about: "Saved daily pictures of the canvas" },
	{ path: "/files/s0/tiles/{x}/{y}.png", about: "A 1000 × 1000 tile of the canvas, x and y from 0 to 2047 (an image, not JSON)" }
];

function fail(res: Response, status: number, error: string) {
	return res.status(status)
		.json({ error, status });
}

/** CORS for any site, and the shared per-address limit. */
function gate(req: Request, res: Response, next?: NextFunction) {
	res.setHeader("Access-Control-Allow-Origin", "*");
	res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
	const limit = rateLimiter.checkRateLimit(req.ip ?? "unknown", PUBLIC_API_PER_MINUTE, 60_000, "public-api");
	res.setHeader("X-RateLimit-Limit", String(PUBLIC_API_PER_MINUTE));
	if (!limit.allowed) return fail(res, 429, `Too many requests: ${PUBLIC_API_PER_MINUTE} a minute per address`);
	return next?.();
}

async function run(res: Response, what: string, work: () => Promise<unknown>, cacheSeconds: number) {
	try {
		const body = await work();
		res.setHeader("Cache-Control", `public, max-age=${cacheSeconds}`);
		return res.json(body);
	} catch (error) {
		console.error(`Error in the public API (${what}):`, error);
		return fail(res, 500, "Internal Server Error");
	}
}

export default function (app: App) {
	app.options("/v1/*", (_req, res) => {
		res.setHeader("Access-Control-Allow-Origin", "*");
		res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
		res.setHeader("Access-Control-Max-Age", "86400");
		return res.status(204)
			.end();
	});

	app.get("/v1", gate, (_req, res) => {
		res.setHeader("Cache-Control", "public, max-age=3600");
		return res.json({ version: 1, limitPerMinute: PUBLIC_API_PER_MINUTE, endpoints: ENDPOINTS });
	});

	app.get("/v1/status", gate, (_req, res) => run(res, "status", async () => ({ ...await getStatusSummary(prisma), knownIssues: await knownIssues(prisma) }), 30));

	app.get("/v1/events/active", gate, (_req, res) => run(res, "active events", async () => {
		const events = await getActiveEvents(prisma);
		return {
			events: events.map(event => ({
				id: event.id,
				title: event.title,
				message: event.message,
				type: event.type,
				rewardDroplets: event.rewardDroplets,
				startsAt: event.startsAt,
				endsAt: event.endsAt,
				...publicEventView(event)
			}))
		};
	}, 30));

	app.get("/v1/events/history", gate, (req, res) => {
		const rawBefore = req.query["before"];
		const rawLimit = req.query["limit"];
		const before = rawBefore === undefined ? null : new Date(String(rawBefore));
		const limit = rawLimit === undefined ? HISTORY_DEFAULT_LIMIT : Number(rawLimit);
		if ((before && Number.isNaN(before.getTime())) || !Number.isInteger(limit) || limit < 1 || limit > HISTORY_MAX_LIMIT) {
			return fail(res, 400, `limit is 1 to ${HISTORY_MAX_LIMIT}; before is an ISO date`);
		}
		return run(res, "event history", () => listHistory(prisma, before, limit), 60);
	});

	app.get("/v1/leaderboard/:board/:mode", gate, (req, res) => {
		const { board, mode } = req.params as { board: string; mode: string };
		if (!BOARDS.has(board)) return fail(res, 400, "board is player, alliance or country");
		if (!MODES.has(mode)) return fail(res, 400, "mode is today, week, month or all-time");
		return run(res, "leaderboard", () => leaderboardService.getLeaderboard(board as "player", mode as "today", undefined, 50), 60);
	});

	app.get("/v1/heatmap", gate, (req, res) => {
		const window = req.query["window"] ?? "24h";
		if (!isHeatmapWindow(window)) return fail(res, 400, "window is 1h, 24h or 7d");
		return run(res, "heatmap", () => getHeatmap(prisma, window), HEATMAP_WINDOWS[window].cacheMs / 1000);
	});

	app.get("/v1/archive/snapshots", gate, (_req, res) => run(res, "archive", async () => ({ snapshots: await publicSnapshots() }), 300));
}
