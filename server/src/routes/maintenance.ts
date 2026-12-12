import { App } from "@tinyhttp/app";
import { prisma } from "../config/database.js";
import { authMiddleware } from "../middleware/auth.js";
import { getMaintenance, readMaintenanceInput, setMaintenance } from "../services/maintenance.js";
import { rateLimiter } from "../services/rate-limiter.js";
import { AuthenticatedRequest } from "../types/index.js";
import { adminMiddleware } from "./admin.js";

/** Requests per address per minute; the app asks every two minutes. */
const MAINTENANCE_PER_MINUTE = 30;

/**
 * Maintenance banner (services/maintenance.ts).
 *   GET  /maintenance        public: { on, message, endsAt, updatedAt }
 *   POST /admin/maintenance  admins: { on, message?, endsAt? }, the same state back
 * The Discord bot switches it with POST /bot/maintenance (routes/bot-staff.ts).
 */
export default function (app: App) {
	app.get("/maintenance", async (req, res) => {
		if (!rateLimiter.checkRateLimit(req.ip!, MAINTENANCE_PER_MINUTE, 60_000, "maintenance").allowed) {
			return res.status(429)
				.json({ error: "Too Many Requests", status: 429 });
		}
		try {
			res.setHeader("Cache-Control", "no-store");
			return res.json(await getMaintenance(prisma));
		} catch (error) {
			console.error("Error reading the maintenance state:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});

	app.post("/admin/maintenance", authMiddleware, adminMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const input = readMaintenanceInput(req.body);
			if (typeof input === "string") {
				return res.status(400)
					.json({ error: input, status: 400 });
			}
			return res.json(await setMaintenance(prisma, req.user!.id, input));
		} catch (error) {
			console.error("Error switching the maintenance banner:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});
}
