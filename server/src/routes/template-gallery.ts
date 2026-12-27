import { App, Response } from "@tinyhttp/app";
import { prisma } from "../config/database.js";
import { authMiddleware } from "../middleware/auth.js";
import { linkedForSocial } from "../middleware/linked.js";
import { logModAction } from "../services/moderation-log.js";
import { NotificationService } from "../services/notification.js";
import { rateLimiter } from "../services/rate-limiter.js";
import {
	countImport,
	GALLERY_LIMITS,
	GALLERY_NOT_FOUND,
	GALLERY_REPORT_NOTES_MAX,
	GALLERY_SUSPENDED,
	galleryEntryLocation,
	GalleryError,
	getGalleryEntry,
	listGallery,
	listOwnGallery,
	normalizeGalleryText,
	parseGalleryQuery,
	publishTemplate
} from "../services/template-gallery.js";
import { ReportRejectedError, TicketService } from "../services/ticket.js";
import { AuthenticatedRequest, BanReason } from "../types/index.js";
import { isStaffRole } from "../utils/roles.js";

/**
 * The public template gallery (services/template-gallery.ts). Reading is
 * public; publishing, importing, reporting and deleting need a session.
 * Public answers name the author by id and display name only.
 */

/** Publishes per account in GALLERY_PUBLISH_WINDOW_MS. */
export const GALLERY_PUBLISH_LIMIT = 5;
export const GALLERY_PUBLISH_WINDOW_MS = 60 * 60 * 1000;
/** Imports, reports and deletes per account in GALLERY_WRITE_WINDOW_MS. */
export const GALLERY_WRITE_LIMIT = 60;
export const GALLERY_WRITE_WINDOW_MS = 60_000;
export const GALLERY_RATE_LIMITED = "Too many gallery changes. Please try again later.";
export const GALLERY_REMOVED_TITLE = "Gallery template removed";

const notificationService = new NotificationService(prisma);
const ticketService = new TicketService(prisma);

function entryIdOf(req: AuthenticatedRequest): number | null {
	const raw = req.params["id"] ?? "";
	return /^\d{1,9}$/.test(raw) ? Number(raw) : null;
}

function notFound(res: Response) {
	return res.status(404)
		.json({ error: GALLERY_NOT_FOUND, status: 404 });
}

function answerError(error: unknown, res: Response, what: string) {
	if (error instanceof GalleryError || error instanceof ReportRejectedError) {
		return res.status(error.status)
			.json({ error: error.message, status: error.status });
	}
	console.error(`Error ${what}:`, error);
	return res.status(500)
		.json({ error: "Internal Server Error", status: 500 });
}

/** False (and a 429 answer) when the account has used up the writes of `scope`. */
function writeAllowed(req: AuthenticatedRequest, res: Response, scope: string, limit = GALLERY_WRITE_LIMIT, windowMs = GALLERY_WRITE_WINDOW_MS): boolean {
	const result = rateLimiter.checkRateLimit(String(req.user!.id), limit, windowMs, scope);
	if (!result.allowed) {
		res.status(429)
			.json({ error: GALLERY_RATE_LIMITED, status: 429 });
	}
	return result.allowed;
}

/** False (and a 403 answer) for a banned or timed-out account. */
function notSuspended(req: AuthenticatedRequest, res: Response): boolean {
	if (req.user!.suspended !== false) {
		res.status(403)
			.json({ error: GALLERY_SUSPENDED, status: 403 });
		return false;
	}
	return true;
}

/** Sends a stored PNG with an ETag; 304 when the client has it. */
function sendPng(req: AuthenticatedRequest, res: Response, bytes: Uint8Array, hash: string, kind: string) {
	const etag = `"${kind}-${hash}"`;
	res.setHeader("ETag", etag);
	res.setHeader("Cache-Control", "public, max-age=3600");
	res.setHeader("X-Content-Type-Options", "nosniff");
	if (req.headers["if-none-match"] === etag) {
		return res.status(304)
			.end();
	}
	res.setHeader("Content-Type", "image/png");
	return res.send(Buffer.from(bytes));
}

