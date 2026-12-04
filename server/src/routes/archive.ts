import { App, type Response } from "@tinyhttp/app";
import { getArchivedTile, isSnapshotId, listSnapshots, validateArchiveCoords } from "../services/archive.js";
import { EMPTY_TILE_PNG } from "../services/overview.js";
import { validateSeason, validateTileCoordinates } from "../validators/common.js";
import { createErrorResponse, HTTP_STATUS } from "../utils/response.js";

/**
 * Canvas archive, read-only and public like the live tiles
 * (services/archive.ts). The tile URLs mirror the live ones with
 * `archive/<snapshot id>` in front; the overview goes up to level 11 (one
 * tile for the whole world) instead of 7. A snapshot never changes, so its tiles
 * may be cached for a year.
 */
const IMMUTABLE = "public, max-age=31536000, immutable";

export default function (app: App) {
	app.get("/archive/snapshots", async (_req, res) => {
		try {
			const snapshots = await listSnapshots();
			res.setHeader("Cache-Control", "public, max-age=60");
			return res.json({
				snapshots: snapshots.map(snapshot => ({ id: snapshot.id, takenAt: snapshot.takenAt, tiles: snapshot.tiles }))
			});
		} catch (error) {
			console.error("Error listing archive snapshots:", error);
			return res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR)
				.json(createErrorResponse("Internal Server Error", HTTP_STATUS.INTERNAL_SERVER_ERROR));
		}
	});

	const send = async (res: Response, id: string, level: number, x: number, y: number) => {
		try {
			const image = await getArchivedTile(id, level, x, y);
			if (image === undefined) {
				return res.status(HTTP_STATUS.NOT_FOUND)
					.json(createErrorResponse("Not Found", HTTP_STATUS.NOT_FOUND));
			}
			res.setHeader("Content-Type", "image/png");
			res.setHeader("Cache-Control", IMMUTABLE);
			return res.send(image ?? EMPTY_TILE_PNG);
		} catch (error) {
			console.error("Error reading archive tile:", error);
			return res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR)
				.json(createErrorResponse("Internal Server Error", HTTP_STATUS.INTERNAL_SERVER_ERROR));
		}
	};

	app.get("/files/:season/archive/:id/tiles/:tileX/:tileY.png", async (req, res) => {
		const id = req.params["id"] as string;
		const tileX = Number.parseInt(req.params["tileX"] as string);
		const tileY = Number.parseInt(req.params["tileY"] as string);
		if (!validateSeason(req.params["season"] as string) || !isSnapshotId(id) || !validateTileCoordinates(tileX, tileY)) {
			return res.status(HTTP_STATUS.BAD_REQUEST)
				.json(createErrorResponse("Bad Request", HTTP_STATUS.BAD_REQUEST));
		}
		return await send(res, id, 0, tileX, tileY);
	});

	app.get("/files/:season/archive/:id/overview/:level/:tileX/:tileY.png", async (req, res) => {
		const id = req.params["id"] as string;
		const level = Number.parseInt(req.params["level"] as string);
		const tileX = Number.parseInt(req.params["tileX"] as string);
		const tileY = Number.parseInt(req.params["tileY"] as string);
		if (!validateSeason(req.params["season"] as string) || !isSnapshotId(id) || level < 1 || !validateArchiveCoords(level, tileX, tileY)) {
			return res.status(HTTP_STATUS.BAD_REQUEST)
				.json(createErrorResponse("Bad Request", HTTP_STATUS.BAD_REQUEST));
		}
		return await send(res, id, level, tileX, tileY);
	});
}
