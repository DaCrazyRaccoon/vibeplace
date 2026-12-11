import { createHash } from "node:crypto";
import { Prisma, PrismaClient } from "@prisma/client";
import sharp from "sharp";
import { NotificationService } from "./notification.js";
import { hasImageMagic } from "./user-templates.js";

/**
 * Community votes on the next mosaic template (EventPoll, EventPollOption,
 * EventPollVote; migration 20261213000000_events_extra).
 *
 * An admin uploads one PNG per option, then creates the poll from 2 to 6 of
 * them. A player has one vote per poll and may move it until the poll
 * closes. Counts are shown to a player once they voted, and to everyone
 * once the poll is closed. Closing (the 30 s sweep, or an admin) stores the
 * winner and tells every player. Nothing here creates an event: the admin
 * downloads the winning picture and makes the mosaic with the usual form.
 */

export const POLL_MIN_OPTIONS = 2;
export const POLL_MAX_OPTIONS = 6;
export const POLL_TITLE_LENGTH = 120;
export const POLL_OPTION_TITLE_LENGTH = 80;
/** Largest option picture. */
export const POLL_IMAGE_MAX_BYTES = 512 * 1024;
const POLL_IMAGE_MAX_SIDE = 4000;
const POLL_IMAGE_MAX_PIXELS = 4_000_000;
/** Longest a poll may stay open. */
export const POLL_MAX_DAYS = 60;
/** Anti-brigading: an account votes once it is a day old and has painted 100 pixels. */
export const VOTE_MIN_ACCOUNT_AGE_MS = 24 * 60 * 60 * 1000;
export const VOTE_MIN_PIXELS = 100;
/** A closed poll stays in the players' list this long, so they can read the result. */
export const POLL_RESULT_DAYS = 3;
/** Pictures uploaded and not used in a poll: kept a day, 30 at most. */
const UNUSED_KEEP_MS = 24 * 60 * 60 * 1000;
const UNUSED_LIMIT = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

export class PollError extends Error {
	readonly status: number;

	constructor(message: string, status = 400) {
		super(message);
		this.name = "PollError";
		this.status = status;
	}
}

// eslint-disable-next-line no-control-regex -- control characters are what this looks for
const CONTROL = /[\u0000-\u001F\u007F]/;

/** A title as stored: trimmed, 1 to `max` characters, no control characters. */
function cleanTitle(value: unknown, max: number, what: string): string {
	if (typeof value !== "string") throw new PollError(`${what} is required`);
	const title = value.trim();
	if (title.length === 0 || title.length > max) throw new PollError(`${what} is required (max ${max} characters)`);
	if (CONTROL.test(title)) throw new PollError(`${what} has characters that cannot be used`);
	return title;
}

/** Stores one uploaded option picture (a PNG); the poll that uses it comes later. */
export async function storeOptionImage(prisma: PrismaClient, bytes: Buffer): Promise<{ imageId: number; width: number; height: number }> {
	if (bytes.length === 0 || !hasImageMagic(bytes, "image/png")) throw new PollError("The picture must be a PNG");
	let width: number;
	let height: number;
	try {
		const meta = await sharp(bytes, { pages: 1, limitInputPixels: POLL_IMAGE_MAX_PIXELS })
			.metadata();
		if (meta.format !== "png" || !meta.width || !meta.height) throw new Error("format");
		width = meta.width;
		height = meta.height;
		if (width > POLL_IMAGE_MAX_SIDE || height > POLL_IMAGE_MAX_SIDE) throw new PollError(`The picture is too large (max ${POLL_IMAGE_MAX_SIDE} px a side)`);
		// The whole picture, not only its header.
		await sharp(bytes, { pages: 1, limitInputPixels: POLL_IMAGE_MAX_PIXELS })
			.raw()
			.toBuffer();
	} catch (error) {
		if (error instanceof PollError) throw error;
		throw new PollError("The picture could not be read");
	}
	const unused = await prisma.eventPollOption.count({ where: { pollId: 0 } });
	if (unused >= UNUSED_LIMIT) throw new PollError("Too many unused pictures. Create the poll or try again tomorrow.");
	const hash = createHash("sha256")
		.update(bytes)
		.digest("hex");
	const row = await prisma.eventPollOption.create({
		data: { pollId: 0, position: 0, title: "", image: new Uint8Array(bytes), width, height, hash },
		select: { id: true }
	});
	return { imageId: row.id, width, height };
}

