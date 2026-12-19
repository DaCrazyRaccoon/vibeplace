import { Prisma, type PrismaClient } from "@prisma/client";
import { englishDataset, englishRecommendedTransformers, RegExpMatcher } from "obscenity";
import { startOfUtcWeekWindow } from "../utils/day-bucket.js";
import { ACTIVITY_KEEP_MS, ACTIVITY_PAGE, deleteAllianceActivity, notifyLeaders, plainName, signalMembers } from "./alliance-activity.js";
import { AllianceActionError } from "./alliance-additions.js";
import { allianceLevel, levelView } from "./alliance-levels.js";
import { NotificationService } from "./notification.js";
import { allianceRegions } from "./region-claims.js";

/**
 * Alliance social features (routes/alliance-social.ts): the chat, the
 * activity feed, the member contribution table, join requests, invite link
 * limits, the public alliance page and each member's choice to hide the
 * alliance template. Tables AllianceMessage, AllianceActivity,
 * AllianceJoinRequest and AllianceMemberPref (migration
 * 20261212000000_alliance_social).
 *
 * This file must not import alliance.ts (it imports this file). Approving a
 * join request is in alliance.ts, next to the join by invite it shares its
 * transaction with.
 */

export const CHAT_MAX_LENGTH = 300;
export const CHAT_PAGE = 50;
export const CHAT_KEEP = 500;
/** Messages one account may post in CHAT_RATE_WINDOW_MS. */
export const CHAT_RATE_LIMIT = 5;
export const CHAT_RATE_WINDOW_MS = 10_000;
export const REQUEST_MESSAGE_MAX = 200;
/** Open join requests one player may have. */
export const REQUEST_MAX_OPEN = 3;
/** Rows of the contribution table. */
export const CONTRIBUTIONS_MAX = 100;
const CONTRIBUTIONS_TTL_MS = 60_000;
const PUBLIC_PAGE_TTL_MS = 60_000;
const CACHE_MAX = 500;
/** Members the public page lists. */
export const PUBLIC_TOP_MEMBERS = 10;
/** A leader hears of the same requester once in this time. */
const REQUEST_NOTICE_MS = 24 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export const INVITE_EXPIRY_DAYS: readonly (number | null)[] = [null, 1, 7];
export const INVITE_MAX_USES: readonly (number | null)[] = [null, 1, 10, 50];

export const OFFENSIVE_TEXT = "The text contains offensive words";

const textMatcher = new RegExpMatcher({
	...englishDataset.build(),
	...englishRecommendedTransformers
});

type Db = PrismaClient | Prisma.TransactionClient;

const displayName = (user: { nickname: string | null; name: string | null } | null | undefined) => user?.nickname || user?.name || "Unknown";

/** Control characters and line or paragraph separators: never part of a chat line. */
function isControlCharacter(char: string): boolean {
	const code = char.codePointAt(0)!;
	return code < 0x20 || (code >= 0x7F && code <= 0x9F) || code === 0x20_28 || code === 0x20_29;
}

/**
 * Text a player wrote for others: trimmed, not empty, `max` characters at
 * most, no control characters, and refused (not censored) when the word
 * filter of the usernames matches.
 */
export function cleanText(value: unknown, max: number, what: string): string {
	if (typeof value !== "string") {
		throw new AllianceActionError(`${what} must be text`, 400);
	}
	const text = value.trim();
	if (text.length === 0) {
		throw new AllianceActionError(`${what} is empty`, 400);
	}
	if ([...text].length > max) {
		throw new AllianceActionError(`${what} too long (max ${max} characters)`, 400);
	}
	if ([...text].some(isControlCharacter)) {
		throw new AllianceActionError(`${what} contains characters that are not allowed`, 400);
	}
	if (textMatcher.hasMatch(text)) {
		throw new AllianceActionError(OFFENSIVE_TEXT, 400);
	}
	return text;
}

async function membershipOf(db: Db, userId: number): Promise<{ allianceId: number; leader: boolean }> {
	const user = await db.user.findUnique({ where: { id: userId }, select: { allianceId: true, allianceRole: true } });
	if (!user?.allianceId) {
		throw new Error("Forbidden");
	}
	return { allianceId: user.allianceId, leader: user.allianceRole === "admin" };
}

async function leaderOf(db: Db, userId: number): Promise<number> {
	const { allianceId, leader } = await membershipOf(db, userId);
	if (!leader) {
		throw new Error("Forbidden");
	}
	return allianceId;
}

async function namesOf(db: Db, ids: Iterable<number>) {
	const unique = [...new Set(ids)];
	if (unique.length === 0) return new Map<number, { name: string; picture: string | null }>();
	const users = await db.user.findMany({ where: { id: { in: unique } }, select: { id: true, name: true, nickname: true, picture: true } });
	return new Map(users.map(user => [user.id, { name: displayName(user), picture: user.picture }]));
}

