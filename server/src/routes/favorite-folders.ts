import { App, Response } from "@tinyhttp/app";
import { Prisma } from "@prisma/client";
import { prisma } from "../config/database.js";
import { authMiddleware } from "../middleware/auth.js";
import { rateLimiter } from "../services/rate-limiter.js";
import { AuthenticatedRequest } from "../types/index.js";

/**
 * Folders for favourite locations (table FavoriteFolder and the column
 * FavoriteLocation.folderId, migration 20261214000000_gallery_bookmarks).
 * Every route needs a session and only ever reads or changes the caller's
 * own rows. A suspended account keeps and manages its folders, like its
 * favourites. Folder names are private to the account.
 */

export const MAX_FAVORITE_FOLDERS = 20;
export const FAVORITE_FOLDER_NAME_MAX = 24;
export const FAVORITE_FOLDER_WRITE_LIMIT = 60;
export const FAVORITE_FOLDER_WRITE_WINDOW_MS = 60_000;

export const FOLDER_NOT_FOUND = "Favorite folder not found";
export const FOLDER_LIMIT_REACHED = "Maximum favorite folders reached";
export const FOLDER_RATE_LIMITED = "Too many folder changes. Please try again later.";

const FOLDER = { id: true, name: true, position: true } as const satisfies Prisma.FavoriteFolderSelect;

function fail(res: Response, status: number, error: string) {
	return res.status(status)
		.json({ error, status });
}

/** The folder name: outer spaces go, 1 to 24 whole characters, no control characters. Null when refused. */
export function favoriteFolderName(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const name = value.trim();
	const length = [...name].length;
	return length < 1 || length > FAVORITE_FOLDER_NAME_MAX || /\p{Cc}/u.test(name) ? null : name;
}

function rowId(value: unknown): number | null {
	return typeof value === "number" && Number.isInteger(value) && value > 0 && value <= 2_147_483_647 ? value : null;
}

function writeAllowed(req: AuthenticatedRequest, res: Response): boolean {
	const limit = rateLimiter.checkRateLimit(String(req.user!.id), FAVORITE_FOLDER_WRITE_LIMIT, FAVORITE_FOLDER_WRITE_WINDOW_MS, "favorite-folders");
	if (!limit.allowed) {
		fail(res, 429, FOLDER_RATE_LIMITED);
	}
	return limit.allowed;
}

type Handler = (req: AuthenticatedRequest, res: Response, userId: number, body: Record<string, unknown>) => Promise<unknown>;

/** Session, rate limit and the 500 answer around a folder write. */
function write(what: string, handler: Handler) {
	return async (req: AuthenticatedRequest, res: Response) => {
		try {
			if (!writeAllowed(req, res)) {
				return;
			}
			const body = typeof req.body === "object" && req.body !== null ? req.body as Record<string, unknown> : {};
			return await handler(req, res, req.user!.id, body);
		} catch (error) {
			console.error(`Error ${what}:`, error);
			return fail(res, 500, "Internal Server Error");
		}
	};
}

export default function (app: App) {
	app.post("/favorite-folder", authMiddleware, write("creating a favorite folder", async (_req, res, userId, body) => {
		const name = favoriteFolderName(body["name"]);
		if (name === null) {
			return fail(res, 400, "Invalid folder name");
		}
		// Count and insert under the user's row lock, like the favourites.
		const outcome = await prisma.$transaction(async (tx) => {
			const [user] = await tx.$queryRaw<{ id: number }[]>(Prisma.sql`SELECT id FROM User WHERE id = ${userId} LIMIT 1 FOR UPDATE`);
			if (!user) return "no-user" as const;
			const folders = await tx.favoriteFolder.findMany({ where: { userId }, select: { position: true } });
			if (folders.length >= MAX_FAVORITE_FOLDERS) return "full" as const;
			const position = Math.max(0, ...folders.map(folder => folder.position + 1));
			return tx.favoriteFolder.create({ data: { userId, name, position }, select: FOLDER });
		}, { isolationLevel: "ReadCommitted" });
		if (outcome === "no-user") {
			return fail(res, 404, "User not found");
		}
		if (outcome === "full") {
			return fail(res, 403, FOLDER_LIMIT_REACHED);
		}
		return res.json({ success: true, folder: outcome });
	}));

	app.post("/favorite-folder/rename", authMiddleware, write("renaming a favorite folder", async (_req, res, userId, body) => {
		const id = rowId(body["id"]);
		const name = favoriteFolderName(body["name"]);
		if (id === null) {
			return fail(res, 400, "Invalid folder ID");
		}
		if (name === null) {
			return fail(res, 400, "Invalid folder name");
		}
		const updated = await prisma.favoriteFolder.updateMany({ where: { id, userId }, data: { name } });
		if (updated.count === 0) {
			return fail(res, 404, FOLDER_NOT_FOUND);
		}
		return res.json({ success: true, name });
	}));

	// The favourites of the folder stay, without a folder.
	app.post("/favorite-folder/delete", authMiddleware, write("deleting a favorite folder", async (_req, res, userId, body) => {
		const id = rowId(body["id"]);
		if (id === null) {
			return fail(res, 400, "Invalid folder ID");
		}
		const deleted = await prisma.$transaction(async (tx) => {
			const removed = await tx.favoriteFolder.deleteMany({ where: { id, userId } });
			if (removed.count > 0) {
				await tx.favoriteLocation.updateMany({ where: { userId, folderId: id }, data: { folderId: null } });
			}
			return removed.count;
		});
		if (deleted === 0) {
			return fail(res, 404, FOLDER_NOT_FOUND);
		}
		return res.json({ success: true });
	}));

	// Every folder id of the account, in the new order.
	app.post("/favorite-folder/reorder", authMiddleware, write("reordering favorite folders", async (_req, res, userId, body) => {
		const raw = body["ids"];
		const ids = Array.isArray(raw) ? raw.map(value => rowId(value)) : [];
		if (!Array.isArray(raw) || ids.includes(null) || new Set(ids).size !== ids.length) {
			return fail(res, 400, "Invalid folder order");
		}
		const done = await prisma.$transaction(async (tx) => {
			const folders = await tx.favoriteFolder.findMany({ where: { userId }, select: { id: true } });
			const own = new Set(folders.map(folder => folder.id));
			if (own.size !== ids.length || ids.some(id => !own.has(id!))) return false;
			for (const [position, id] of ids.entries()) {
				await tx.favoriteFolder.updateMany({ where: { id: id!, userId }, data: { position } });
			}
			return true;
		});
		if (!done) {
			return fail(res, 400, "Invalid folder order");
		}
		return res.json({ success: true });
	}));

	// folderId null takes the favourite out of its folder.
	app.post("/favorite-location/move", authMiddleware, write("moving a favorite location", async (_req, res, userId, body) => {
		const id = rowId(body["id"]);
		const folderId = body["folderId"] === null ? null : rowId(body["folderId"]);
		if (id === null) {
			return fail(res, 400, "Invalid location ID");
		}
		if (body["folderId"] !== null && folderId === null) {
			return fail(res, 400, "Invalid folder ID");
		}
		if (folderId !== null && !await prisma.favoriteFolder.findFirst({ where: { id: folderId, userId }, select: { id: true } })) {
			return fail(res, 404, FOLDER_NOT_FOUND);
		}
		const updated = await prisma.favoriteLocation.updateMany({ where: { id, userId }, data: { folderId } });
		if (updated.count === 0) {
			return fail(res, 404, "Favorite location not found");
		}
		return res.json({ success: true, folderId });
	}));
}