export interface NewPoll {
	title: unknown;
	closesAt: unknown;
	options: unknown;
}

export async function createPoll(prisma: PrismaClient, adminId: number, input: NewPoll): Promise<number> {
	const title = cleanTitle(input.title, POLL_TITLE_LENGTH, "Title");
	const closesAt = new Date(String(input.closesAt ?? ""));
	if (Number.isNaN(closesAt.getTime()) || closesAt <= new Date()) throw new PollError("The closing time must be in the future");
	if (closesAt.getTime() - Date.now() > POLL_MAX_DAYS * DAY_MS) throw new PollError(`A poll stays open ${POLL_MAX_DAYS} days at most`);
	if (!Array.isArray(input.options) || input.options.length < POLL_MIN_OPTIONS || input.options.length > POLL_MAX_OPTIONS) {
		throw new PollError(`A poll has ${POLL_MIN_OPTIONS} to ${POLL_MAX_OPTIONS} options`);
	}
	const options = (input.options as { title?: unknown; imageId?: unknown }[]).map((option, index) => {
		const imageId = option?.imageId;
		if (typeof imageId !== "number" || !Number.isInteger(imageId) || imageId < 1) throw new PollError(`Option ${index + 1} needs a picture`);
		return { title: cleanTitle(option?.title, POLL_OPTION_TITLE_LENGTH, `The title of option ${index + 1}`), imageId };
	});
	if (new Set(options.map(option => option.imageId)).size !== options.length) throw new PollError("Each option needs its own picture");
	return prisma.$transaction(async (tx) => {
		const poll = await tx.eventPoll.create({ data: { title, closesAt, createdBy: adminId }, select: { id: true } });
		for (const [position, option] of options.entries()) {
			// Only a picture no poll holds yet: a used one never moves to another poll.
			const taken = await tx.eventPollOption.updateMany({ where: { id: option.imageId, pollId: 0 }, data: { pollId: poll.id, position, title: option.title } });
			if (taken.count === 0) throw new PollError(`The picture of option ${position + 1} is gone. Upload it again.`);
		}
		return poll.id;
	});
}

interface PollRow {
	id: number;
	title: string;
	closesAt: Date;
	closedAt: Date | null;
	winnerOptionId: number | null;
	createdAt: Date;
}

const POLL_COLUMNS = { id: true, title: true, closesAt: true, closedAt: true, winnerOptionId: true, createdAt: true } as const;
const OPTION_COLUMNS = { id: true, pollId: true, position: true, title: true, width: true, height: true, hash: true } as const;

export function optionImageUrl(pollId: number, optionId: number, hash: string): string {
	return `/event/polls/${pollId}/options/${optionId}/image.png?v=${hash.slice(0, 12)}`;
}

async function countsOf(db: PrismaClient | Prisma.TransactionClient, pollIds: number[]): Promise<Map<number, number>> {
	if (pollIds.length === 0) return new Map();
	const groups = await db.eventPollVote.groupBy({ by: ["optionId"], where: { pollId: { in: pollIds } }, _count: { _all: true } });
	return new Map(groups.map(group => [group.optionId, group._count._all]));
}

/** One decimal, like the shares of an event. */
const percentOf = (votes: number, total: number) => (total > 0 ? Math.round((votes / total) * 1000) / 10 : 0);

async function views(prisma: PrismaClient, polls: PollRow[], reveal: (poll: PollRow) => boolean) {
	const ids = polls.map(poll => poll.id);
	const [options, counts] = await Promise.all([
		ids.length > 0 ? prisma.eventPollOption.findMany({ where: { pollId: { in: ids } }, select: OPTION_COLUMNS, orderBy: [{ pollId: "asc" }, { position: "asc" }] }) : [],
		countsOf(prisma, ids)
	]);
	return polls.map((poll) => {
		const own = options.filter(option => option.pollId === poll.id);
		const total = own.reduce((sum, option) => sum + (counts.get(option.id) ?? 0), 0);
		const shown = reveal(poll);
		return {
			id: poll.id,
			title: poll.title,
			createdAt: poll.createdAt,
			closesAt: poll.closesAt,
			closedAt: poll.closedAt,
			open: poll.closedAt === null && poll.closesAt > new Date(),
			winnerOptionId: poll.closedAt ? poll.winnerOptionId : null,
			// Counts stay on the server until the reader may see them.
			totalVotes: shown ? total : null,
			options: own.map(option => ({
				id: option.id,
				title: option.title,
				imageUrl: optionImageUrl(poll.id, option.id, option.hash),
				width: option.width,
				height: option.height,
				votes: shown ? counts.get(option.id) ?? 0 : null,
				percent: shown ? percentOf(counts.get(option.id) ?? 0, total) : null
			}))
		};
	});
}