/** The `before` cursor of a paged list: a positive id, or undefined for the newest page. */
export function parseBefore(value: unknown): number | undefined {
	if (value === undefined || value === "") return undefined;
	const id = Number.parseInt(String(value), 10);
	if (!Number.isInteger(id) || id < 1 || String(id) !== String(value)) {
		throw new AllianceActionError("Bad Request", 400);
	}
	return id;
}

/* ---------------- Chat ----------------------------------------------- */

/** One page of the chat of the caller's alliance, oldest first (members). */
export async function chatPage(prisma: PrismaClient, userId: number, before?: number) {
	const { allianceId, leader } = await membershipOf(prisma, userId);
	const rows = await prisma.allianceMessage.findMany({
		where: { allianceId, deletedBy: null, ...(before !== undefined && { id: { lt: before } }) },
		orderBy: { id: "desc" },
		take: CHAT_PAGE + 1,
		select: { id: true, userId: true, body: true, createdAt: true }
	});
	const hasMore = rows.length > CHAT_PAGE;
	const page = rows.slice(0, CHAT_PAGE)
		.toReversed();
	const [names, reported] = await Promise.all([
		namesOf(prisma, page.map(row => row.userId)),
		reportedMessageIds(prisma, userId)
	]);
	return {
		messages: page.map((row) => {
			const author = names.get(row.userId);
			return {
				id: row.id,
				userId: row.userId,
				name: author?.name ?? "Unknown",
				...(author?.picture && { picture: author.picture }),
				body: row.body,
				createdAt: row.createdAt.toISOString(),
				...(reported.has(row.id) && { reported: true })
			};
		}),
		hasMore,
		canModerate: leader
	};
}

/** Keeps the newest CHAT_KEEP messages of an alliance. Returns the rows removed. */
export async function pruneChat(db: Db, allianceId: number): Promise<number> {
	const [edge] = await db.$queryRaw<{ id: number }[]>(
		Prisma.sql`SELECT id FROM AllianceMessage WHERE allianceId = ${allianceId} ORDER BY id DESC LIMIT 1 OFFSET ${CHAT_KEEP}`
	);
	if (!edge) return 0;
	const removed = await db.allianceMessage.deleteMany({ where: { allianceId, id: { lte: edge.id } } });
	return removed.count;
}

/** Posts a message to the chat of the caller's alliance (members who are not suspended). */
export async function postChat(prisma: PrismaClient, userId: number, body: unknown, suspended: boolean) {
	const { allianceId } = await membershipOf(prisma, userId);
	if (suspended) {
		throw new AllianceActionError("Suspended accounts cannot post in the chat", 403);
	}
	const text = cleanText(body, CHAT_MAX_LENGTH, "Message");
	const row = await prisma.allianceMessage.create({
		data: { allianceId, userId, body: text },
		select: { id: true, createdAt: true }
	});
	await pruneChat(prisma, allianceId);
	void signalMembers(prisma, allianceId, "alliance-chat");
	const author = (await namesOf(prisma, [userId])).get(userId);
	return {
		message: {
			id: row.id,
			userId,
			name: author?.name ?? "Unknown",
			...(author?.picture && { picture: author.picture }),
			body: text,
			createdAt: row.createdAt.toISOString()
		}
	};
}

/** Deletes a chat message of the caller's alliance: its author or a leader. */
export async function deleteChat(prisma: PrismaClient, userId: number, messageId: number) {
	const { allianceId, leader } = await membershipOf(prisma, userId);
	const row = await prisma.allianceMessage.findFirst({ where: { id: messageId, allianceId, deletedBy: null }, select: { userId: true } });
	if (!row) {
		throw new AllianceActionError("Not Found", 404);
	}
	if (!leader && row.userId !== userId) {
		throw new Error("Forbidden");
	}
	await prisma.allianceMessage.updateMany({ where: { id: messageId, allianceId, deletedBy: null }, data: { deletedBy: userId } });
	void signalMembers(prisma, allianceId, "alliance-chat");
	return { success: true };
}

/* ---------------- Chat reports --------------------------------------- */

/** Longest note a player adds to the report of a chat message. */
export const CHAT_REPORT_NOTES_MAX = 500;

