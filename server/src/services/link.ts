import { Prisma, PrismaClient } from "@prisma/client";
import { emailDeliveryAvailable, emailEnabled } from "./account-security.js";
import { heldTotal } from "./held-droplets.js";
import { emitToStaff, emitToUser } from "./live.js";
import { logModAction } from "./moderation-log.js";
import { NotificationService } from "./notification.js";

/**
 * Account linking (migration 20261216000000_link_form).
 *
 * An account is LINKED when its email is verified, Discord is linked, or an
 * admin approved its form (a UserLink row). Servers without SMTP and without
 * a Discord bot turn the form on (LINK_FORM_ENABLED) so their players can
 * link at all. REQUIRE_LINKED_TO_PAINT lets only linked accounts paint.
 *
 * Every setting is read when it is asked for, so a test can switch it.
 */

type Db = PrismaClient | Prisma.TransactionClient;

function flag(name: string): boolean {
	const value = process.env[name]?.trim()
		.toLowerCase();
	return value === "1" || value === "true";
}

/** REQUIRE_LINKED_TO_PAINT: only linked accounts (and staff) paint. */
export function requireLinkedToPaint(): boolean {
	return flag("REQUIRE_LINKED_TO_PAINT");
}

/** REQUIRE_LINKED_FOR_SOCIAL: social actions and event droplets need a linked account (middleware/linked.ts, held-droplets.ts). */
export function requireLinkedForSocial(): boolean {
	return flag("REQUIRE_LINKED_FOR_SOCIAL");
}

/** LINK_FORM_ENABLED: players may ask an admin for a link with a form. */
export function linkFormEnabled(): boolean {
	return flag("LINK_FORM_ENABLED");
}

export const DEFAULT_LINK_QUESTION = "Who are you and how did you find this server?";
export const MAX_LINK_QUESTIONS = 5;
export const MAX_QUESTION_LENGTH = 120;
export const MAX_ANSWER_LENGTH = 500;
export const MAX_STAFF_NOTE_LENGTH = 200;
/** After a decline, the next request may be sent this much later. */
export const DECLINE_WAIT_MS = 24 * 60 * 60 * 1000;
export const LINK_REQUESTS_PAGE = 20;

// eslint-disable-next-line no-control-regex -- control characters are what this looks for
const CONTROL = /[\u0000-\u001F\u007F-\u009F]/;
// eslint-disable-next-line no-control-regex -- the same, but a line break is fine in an answer
const CONTROL_BUT_NEWLINE = /[\u0000-\u0009\u000B-\u001F\u007F-\u009F]/;

// eslint-disable-next-line no-control-regex -- control characters are what this looks for
const CONTROL_GLOBAL = /[\u0000-\u001F\u007F-\u009F]/g;

/**
 * LINK_FORM_QUESTIONS: up to 5 questions separated by `|`, each cut at 120
 * characters. Empty parts are skipped; without any, the one default question.
 */
export function linkFormQuestions(raw: string | undefined = process.env["LINK_FORM_QUESTIONS"]): string[] {
	const questions = (raw ?? "").split("|")
		.map(part => part.replaceAll(CONTROL_GLOBAL, " ")
			.trim()
			.slice(0, MAX_QUESTION_LENGTH)
			.trim())
		.filter(Boolean)
		.slice(0, MAX_LINK_QUESTIONS);
	return questions.length > 0 ? questions : [DEFAULT_LINK_QUESTION];
}

/** The ways to link an account that this server can offer right now. */
export function linkMethodsOffered(): { email: boolean; discord: boolean; form: boolean } {
	const env = process.env;
	return {
		email: emailDeliveryAvailable(),
		discord: Boolean(env["DISCORD_CLIENT_ID"] && env["DISCORD_CLIENT_SECRET"] && env["DISCORD_REDIRECT_URL"]) || Boolean(env["BOT_API_KEY"]),
		form: linkFormEnabled()
	};
}

/**
 * Logged at start: with REQUIRE_LINKED_TO_PAINT on and no way to link,
 * nobody but staff could paint. Returns true when it warned.
 */
