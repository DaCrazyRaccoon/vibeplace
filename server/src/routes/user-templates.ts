import { App, Response } from "@tinyhttp/app";
import { Prisma } from "@prisma/client";
import { prisma } from "../config/database.js";
import { authMiddleware } from "../middleware/auth.js";
import { rateLimiter } from "../services/rate-limiter.js";
import {
	type DecodedTemplateImage,
	decodeTemplateImage,
	MAX_TEMPLATES_PER_USER,
	normalizeTemplateInput,
	parseDisabled,
	TEMPLATE_LIMITS,
	TemplateInputError
} from "../services/user-templates.js";
import { AuthenticatedRequest } from "../types/index.js";
import templateGallery from "./template-gallery.js";

/**
 * Templates saved to the account (services/user-templates.ts). Every route
 * needs a session and only ever reads or changes the caller's own rows; a
 * template of another account answers like one that does not exist. A
 * suspended account keeps its templates and may manage them, like its
 * favourite locations.
 */

/** Creates and changes per account in TEMPLATE_WRITE_WINDOW_MS. */
export const TEMPLATE_WRITE_LIMIT = 60;
export const TEMPLATE_WRITE_WINDOW_MS = 60_000;

export const TEMPLATE_NOT_FOUND = "Template not found";
export const TEMPLATE_LIMIT_REACHED = `Template limit reached (max ${MAX_TEMPLATES_PER_USER})`;
export const TEMPLATE_RATE_LIMITED = "Too many template changes. Please try again later.";

/** Every column but the picture. */
const META = {
	id: true,
	name: true,
	imageHash: true,
	imageMime: true,
	naturalW: true,
	naturalH: true,
	gx: true,
	gy: true,
	w: true,
	h: true,
	opacity: true,
	visible: true,
	locked: true,
	aspectLock: true,
	easyPaint: true,
	disabled: true,
	sortOrder: true,
	updatedAt: true
} as const satisfies Prisma.UserTemplateSelect;

type MetaRow = Prisma.UserTemplateGetPayload<{ select: typeof META }>;

function toMeta(row: MetaRow) {
	return {
		...row,
		disabled: parseDisabled(row.disabled),
		updatedAt: row.updatedAt.toISOString()
	};
}

/** The picture columns of a decoded picture. */
function imageColumns(image: DecodedTemplateImage) {
	return {
		imageMime: image.mime,
		image: new Uint8Array(image.bytes),
		imageHash: image.hash,
		naturalW: image.naturalW,
		naturalH: image.naturalH
	};
}

/** The id of the path, or null when it is not a row id. */
function templateIdOf(req: AuthenticatedRequest): number | null {
	const raw = req.params["id"] ?? "";
	return /^\d{1,9}$/.test(raw) ? Number(raw) : null;
}

function notFound(res: Response) {
	return res.status(404)
		.json({ error: TEMPLATE_NOT_FOUND, status: 404 });
}

function answerError(error: unknown, res: Response, what: string) {
	if (error instanceof TemplateInputError) {
		return res.status(error.status)
			.json({ error: error.message, status: error.status });
	}
	console.error(`Error ${what}:`, error);
	return res.status(500)
		.json({ error: "Internal Server Error", status: 500 });
}

/** False (and a 429 answer) when the account has used up its writes. */
function writeAllowed(req: AuthenticatedRequest, res: Response): boolean {
	const limit = rateLimiter.checkRateLimit(String(req.user!.id), TEMPLATE_WRITE_LIMIT, TEMPLATE_WRITE_WINDOW_MS, "me-templates");
	if (!limit.allowed) {
		res.status(429)
			.json({ error: TEMPLATE_RATE_LIMITED, status: 429 });
	}
	return limit.allowed;
}