/**
 * A reported chat message is a ticket about its author (services/ticket.ts)
 * with no image. The Ticket table has no column for the message, so the notes
 * carry it in three lines the server writes and reads back:
 *
 *   Alliance chat #<message id> in alliance #<alliance id> "<alliance name>"
 *   Message: <the text, as a JSON string>
 *   Notes: <what the reporter wrote>        (left out without a note)
 *
 * The text is a copy: the report stays readable after the message is deleted
 * or pruned. A ticket with an image is never read as a chat report: every
 * other way to make a ticket needs an image, so a player cannot fake these
 * lines in the notes of a pixel report.
 */
const CHAT_REPORT_PREFIX = "Alliance chat #";
const CHAT_REPORT_HEAD = /^Alliance chat #(\d+) in alliance #(\d+) "(.*)"$/u;

export interface ChatReportContext {
	messageId: number;
	allianceId: number;
	allianceName: string;
	/** The reported text, as it was when it was reported. */
	body: string;
	/** What the reporter added, "" without a note. */
	notes: string;
}

export function chatReportNotes(context: ChatReportContext): string {
	const lines = [
		`${CHAT_REPORT_PREFIX}${context.messageId} in alliance #${context.allianceId} "${context.allianceName.replaceAll(/[\r\n]+/gu, " ")}"`,
		`Message: ${JSON.stringify(context.body)}`
	];
	if (context.notes !== "") {
		lines.push(`Notes: ${context.notes}`);
	}
	return lines.join("\n");
}

/** The chat message a ticket is about, or null for any other ticket. */
export function chatReportContext(ticket: { notes: string; hasImage: boolean }): ChatReportContext | null {
	if (ticket.hasImage || !ticket.notes.startsWith(CHAT_REPORT_PREFIX)) return null;
	const [head = "", message = "", ...rest] = ticket.notes.split("\n");
	const match = CHAT_REPORT_HEAD.exec(head);
	if (!match || !message.startsWith("Message: ")) return null;
	let body: unknown;
	try {
		body = JSON.parse(message.slice("Message: ".length));
	} catch {
		return null;
	}
	if (typeof body !== "string") return null;
	const notes = rest.join("\n");
	return {
		messageId: Number(match[1]),
		allianceId: Number(match[2]),
		allianceName: match[3]!,
		body,
		notes: notes.startsWith("Notes: ") ? notes.slice("Notes: ".length) : ""
	};
}

/** The ids of the chat messages the player reported. */
async function reportedMessageIds(db: Db, userId: number): Promise<Set<number>> {
	const rows = await db.ticket.findMany({
		where: { userId, image: null, notes: { startsWith: CHAT_REPORT_PREFIX } },
		select: { notes: true }
	});
	const ids = new Set<number>();
	for (const row of rows) {
		const context = chatReportContext({ notes: row.notes, hasImage: false });
		if (context) ids.add(context.messageId);
	}
	return ids;
}

/**
 * What the report of a chat message needs: the message of the caller's own
 * alliance (404 when it is gone), written by someone else, not reported by
 * the caller before (409), and the cleaned note.
 */
export async function chatReportTarget(prisma: PrismaClient, userId: number, messageId: number, rawNotes: unknown, suspended: boolean) {
	const { allianceId } = await membershipOf(prisma, userId);
	if (suspended) {
		throw new AllianceActionError("Suspended accounts cannot report messages", 403);
	}
	if (rawNotes !== undefined && typeof rawNotes !== "string") {
		throw new AllianceActionError("Invalid notes", 400);
	}
	const notes = (rawNotes ?? "").replaceAll(/\s+/gu, " ")
		.trim();
	if ([...notes].length > CHAT_REPORT_NOTES_MAX || [...notes].some(isControlCharacter)) {
		throw new AllianceActionError(`Notes must be at most ${CHAT_REPORT_NOTES_MAX} characters`, 400);
	}
	const row = await prisma.allianceMessage.findFirst({
		where: { id: messageId, allianceId, deletedBy: null },
		select: { userId: true, body: true }
	});
	const alliance = row && await prisma.alliance.findUnique({ where: { id: allianceId }, select: { name: true, hqLatitude: true, hqLongitude: true } });
	if (!row || !alliance) {
		throw new AllianceActionError("Not Found", 404);
	}
	if (row.userId === userId) {
		throw new AllianceActionError("You cannot report your own message", 400);
	}
	if ((await reportedMessageIds(prisma, userId)).has(messageId)) {
		throw new AllianceActionError("You already reported this message", 409);
	}
	return {
		reportedUserId: row.userId,
		chat: { messageId, allianceId },
		// The ticket needs a place: the headquarters, when the alliance has one.
		latitude: alliance.hqLatitude ?? 0,
		longitude: alliance.hqLongitude ?? 0,
		notes: chatReportNotes({ messageId, allianceId, allianceName: alliance.name, body: row.body, notes })
	};
}

