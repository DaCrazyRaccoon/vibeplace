import { App } from "@tinyhttp/app";
import { prisma } from "../config/database.js";
import { botSeenAt, deckKey, isDeckAuthorization } from "../services/bot-link.js";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * `GET /deck/counts`: what waits for staff, for the owner's Stream Deck. Read
 * only, and counts and times only: no names, texts or ids. Off unless DECK_KEY holds 32 or more
 * characters; the path then answers like any path no route serves.
 */
export default function (app: App) {
	app.get("/deck/counts", async (req, res, next) => {
		if (deckKey() === null) return next?.();
		res.setHeader("Cache-Control", "no-store");
		if (!isDeckAuthorization(req.get("authorization") as string | undefined)) {
			return res.status(401)
				.json({ error: "Unauthorized", status: 401 });
		}
		try {
			const now = new Date();
			const open = { status: "open" };
			const raids = { action: "raid-alert", createdAt: { gt: new Date(now.getTime() - DAY_MS) } };
			const count = { _count: { _all: true }, _max: { createdAt: true } } as const;
			const [discordTickets, appeals, restoreRequests, reports, botFlags, raidAlerts, nextEvent] = await Promise.all([
				prisma.discordTicket.aggregate({ where: open, ...count }),
				prisma.appeal.aggregate({ where: { status: "pending" }, ...count }),
				prisma.restoreRequest.aggregate({ where: open, ...count }),
				prisma.ticket.aggregate({ where: { resolution: null }, ...count }),
				prisma.botFlag.aggregate({ where: open, ...count }),
				prisma.moderationLog.aggregate({ where: raids, ...count }),
				prisma.gameEvent.findFirst({ where: { startsAt: { gt: now } }, orderBy: { startsAt: "asc" }, select: { title: true, startsAt: true } })
			]);
			const view = (row: { _count: { _all: number }; _max: { createdAt: Date | null } }) => ({ open: row._count._all, newest: row._max.createdAt });
			return res.json({
				now,
				discordTickets: view(discordTickets),
				appeals: view(appeals),
				restoreRequests: view(restoreRequests),
				reports: view(reports),
				botFlags: view(botFlags),
				raids: view(raidAlerts),
				bot: { lastSeen: botSeenAt() },
				nextEvent
			});
		} catch (error) {
			console.error("Error counting for the deck:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});
}
