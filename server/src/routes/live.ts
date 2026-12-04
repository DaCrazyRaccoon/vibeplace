import { App } from "@tinyhttp/app";
import { authMiddleware } from "../middleware/auth.js";
import { AuthenticatedRequest } from "../types/index.js";
import { subscribeLive } from "../services/live.js";
import { isStaffRole } from "../utils/roles.js";

export default function (app: App) {
	/**
	 * Server-Sent-Events stream: pushes "notification" (own account),
	 * plus "ticket" and "appeal" for staff. Clients refetch via the
	 * regular REST routes when a signal arrives.
	 */
	app.get("/live", authMiddleware, (req: AuthenticatedRequest, res) => {
		// The staff flag comes from the CURRENT stored role that authMiddleware
		// read with the session, not the 30-day JWT claim (audit BUG-14), and
		// uses the shared staff list (audit X-1, B-21: global_moderator too).
		// Suspended staff get no staff signals, like the staff gates (X-2).
		// Each staff signal checks the role, the suspension and the session
		// again (audit B-21), so a later change takes effect at once.
		const staff = isStaffRole(req.user!.role) && req.user!.suspended === false;
		if (!subscribeLive(req, res, req.user!.id, staff, req.user!.sessionId)) {
			// Global stream cap reached (audit X-30).
			res.status(503)
				.json({ error: "Service Unavailable", status: 503 });
		}
	});
}