/** The id of the newest shown chat message of an alliance, or 0. */
async function chatLatestId(db: Db, allianceId: number): Promise<number> {
	const row = await db.allianceMessage.findFirst({ where: { allianceId, deletedBy: null }, orderBy: { id: "desc" }, select: { id: true } });
	return row?.id ?? 0;
}

/* ---------------- Activity ------------------------------------------- */

function parseData(text: string): Record<string, string | number> {
	try {
		const data: unknown = JSON.parse(text);
		return data && typeof data === "object" && !Array.isArray(data) ? data as Record<string, string | number> : {};
	} catch {
		return {};
	}
}

/** One page of the activity feed of the caller's alliance, newest first (members). */
export async function activityPage(prisma: PrismaClient, userId: number, before?: number) {
	const { allianceId } = await membershipOf(prisma, userId);
	const rows = await prisma.allianceActivity.findMany({
		where: {
			allianceId,
			createdAt: { gte: new Date(Date.now() - ACTIVITY_KEEP_MS) },
			...(before !== undefined && { id: { lt: before } })
		},
		orderBy: { id: "desc" },
		take: ACTIVITY_PAGE + 1
	});
	const page = rows.slice(0, ACTIVITY_PAGE)
		.map(row => ({ ...row, data: parseData(row.data) }));
	const ids: number[] = [];
	for (const row of page) {
		if (row.userId !== null) ids.push(row.userId);
		if (typeof row.data["by"] === "number") ids.push(row.data["by"]);
	}
	const names = await namesOf(prisma, ids);
	return {
		entries: page.map((row) => {
			const { by, ...data } = row.data;
			return {
				id: row.id,
				kind: row.kind,
				userId: row.userId,
				name: row.userId === null ? null : names.get(row.userId)?.name ?? "Unknown",
				...(typeof by === "number" && { byId: by, byName: names.get(by)?.name ?? "Unknown" }),
				data,
				createdAt: row.createdAt.toISOString()
			};
		}),
		hasMore: rows.length > ACTIVITY_PAGE
	};
}

/* ---------------- Contributions -------------------------------------- */

export type ContributionSort = "week" | "donated";

export interface ContributionRow {
	userId: number;
	name: string;
	picture?: string;
	role: string;
	joinedAt: string | null;
	weekPixels: number;
	donated: number;
}

const contributionCache = new Map<string, { at: number; rows: Promise<ContributionRow[]> }>();

/** Empties the contribution cache (tests). */
export function clearContributionCache(): void {
	contributionCache.clear();
}

async function computeContributions(prisma: PrismaClient, allianceId: number, sort: ContributionSort): Promise<ContributionRow[]> {
	const [members, week, gifts] = await Promise.all([
		prisma.user.findMany({
			where: { allianceId },
			select: { id: true, name: true, nickname: true, picture: true, allianceRole: true, allianceJoinedAt: true }
		}),
		prisma.userRegionStats.groupBy({
			by: ["userId"],
			where: { allianceId, timePeriod: { gte: startOfUtcWeekWindow() } },
			_sum: { pixelsPainted: true }
		}),
		prisma.allianceLedger.groupBy({ by: ["userId"], where: { allianceId, kind: "donate" }, _sum: { amount: true } })
	]);
	const weekOf = new Map(week.map(row => [row.userId, Math.max(0, row._sum.pixelsPainted ?? 0)]));
	const giftsOf = new Map(gifts.map(row => [row.userId, row._sum.amount ?? 0]));
	const rows = members.map(member => ({
		userId: member.id,
		name: displayName(member),
		...(member.picture && { picture: member.picture }),
		role: member.allianceRole,
		joinedAt: member.allianceJoinedAt?.toISOString() ?? null,
		weekPixels: weekOf.get(member.id) ?? 0,
		donated: giftsOf.get(member.id) ?? 0
	}));
	const [first, second]: ["weekPixels" | "donated", "weekPixels" | "donated"] = sort === "donated" ? ["donated", "weekPixels"] : ["weekPixels", "donated"];
	rows.sort((a, b) => b[first] - a[first] || b[second] - a[second] || a.userId - b.userId);
	return rows.slice(0, CONTRIBUTIONS_MAX);
}

/**
 * The top CONTRIBUTIONS_MAX members of the caller's alliance by pixels of
 * the last seven days or by droplets given to the treasury, at most a
 * minute old (members).
 */