/** Why an account cannot vote, or null when it can. */
export type VoteBlock = "suspended" | "new" | "pixels";

export async function voteBlock(prisma: PrismaClient, userId: number): Promise<VoteBlock | null> {
	const user = await prisma.user.findUnique({ where: { id: userId }, select: { banned: true, timeoutUntil: true, createdAt: true, pixelsPainted: true } });
	if (!user || user.banned || user.timeoutUntil > new Date()) return "suspended";
	if (Date.now() - user.createdAt.getTime() < VOTE_MIN_ACCOUNT_AGE_MS) return "new";
	if (user.pixelsPainted < VOTE_MIN_PIXELS) return "pixels";
	return null;
}

/**
 * For players: the open polls and those closed in the last days. Counts are
 * in the answer only for a poll the viewer voted in or that is closed.
 */
export async function listPolls(prisma: PrismaClient, viewerId: number | null) {
	const polls = await prisma.eventPoll.findMany({
		where: { OR: [{ closedAt: null }, { closedAt: { gte: new Date(Date.now() - POLL_RESULT_DAYS * DAY_MS) } }] },
		orderBy: [{ closesAt: "asc" }, { id: "asc" }],
		take: 10,
		select: POLL_COLUMNS
	});
	const votes = viewerId === null || polls.length === 0
		? []
		: await prisma.eventPollVote.findMany({ where: { userId: viewerId, pollId: { in: polls.map(poll => poll.id) } }, select: { pollId: true, optionId: true } });
	const voteOf = new Map(votes.map(vote => [vote.pollId, vote.optionId]));
	const listed = await views(prisma, polls, poll => poll.closedAt !== null || voteOf.has(poll.id));
	return {
		polls: listed.map(poll => ({ ...poll, myVote: voteOf.get(poll.id) ?? null })),
		// Null for a visitor: they sign in first.
		voteBlock: viewerId === null || polls.length === 0 ? null : await voteBlock(prisma, viewerId),
		rules: { minAccountAgeHours: VOTE_MIN_ACCOUNT_AGE_MS / 3_600_000, minPixels: VOTE_MIN_PIXELS }
	};
}

/** For admins: the newest polls with their live counts. */
export async function listPollsForAdmin(prisma: PrismaClient) {
	const polls = await prisma.eventPoll.findMany({ orderBy: { id: "desc" }, take: 30, select: POLL_COLUMNS });
	return views(prisma, polls, () => true);
}

const BLOCK_TEXT: Record<VoteBlock, string> = {
	suspended: "Suspended accounts cannot vote",
	new: "Your account must be a day old to vote",
	pixels: `Paint ${VOTE_MIN_PIXELS} pixels to vote`
};

/** Casts or moves the player's vote. One row per player and poll, written under the poll's row lock. */
export async function castVote(prisma: PrismaClient, userId: number, pollId: number, optionId: unknown): Promise<void> {
	if (typeof optionId !== "number" || !Number.isInteger(optionId) || optionId < 1) throw new PollError("Pick an option");
	const block = await voteBlock(prisma, userId);
	if (block) throw new PollError(BLOCK_TEXT[block], 403);
	await prisma.$transaction(async (tx) => {
		const open = await tx.$queryRaw<{ id: number }[]>(Prisma.sql`SELECT id FROM EventPoll WHERE id = ${pollId} AND closedAt IS NULL AND closesAt > ${new Date()} FOR UPDATE`);
		if (open.length === 0) {
			const exists = await tx.eventPoll.findUnique({ where: { id: pollId }, select: { id: true } });
			throw exists ? new PollError("This poll is closed", 409) : new PollError("Poll not found", 404);
		}
		const option = await tx.eventPollOption.findFirst({ where: { id: optionId, pollId }, select: { id: true } });
		if (!option) throw new PollError("This poll has no such option");
		await tx.eventPollVote.upsert({
			where: { pollId_userId: { pollId, userId } },
			create: { pollId, userId, optionId },
			update: { optionId }
		});
	});
}