export function warnIfNobodyCanLink(log: Pick<Console, "warn"> = console): boolean {
	if (!requireLinkedToPaint() && !requireLinkedForSocial()) return false;
	const offered = linkMethodsOffered();
	// Dev and test accept an email without SMTP; a real server needs SMTP_HOST.
	const email = emailEnabled() && Boolean(process.env["SMTP_HOST"]);
	if (email || offered.discord || offered.form) return false;
	if (requireLinkedForSocial()) {
		log.warn("[config] REQUIRE_LINKED_FOR_SOCIAL is on, but players have no way to link an account: chat, friends, votes, pictures and event droplets stay locked for everyone but staff. Set LINK_FORM_ENABLED=true or turn REQUIRE_LINKED_FOR_SOCIAL off.");
	}
	if (!requireLinkedToPaint()) return true;
	log.warn("[config] REQUIRE_LINKED_TO_PAINT is on, but players have no way to link an account: no SMTP_HOST, no Discord (DISCORD_CLIENT_ID or BOT_API_KEY) and LINK_FORM_ENABLED is off. Only staff can paint. Set LINK_FORM_ENABLED=true or turn REQUIRE_LINKED_TO_PAINT off.");
	return true;
}

/** The one rule of "linked": a verified email, a linked Discord account or an approved form. */
export function isLinkedAccount(user: { emailVerified: boolean | number; discordUserId: string | null }, formLinked: boolean): boolean {
	return Boolean(Number(user.emailVerified)) || user.discordUserId !== null || formLinked;
}

/** True when an admin approved the form of this account (one primary key lookup). */
export async function isFormLinked(db: Db, userId: number): Promise<boolean> {
	return (await db.userLink.findUnique({ where: { userId }, select: { userId: true } })) !== null;
}

/**
 * isLinkedAccount for a row that is loaded already: the form lookup runs
 * only for an account without a verified email and without Discord.
 */
export async function isLinkedUser(db: Db, user: { id: number; emailVerified: boolean | number; discordUserId: string | null }): Promise<boolean> {
	return isLinkedAccount(user, false) || await isFormLinked(db, user.id);
}

export const LINK_REQUIRED_CODE = "link_required";
export const LINK_REQUIRED_MESSAGE = "Link your account to paint on this server.";

export type LinkFormStatus = "none" | "pending" | "approved" | "declined";

export interface LinkAnswer {
	question: string;
	answer: string;
}

function parseAnswers(text: string): LinkAnswer[] {
	try {
		const parsed: unknown = JSON.parse(text);
		if (!Array.isArray(parsed)) return [];
		return parsed.flatMap((item: unknown) => {
			const row = item as { question?: unknown; answer?: unknown } | null;
			return typeof row?.question === "string" && typeof row.answer === "string" ? [{ question: row.question, answer: row.answer }] : [];
		});
	} catch {
		return [];
	}
}

interface RequestRow { id: number; userId: number; answers: string; status: string; staffNote: string | null; decidedBy: number | null; createdAt: Date; decidedAt: Date | null }

function statusOf(row: { status: string } | null, formLinked: boolean): LinkFormStatus {
	if (formLinked) return "approved";
	if (row?.status === "pending" || row?.status === "declined") return row.status;
	// An approved request without the link: an admin removed the link since.
	return "none";
}

function retryAtOf(row: { status: string; decidedAt: Date | null } | null): Date | null {
	if (row?.status !== "declined" || !row.decidedAt) return null;
	const at = new Date(row.decidedAt.getTime() + DECLINE_WAIT_MS);
	return at.getTime() > Date.now() ? at : null;
}

