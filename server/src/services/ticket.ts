import { PrismaClient, Ticket } from "@prisma/client";
import { BanReason, TicketResolution } from "../types/index.js";
import { UserService } from "./user.js";
import { NotificationService } from "./notification.js";
import { emitToStaff } from "./live.js";
import { logModAction } from "./moderation-log.js";
import sharp, { type Metadata } from "sharp";
import { collectEvidence } from "./ticket-evidence.js";
import { claimsOf } from "./ticket-claim.js";
import { addTicketMessage, plainMarkdown, PLAYER_MESSAGES_IN_A_ROW, playerMessagesInARow, type PlayerThreadMessage, playerThreads } from "./ticket-message.js";
import { plainName } from "./alliance-activity.js";

interface ReportUserInput {
	reportingUserId: number;
	reportedUserId: number;
	latitude: number;
	longitude: number;
	zoom: number;
	reason: BanReason;
	notes: string;
	/** Left out by a report with nothing to show (a chat message: its text is in the notes). */
	image?: Express.Multer.File;
	/** A report of an alliance chat message: the chat around it is kept as evidence. */
	chat?: { messageId: number; allianceId: number };
	/** False when the report has no place on the canvas (a gallery entry). */
	place?: boolean;
}

interface ReportOptions {
	/** Apply the limits of a player report (audit X-10); staff actions skip them. */
	playerLimits?: boolean;
}

/** Largest report screenshot accepted, in pixels (audit X-4: 4096 × 4096). */
export const MAX_REPORT_IMAGE_PIXELS = 16_777_216;
/** A stored screenshot fits in a square of this edge (audit X-4). */
export const REPORT_IMAGE_MAX_EDGE = 2048;
/** Player reports per account and hour (audit X-10). */
export const REPORTS_PER_HOUR = 10;

const REPORT_IMAGE_FORMATS: ReadonlySet<string> = new Set(["png", "jpeg", "webp"]);

/** A report the server refuses; `status` is the HTTP answer. */
export class ReportRejectedError extends Error {
	constructor(message: string, readonly status: 400 | 409 | 429) {
		super(message);
		this.name = "ReportRejectedError";
	}
}

/**
 * A resolution the ticket's state refuses (audit B-19): the ticket is gone
 * (404), another moderator resolved it first (409), or it takes no more
 * messages now (403, 429). `status` is the HTTP
 * answer.
 */
export class TicketStateError extends Error {
	constructor(message: string, readonly status: 403 | 404 | 409 | 429) {
		super(message);
		this.name = "TicketStateError";
	}
}

/** PNG, JPEG or WebP signature at the start of the buffer. */
export function hasReportImageMagic(buffer: Buffer): boolean {
	if (buffer.length < 12) return false;
	const png = buffer[0] === 0x89 && buffer.toString("latin1", 1, 4) === "PNG"
		&& buffer[4] === 0x0D && buffer[5] === 0x0A && buffer[6] === 0x1A && buffer[7] === 0x0A;
	const jpeg = buffer[0] === 0xFF && buffer[1] === 0xD8 && buffer[2] === 0xFF;
	const webp = buffer.toString("latin1", 0, 4) === "RIFF" && buffer.toString("latin1", 8, 12) === "WEBP";
	return png || jpeg || webp;
}

/**
 * The stored copy of a report screenshot (audit X-4). The header is read
 * first, without a decode: only PNG, JPEG and WebP by CONTENT (the type the
 * client declares is not trusted), and at most MAX_REPORT_IMAGE_PIXELS. A small
 * file can declare a huge size, and the old full decode into a canvas of that
 * size needed more than 1 GB per request. The copy is scaled down to fit
 * REPORT_IMAGE_MAX_EDGE and stored as JPEG, as before.
 */
