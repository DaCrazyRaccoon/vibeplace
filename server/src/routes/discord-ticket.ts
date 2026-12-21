import { App, Response } from "@tinyhttp/app";
import { prisma } from "../config/database.js";
import { authMiddleware, requireRole } from "../middleware/auth.js";
import { botLinkEnabled } from "../services/bot-link.js";
import { discordOutbox, discordThread, DiscordTicketError, discordTranscript, listDiscordTickets, replyOnDiscord, settleDiscordReply, syncDiscordTicket } from "../services/discord-ticket.js";
import { isFileKey, MAX_DISCORD_FILE, openDiscordFile, saveDiscordFile } from "../services/discord-file.js";
import { readTicketMessage } from "../services/ticket-message.js";
import { AuthenticatedRequest } from "../types/index.js";
import { ValidationError } from "../utils/error.js";
import { readBody, sendFile } from "../utils/send-file.js";
import { isStaffRole } from "../utils/roles.js";
import { parsePositiveInt } from "../validators/common.js";
import { badRequest, botRoute, DISCORD_ID, serverError } from "./bot.js";

const staffOnly = requireRole(isStaffRole);

function answerError(res: Response, error: unknown) {
	const status = error instanceof ValidationError ? 400 : (error instanceof DiscordTicketError ? error.status : 500);
	if (status === 500) console.error("Error with a Discord ticket:", error);
	return res.status(status)
		.json({ error: status === 500 ? "Internal Server Error" : (error as Error).message, status });
}

export default function (app: App) {
	/* ---- the bot ---- */

	app.post("/bot/tickets/sync", botRoute(async (req, res) => {
		try {
			await syncDiscordTicket(prisma, req.body);
			return res.json({ success: true });
		} catch (error) {
			return error instanceof ValidationError ? badRequest(res) : serverError(res, "ticket sync", error);
		}
	}));

	// The bytes of one file (services/discord-file.ts), sent before the message that shows it.
	app.post("/bot/tickets/files/:key", botRoute(async (req, res) => {
		try {
			const key = req.params["key"];
			if (!isFileKey(key)) return badRequest(res);
			const bytes = await readBody(req, MAX_DISCORD_FILE);
			if (!bytes) {
				return res.status(413)
					.json({ error: "The file is too large", status: 413 });
			}
			await saveDiscordFile(key, bytes);
			return res.json({ success: true });
		} catch (error) {
			return serverError(res, "ticket file", error);
		}
	}));

	app.get("/bot/tickets/outbox", botRoute(async (_req, res) => {
		try {
			return res.json({ replies: await discordOutbox(prisma) });
		} catch (error) {
			return serverError(res, "ticket outbox", error);
		}
	}));

	// { discordId } of the posted message, or null when it could not be posted.
	app.post("/bot/tickets/outbox/:id", botRoute(async (req, res) => {
		try {
			const id = parsePositiveInt(req.params["id"]);
			const discordId: unknown = req.body?.discordId;
			if (id === null || (discordId !== null && (typeof discordId !== "string" || !DISCORD_ID.test(discordId)))) return badRequest(res);
			await settleDiscordReply(prisma, id, discordId);
			return res.json({ success: true });
		} catch (error) {
			return serverError(res, "ticket reply", error);
		}
	}));

	/* ---- staff ---- */

	// { enabled, open }: enabled is false on a site without the bot.
	app.get("/moderator/discord-tickets/count", authMiddleware, staffOnly, async (_req, res) => {
		try {
			return res.json({ enabled: botLinkEnabled(), open: await prisma.discordTicket.count({ where: { status: "open" } }) });
		} catch (error) {
			return answerError(res, error);
		}
	});

	// A file of a ticket. Known media opens in the page; everything else is a download, whatever it claims to be.
	app.get("/moderator/discord-files/:key", authMiddleware, staffOnly, async (req, res) => {
		try {
			const file = await openDiscordFile(req.params["key"]);
			if (!file) {
				return res.status(404)
					.json({ error: "Not Found", status: 404 });
			}
			res.setHeader("Cache-Control", "private, max-age=86400");
			res.setHeader("Content-Type", file.type ?? "application/octet-stream");
			res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
			if (file.type === null) res.setHeader("Content-Disposition", "attachment");
			return sendFile(req, res, file.path, file.size);
		} catch (error) {
			return answerError(res, error);
		}
	});

	app.get("/moderator/discord-tickets", authMiddleware, staffOnly, async (req, res) => {
		try {
			const page = req.query["page"] === undefined ? 1 : parsePositiveInt(req.query["page"] as string);
			if (page === null || page > 10_000) return badRequest(res);
			return res.json(await listDiscordTickets(prisma, req.query["status"] === "closed" ? "closed" : "open", page));
		} catch (error) {
			return answerError(res, error);
		}
	});

	app.get("/moderator/discord-tickets/:id", authMiddleware, staffOnly, async (req, res) => {
		try {
			return res.json(await discordThread(prisma, parsePositiveInt(req.params["id"]) ?? 0));
		} catch (error) {
			return answerError(res, error);
		}
	});

	app.get("/moderator/discord-tickets/:id/transcript", authMiddleware, staffOnly, async (req, res) => {
		try {
			return res.json(await discordTranscript(prisma, parsePositiveInt(req.params["id"]) ?? 0));
		} catch (error) {
			return answerError(res, error);
		}
	});

	app.post("/moderator/discord-tickets/:id/messages", authMiddleware, staffOnly, async (req: AuthenticatedRequest, res) => {
		try {
			const body = readTicketMessage(req.body?.body);
			const id = parsePositiveInt(req.params["id"]) ?? 0;
			const staff = await prisma.user.findUniqueOrThrow({ where: { id: req.user!.id }, select: { id: true, name: true, nickname: true } });
			await replyOnDiscord(prisma, id, { id: staff.id, name: staff.nickname || staff.name }, body);
			return res.json(await discordThread(prisma, id));
		} catch (error) {
			return answerError(res, error);
		}
	});
}