export async function contributions(prisma: PrismaClient, userId: number, sort: unknown): Promise<{ sort: ContributionSort; members: ContributionRow[] }> {
	const { allianceId } = await membershipOf(prisma, userId);
	const order: ContributionSort = sort === "donated" ? "donated" : "week";
	const key = `${allianceId}:${order}`;
	const now = Date.now();
	let kept = contributionCache.get(key);
	if (!kept || now - kept.at >= CONTRIBUTIONS_TTL_MS) {
		for (const [other, entry] of contributionCache) {
			if (now - entry.at >= CONTRIBUTIONS_TTL_MS || contributionCache.size > CACHE_MAX) contributionCache.delete(other);
		}
		const entry = { at: now, rows: computeContributions(prisma, allianceId, order) };
		kept = entry;
		contributionCache.set(key, entry);
		entry.rows.catch(() => {
			if (contributionCache.get(key) === entry) contributionCache.delete(key);
		});
	}
	return { sort: order, members: await kept.rows };
}

/* ---------------- Invite link ---------------------------------------- */

interface InviteRow {
	id: string;
	createdAt: Date;
	expiresAt: Date | null;
	maxUses: number | null;
	uses: number;
}

const inviteView = (invite: InviteRow) => ({
	code: invite.id,
	createdAt: invite.createdAt.toISOString(),
	expiresAt: invite.expiresAt?.toISOString() ?? null,
	maxUses: invite.maxUses,
	uses: invite.uses
});

/** Refuses an invite that is past its date or has no uses left (410). */
export function assertInviteUsable(invite: { expiresAt: Date | null; maxUses: number | null; uses: number }, now: Date = new Date()): void {
	if (invite.expiresAt && invite.expiresAt.getTime() <= now.getTime()) {
		throw new AllianceActionError("This invite link has expired", 410);
	}
	if (invite.maxUses !== null && invite.uses >= invite.maxUses) {
		throw new AllianceActionError("This invite link has no uses left", 410);
	}
}

function inviteLimits(body: { expiresInDays?: unknown; maxUses?: unknown } | undefined, now: Date) {
	const days = body?.expiresInDays ?? null;
	const maxUses = body?.maxUses ?? null;
	if (!INVITE_EXPIRY_DAYS.includes(days as number | null) || !INVITE_MAX_USES.includes(maxUses as number | null)) {
		throw new AllianceActionError("Bad Request", 400);
	}
	return {
		expiresAt: days === null ? null : new Date(now.getTime() + (days as number) * DAY_MS),
		maxUses: maxUses as number | null
	};
}

/** The invite link of the caller's alliance with its limits and uses (leaders). Made on first use. */
export async function getInvite(prisma: PrismaClient, userId: number) {
	const allianceId = await leaderOf(prisma, userId);
	const invite = await prisma.allianceInvite.findFirst({ where: { allianceId }, orderBy: { createdAt: "asc" } })
		?? await prisma.allianceInvite.create({ data: { allianceId } });
	return inviteView(invite);
}

/** Sets the expiry (counted from now) and the uses of the current link; the uses so far stay (leaders). */
export async function updateInvite(prisma: PrismaClient, userId: number, body: { expiresInDays?: unknown; maxUses?: unknown } | undefined) {
	const allianceId = await leaderOf(prisma, userId);
	const limits = inviteLimits(body, new Date());
	const current = await getInvite(prisma, userId);
	const invite = await prisma.allianceInvite.update({ where: { id: current.code, allianceId }, data: limits });
	return inviteView(invite);
}

/** Replaces the invite link: the old code stops working at once (leaders). */
export async function regenerateInvite(prisma: PrismaClient, userId: number, body: { expiresInDays?: unknown; maxUses?: unknown } | undefined) {
	const allianceId = await leaderOf(prisma, userId);
	const limits = inviteLimits(body, new Date());
	const invite = await prisma.$transaction(async (tx) => {
		await tx.allianceInvite.deleteMany({ where: { allianceId } });
		return await tx.allianceInvite.create({ data: { allianceId, ...limits } });
	});
	return inviteView(invite);
}

/* ---------------- Join requests -------------------------------------- */

const requestNotices = new Map<string, number>();

/** Forgets which leaders were told of which requester (tests). */
export function resetRequestNotices(): void {
	requestNotices.clear();
}

/** True once per requester and alliance in REQUEST_NOTICE_MS. */
function firstNotice(allianceId: number, userId: number): boolean {
	const now = Date.now();
	const key = `${allianceId}:${userId}`;
	const last = requestNotices.get(key);
	if (last !== undefined && now - last < REQUEST_NOTICE_MS) return false;
	if (requestNotices.size > 10_000) {
		for (const [other, at] of requestNotices) {
			if (now - at >= REQUEST_NOTICE_MS) requestNotices.delete(other);
		}
	}
	requestNotices.set(key, now);
	return true;
}

