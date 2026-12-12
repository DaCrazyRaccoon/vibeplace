import { createReadStream } from "node:fs";
import { SESSION_COOKIE } from "../config/session-cookie.js";
import { App, Request, Response } from "@tinyhttp/app";
import { prisma } from "../config/database.js";
import { authMiddleware } from "../middleware/auth.js";
import { adminMiddleware } from "./admin.js";
import {
	HISTORY_DEFAULT_LIMIT,
	HISTORY_MAX_LIMIT,
	historyDetail,
	listHistory,
	liveLeaderboard,
	looksLikeMp4,
	MAX_TIMELAPSE_BYTES,
	saveTimelapse,
	timelapseInfo,
	timelapsePath
} from "../services/event-history.js";
import { castVote, closePoll, createPoll, deletePoll, listPolls, listPollsForAdmin, optionImage, POLL_IMAGE_MAX_BYTES, PollError, storeOptionImage } from "../services/event-poll.js";
import { deleteEndedEvent } from "../services/game-event.js";
import { logModAction } from "../services/moderation-log.js";
import { rateLimiter } from "../services/rate-limiter.js";
import { AuthenticatedRequest } from "../types/index.js";

/**
 * Events extra: past events (list, detail, final picture, timelapse file),
 * the leaderboard of a running event and the template polls. See
 * protocol-spa-patch.md, section "Events extra".
 */

const MAX_ID = 2 ** 31 - 1;

function idParam(value: unknown): number | null {
	const n = Number(value);
	return typeof value === "string" && /^\d{1,10}$/.test(value) && n >= 1 && n <= MAX_ID ? n : null;
}

const notFound = (res: Response, error = "Not Found") => res.status(404)
	.json({ error, status: 404 });

function serverError(res: Response, what: string, error: unknown) {
	console.error(`[Events] ${what} failed:`, error);
	return res.status(500)
		.json({ error: "Internal Server Error", status: 500 });
}

function pollError(res: Response, what: string, error: unknown) {
	if (error instanceof PollError) {
		return res.status(error.status)
			.json({ error: error.message, status: error.status });
	}
	return serverError(res, what, error);
}

/**
 * The signed-in account of a public route, or null for a visitor: the
 * session check of authMiddleware, with its 401 read as "nobody".
 */
function viewerId(req: AuthenticatedRequest): Promise<number | null> {
	return new Promise((resolve) => {
		if (!req.cookies?.[SESSION_COOKIE]) return resolve(null);
		const refused = {
			status: () => refused,
			json: () => {
				resolve(null);
				return refused;
			}
		};
		void authMiddleware(req, refused as unknown as Response, () => resolve(req.user?.id ?? null));
	});
}

/** Reads a request body as bytes, up to `limit`; null when it is larger. */
function readBody(req: Request, limit: number): Promise<Buffer | null> {
	return new Promise((resolve, reject) => {
		const chunks: Buffer[] = [];
		let size = 0;
		let over = false;
		req.on("data", (chunk: Buffer) => {
			if (over) return;
			size += chunk.length;
			if (size > limit) {
				over = true;
				chunks.length = 0;
				return;
			}
			chunks.push(chunk);
		});
		req.on("end", () => resolve(over ? null : Buffer.concat(chunks)));
		req.on("error", reject);
	});
}

const contentTypeOf = (req: Request) => (req.get("content-type") as string | undefined)?.split(";")
	.at(0)
	?.trim()
	.toLowerCase() ?? "";