/**
 * Closes a poll: stores the winner (most votes; the earlier option on a
 * tie; none without votes) and tells every player. False when it was closed
 * already or does not exist.
 */
export async function closePoll(prisma: PrismaClient, pollId: number): Promise<boolean> {
	const closed = await prisma.$transaction(async (tx) => {
		const open = await tx.$queryRaw<{ id: number; title: string }[]>(Prisma.sql`SELECT id, title FROM EventPoll WHERE id = ${pollId} AND closedAt IS NULL FOR UPDATE`);
		const poll = open[0];
		if (!poll) return null;
		const options = await tx.eventPollOption.findMany({ where: { pollId }, select: { id: true, title: true, position: true }, orderBy: { position: "asc" } });
		const counts = await countsOf(tx, [pollId]);
		const total = options.reduce((sum, option) => sum + (counts.get(option.id) ?? 0), 0);
		let winner: typeof options[number] | null = null;
		for (const option of options) {
			if (total > 0 && (counts.get(option.id) ?? 0) > (winner ? counts.get(winner.id) ?? 0 : 0)) winner = option;
		}
		await tx.eventPoll.update({ where: { id: pollId }, data: { closedAt: new Date(), winnerOptionId: winner?.id ?? null } });
		return { title: poll.title, winner, votes: winner ? counts.get(winner.id) ?? 0 : 0, total };
	});
	if (!closed) return false;
	try {
		await new NotificationService(prisma)
			.createSystemNotification(
				"event",
				`Vote closed: ${closed.title}`,
				closed.winner
					? `The vote "${closed.title}" is closed.\n\n**Winner** ${closed.winner.title}\n\n**Votes** ${closed.votes.toLocaleString()} of ${closed.total.toLocaleString()} (${percentOf(closed.votes, closed.total)}%)`
					: `The vote "${closed.title}" is closed. Nobody voted.`
			);
	} catch (error) {
		console.error("[EventPoll] close broadcast failed:", error);
	}
	return true;
}

/** Sweep: closes every poll whose time has passed and drops pictures no poll took within a day. */
export async function closeDuePolls(prisma: PrismaClient): Promise<void> {
	const due = await prisma.eventPoll.findMany({ where: { closedAt: null, closesAt: { lte: new Date() } }, select: { id: true } });
	for (const poll of due) {
		try {
			await closePoll(prisma, poll.id);
		} catch (error) {
			console.error(`[EventPoll] closing poll ${poll.id} failed:`, error);
		}
	}
	try {
		await prisma.eventPollOption.deleteMany({ where: { pollId: 0, createdAt: { lt: new Date(Date.now() - UNUSED_KEEP_MS) } } });
	} catch (error) {
		console.error("[EventPoll] picture cleanup failed:", error);
	}
}

/** Removes a poll with its options and votes. False when there is none. */
export async function deletePoll(prisma: PrismaClient, pollId: number): Promise<{ title: string } | null> {
	if (pollId < 1) return null;
	return prisma.$transaction(async (tx) => {
		const poll = await tx.eventPoll.findUnique({ where: { id: pollId }, select: { title: true } });
		if (!poll) return null;
		await tx.eventPollVote.deleteMany({ where: { pollId } });
		await tx.eventPollOption.deleteMany({ where: { pollId } });
		await tx.eventPoll.delete({ where: { id: pollId } });
		return poll;
	});
}

/** The PNG of one option of a poll. */
export async function optionImage(prisma: PrismaClient, pollId: number, optionId: number): Promise<{ image: Buffer; hash: string; title: string } | null> {
	if (pollId < 1) return null;
	const row = await prisma.eventPollOption.findFirst({ where: { id: optionId, pollId }, select: { image: true, hash: true, title: true } });
	return row ? { image: Buffer.from(row.image), hash: row.hash, title: row.title } : null;
}

/** The votes of an account that is being deleted. */
export async function deleteVotesOf(tx: Prisma.TransactionClient, userId: number): Promise<void> {
	await tx.eventPollVote.deleteMany({ where: { userId } });
}
