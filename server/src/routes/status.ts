import { App } from "@tinyhttp/app";
import { prisma } from "../config/database.js";
import { rateLimiter } from "../services/rate-limiter.js";
import { getStatusSummary } from "../services/uptime.js";
import { createErrorResponse, HTTP_STATUS } from "../utils/response.js";

/** Requests per address per minute; the page asks once a minute. */
const STATUS_PER_MINUTE = 30;

/**
 * The public status page's numbers (services/uptime.ts). No login. The page
 * itself is the SPA route /status; this path is one level deeper so the two
 * never meet. The answer is kept 60 s in memory and is not for shared caches:
 * a proxy must not go on saying "operational" for a stopped server.
 */
export default function (app: App) {
	app.get("/status/summary", async (req, res) => {
		const limit = rateLimiter.checkRateLimit(req.ip!, STATUS_PER_MINUTE, 60_000, "status");
		if (!limit.allowed) {
			return res.status(HTTP_STATUS.TOO_MANY_REQUESTS)
				.json(createErrorResponse("Too Many Requests", HTTP_STATUS.TOO_MANY_REQUESTS));
		}
		try {
			res.setHeader("Cache-Control", "no-store");
			return res.json(await getStatusSummary(prisma));
		} catch (error) {
			console.error("Error reading the status summary:", error);
			return res.status(HTTP_STATUS.INTERNAL_SERVER_ERROR)
				.json(createErrorResponse("Internal Server Error", HTTP_STATUS.INTERNAL_SERVER_ERROR));
		}
	});
}