/** Asks to join an alliance (a signed-in player in no alliance, not suspended). */
export async function createJoinRequest(prisma: PrismaClient, userId: number, allianceId: number, message: unknown, suspended: boolean) {
	if (suspended) {
		throw new AllianceActionError("Suspended accounts cannot ask to join an alliance", 403);
	}
	const text = message === undefined || message === null || (typeof message === "string" && message.trim() === "")
		? null
		: cleanText(message, REQUEST_MESSAGE_MAX, "Message");
	const alliance = await prisma.alliance.findUnique({ where: { id: allianceId }, select: { id: true, name: true } });
	if (!alliance) {
		throw new AllianceActionError("Not Found", 404);
	}
	const [extra, banned] = await Promise.all([
		prisma.allianceExtra.findUnique({ where: { allianceId }, select: { acceptRequests: true } }),
		prisma.bannedUser.findUnique({ where: { userId_allianceId: { userId, allianceId } }, select: { id: true } })
	]);
	if (extra && !extra.acceptRequests) {
		throw new AllianceActionError("This alliance does not accept join requests", 403);
	}
	if (banned) {
		throw new AllianceActionError("You cannot ask to join this alliance", 403);
	}
	let requester: { name: string | null; nickname: string | null };
	try {
		requester = await prisma.$transaction(async (tx) => {
			// The user row lock makes two requests of one player run one at a time.
			const [user] = await tx.$queryRaw<{ allianceId: number | null; name: string | null; nickname: string | null }[]>(
				Prisma.sql`SELECT allianceId, name, nickname FROM User WHERE id = ${userId} LIMIT 1 FOR UPDATE`
			);
			if (!user) {
				throw new Error("User not found");
			}
			if (user.allianceId) {
				throw new AllianceActionError("You are already in an alliance", 409);
			}
			const open = await tx.allianceJoinRequest.findMany({ where: { userId }, select: { allianceId: true } });
			if (open.some(request => request.allianceId === allianceId)) {
				throw new AllianceActionError("Already requested", 409);
			}
			if (open.length >= REQUEST_MAX_OPEN) {
				throw new AllianceActionError(`You have ${REQUEST_MAX_OPEN} open join requests. Withdraw one first`, 409);
			}
			await tx.allianceJoinRequest.create({ data: { allianceId, userId, message: text } });
			return user;
		}, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
	} catch (error) {
		if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
			throw new AllianceActionError("Already requested", 409);
		}
		throw error;
	}
	if (firstNotice(allianceId, userId)) {
		void notifyLeaders(prisma, allianceId, "info", "New join request", `${plainName(displayName(requester))} asks to join ${plainName(alliance.name)}. Open the alliance window to answer.`);
	}
	return { success: true };
}

/** Takes back the caller's own request to an alliance. */
export async function withdrawJoinRequest(prisma: PrismaClient, userId: number, allianceId: number) {
	const removed = await prisma.allianceJoinRequest.deleteMany({ where: { userId, allianceId } });
	if (removed.count === 0) {
		throw new AllianceActionError("Not Found", 404);
	}
	return { success: true };
}

/** The caller's open join requests, newest first. */
export async function myJoinRequests(prisma: PrismaClient, userId: number) {
	const rows = await prisma.allianceJoinRequest.findMany({ where: { userId }, orderBy: { id: "desc" } });
	const alliances = await prisma.alliance.findMany({ where: { id: { in: rows.map(row => row.allianceId) } }, select: { id: true, name: true } });
	const names = new Map(alliances.map(alliance => [alliance.id, alliance.name]));
	return {
		requests: rows.filter(row => names.has(row.allianceId))
			.map(row => ({ allianceId: row.allianceId, name: names.get(row.allianceId)!, message: row.message, createdAt: row.createdAt.toISOString() })),
		max: REQUEST_MAX_OPEN
	};
}

/** The open join requests of the caller's alliance, oldest first (leaders). */
export async function listJoinRequests(prisma: PrismaClient, userId: number) {
	const allianceId = await leaderOf(prisma, userId);
	const [rows, extra] = await Promise.all([
		prisma.allianceJoinRequest.findMany({ where: { allianceId }, orderBy: { id: "asc" }, take: 200 }),
		prisma.allianceExtra.findUnique({ where: { allianceId }, select: { acceptRequests: true } })
	]);
	const users = await prisma.user.findMany({
		where: { id: { in: rows.map(row => row.userId) } },
		select: { id: true, name: true, nickname: true, picture: true, pixelsPainted: true }
	});
	const byId = new Map(users.map(user => [user.id, user]));
	return {
		acceptRequests: extra?.acceptRequests ?? true,
		requests: rows.map((row) => {
			const user = byId.get(row.userId);
			return {
				userId: row.userId,
				name: displayName(user),
				...(user?.picture && { picture: user.picture }),
				pixelsPainted: Math.max(0, user?.pixelsPainted ?? 0),
				message: row.message,
				createdAt: row.createdAt.toISOString()
			};
		})
	};
}