/** True when the request already holds this version (If-None-Match). */
function notModified(req: Request, res: Response, etag: string): boolean {
	res.setHeader("ETag", etag);
	const sent = req.get("if-none-match") as string | undefined;
	return sent !== undefined && sent.split(",")
		.some(tag => tag.trim()
			.replace(/^W\//, "") === etag);
}

/** A file name from a title: letters and digits joined by dashes; `fallback` when nothing is left. */
function fileName(title: string, fallback: string): string {
	const slug = title.normalize("NFKD")
		.replaceAll(/\p{M}+/gu, "")
		.replaceAll(/[^\dA-Za-z]+/g, "-")
		.replaceAll(/^-+|-+$/g, "")
		.slice(0, 60);
	return slug || fallback;
}

const IMMUTABLE = "public, max-age=31536000, immutable";

/**
 * POST /bot/events/:id/timelapse (registered in routes/bot.ts behind the bot
 * key): the raw MP4 of an ended event's timelapse. A second upload replaces
 * the file.
 */
export async function uploadTimelapse(req: Request, res: Response) {
	try {
		const id = idParam(req.params["id"]);
		const event = id === null ? null : await prisma.gameEvent.findUnique({ where: { id }, select: { endedAt: true } });
		if (id === null || !event) return notFound(res, "Event not found");
		if (!event.endedAt) {
			return res.status(409)
				.json({ error: "This event has not ended", status: 409 });
		}
		if (contentTypeOf(req) !== "video/mp4") {
			return res.status(415)
				.json({ error: "Send the video as video/mp4", status: 415 });
		}
		// A larger body is read to its end and dropped, so the sender gets the answer and not a reset.
		const body = await readBody(req, MAX_TIMELAPSE_BYTES);
		if (!body) {
			return res.status(413)
				.json({ error: "The video is too large (max 25 MiB)", status: 413 });
		}
		if (!looksLikeMp4(body)) {
			return res.status(400)
				.json({ error: "That is not an MP4 video", status: 400 });
		}
		await saveTimelapse(id, body);
		return res.json({ ok: true });
	} catch (error) {
		return serverError(res, "timelapse upload", error);
	}
}

export default function (app: App) {
	/* ---------------- Past events ---------------- */

	app.get("/event/history", async (req, res) => {
		try {
			const rawBefore = req.query["before"];
			const rawLimit = req.query["limit"];
			const before = rawBefore === undefined ? null : new Date(String(rawBefore));
			const limit = rawLimit === undefined ? HISTORY_DEFAULT_LIMIT : Number(rawLimit);
			if ((before && Number.isNaN(before.getTime())) || !Number.isInteger(limit) || limit < 1 || limit > HISTORY_MAX_LIMIT) {
				return res.status(400)
					.json({ error: "Bad Request", status: 400 });
			}
			const page = await listHistory(prisma, before, limit);
			res.setHeader("Cache-Control", "public, max-age=30");
			return res.json(page);
		} catch (error) {
			return serverError(res, "history", error);
		}
	});

	app.get("/event/history/:id", async (req: AuthenticatedRequest, res) => {
		try {
			const id = idParam(req.params["id"]);
			const viewer = await viewerId(req);
			const detail = id === null ? null : await historyDetail(prisma, id, viewer);
			if (!detail) return notFound(res, "Event not found");
			// The answer of a signed-in player holds their own row.
			res.setHeader("Cache-Control", viewer === null ? "public, max-age=30" : "private, no-cache");
			return res.json(detail);
		} catch (error) {
			return serverError(res, "history detail", error);
		}
	});

	app.get("/event/history/:id/image.png", async (req, res) => {
		try {
			const id = idParam(req.params["id"]);
			const meta = id === null ? null : await prisma.gameEventImage.findUnique({ where: { eventId: id }, select: { hash: true } });
			if (id === null || !meta) return notFound(res);
			// With the version in the address (?v=) the picture never changes.
			res.setHeader("Cache-Control", req.query["v"] === undefined ? "public, max-age=300" : IMMUTABLE);
			if (notModified(req, res, `"${meta.hash}"`)) {
				return res.status(304)
					.end();
			}
			const row = await prisma.gameEventImage.findUnique({ where: { eventId: id }, select: { image: true } });
			if (!row) return notFound(res);
			res.setHeader("Content-Type", "image/png");
			return res.send(Buffer.from(row.image));
		} catch (error) {
			return serverError(res, "event image", error);
		}
	});

	/** The timelapse video. Range requests are answered, so a player can seek. */
	app.get("/files/events/:id/timelapse.mp4", async (req, res) => {
		try {
			const id = idParam(req.params["id"]);
			const info = id === null ? null : await timelapseInfo(id);
			if (id === null || !info) return notFound(res);
			const etag = `"${info.size.toString(36)}-${Math.floor(info.mtimeMs)
				.toString(36)}"`;
			res.setHeader("Accept-Ranges", "bytes");
			res.setHeader("Cache-Control", req.query["v"] === undefined ? "public, max-age=300" : IMMUTABLE);
			if (req.query["download"] === "1") {
				const event = await prisma.gameEvent.findUnique({ where: { id }, select: { title: true } });
				res.setHeader("Content-Disposition", `attachment; filename="${fileName(event?.title ?? "", `event-${id}`)}-timelapse.mp4"`);
			}
			const range = req.get("range") as string | undefined;
			if (range === undefined && notModified(req, res, etag)) {
				return res.status(304)
					.end();
			}
			res.setHeader("ETag", etag);
			res.setHeader("Content-Type", "video/mp4");
			let start = 0;
			let end = info.size - 1;
			if (range !== undefined) {
				// One range: "bytes=a-b", "bytes=a-" or "bytes=-n" (the last n bytes).
				const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
				const from = match?.[1] ?? "";
				const to = match?.[2] ?? "";
				if (!match || (from === "" && to === "")) {
					start = -1;
				} else if (from === "") {
					start = Math.max(0, info.size - Number(to));
				} else {
					start = Number(from);
					if (to !== "") end = Math.min(end, Number(to));
				}
				if (start < 0 || start > end || start >= info.size) {
					res.setHeader("Content-Range", `bytes */${info.size}`);
					return res.status(416)
						.end();
				}
				res.status(206);
				res.setHeader("Content-Range", `bytes ${start}-${end}/${info.size}`);
			}
			res.setHeader("Content-Length", String(end - start + 1));
			const stream = createReadStream(timelapsePath(id), { start, end });
			stream.on("error", (error) => {
				console.error("[Events] timelapse read failed:", error);
				res.destroy();
			});
			return stream.pipe(res);
		} catch (error) {
			return serverError(res, "timelapse", error);
		}
	});

	/** The leaderboard of a running event: the first 50 players, kept 30 s on the server. */
	app.get("/event/:id/leaderboard", async (req: AuthenticatedRequest, res) => {
		try {
			const id = idParam(req.params["id"]);
			const viewer = await viewerId(req);
			const board = id === null ? null : await liveLeaderboard(prisma, id, viewer);
			if (!board) return notFound(res, "This event is not running");
			res.setHeader("Cache-Control", viewer === null ? "public, max-age=30" : "private, no-cache");
			return res.json(board);
		} catch (error) {
			return serverError(res, "event leaderboard", error);
		}
	});

	/** Admin: remove an ended event from the history, with its picture and video. */
	app.post("/admin/game-events/:id/delete", authMiddleware, adminMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const id = idParam(req.params["id"]);
			const event = id === null ? null : await prisma.gameEvent.findUnique({ where: { id }, select: { endedAt: true } });
			if (id === null || !event) return notFound(res, "Event not found");
			if (!event.endedAt) {
				return res.status(400)
					.json({ error: "End the event before deleting it", status: 400 });
			}
			const removed = await deleteEndedEvent(prisma, id);
			if (!removed) return notFound(res, "Event not found");
			void logModAction(prisma, { actorId: req.user!.id, action: "event-delete", details: { eventId: id, title: removed.title } });
			return res.json({ success: true });
		} catch (error) {
			return serverError(res, "event delete", error);
		}
	});

	/* ---------------- Template polls ---------------- */

	app.get("/event/polls", async (req: AuthenticatedRequest, res) => {
		try {
			return res.json(await listPolls(prisma, await viewerId(req)));
		} catch (error) {
			return serverError(res, "polls", error);
		}
	});

	app.get("/event/polls/:pollId/options/:optionId/image.png", async (req, res) => {
		try {
			const pollId = idParam(req.params["pollId"]);
			const optionId = idParam(req.params["optionId"]);
			const option = pollId === null || optionId === null ? null : await optionImage(prisma, pollId, optionId);
			if (!option) return notFound(res);
			// An option's picture never changes; a deleted poll's address is never used again.
			res.setHeader("Cache-Control", IMMUTABLE);
			if (req.query["download"] === "1") {
				res.setHeader("Content-Disposition", `attachment; filename="${fileName(option.title, `option-${optionId}`)}.png"`);
			}
			if (notModified(req, res, `"${option.hash}"`)) {
				return res.status(304)
					.end();
			}
			res.setHeader("Content-Type", "image/png");
			return res.send(option.image);
		} catch (error) {
			return serverError(res, "poll image", error);
		}
	});

	app.post("/event/polls/:pollId/vote", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const pollId = idParam(req.params["pollId"]);
			if (pollId === null) return notFound(res, "Poll not found");
			if (!rateLimiter.checkRateLimit(String(req.user!.id), 20, 60_000, "event-poll-vote").allowed) {
				return res.status(429)
					.json({ error: "Too many votes. Wait a minute.", status: 429 });
			}
			await castVote(prisma, req.user!.id, pollId, req.body?.optionId);
			return res.json({ success: true });
		} catch (error) {
			return pollError(res, "vote", error);
		}
	});

	app.get("/admin/event-polls", authMiddleware, adminMiddleware, async (_req, res) => {
		try {
			return res.json({ polls: await listPollsForAdmin(prisma) });
		} catch (error) {
			return serverError(res, "admin polls", error);
		}
	});

	/** Admin: upload the PNG of one option (body: the file, image/png). Answers the `imageId` a new poll names. */
	app.post("/admin/event-polls/images", authMiddleware, adminMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			if (contentTypeOf(req) !== "image/png") {
				return res.status(400)
					.json({ error: "The picture must be a PNG", status: 400 });
			}
			const body = await readBody(req, POLL_IMAGE_MAX_BYTES);
			if (!body) {
				return res.status(413)
					.json({ error: `The picture is too large (max ${POLL_IMAGE_MAX_BYTES / 1024} KiB)`, status: 413 });
			}
			return res.json({ success: true, ...await storeOptionImage(prisma, body) });
		} catch (error) {
			return pollError(res, "poll image upload", error);
		}
	});

	app.post("/admin/event-polls", authMiddleware, adminMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const title: unknown = req.body?.title;
			const id = await createPoll(prisma, req.user!.id, { title, closesAt: req.body?.closesAt, options: req.body?.options });
			void logModAction(prisma, { actorId: req.user!.id, action: "event-poll", details: { op: "create", pollId: id, title } });
			return res.json({ success: true, id });
		} catch (error) {
			return pollError(res, "poll create", error);
		}
	});

	app.post("/admin/event-polls/:pollId/close", authMiddleware, adminMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const pollId = idParam(req.params["pollId"]);
			const poll = pollId === null ? null : await prisma.eventPoll.findUnique({ where: { id: pollId }, select: { title: true } });
			if (pollId === null || !poll) return notFound(res, "Poll not found");
			if (!await closePoll(prisma, pollId)) {
				return res.status(400)
					.json({ error: "This poll is already closed", status: 400 });
			}
			void logModAction(prisma, { actorId: req.user!.id, action: "event-poll", details: { op: "close", pollId, title: poll.title } });
			return res.json({ success: true });
		} catch (error) {
			return serverError(res, "poll close", error);
		}
	});

	app.post("/admin/event-polls/:pollId/delete", authMiddleware, adminMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const pollId = idParam(req.params["pollId"]);
			const removed = pollId === null ? null : await deletePoll(prisma, pollId);
			if (pollId === null || !removed) return notFound(res, "Poll not found");
			void logModAction(prisma, { actorId: req.user!.id, action: "event-poll", details: { op: "delete", pollId, title: removed.title } });
			return res.json({ success: true });
		} catch (error) {
			return serverError(res, "poll delete", error);
		}
	});
}
