import { App } from "@tinyhttp/app";
import { prisma } from "../config/database.js";
import { authMiddleware } from "../middleware/auth.js";
import { getActivity } from "../services/activity.js";
import { adminMiddleware } from "./admin.js";

/** The staff activity page's numbers. Admins and the owner only. */
export default function (app: App) {
	app.get("/admin/stats/activity", authMiddleware, adminMiddleware, async (_req, res) => {
		try {
			return res.json(await getActivity(prisma));
		} catch (error) {
			console.error("Error reading activity:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});
}