/** Declines a join request and tells the player (leaders). */
export async function declineJoinRequest(prisma: PrismaClient, userId: number, requesterId: number) {
	const allianceId = await leaderOf(prisma, userId);
	const removed = await prisma.allianceJoinRequest.deleteMany({ where: { userId: requesterId, allianceId } });
	if (removed.count === 0) {
		throw new AllianceActionError("Not Found", 404);
	}
	void notifyRequester(prisma, requesterId, allianceId, false);
	return { success: true };
}

/** Tells a player what became of their join request. Failures are logged. */
export async function notifyRequester(prisma: PrismaClient, requesterId: number, allianceId: number, approved: boolean): Promise<void> {
	try {
		const alliance = await prisma.alliance.findUnique({ where: { id: allianceId }, select: { name: true } });
		const name = plainName(alliance?.name ?? "The alliance");
		await new NotificationService(prisma)
			.create(
				requesterId,
				"info",
				approved ? "Join request approved" : "Join request declined",
				approved ? `You are now a member of ${name}.` : `${name} declined your join request.`
			);
	} catch (error) {
		console.error(`[Alliance] requester ${requesterId} not notified:`, error);
	}
}

/** Turns join requests of the caller's alliance on or off (leaders). Open requests stay. */
export async function setAcceptRequests(prisma: PrismaClient, userId: number, accept: unknown) {
	const allianceId = await leaderOf(prisma, userId);
	if (typeof accept !== "boolean") {
		throw new AllianceActionError("Bad Request", 400);
	}
	await prisma.allianceExtra.upsert({
		where: { allianceId },
		create: { allianceId, acceptRequests: accept },
		update: { acceptRequests: accept }
	});
	publicPages.delete(allianceId);
	return { success: true, acceptRequests: accept };
}

/** The open requests of a player who joined an alliance: all of them go. */
export async function clearJoinRequests(tx: Prisma.TransactionClient, userId: number): Promise<void> {
	await tx.allianceJoinRequest.deleteMany({ where: { userId } });
}

/* ---------------- Alliance template on the member's map --------------- */

/** Where the template of the caller's alliance goes on the map, and whether the caller hid it (members). */
export async function templatePlacement(prisma: PrismaClient, userId: number) {
	const { allianceId } = await membershipOf(prisma, userId);
	const [row, pref] = await Promise.all([
		prisma.allianceTemplate.findUnique({
			where: { allianceId },
			select: { name: true, gx: true, gy: true, w: true, h: true, naturalW: true, naturalH: true, imageHash: true, imageMime: true, setAt: true }
		}),
		prisma.allianceMemberPref.findUnique({ where: { userId }, select: { templateHidden: true } })
	]);
	return {
		template: row ? { ...row, setAt: row.setAt.toISOString() } : null,
		hidden: pref?.templateHidden ?? false
	};
}

/** Hides or shows the alliance template on the caller's map (members; kept with the account). */
export async function setTemplateHidden(prisma: PrismaClient, userId: number, hidden: unknown) {
	await membershipOf(prisma, userId);
	if (typeof hidden !== "boolean") {
		throw new AllianceActionError("Bad Request", 400);
	}
	await prisma.allianceMemberPref.upsert({ where: { userId }, create: { userId, templateHidden: hidden }, update: { templateHidden: hidden } });
	return { success: true, hidden };
}

/* ---------------- What GET /alliance adds ---------------------------- */

/** Level, chat and request fields of the alliance view of a member. */
export async function socialSummary(prisma: PrismaClient, allianceId: number, leader: boolean, pixels: number) {
	const [extra, latest, requests] = await Promise.all([
		prisma.allianceExtra.findUnique({ where: { allianceId }, select: { acceptRequests: true } }),
		chatLatestId(prisma, allianceId),
		leader ? prisma.allianceJoinRequest.count({ where: { allianceId } }) : Promise.resolve(null)
	]);
	return {
		...levelView(pixels),
		acceptRequests: extra?.acceptRequests ?? true,
		chatLatestId: latest,
		...(requests !== null && { requests })
	};
}

/* ---------------- Public page ---------------------------------------- */

export interface PublicAlliance {
	id: number;
	name: string;
	description: string;
	avatarHash: string | null;
	bannerHash: string | null;
	level: number;
	members: number;
	pixelsPainted: number;
	rank: number;
	createdAt: string;
	hq: { latitude: number; longitude: number } | null;
	acceptRequests: boolean;
	topMembers: { id: number; name: string; pixelsPainted: number }[];
	/** Cities the alliance holds (services/region-claims.ts). */
	regions: { cityId: number; name: string; since: string; share: number; latitude: number; longitude: number }[];
}