export async function prepareReportImage(buffer: Buffer): Promise<Buffer> {
	// Magic bytes BEFORE sharp: sharp().metadata() runs libvips' loader for
	// whatever format the bytes claim (SVG via librsvg, TIFF, HEIF ...), so the
	// format allowlist must hold before any libvips code sees the upload.
	if (!hasReportImageMagic(buffer)) {
		throw new ReportRejectedError("The image must be a PNG, JPEG or WebP file", 400);
	}
	let metadata: Metadata;
	try {
		// Header only, no decode: sharp's own pixel limit is not needed here,
		// and without it an oversized file gets the size message below.
		metadata = await sharp(buffer, { limitInputPixels: false })
			.metadata();
	} catch {
		throw new ReportRejectedError("The image could not be read", 400);
	}
	if (!metadata.format || !REPORT_IMAGE_FORMATS.has(metadata.format)) {
		throw new ReportRejectedError("The image must be a PNG, JPEG or WebP file", 400);
	}
	const { width = 0, height = 0 } = metadata;
	if (width === 0 || height === 0 || width * height > MAX_REPORT_IMAGE_PIXELS) {
		throw new ReportRejectedError("The image is too large (at most 16,777,216 pixels)", 400);
	}
	try {
		return await sharp(buffer, { limitInputPixels: MAX_REPORT_IMAGE_PIXELS })
			.rotate()
			.resize(REPORT_IMAGE_MAX_EDGE, REPORT_IMAGE_MAX_EDGE, { fit: "inside", withoutEnlargement: true })
			.flatten({ background: "#ffffff" })
			.jpeg({ quality: 85 })
			.toBuffer();
	} catch {
		throw new ReportRejectedError("The image could not be read", 400);
	}
}

/**
 * Player reports of one account run one at a time (audit X-10), so parallel
 * requests cannot pass the limit checks together. The site runs one Node
 * process; more processes would need a database lock instead.
 */
const reportQueues = new Map<number, Promise<void>>();

async function oneAtATime<T>(reporterId: number, task: () => Promise<T>): Promise<T> {
	const previous = reportQueues.get(reporterId) ?? Promise.resolve();
	const run = previous.then(task);
	const tail = run.then(
		() => {
			// done
		},
		() => {
			// a failed report does not block the next one
		}
	);
	reportQueues.set(reporterId, tail);
	try {
		return await run;
	} finally {
		if (reportQueues.get(reporterId) === tail) {
			reportQueues.delete(reporterId);
		}
	}
}

/** Reports per page of GET /report-user/mine. */
export const MY_REPORTS_PAGE = 20;

/** What a reporter sees of a ticket: in review, action taken, or no action. */
export type ReportStatus = "review" | "action" | "none";

export function reportStatus(resolution: string | null): ReportStatus {
	if (resolution === null) return "review";
	return resolution === TicketResolution.Ignore ? "none" : "action";
}

function canAnswer(messages: PlayerThreadMessage[]): boolean {
	return playerMessagesInARow(messages.map(message => (message.from === "staff" ? "staff" : "player"))) < PLAYER_MESSAGES_IN_A_ROW;
}

export class TicketService {
	private readonly userService: UserService;
	private readonly notificationService: NotificationService;

	constructor(private prisma: PrismaClient) {
		this.userService = new UserService(this.prisma);
		this.notificationService = new NotificationService(this.prisma);
	}

	async reportUser(input: ReportUserInput, options: ReportOptions = {}): Promise<Ticket> {
		const image = () => (input.image ? prepareReportImage(input.image.buffer) : Promise.resolve(null));
		if (!options.playerLimits) {
			return this.createTicket(input, await image());
		}
		return oneAtATime(input.reportingUserId, async () => {
			await this.assertReportAllowed(input.reportingUserId, input.reportedUserId);
			return this.createTicket(input, await image());
		});
	}

	/**
	 * The limits of a player report (audit X-10): at most REPORTS_PER_HOUR per
	 * account (429), and one open report per reporter and reported player (409).
	 */
	private async assertReportAllowed(reporterId: number, reportedId: number): Promise<void> {
		const lastHour = await this.prisma.ticket.count({
			where: {
				userId: reporterId,
				createdAt: { gte: new Date(Date.now() - 60 * 60 * 1000) }
			}
		});
		if (lastHour >= REPORTS_PER_HOUR) {
			throw new ReportRejectedError("Too many reports. Please try again later.", 429);
		}
		const open = await this.prisma.ticket.findFirst({
			where: { userId: reporterId, reportedUserId: reportedId, resolution: null },
			select: { id: true }
		});
		if (open) {
			throw new ReportRejectedError("You already have an open report about this player", 409);
		}
	}