export default function (app: App) {
	// The public gallery of published templates.
	templateGallery(app);

	app.get("/me/templates", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const rows = await prisma.userTemplate.findMany({
				where: { userId: req.user!.id },
				select: META,
				orderBy: [{ sortOrder: "asc" }, { id: "asc" }]
			});
			return res.json({ templates: rows.map(row => toMeta(row)), limits: TEMPLATE_LIMITS });
		} catch (error) {
			return answerError(error, res, "listing templates");
		}
	});

	// The picture as it was sent. Never a document the browser opens: the
	// stored type with nosniff, as a download. The client asks with ?h=<hash>
	// so a changed picture has a new address; the server does not read it.
	app.get("/me/templates/:id/image", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const id = templateIdOf(req);
			const row = id === null
				? null
				: await prisma.userTemplate.findFirst({
					where: { id, userId: req.user!.id },
					select: { image: true, imageMime: true }
				});
			if (!row) {
				return notFound(res);
			}
			res.setHeader("Content-Type", row.imageMime);
			res.setHeader("X-Content-Type-Options", "nosniff");
			res.setHeader("Content-Disposition", "attachment");
			res.setHeader("Cache-Control", "private, max-age=31536000, immutable");
			return res.send(Buffer.from(row.image));
		} catch (error) {
			return answerError(error, res, "reading a template image");
		}
	});

	app.post("/me/templates", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			if (!writeAllowed(req, res)) {
				return;
			}
			const userId = req.user!.id;
			const fields = normalizeTemplateInput(req.body);
			const image = await decodeTemplateImage((req.body as Record<string, unknown>)["image"]);

			// Count and insert under the user's row lock, like the favourite
			// locations: parallel requests cannot pass the cap together.
			const outcome = await prisma.$transaction(async (tx) => {
				const [user] = await tx.$queryRaw<{ id: number }[]>(
					Prisma.sql`SELECT id FROM User WHERE id = ${userId} LIMIT 1 FOR UPDATE`
				);
				if (!user) return "no-user" as const;
				const count = await tx.userTemplate.count({ where: { userId } });
				if (count >= MAX_TEMPLATES_PER_USER) return "full" as const;
				return tx.userTemplate.create({
					data: {
						userId,
						...fields,
						...imageColumns(image)
					},
					select: META
				});
			}, { isolationLevel: "ReadCommitted" });

			if (outcome === "no-user") {
				return res.status(404)
					.json({ error: "User not found", status: 404 });
			}
			if (outcome === "full") {
				return res.status(409)
					.json({ error: TEMPLATE_LIMIT_REACHED, status: 409 });
			}
			return res.status(201)
				.json({ template: toMeta(outcome) });
		} catch (error) {
			return answerError(error, res, "creating a template");
		}
	});

	app.put("/me/templates/:id", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			if (!writeAllowed(req, res)) {
				return;
			}
			const userId = req.user!.id;
			const id = templateIdOf(req);
			const current = id === null
				? null
				: await prisma.userTemplate.findFirst({
					where: { id, userId },
					select: { gy: true, w: true, h: true }
				});
			if (id === null || !current) {
				return notFound(res);
			}

			const body = (req.body ?? {}) as Record<string, unknown>;
			const fields = normalizeTemplateInput(body, current);
			const image = body["image"] === undefined ? null : await decodeTemplateImage(body["image"]);

			const row = await prisma.userTemplate.update({
				where: { id, userId },
				data: {
					...fields,
					...(image ? imageColumns(image) : {})
				},
				select: META
			});
			return res.json({ template: toMeta(row) });
		} catch (error) {
			// Deleted between the read and the change.
			if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025") {
				return notFound(res);
			}
			return answerError(error, res, "updating a template");
		}
	});

	app.delete("/me/templates/:id", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const id = templateIdOf(req);
			const deleted = id === null
				? { count: 0 }
				: await prisma.userTemplate.deleteMany({ where: { id, userId: req.user!.id } });
			if (deleted.count === 0) {
				return notFound(res);
			}
			return res.json({ success: true });
		} catch (error) {
			return answerError(error, res, "deleting a template");
		}
	});
}
