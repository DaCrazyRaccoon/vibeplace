import { App } from "@tinyhttp/app";
import { prisma } from "../config/database.js";
import { getHeatmap, HEATMAP_WINDOWS, isHeatmapWindow } from "../services/heatmap.js";
import { rateLimiter } from "../services/rate-limiter.js";
import { createErrorResponse, HTTP_STATUS } from "../utils/response.js";

/** Requests one address may make per minute; an answer is kept at least a minute. */
const HEATMAP_PER_MINUTE = 30;

export default function (app: App) {
	/**
	 * Where painting happened in the last hour, day or week, for the map's
	 * activity layer. Public. Totals per 100 x 100 pixel cell, never who.
	 */
	app.get("/heatmap", async (req, res) => {
		try {
			const window = req.query["window"] ?? "24h";
			if (!isHeatmapWindow(window)) {
				return res.status(HTTP_STATUS.BAD_REQUEST)
					.json(createErrorResponse("Bad Request", HTTP_STATUS.BAD_REQUEST));
			}
			const limit = rateLimiter.checkRateLimit(req.ip!, HEATMAP_PER_MINUTE, 60_000, "heatmap");
			if (!limit.allowed) {
				return res.status(HTTP_STATUS.TOO_MANY_REQUESTS)
					.json(createErrorResponse("Too Many Requests", HTTP_STATUS.TOO_MANY_REQUESTS));
			}
			const heatmap = await getHeatmap(prisma, window);
			// The same answer for everyone: a shared cache may keep it as long as the server does.
			res.setHeader("Cache-Control", `public, max-age=${HEATMAP_WINDOWS[window].cacheMs / 1000}`);
			return res.json(heatmap);
		} catch (error) {
			console.error("Error reading the heatmap:", error);
			return res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR)
				.json(createErrorResponse("Internal Server Error", HTTP_STATUS.INTERNAL_SERVER_ERROR));
		}
	});
}