	private async createTicket(input: ReportUserInput, image: Buffer | null): Promise<Ticket> {
		const ticket = await this.prisma.ticket.create({
			data: {
				userId: input.reportingUserId,
				reportedUserId: input.reportedUserId,
				latitude: input.latitude,
				longitude: input.longitude,
				zoom: input.zoom,
				reason: input.reason,
				notes: input.notes,
				image: image ? new Uint8Array(image) : null,
				evidence: await collectEvidence(this.prisma, input)
			}
		});
		// Staff dashboards pick the new report up without a reload.
		void emitToStaff("ticket");
		return ticket;
	}

	/**
	 * The caller's own reports, newest first (GET /report-user/mine). Only
	 * what the reporter may know: when, about whom, the reason category and
	 * a status. "action" covers a timeout and a ban alike, as the "Update on
	 * your report" notification does; the moderator, the notes, the picture
	 * and the place never leave the server here.
	 */
	async listMine(userId: number, page: number): Promise<{ reports: { id: string; createdAt: string; reportedUserId: number; reportedName: string; reason: string; status: ReportStatus; messages: PlayerThreadMessage[]; canAnswer: boolean }[]; page: number; pageSize: number; total: number }> {
		const [total, rows] = await Promise.all([
			this.prisma.ticket.count({ where: { userId } }),
			this.prisma.ticket.findMany({
				where: { userId },
				orderBy: [{ createdAt: "desc" }, { id: "desc" }],
				skip: (page - 1) * MY_REPORTS_PAGE,
				take: MY_REPORTS_PAGE,
				select: {
					id: true,
					createdAt: true,
					reason: true,
					resolution: true,
					reportedUserId: true,
					reportedUser: { select: { name: true, nickname: true } }
				}
			})
		]);
		const threads = await playerThreads(this.prisma, rows.map(row => row.id));
		return {
			reports: rows.map(row => ({
				id: row.id,
				createdAt: row.createdAt.toISOString(),
				reportedUserId: row.reportedUserId,
				reportedName: row.reportedUser.nickname || row.reportedUser.name,
				reason: row.reason,
				status: reportStatus(row.resolution),
				messages: threads.get(row.id) ?? [],
				canAnswer: row.resolution === null && canAnswer(threads.get(row.id) ?? [])
			})),
			page,
			pageSize: MY_REPORTS_PAGE,
			total
		};
	}

	/** The reporter's message on their own open report; returns the conversation. */
	async answer(ticketId: string, userId: number, body: string): Promise<PlayerThreadMessage[]> {
		return oneAtATime(userId, async () => {
			const [ticket, reporter] = await Promise.all([
				this.prisma.ticket.findFirst({ where: { id: ticketId, userId }, select: { id: true, reportedUserId: true, resolution: true, createdAt: true } }),
				this.prisma.user.findUnique({ where: { id: userId }, select: { name: true, nickname: true, banned: true } })
			]);
			if (!ticket || !reporter) throw new TicketStateError("Report not found", 404);
			if (reporter.banned) throw new TicketStateError("Banned accounts cannot write to staff here", 403);
			if (ticket.resolution !== null) throw new TicketStateError("This report is closed", 409);
			const thread = async () => (await playerThreads(this.prisma, [ticketId])).get(ticketId) ?? [];
			if (!canAnswer(await thread())) throw new TicketStateError("Wait for staff to answer before writing again", 429);
			await addTicketMessage(this.prisma, ticketId, userId, "player", body);
			void emitToStaff("ticket");
			const claim = (await claimsOf(this.prisma, [ticket])).get(ticketId);
			if (claim) {
				await this.notificationService.create(claim.id, "moderation", "A player answered on a ticket", `${plainName(reporter.nickname || reporter.name)} answered on a ticket you claimed:\n\n${plainMarkdown(body)}`);
			}
			return thread();
		});
	}