/** What GET /me adds (services/user.ts). The profile never fails for it. */
export async function meLinkFields(db: Db, user: { id: number; emailVerified: boolean; discordUserId: string | null }) {
	let formLinked = false;
	let latest: { status: string } | null = null;
	let heldDroplets = 0;
	try {
		formLinked = await isFormLinked(db, user.id);
		if (!isLinkedAccount(user, formLinked)) heldDroplets = await heldTotal(db, user.id);
		if (!formLinked && linkFormEnabled()) {
			latest = await db.linkRequest.findFirst({ where: { userId: user.id }, orderBy: { id: "desc" }, select: { status: true } });
		}
	} catch (error) {
		console.error(`[Link] reading the link of user ${user.id} failed:`, error);
	}
	return {
		linked: isLinkedAccount(user, formLinked),
		linkMethods: { email: user.emailVerified, discord: user.discordUserId !== null, form: formLinked },
		linkForm: { enabled: linkFormEnabled(), status: statusOf(latest, formLinked) },
		paintRequiresLink: requireLinkedToPaint(),
		socialRequiresLink: requireLinkedForSocial(),
		// Event droplets that wait for the link (services/held-droplets.ts).
		heldDroplets
	};
}

/** GET /me/link-form: the form, the caller's own latest request and whether the account is linked. */
export async function linkFormView(prisma: PrismaClient, userId: number) {
	const [user, formLinked, latest] = await Promise.all([
		prisma.user.findUnique({ where: { id: userId }, select: { emailVerified: true, discordUserId: true } }),
		isFormLinked(prisma, userId),
		prisma.linkRequest.findFirst({ where: { userId }, orderBy: { id: "desc" } })
	]);
	if (!user) throw new LinkError(404, "User not found");
	const enabled = linkFormEnabled();
	const status = statusOf(latest, formLinked);
	const shown = latest && (status === "pending" || status === "declined" || status === "approved") && latest.status === status ? latest : null;
	return {
		enabled,
		questions: enabled ? linkFormQuestions() : [],
		maxAnswerLength: MAX_ANSWER_LENGTH,
		linked: isLinkedAccount(user, formLinked),
		linkMethods: { email: user.emailVerified, discord: user.discordUserId !== null, form: formLinked },
		offered: linkMethodsOffered(),
		paintRequiresLink: requireLinkedToPaint(),
		status,
		request: shown
			? {
					id: shown.id,
					status: shown.status,
					answers: parseAnswers(shown.answers),
					staffNote: shown.status === "declined" ? shown.staffNote : null,
					createdAt: shown.createdAt.toISOString(),
					decidedAt: shown.decidedAt?.toISOString() ?? null
				}
			: null,
		retryAt: formLinked
			? null
			: retryAtOf(latest)
				?.toISOString() ?? null
	};
}

/** A refusal with its HTTP status; `extra` joins the body. */
export class LinkError extends Error {
	constructor(readonly status: number, message: string, readonly extra: Record<string, unknown> = {}) {
		super(message);
	}
}

/** The answers of a request body, checked against the questions of this server. */
export function cleanAnswers(raw: unknown, questions: string[]): LinkAnswer[] {
	if (!Array.isArray(raw) || raw.length !== questions.length) {
		throw new LinkError(400, "Answer every question");
	}
	return questions.map((question, index) => {
		const value: unknown = raw[index];
		if (typeof value !== "string") throw new LinkError(400, "Answer every question");
		const answer = value.replaceAll("\r\n", "\n")
			.trim();
		if (!answer) throw new LinkError(400, "Answer every question");
		if (answer.length > MAX_ANSWER_LENGTH) throw new LinkError(400, `An answer can have ${MAX_ANSWER_LENGTH} characters at most`);
		if (CONTROL_BUT_NEWLINE.test(answer)) throw new LinkError(400, "An answer has characters that cannot be used");
		return { question, answer };
	});
}

/** The optional note of a decline: trimmed, 200 characters at most, one line. */
export function cleanStaffNote(raw: unknown): string | null {
	if (raw === undefined || raw === null || raw === "") return null;
	if (typeof raw !== "string") throw new LinkError(400, "The note must be text");
	const note = raw.trim();
	if (!note) return null;
	if (note.length > MAX_STAFF_NOTE_LENGTH) throw new LinkError(400, `The note can have ${MAX_STAFF_NOTE_LENGTH} characters at most`);
	if (CONTROL.test(note)) throw new LinkError(400, "The note has characters that cannot be used");
	return note;
}