export default function (app: App) {
	app.get("/gallery", async (req, res) => {
		try {
			const page = await listGallery(prisma, parseGalleryQuery(req.query as Record<string, unknown>));
			return res.json({ ...page, limits: GALLERY_LIMITS });
		} catch (error) {
			return answerError(error, res, "listing the gallery");
		}
	});

	// Before /gallery/:id.
	app.get("/gallery/mine", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			return res.json({ entries: await listOwnGallery(prisma, req.user!.id), limits: GALLERY_LIMITS });
		} catch (error) {
			return answerError(error, res, "listing own gallery entries");
		}
	});

	app.get("/gallery/:id", async (req, res) => {
		try {
			const id = entryIdOf(req);
			const entry = id === null ? null : await getGalleryEntry(prisma, id);
			return entry ? res.json({ entry }) : notFound(res);
		} catch (error) {
			return answerError(error, res, "reading a gallery entry");
		}
	});

	for (const [file, column] of [["image.png", "image"], ["thumb.png", "thumb"]] as const) {
		app.get(`/gallery/:id/${file}`, async (req, res) => {
			try {
				const id = entryIdOf(req);
				// The visibility rule first (no picture of a removed entry or a banned author).
				const entry = id === null ? null : await getGalleryEntry(prisma, id);
				const row = entry && await prisma.templateGalleryEntry.findUnique({
					where: { id: entry.id },
					select: { image: column === "image", thumb: column === "thumb", imageHash: true }
				});
				const bytes = row?.[column];
				if (!row || !bytes) {
					return notFound(res);
				}
				return sendPng(req, res, bytes, row.imageHash, column);
			} catch (error) {
				return answerError(error, res, "reading a gallery picture");
			}
		});
	}

	app.post("/gallery", authMiddleware, linkedForSocial, async (req: AuthenticatedRequest, res) => {
		try {
			if (!notSuspended(req, res) || !writeAllowed(req, res, "gallery-publish", GALLERY_PUBLISH_LIMIT, GALLERY_PUBLISH_WINDOW_MS)) {
				return;
			}
			const body = (req.body ?? {}) as Record<string, unknown>;
			const templateId = body["templateId"];
			if (typeof templateId !== "number" || !Number.isInteger(templateId) || templateId < 1 || templateId > 2_147_483_647) {
				throw new GalleryError("Invalid templateId");
			}
			const entry = await publishTemplate(prisma, req.user!.id, templateId, normalizeGalleryText(body));
			return res.status(201)
				.json({ entry });
		} catch (error) {
			return answerError(error, res, "publishing a template");
		}
	});

	app.post("/gallery/:id/import", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			if (!writeAllowed(req, res, "gallery-write")) {
				return;
			}
			const id = entryIdOf(req);
			const result = id === null ? null : await countImport(prisma, req.user!.id, id);
			return result ? res.json(result) : notFound(res);
		} catch (error) {
			return answerError(error, res, "counting a gallery import");
		}
	});

	// A report is a ticket about the author: the entry id and title in the
	// notes, the entry picture as the ticket image. The limits of a player
	// report apply (services/ticket.ts).
	app.post("/gallery/:id/report", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			if (!notSuspended(req, res) || !writeAllowed(req, res, "gallery-write")) {
				return;
			}
			const id = entryIdOf(req);
			const entry = id === null ? null : await getGalleryEntry(prisma, id);
			if (!entry) {
				return notFound(res);
			}
			if (entry.author.id === req.user!.id) {
				throw new GalleryError("You cannot report your own template");
			}
			const body = (req.body ?? {}) as Record<string, unknown>;
			const reason = body["reason"] ?? BanReason.InappropriateContent;
			if (typeof reason !== "string" || reason === BanReason.IPList || !Object.values(BanReason)
				.includes(reason as BanReason)) {
				throw new GalleryError("Invalid reason");
			}
			const rawNotes = body["notes"] ?? "";
			if (typeof rawNotes !== "string") {
				throw new GalleryError("Invalid notes");
			}
			const notes = rawNotes.replaceAll(/\s+/gu, " ")
				.trim();
			if ([...notes].length > GALLERY_REPORT_NOTES_MAX || /\p{Cc}/u.test(notes)) {
				throw new GalleryError(`Notes must be at most ${GALLERY_REPORT_NOTES_MAX} characters`);
			}
			const picture = await prisma.templateGalleryEntry.findUnique({ where: { id: entry.id }, select: { image: true } });
			if (!picture) {
				return notFound(res);
			}
			await ticketService.reportUser({
				reportingUserId: req.user!.id,
				reportedUserId: entry.author.id,
				...galleryEntryLocation(entry),
				zoom: 15,
				place: false,
				reason: reason as BanReason,
				notes: `Gallery template #${entry.id} "${entry.title}"${notes === "" ? "" : `: ${notes}`}`,
				image: { buffer: Buffer.from(picture.image) } as Express.Multer.File
			}, { playerLimits: true });
			return res.json({ success: true });
		} catch (error) {
			return answerError(error, res, "reporting a gallery entry");
		}
	});

	// The author deletes the entry for good. Staff take an entry of someone
	// else down: the row stays with removedBy, the action is logged and the
	// author is told (without the name of the staff member).
	app.delete("/gallery/:id", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			if (!writeAllowed(req, res, "gallery-write")) {
				return;
			}
			const id = entryIdOf(req);
			const entry = id === null
				? null
				: await prisma.templateGalleryEntry.findUnique({ where: { id }, select: { id: true, userId: true, title: true, removedBy: true } });
			if (!entry) {
				return notFound(res);
			}
			const actor = req.user!;
			if (entry.userId === actor.id) {
				await prisma.$transaction([
					prisma.templateGalleryImport.deleteMany({ where: { entryId: entry.id } }),
					prisma.templateGalleryEntry.deleteMany({ where: { id: entry.id, userId: actor.id } })
				]);
				return res.json({ success: true });
			}
			if (!isStaffRole(actor.role) || actor.suspended !== false) {
				// An entry of someone else does not say whether it exists.
				return entry.removedBy === null
					? res.status(403)
						.json({ error: "Forbidden", status: 403 })
					: notFound(res);
			}
			const removed = await prisma.templateGalleryEntry.updateMany({
				where: { id: entry.id, removedBy: null },
				data: { removedBy: actor.id, removedAt: new Date() }
			});
			if (removed.count === 0) {
				return notFound(res);
			}
			await logModAction(prisma, {
				actorId: actor.id,
				action: "gallery-remove",
				targetUserId: entry.userId,
				details: { entryId: entry.id, title: entry.title }
			});
			try {
				await notificationService.create(entry.userId, "info", GALLERY_REMOVED_TITLE, `Your gallery template "${entry.title}" was removed by the moderation team.`);
			} catch (error) {
				console.error("Error notifying the author of a removed gallery entry:", error);
			}
			return res.json({ success: true });
		} catch (error) {
			return answerError(error, res, "deleting a gallery entry");
		}
	});
}