	/** Opens a closed ticket again. A ban or timeout it led to stays; the reporter is told and can write again. */
	async reopen(ticketId: string, moderatorUser: number): Promise<void> {
		const ticket = await this.prisma.ticket.findUnique({ where: { id: ticketId }, select: { userId: true, reportedUserId: true, resolution: true } });
		if (!ticket) throw new TicketStateError("Ticket not found", 404);
		const opened = await this.prisma.ticket.updateMany({ where: { id: ticketId, resolution: { not: null } }, data: { resolution: null, moderatorUserId: null } });
		if (opened.count === 0) throw new TicketStateError("Ticket is already open", 409);
		await logModAction(this.prisma, { actorId: moderatorUser, action: "ticket-reopen", targetUserId: ticket.reportedUserId, details: { ticketId, was: ticket.resolution } });
		if (ticket.userId !== moderatorUser) {
			await this.notificationService.create(ticket.userId, "report", "Your report was reopened", "Staff are looking at your report again. You can add a message under My reports.", moderatorUser);
		}
		void emitToStaff("ticket");
	}

	/**
	 * Resolves an open ticket once. `assignedReason` replaces the report
	 * reason of a ban; the claim writes it, so only the winner of two
	 * parallel resolutions changes it (audit B-19). `message` goes to the
	 * reporter with the outcome, and into the conversation. `punished`: the
	 * player got the timeout or ban with another report of the same decision.
	 */
	async resolve(ticketId: string, moderatorUser: number, resolution: TicketResolution, opId?: string, assignedReason?: BanReason, message?: string, punished = false) {
		// One resolution per ticket (audit BUG-34e): a second call used to
		// overwrite the first and apply the sanction again.
		const claimed = await this.prisma.ticket.updateMany({
			where: { id: ticketId, resolution: null },
			data: {
				resolution,
				moderatorUserId: moderatorUser,
				...(assignedReason && resolution === TicketResolution.Ban ? { reason: assignedReason } : {})
			}
		});
		if (claimed.count === 0) {
			const existing = await this.prisma.ticket.findUnique({ where: { id: ticketId }, select: { id: true } });
			throw existing
				? new TicketStateError("Ticket already resolved", 409)
				: new TicketStateError("Ticket not found", 404);
		}
		const ticket = await this.prisma.ticket.findUniqueOrThrow({ where: { id: ticketId } });

		switch (punished ? TicketResolution.Ignore : resolution) {
		case TicketResolution.Ignore:
			break;

		case TicketResolution.Timeout:
			await this.userService.timeout(ticket.reportedUserId, true);
			break;

		case TicketResolution.Ban:
			await this.userService.ban(ticket.reportedUserId, true, ticket.reason as BanReason, false, moderatorUser, opId);
			break;
		}

		// Audit trail: which moderator closed the ticket and how.
		try {
			await logModAction(this.prisma, {
				actorId: moderatorUser,
				action: resolution === TicketResolution.Ban
					? "ticket-ban"
					: (resolution === TicketResolution.Timeout
							? "ticket-timeout"
							: "ticket-ignore"),
				targetUserId: ticket.reportedUserId,
				details: { ticketId, reason: ticket.reason }
			});
		} catch (error) {
			console.error("[ModerationLog] ticket resolution logging failed:", error);
		}

		if (message) await addTicketMessage(this.prisma, ticketId, moderatorUser, "staff", message);
		if ((resolution !== TicketResolution.Ignore || message) && ticket.userId !== moderatorUser) {
			const outcome = resolution === TicketResolution.Ignore
				? "The moderators have reviewed your report and closed it without action."
				: "Thank you for reporting a violation of the rules. The moderators have reviewed your report and taken appropriate action.";
			await this.notificationService.create(
				ticket.userId,
				"report",
				"Update on your report",
				message ? `${outcome}\n\n${plainMarkdown(message)}` : outcome,
				moderatorUser
			);
		}
	}
}