const publicPages = new Map<number, { at: number; page: Promise<PublicAlliance | null> }>();

/** Forgets the kept public pages (tests, and a change on this process). */
export function resetPublicAllianceCache(): void {
	publicPages.clear();
}

async function buildPublicAlliance(prisma: PrismaClient, id: number): Promise<PublicAlliance | null> {
	const alliance = await prisma.alliance.findUnique({
		where: { id },
		select: { id: true, name: true, description: true, pixelsPainted: true, hqLatitude: true, hqLongitude: true, createdAt: true }
	});
	if (!alliance) return null;
	const pixels = Math.max(0, alliance.pixelsPainted);
	const [extra, images, members, ahead, top] = await Promise.all([
		prisma.allianceExtra.findUnique({ where: { allianceId: id }, select: { hqPublic: true, acceptRequests: true } }),
		prisma.allianceImage.findMany({ where: { allianceId: id }, select: { kind: true, hash: true } }),
		prisma.user.count({ where: { allianceId: id } }),
		prisma.alliance.count({ where: { pixelsPainted: { gt: alliance.pixelsPainted } } }),
		// Pixels painted in this alliance (region stats carry the alliance a
		// pixel was painted for), not each member's lifetime total.
		prisma.$queryRaw<{ id: number; name: string; nickname: string | null; pixelsPainted: unknown }[]>(Prisma.sql`
			SELECT u.id, u.name, u.nickname, COALESCE(SUM(s.pixelsPainted), 0) AS pixelsPainted
			FROM User u
			LEFT JOIN UserRegionStats s ON s.userId = u.id AND s.allianceId = ${id}
			WHERE u.allianceId = ${id}
			GROUP BY u.id
			ORDER BY pixelsPainted DESC, u.id ASC
			LIMIT ${PUBLIC_TOP_MEMBERS}
		`)
	]);
	const shown = extra?.hqPublic && alliance.hqLatitude !== null && alliance.hqLongitude !== null;
	return {
		id: alliance.id,
		name: alliance.name,
		description: alliance.description ?? "",
		avatarHash: images.find(image => image.kind === "avatar")?.hash ?? null,
		bannerHash: images.find(image => image.kind === "banner")?.hash ?? null,
		level: allianceLevel(pixels),
		members,
		pixelsPainted: pixels,
		rank: ahead + 1,
		createdAt: alliance.createdAt.toISOString(),
		hq: shown ? { latitude: alliance.hqLatitude!, longitude: alliance.hqLongitude! } : null,
		acceptRequests: extra?.acceptRequests ?? true,
		topMembers: top.map(member => ({ id: Number(member.id), name: displayName(member), pixelsPainted: Math.max(0, Number(member.pixelsPainted)) })),
		regions: await allianceRegions(prisma, alliance.id)
	};
}

/** What everyone may see of an alliance, at most a minute old; null when there is none. */
export function publicAlliance(prisma: PrismaClient, id: number): Promise<PublicAlliance | null> {
	const now = Date.now();
	const kept = publicPages.get(id);
	if (kept && now - kept.at < PUBLIC_PAGE_TTL_MS) return kept.page;
	if (publicPages.size >= CACHE_MAX) publicPages.clear();
	const entry = { at: now, page: buildPublicAlliance(prisma, id) };
	publicPages.set(id, entry);
	entry.page.catch(() => {
		if (publicPages.get(id) === entry) publicPages.delete(id);
	});
	return entry.page;
}

/* ---------------- Clean-up ------------------------------------------- */

/** The rows of a member who leaves their alliance (detachFromAlliance). */
export async function deleteMemberSocial(tx: Prisma.TransactionClient, userId: number): Promise<void> {
	await tx.allianceMemberPref.deleteMany({ where: { userId } });
}

/** The rows of an alliance that is being deleted. */
export async function deleteAllianceSocial(tx: Prisma.TransactionClient, allianceId: number): Promise<void> {
	await tx.allianceMessage.deleteMany({ where: { allianceId } });
	await tx.allianceJoinRequest.deleteMany({ where: { allianceId } });
	await deleteAllianceActivity(tx, allianceId);
	publicPages.delete(allianceId);
}

/** The rows of an account that is being deleted (services/user.ts): its chat messages and join requests. */
export async function deleteAccountSocial(tx: Prisma.TransactionClient, userId: number): Promise<void> {
	await tx.allianceMessage.deleteMany({ where: { userId } });
	await tx.allianceJoinRequest.deleteMany({ where: { userId } });
	await tx.allianceMemberPref.deleteMany({ where: { userId } });
}