/**
 * Stores a request. The checks and the insert run under the player's row
 * lock, so two parallel submissions leave one pending request.
 */
export async function submitLinkRequest(prisma: PrismaClient, userId: number, rawAnswers: unknown) {
	if (!linkFormEnabled()) throw new LinkError(404, "The link form is not available on this server");
	const answers = cleanAnswers(rawAnswers, linkFormQuestions());
	const created = await prisma.$transaction(async (tx) => {
		const users = await tx.$queryRaw<{ banned: boolean | number; timeoutUntil: Date; emailVerified: boolean | number; discordUserId: string | null }[]>(
			Prisma.sql`SELECT banned, timeoutUntil, emailVerified, discordUserId FROM User WHERE id = ${userId} LIMIT 1 FOR UPDATE`
		);
		const user = users[0];
		if (!user) throw new LinkError(404, "User not found");
		if (Number(user.banned) || user.timeoutUntil.getTime() > Date.now()) {
			throw new LinkError(403, "Suspended accounts cannot do this");
		}
		if (await isLinkedUser(tx, { id: userId, emailVerified: user.emailVerified, discordUserId: user.discordUserId })) {
			throw new LinkError(409, "Your account is linked already");
		}
		const latest = await tx.linkRequest.findFirst({ where: { userId }, orderBy: { id: "desc" }, select: { status: true, decidedAt: true } });
		if (latest?.status === "pending") throw new LinkError(409, "Your request is waiting for review");
		const retryAt = retryAtOf(latest);
		if (retryAt) throw new LinkError(409, "Your last request was declined. You can send a new one later.", { retryAt: retryAt.toISOString() });
		return await tx.linkRequest.create({ data: { userId, answers: JSON.stringify(answers) } });
	}, { isolationLevel: "ReadCommitted" });
	// The admin page refreshes without a reload.
	void emitToStaff("link-request");
	return created;
}

export type LinkRequestFilter = "pending" | "approved" | "declined" | "all";

export function pendingLinkRequests(prisma: PrismaClient): Promise<number> {
	return prisma.linkRequest.count({ where: { status: "pending" } });
}

/** One page of requests for the admin page: pending oldest first, decided newest first. */
export async function listLinkRequests(prisma: PrismaClient, status: LinkRequestFilter, page: number) {
	const where = status === "all" ? {} : { status };
	const [rows, total, pending] = await Promise.all([
		prisma.linkRequest.findMany({
			where,
			orderBy: { id: status === "pending" ? "asc" : "desc" },
			skip: (page - 1) * LINK_REQUESTS_PAGE,
			take: LINK_REQUESTS_PAGE
		}),
		prisma.linkRequest.count({ where }),
		pendingLinkRequests(prisma)
	]);
	const ids = [...new Set(rows.flatMap(row => [row.userId, ...(row.decidedBy === null ? [] : [row.decidedBy])]))];
	const [users, links] = ids.length > 0
		? await Promise.all([
			prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, nickname: true, createdAt: true, pixelsPainted: true, banned: true, discord: true, discordUserId: true } }),
			prisma.userLink.findMany({ where: { userId: { in: ids } }, select: { userId: true } })
		])
		: [[], []];
	const userOf = new Map(users.map(user => [user.id, user]));
	const linked = new Set(links.map(link => link.userId));
	return {
		requests: rows.map((row: RequestRow) => {
			const user = userOf.get(row.userId);
			const staff = row.decidedBy === null ? undefined : userOf.get(row.decidedBy);
			return {
				id: row.id,
				userId: row.userId,
				name: user ? user.nickname || user.name : null,
				username: user?.name ?? null,
				accountCreatedAt: user?.createdAt.toISOString() ?? null,
				pixelsPainted: user?.pixelsPainted ?? 0,
				banned: user?.banned ?? false,
				// The Discord account that is linked now, by name when it is known.
				discord: user?.discordUserId ? user.discord : null,
				discordUserId: user?.discordUserId ?? null,
				formLinked: linked.has(row.userId),
				answers: parseAnswers(row.answers),
				status: row.status,
				staffNote: row.staffNote,
				decidedBy: row.decidedBy,
				decidedByName: staff ? staff.nickname || staff.name : null,
				createdAt: row.createdAt.toISOString(),
				decidedAt: row.decidedAt?.toISOString() ?? null
			};
		}),
		page,
		pageSize: LINK_REQUESTS_PAGE,
		total,
		pending
	};
}

export const LINK_APPROVED_TITLE = "Your account is linked";
export const LINK_DECLINED_TITLE = "Your link request was declined";
export const LINK_REMOVED_TITLE = "Your account link was removed";

async function notify(prisma: PrismaClient, userId: number, icon: string, title: string, message: string): Promise<void> {
	try {
		await new NotificationService(prisma)
			.create(userId, icon, title, message);
	} catch (error) {
		console.error(`[Link] notification for user ${userId} failed:`, error);
	}
	// The account page and the paint toolbar read the profile again.
	emitToUser(userId, "link");
}

/**
 * Approves or declines a pending request. The status change repeats the
 * "pending" condition, so two admins cannot both decide one request.
 */
export async function decideLinkRequest(prisma: PrismaClient, actorId: number, requestId: number, approve: boolean, note: string | null) {
	const request = await prisma.$transaction(async (tx) => {
		const row = await tx.linkRequest.findUnique({ where: { id: requestId } });
		if (!row) throw new LinkError(404, "Request not found");
		if (row.status !== "pending") throw new LinkError(409, "This request was decided already");
		const user = await tx.user.findUnique({ where: { id: row.userId }, select: { id: true } });
		if (!user) throw new LinkError(404, "The account of this request is gone");
		const claimed = await tx.linkRequest.updateMany({
			where: { id: requestId, status: "pending" },
			data: { status: approve ? "approved" : "declined", staffNote: approve ? null : note, decidedBy: actorId, decidedAt: new Date() }
		});
		if (claimed.count !== 1) throw new LinkError(409, "This request was decided already");
		if (approve) {
			await tx.userLink.upsert({ where: { userId: row.userId }, create: { userId: row.userId, method: "form" }, update: {} });
		}
		return row;
	});
	await logModAction(prisma, {
		actorId,
		action: approve ? "link-approve" : "link-decline",
		targetUserId: request.userId,
		details: { requestId, ...(note && !approve ? { note } : {}) }
	});
	await (approve
		? notify(prisma, request.userId, "info", LINK_APPROVED_TITLE, "Staff approved your link request.")
		: notify(prisma, request.userId, "info", LINK_DECLINED_TITLE, note
			? `Staff note: ${escapeMarkdown(note)}\n\nYou can send a new request after 24 hours.`
			: "You can send a new request after 24 hours."));
	void emitToStaff("link-request");
	return { success: true as const, userId: request.userId };
}

/** Backslash-escapes ASCII punctuation, so a note shows as typed in the Markdown message. */
function escapeMarkdown(text: string): string {
	return text.replaceAll(/[!-/:-@[-`{-~]/g, String.raw`\$&`);
}

/** Removes the form link of an account (the requests stay as history). */
export async function removeFormLink(prisma: PrismaClient, actorId: number, userId: number) {
	const removed = await prisma.userLink.deleteMany({ where: { userId } });
	if (removed.count === 0) throw new LinkError(404, "This account has no form link");
	await logModAction(prisma, { actorId, action: "link-remove", targetUserId: userId });
	await notify(prisma, userId, "info", LINK_REMOVED_TITLE, "Staff removed the link of your account.");
	return { success: true as const };
}

/** Account deletion (services/user.ts): the answers and the link go with the account. */
export async function deleteLinkRows(tx: Prisma.TransactionClient, userId: number): Promise<void> {
	await tx.linkRequest.deleteMany({ where: { userId } });
	await tx.userLink.deleteMany({ where: { userId } });
	await tx.heldDroplets.deleteMany({ where: { userId } });
}
