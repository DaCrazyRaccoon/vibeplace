import { Prisma, PrismaClient } from "@prisma/client";
import { isHiddenPixel, loadBlindAreas } from "./blind-canvas.js";
import { dayBucket, startOfUtcMonth, startOfUtcWeekWindow } from "../utils/day-bucket.js";
import { escapeHtmlAndTrim } from "../utils/html.js";
import { UserService } from "./user.js";
import { ValidationError } from "../utils/error.js";
import { RegionService } from "./region.js";
import { PixelService, pixelService } from "./pixel.js";
import { badgeFields, topPainterId } from "./badges.js";
import { allianceTemplateSummary, deleteAllianceTemplate } from "./alliance-template.js";
import { AllianceActionError, allianceAdditionsSummary, deleteAllianceAdditions, deleteMemberAdditions, setHeadquarters } from "./alliance-additions.js";
import { announceLevel, logActivity, logActivitySafe } from "./alliance-activity.js";
import { assertInviteUsable, clearJoinRequests, deleteAllianceSocial, deleteMemberSocial, notifyRequester, resetPublicAllianceCache, socialSummary } from "./alliance-social.js";

/** VARCHAR(500) since the Batch 6 migration (audit D19). */
const ALLIANCE_DESCRIPTION_COLUMN_LENGTH = 500;

/** A request that lost a race to another one; the route answers 409 (audit B-22). */
/** A leader can rename the alliance once in this time. */
export const RENAME_EVERY_MS = 7 * 24 * 60 * 60 * 1000;

export class AllianceConflictError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "AllianceConflictError";
	}
}

/** Membership changes lock rows and must read what others committed meanwhile. */
const MEMBERSHIP_TX = { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted } as const;

/**
 * Takes a user out of their alliance inside `tx`: the one code path for
 * leaving, being banned from the alliance and deleting the account (audit
 * S-13, owner decision Q11). Returns the alliance the user left, or null
 * when they were in none (or not in `onlyFrom`, when given).
 *
 * Locks the user row, then the alliance row, in the order the paint path
 * uses (user, then alliance), so every membership change of one alliance
 * runs one at a time (audit B-22):
 * - the last member out removes the alliance, its invites and its ban list;
 *   two last members leaving at once no longer leave an empty alliance;
 * - when the last alliance admin leaves, the longest-standing member
 *   (earliest allianceJoinedAt, then lowest id; MariaDB sorts a NULL join
 *   date, from before the column existed, first) becomes admin, chosen
 *   inside the transaction. The same rule as deleteAccount (BUG-34h).
 * Run the transaction at READ COMMITTED so the counts see the changes of
 * the transaction that held the lock before.
 */
export async function detachFromAlliance(tx: Prisma.TransactionClient, userId: number, onlyFrom?: number): Promise<{ allianceId: number; dissolved: boolean } | null> {
	const [user] = await tx.$queryRaw<{ allianceId: number | null; allianceRole: string }[]>(
		Prisma.sql`SELECT allianceId, allianceRole FROM User WHERE id = ${userId} LIMIT 1 FOR UPDATE`
	);
	if (!user?.allianceId || (onlyFrom !== undefined && user.allianceId !== onlyFrom)) {
		return null;
	}
	const allianceId = user.allianceId;
	await tx.$queryRaw(Prisma.sql`SELECT id FROM Alliance WHERE id = ${allianceId} LIMIT 1 FOR UPDATE`);

	await tx.user.update({
		where: { id: userId },
		data: { allianceId: null, allianceRole: "member", allianceJoinedAt: null }
	});
	// The cashback pixels counted near this alliance's headquarters.
	await deleteMemberAdditions(tx, userId);
	// Their choice to hide the alliance template.
	await deleteMemberSocial(tx, userId);

	const remaining = await tx.user.count({ where: { allianceId } });
	if (remaining === 0) {
		await tx.allianceInvite.deleteMany({ where: { allianceId } });
		await tx.bannedUser.deleteMany({ where: { allianceId } });
		await deleteAllianceTemplate(tx, allianceId);
		await deleteAllianceAdditions(tx, allianceId);
		// Chat, activity feed and open join requests.
		await deleteAllianceSocial(tx, allianceId);
		await tx.alliance.delete({ where: { id: allianceId } });
		return { allianceId, dissolved: true };
	}

	if (user.allianceRole === "admin") {
		const admins = await tx.user.count({ where: { allianceId, allianceRole: "admin" } });
		if (admins === 0) {
			const heir = await tx.user.findFirst({
				where: { allianceId },
				orderBy: [{ allianceJoinedAt: "asc" }, { id: "asc" }],
				select: { id: true }
			});
			if (heir) {
				await tx.user.update({ where: { id: heir.id }, data: { allianceRole: "admin" } });
			}
		}
	}
	return { allianceId, dissolved: false };
}

type LeaderboardMode = "today" | "week" | "month" | "all-time";

/**
 * Member boards per (alliance, mode), kept 60 s (audit P-4): any member can
 * reload the board, and each build counts the members' pixels.
 */
const ALLIANCE_BOARD_TTL_MS = 60_000;
/** Boards kept at most; the oldest go first. */
const ALLIANCE_BOARD_CACHE_MAX = 500;
/** Most count statements (and pool connections) one board uses at once. */
const BOARD_LANES = 4;

/** One row of an alliance's member board. */
export interface AllianceBoardEntry {
	userId: number;
	name: string;
	picture?: string;
	equippedFlag: number;
	pixelsPainted: number;
	/** Badge fields from the member's LIFETIME count (services/badges.ts). */
	milestone?: number;
	topPainter?: true;
	lastLatitude: number | undefined;
	lastLongitude: number | undefined;
}
type AllianceBoard = AllianceBoardEntry[];
const allianceBoardCache = new Map<string, { board: AllianceBoard; at: number }>();
const allianceBoardInFlight = new Map<string, Promise<AllianceBoard>>();

function pruneAllianceBoardCache(): void {
	const now = Date.now();
	for (const [key, entry] of allianceBoardCache) {
		if (now - entry.at >= ALLIANCE_BOARD_TTL_MS) allianceBoardCache.delete(key);
	}
	// Map order is insertion order: the first keys are the oldest.
	for (const key of allianceBoardCache.keys()) {
		if (allianceBoardCache.size <= ALLIANCE_BOARD_CACHE_MAX) break;
		allianceBoardCache.delete(key);
	}
}

/** Empties the member-board cache (tests; an alliance change does not need it: the board may be 60 s old). */
export function clearAllianceBoardCache(): void {
	allianceBoardCache.clear();
}

function getDateFilter(mode: LeaderboardMode): { paintedAt?: { gte: Date } } {
	const now = new Date();

	switch (mode) {
	case "today":
		return { paintedAt: { gte: dayBucket(now) } };
	case "week":
		return { paintedAt: { gte: startOfUtcWeekWindow(now) } };
	case "month":
		return { paintedAt: { gte: startOfUtcMonth(now) } };
	case "all-time":
		return {};
	default:
		return {};
	}
}

export interface CreateAllianceInput {
	name: string;
}

export interface UpdateAllianceDescriptionInput {
	description: string;
}

export interface UpdateAllianceHQInput {
	latitude: number;
	longitude: number;
}

const PAGINATION_CONSTANTS = {
	PAGE_SIZE: 50
} as const;

export class AllianceService {
	private pixelService: PixelService;

	constructor(private prisma: PrismaClient) {
		this.pixelService = pixelService;
	}

	static isValidAllianceName(name: string): boolean {
		return name.length > 0 && name.length <= 16;
	}

	async getUserAlliance(userId: number) {
		const user = await this.prisma.user.findUnique({
			where: { id: userId },
			include: { alliance: true }
		});

		if (!user || !user.alliance) {
			throw new Error("No Alliance");
		}

		const memberCount = await this.prisma.user.count({
			where: { allianceId: user.alliance.id }
		});
		// Only when one is set: the dialog shows its entry point without another request.
		const template = await allianceTemplateSummary(this.prisma, user.alliance.id);
		// Treasury, pictures, and the prices and cashback rule the dialog shows.
		const additions = await allianceAdditionsSummary(this.prisma, user.alliance.id);
		// Level, chat marker, and for leaders the open join requests.
		const pixels = Math.max(0, user.alliance.pixelsPainted || 0);
		const social = await socialSummary(this.prisma, user.alliance.id, user.allianceRole === "admin", pixels);
		void announceLevel(this.prisma, user.alliance.id, pixels);
		// Leaders see when the next rename is allowed (null: now).
		const renamedAt = user.allianceRole === "admin"
			? (await this.prisma.allianceExtra.findUnique({ where: { allianceId: user.alliance.id }, select: { renamedAt: true } }))?.renamedAt
			: null;
		const renameAt = renamedAt ? renamedAt.getTime() + RENAME_EVERY_MS : 0;

		return {
			id: user.alliance.id,
			name: user.alliance.name,
			description: user.alliance.description || "",
			// 0 is a valid coordinate: the truthiness check hid the HQ of any
			// alliance on the equator or the prime meridian (audit, unlisted).
			hq: user.alliance.hqLatitude !== null && user.alliance.hqLongitude !== null
				? {
						latitude: user.alliance.hqLatitude,
						longitude: user.alliance.hqLongitude
					}
				: null,
			members: memberCount,
			pixelsPainted: user.alliance.pixelsPainted || 0,
			role: user.allianceRole,
			createdAt: user.alliance.createdAt.toISOString(),
			updatedAt: user.alliance.updatedAt.toISOString(),
			...(template && { template }),
			...additions,
			...social,
			...(user.allianceRole === "admin" && {
				renameFrom: renameAt > Date.now()
					? new Date(renameAt)
						.toISOString()
					: null 
			})
		};
	}

	async createAlliance(userId: number, input: CreateAllianceInput) {
		const { name: rawName } = input;

		if (!rawName || typeof rawName !== "string") {
			throw new ValidationError("empty_name");
		}

		// Stored trimmed, and a name of spaces alone is empty (audit, unlisted).
		const name = rawName.trim();
		if (name.length === 0) {
			throw new ValidationError("empty_name");
		}

		const user = await this.prisma.user.findUnique({
			where: { id: userId }
		});

		if (user?.allianceId) {
			throw new ValidationError("Already in alliance");
		}

		const existingAlliance = await this.prisma.alliance.findUnique({
			where: { name }
		});

		if (existingAlliance) {
			throw new ValidationError("name_taken");
		}

		if (!AllianceService.isValidAllianceName(name)) {
			throw new ValidationError("max_characters");
		}

		if (!UserService.isAcceptableUsername(name)) {
			throw new ValidationError("max_characters");
		}

		let result: { id: number };
		try {
			result = await this.prisma.$transaction(async (tx) => {
				// Create alliance with 0 pixels initially
				const alliance = await tx.alliance.create({
					data: {
						name,
						description: "",
						pixelsPainted: 0
					}
				});

				// Only a user still in no alliance becomes its admin (audit
				// B-22): two parallel creates used to leave the first alliance
				// behind without members. The refusal rolls the alliance back.
				const claimed = await tx.user.updateMany({
					where: { id: userId, allianceId: null },
					data: {
						allianceId: alliance.id,
						allianceRole: "admin",
						allianceJoinedAt: new Date()
					}
				});
				if (claimed.count === 0) {
					throw new ValidationError("Already in alliance");
				}
				await clearJoinRequests(tx, userId);

				return { id: alliance.id };
			});
		} catch (error) {
			// Another create took the name after the check above (audit B-22).
			if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
				throw new AllianceConflictError("name_taken");
			}
			throw error;
		}

		// Update UserRegionStats with new alliance
		await this.restampRegionStats(userId, null, result.id);

		return result;
	}

	/**
	 * Moves the user's region stats to the new alliance key. The membership
	 * change is committed already, so a failure here is logged, not answered
	 * as an error for a change that happened (audit B-22).
	 */
	private async restampRegionStats(userId: number, oldAllianceId: number | null, newAllianceId: number | null): Promise<void> {
		try {
			await this.pixelService.updateUserRegionStatsForAllianceChange(userId, oldAllianceId, newAllianceId);
		} catch (error) {
			console.error(`[Alliance] region stats of user ${userId} not moved from alliance ${oldAllianceId ?? 0} to ${newAllianceId ?? 0}:`, error);
		}
	}

	/**
	 * A leader renames the alliance, once every RENAME_EVERY_MS. The same
	 * checks as a new name; the old and new names go into the activity feed.
	 */
	async rename(userId: number, rawName: unknown): Promise<{ success: true; name: string }> {
		if (typeof rawName !== "string" || rawName.trim().length === 0) {
			throw new ValidationError("empty_name");
		}
		const name = rawName.trim();
		const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { allianceId: true, allianceRole: true } });
		if (!user?.allianceId || user.allianceRole !== "admin") {
			throw new Error("Forbidden");
		}
		const allianceId = user.allianceId;
		if (!AllianceService.isValidAllianceName(name) || !UserService.isAcceptableUsername(name)) {
			throw new ValidationError("max_characters");
		}
		const current = await this.prisma.alliance.findUnique({ where: { id: allianceId }, select: { name: true } });
		if (current?.name === name) {
			return { success: true, name };
		}
		const extra = await this.prisma.allianceExtra.findUnique({ where: { allianceId }, select: { renamedAt: true } });
		if (extra?.renamedAt && Date.now() - extra.renamedAt.getTime() < RENAME_EVERY_MS) {
			throw new ValidationError("rename_wait");
		}
		const taken = await this.prisma.alliance.findUnique({ where: { name }, select: { id: true } });
		if (taken && taken.id !== allianceId) {
			throw new ValidationError("name_taken");
		}
		try {
			await this.prisma.$transaction([
				this.prisma.alliance.update({ where: { id: allianceId }, data: { name } }),
				this.prisma.allianceExtra.upsert({
					where: { allianceId },
					create: { allianceId, renamedAt: new Date() },
					update: { renamedAt: new Date() }
				})
			]);
		} catch (error) {
			if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
				throw new ValidationError("name_taken");
			}
			throw error;
		}
		await logActivitySafe(this.prisma, allianceId, "renamed", userId, { from: current?.name ?? "", to: name });
		resetPublicAllianceCache();
		return { success: true, name };
	}

	async updateDescription(userId: number, input: UpdateAllianceDescriptionInput) {
		const { description } = input;

		// A missing or non-string description answered 500 (audit, unlisted).
		if (typeof description !== "string") {
			throw new ValidationError("Description must be text");
		}

		const user = await this.prisma.user.findUnique({
			where: { id: userId }
		});

		if (!user || !user.allianceId || user.allianceRole !== "admin") {
			throw new Error("Forbidden");
		}

		if (description.length > 500) {
			throw new ValidationError("Description too long (max 500 characters)");
		}

		const sanitized = escapeHtmlAndTrim(description);
		// The column holds 500 characters and the check must apply to what
		// is stored, i.e. the escaped text (audit D19).
		if (sanitized.length > ALLIANCE_DESCRIPTION_COLUMN_LENGTH) {
			throw new ValidationError(`Description too long (max ${ALLIANCE_DESCRIPTION_COLUMN_LENGTH} characters after escaping)`);
		}

		await this.prisma.alliance.update({
			where: { id: user.allianceId },
			data: { description: sanitized }
		});

		return { success: true };
	}

	async getInvites(userId: number) {
		const user = await this.prisma.user.findUnique({
			where: { id: userId }
		});

		if (!user || !user.allianceId || user.allianceRole !== "admin") {
			throw new Error("Forbidden");
		}

		let invite = await this.prisma.allianceInvite.findFirst({
			where: { allianceId: user.allianceId },
			orderBy: { createdAt: "asc" }
		});

		if (!invite) {
			invite = await this.prisma.allianceInvite.create({
				data: { allianceId: user.allianceId }
			});
		}

		return [invite.id];
	}

	async joinAlliance(userId: number, inviteId: string) {
		const user = await this.prisma.user.findUnique({
			where: { id: userId }
		});

		if (!user) {
			throw new Error("User not found");
		}

		if (!inviteId) {
			throw new ValidationError("Invalid invite");
		}

		const inviteRecord = await this.prisma.allianceInvite.findUnique({
			where: { id: inviteId }
		});

		if (!inviteRecord) {
			throw new Error("Not Found");
		}

		if (user.allianceId === inviteRecord.allianceId) {
			return { success: "true" };
		}

		if (user.allianceId) {
			throw new ValidationError("Already Reported");
		}

		const bannedUser = await this.prisma.bannedUser.findUnique({
			where: {
				userId_allianceId: {
					userId,
					allianceId: inviteRecord.allianceId
				}
			}
		});

		if (bannedUser) {
			throw new Error("Forbidden");
		}

		// A link past its date or out of uses answers 410 with its own text.
		assertInviteUsable(inviteRecord);

		const allianceId = inviteRecord.allianceId;
		const joined = await this.joinInTransaction(userId, allianceId, { inviteId });
		if (joined) {
			await logActivitySafe(this.prisma, allianceId, "join", userId);
		}

		return { success: "true" };
	}

	/**
	 * The one join transaction, for an invite link and for an approved join
	 * request. Returns true when the player joined now, false when they were
	 * a member already. With `inviteId` the invite is read again under the
	 * alliance lock (a regenerated link is "Not Found", a used-up one 410)
	 * and its use is counted. Every open join request of the player goes.
	 */
	private async joinInTransaction(userId: number, allianceId: number, via: { inviteId?: string; approvedBy?: number }): Promise<boolean> {
		const joined = await this.prisma.$transaction(async (tx) => {
			// Same lock order as detachFromAlliance: the user, then the alliance.
			// The alliance lock waits for a last member who is removing it.
			await tx.$queryRaw(Prisma.sql`SELECT id FROM User WHERE id = ${userId} LIMIT 1 FOR UPDATE`);
			const [alliance] = await tx.$queryRaw<{ id: number }[]>(
				Prisma.sql`SELECT id FROM Alliance WHERE id = ${allianceId} LIMIT 1 FOR UPDATE`
			);
			if (!alliance) {
				throw new Error("Not Found");
			}
			if (via.approvedBy !== undefined) {
				// The request must still be open: a withdrawal or a second leader was faster.
				const open = await tx.allianceJoinRequest.count({ where: { userId, allianceId } });
				if (open === 0) {
					throw new AllianceActionError("Not Found", 404);
				}
				const banned = await tx.bannedUser.findUnique({ where: { userId_allianceId: { userId, allianceId } }, select: { id: true } });
				if (banned) {
					throw new AllianceActionError("This player was removed from the alliance. Allow them back first", 409);
				}
			}
			if (via.inviteId !== undefined) {
				const invite = await tx.allianceInvite.findUnique({ where: { id: via.inviteId } });
				if (!invite || invite.allianceId !== allianceId) {
					throw new Error("Not Found");
				}
				assertInviteUsable(invite);
			}
			// Conditional join (audit B-22): the unconditional update let one
			// player join two alliances at once, the second one silently.
			// Don't increment alliance pixels here - only count pixels painted after joining
			const updated = await tx.user.updateMany({
				where: { id: userId, allianceId: null },
				data: {
					allianceId,
					allianceRole: "member",
					allianceJoinedAt: new Date()
				}
			});
			if (updated.count === 1) {
				if (via.inviteId !== undefined) {
					await tx.allianceInvite.update({ where: { id: via.inviteId }, data: { uses: { increment: 1 } } });
				}
				// A player in an alliance has no open requests anywhere.
				await clearJoinRequests(tx, userId);
				if (via.approvedBy !== undefined) {
					await logActivity(tx, allianceId, "request-approved", userId, { by: via.approvedBy });
				}
				return true;
			}
			const current = await tx.user.findUnique({ where: { id: userId }, select: { allianceId: true } });
			if (current?.allianceId === allianceId) {
				await clearJoinRequests(tx, userId);
				return false;
			}
			if (via.approvedBy !== undefined) {
				throw new AllianceActionError("This player joined another alliance", 409);
			}
			// L-23: the legacy text stays for old clients.
			throw new ValidationError("Already Reported");
		}, MEMBERSHIP_TX);

		// Update UserRegionStats with new alliance
		if (joined) {
			await this.restampRegionStats(userId, null, allianceId);
			resetPublicAllianceCache();
		}
		return joined;
	}

	/**
	 * A leader lets a player who asked in. The join is the transaction of a
	 * join by invite; when the player joined another alliance meanwhile the
	 * request is removed and the answer is 409.
	 */
	async approveJoinRequest(userId: number, requesterId: number) {
		const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { allianceId: true, allianceRole: true } });
		if (!user?.allianceId || user.allianceRole !== "admin") {
			throw new Error("Forbidden");
		}
		const allianceId = user.allianceId;
		try {
			await this.joinInTransaction(requesterId, allianceId, { approvedBy: userId });
		} catch (error) {
			// The request of a player who went elsewhere is of no use any more.
			if (error instanceof AllianceActionError && error.message === "This player joined another alliance") {
				await this.prisma.allianceJoinRequest.deleteMany({ where: { userId: requesterId, allianceId } });
			}
			throw error;
		}
		void notifyRequester(this.prisma, requesterId, allianceId, true);
		return { success: true };
	}

	async leaveAlliance(userId: number) {
		const user = await this.prisma.user.findUnique({
			where: { id: userId }
		});

		if (!user || !user.allianceId) {
			throw new Error("Forbidden");
		}

		// One code path with the ban and account-deletion paths (audit S-13):
		// the heir is the longest-standing member (owner decision Q11), and
		// the last member out removes the alliance.
		const left = await this.prisma.$transaction(tx => detachFromAlliance(tx, userId), MEMBERSHIP_TX);
		// Joining stamps the stats rows with the alliance; leaving takes the
		// stamp off again (audit BUG-34i). A parallel leave that won already
		// did it (left is null).
		if (left) {
			await this.restampRegionStats(userId, left.allianceId, null);
			resetPublicAllianceCache();
			if (!left.dissolved) {
				await logActivitySafe(this.prisma, left.allianceId, "leave", userId);
			}
		}

		return { success: true };
	}

	async updateHeadquarters(userId: number, input: UpdateAllianceHQInput) {
		const { latitude, longitude } = input;

		const user = await this.prisma.user.findUnique({
			where: { id: userId }
		});

		if (!user || !user.allianceId || user.allianceRole !== "admin") {
			throw new Error("Forbidden");
		}

		// A position off the globe was stored as given (audit, unlisted).
		if (!Number.isFinite(latitude) || !Number.isFinite(longitude)
			|| latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) {
			throw new ValidationError("Invalid coordinates");
		}

		// The first headquarters is free; moving it is paid from the treasury
		// (services/alliance-additions.ts).
		return await setHeadquarters(this.prisma, userId, latitude, longitude);
	}

	async getMembers(userId: number, page: number) {
		const pageSize = PAGINATION_CONSTANTS.PAGE_SIZE;

		const user = await this.prisma.user.findUnique({
			where: { id: userId }
		});

		if (!user || !user.allianceId || user.allianceRole !== "admin") {
			throw new Error("Forbidden");
		}

		const members = await this.prisma.user.findMany({
			where: { allianceId: user.allianceId },
			skip: page * pageSize,
			take: pageSize + 1,
			select: {
				id: true,
				name: true,
				nickname: true,
				picture: true,
				allianceRole: true
			}
		});

		const hasNext = members.length > pageSize;
		const data = hasNext ? members.slice(0, -1) : members;

		return {
			data: data.map(member => ({
				id: member.id,
				name: member.nickname || member.name || "Unknown",
				...(member.picture && { picture: member.picture }),
				role: member.allianceRole
			})),
			hasNext
		};
	}

	async getBannedMembers(userId: number, page: number) {
		const pageSize = PAGINATION_CONSTANTS.PAGE_SIZE;

		const user = await this.prisma.user.findUnique({
			where: { id: userId }
		});

		if (!user || !user.allianceId || user.allianceRole !== "admin") {
			throw new Error("Forbidden");
		}

		const bannedUsers = await this.prisma.bannedUser.findMany({
			where: { allianceId: user.allianceId },
			skip: page * pageSize,
			take: pageSize + 1
		});

		const userIds = bannedUsers.map(banned => banned.userId);
		const users = await this.prisma.user.findMany({
			where: { id: { in: userIds } },
			select: {
				id: true,
				nickname: true,
				name: true,
				picture: true
			}
		});

		const userMap = new Map(users.map(u => [u.id, u]));

		const hasNext = bannedUsers.length > pageSize;
		const data = hasNext ? bannedUsers.slice(0, -1) : bannedUsers;

		return {
			data: data.map(banned => {
				const user = userMap.get(banned.userId);
				return {
					id: banned.userId,
					name: user?.nickname || user?.name || "Unknown",
					picture: user?.picture || null
				};
			}),
			hasNext
		};
	}

	async promoteUser(userId: number, promotedUserId: number) {
		const user = await this.prisma.user.findUnique({
			where: { id: userId }
		});

		if (!user || !user.allianceId || user.allianceRole !== "admin") {
			throw new Error("Forbidden");
		}

		// A user outside the alliance is "Not Found" (404), not a Prisma
		// P2025 500 (audit B-19).
		const promoted = await this.prisma.user.updateMany({
			where: {
				id: promotedUserId,
				allianceId: user.allianceId
			},
			data: { allianceRole: "admin" }
		});
		if (promoted.count === 0) {
			throw new Error("Not Found");
		}
		await logActivitySafe(this.prisma, user.allianceId, "promoted", promotedUserId, { by: userId });
	}

	async banUser(userId: number, bannedUserId: number) {
		const user = await this.prisma.user.findUnique({
			where: { id: userId }
		});

		if (!user || !user.allianceId || user.allianceRole !== "admin") {
			throw new Error("Forbidden");
		}
		const allianceId = user.allianceId;

		// An admin banning themselves left the alliance without an admin
		// (audit, unlisted): hand the role over first, or leave instead.
		if (bannedUserId === userId) {
			throw new ValidationError("An alliance admin cannot ban themselves");
		}

		// Only a member of the caller's own alliance can be removed (audit
		// BUG-3): the update used to be keyed by user id alone, so any
		// alliance admin could kick any player out of any alliance.
		const target = await this.prisma.user.findUnique({
			where: { id: bannedUserId },
			select: { id: true, allianceId: true }
		});
		if (!target) {
			throw new Error("Not Found");
		}
		// The ban list comes before membership (audit B-26): a ban removes the
		// member, so a second ban of the same user answered 403 instead of
		// the intended no-op success.
		const listed = await this.prisma.bannedUser.findUnique({
			where: { userId_allianceId: { userId: bannedUserId, allianceId } },
			select: { userId: true }
		});
		if (!listed && target.allianceId !== allianceId) {
			throw new Error("Forbidden");
		}

		const removed = await this.prisma.$transaction(async (tx) => {
			// Same code path as leaving (audit S-13); only this alliance.
			const detached = await detachFromAlliance(tx, bannedUserId, allianceId);
			// The admin left at the same moment and the alliance is gone.
			if (detached?.dissolved) return detached;

			// A second ban of the same user is a no-op, not a unique-key 500 (audit BUG-34f).
			const alreadyBanned = await tx.bannedUser.findFirst({
				where: { userId: bannedUserId, allianceId }
			});
			if (!alreadyBanned) {
				await tx.bannedUser.create({
					data: {
						userId: bannedUserId,
						allianceId
					}
				});
			}
			return detached;
		}, MEMBERSHIP_TX);
		if (removed) {
			await this.restampRegionStats(bannedUserId, allianceId, null);
			resetPublicAllianceCache();
			if (!removed.dissolved) {
				await logActivitySafe(this.prisma, allianceId, "removed", bannedUserId, { by: userId });
			}
		}

		return { success: true };
	}

	async unbanUser(userId: number, unbannedUserId: number) {
		const user = await this.prisma.user.findUnique({
			where: { id: userId }
		});

		if (!user || !user.allianceId || user.allianceRole !== "admin") {
			throw new Error("Forbidden");
		}

		// A user who is not on the ban list is "Not Found" (404), not a Prisma
		// P2025 500 (audit B-19).
		const lifted = await this.prisma.bannedUser.deleteMany({
			where: {
				userId: unbannedUserId,
				allianceId: user.allianceId
			}
		});
		if (lifted.count === 0) {
			throw new Error("Not Found");
		}
		await logActivitySafe(this.prisma, user.allianceId, "restored", unbannedUserId, { by: userId });

		return { success: true };
	}

	async getLeaderboard(userId: number, mode: string): Promise<AllianceBoard> {
		const user = await this.prisma.user.findUnique({
			where: { id: userId }
		});

		if (!user || !user.allianceId) {
			throw new Error("Forbidden");
		}

		const allianceId = user.allianceId;
		const dateFilter = getDateFilter(mode as LeaderboardMode);
		const periodStart: Date | undefined = dateFilter?.paintedAt?.gte;
		const cacheKey = `${allianceId}:${mode}`;
		const cached = allianceBoardCache.get(cacheKey);
		if (cached && Date.now() - cached.at < ALLIANCE_BOARD_TTL_MS) {
			return cached.board;
		}
		// One computation per (alliance, mode) at a time: parallel requests
		// for a cold board share it.
		const running = allianceBoardInFlight.get(cacheKey);
		if (running) return await running;
		const computing = this.computeLeaderboard(allianceId, periodStart);
		allianceBoardInFlight.set(cacheKey, computing);
		try {
			const board = await computing;
			allianceBoardCache.set(cacheKey, { board, at: Date.now() });
			pruneAllianceBoardCache();
			return board;
		} finally {
			allianceBoardInFlight.delete(cacheKey);
		}
	}

	/**
	 * The member board of one alliance (audit P-4): the pixels each member
	 * painted since joining (and since `periodStart`), in at most BOARD_LANES
	 * statements, and the last pixels in one more. It used to run one count
	 * per member, up to 107 at once, which drained the connection pool. Same
	 * numbers, same order.
	 */
	private async computeLeaderboard(allianceId: number, periodStart: Date | undefined): Promise<AllianceBoard> {
		// One branch for every mode (audit S11): for all-time the date filter is
		// empty, so the per-member count starts at the alliance join date.
		// Get all members of this alliance
		const members = await this.prisma.user.findMany({
			where: { allianceId },
			select: {
				id: true,
				name: true,
				nickname: true,
				picture: true,
				equippedFlag: true,
				showLastPixel: true,
				allianceJoinedAt: true,
				// Only to balance the count queries below; never shown.
				pixelsPainted: true
			}
		});

		// Pixels painted by each member after joining the alliance within the
		// time period: the later of the join date and the period start. Only
		// members with a join date count, as before. Each count is one
		// index-only range of (paintedBy, paintedAt), as before, but they go in
		// at most BOARD_LANES statements (UNION ALL of the counts), balanced by
		// lifetime pixels: one statement for all members took 2-5 s for the
		// heaviest alliance of the production copy (one thread), one query per
		// member took 47-107 connections of the pool at once.
		const counted = members.filter(member => member.allianceJoinedAt);
		const lanes = Array.from({ length: Math.min(BOARD_LANES, counted.length) }, () => ({ weight: 0, members: [] as typeof counted }));
		const heaviestFirst = [...counted].sort((a, b) => b.pixelsPainted - a.pixelsPainted || a.id - b.id);
		for (const member of heaviestFirst) {
			let lane = lanes[0]!;
			for (const candidate of lanes) {
				if (candidate.weight < lane.weight) lane = candidate;
			}
			lane.members.push(member);
			lane.weight += Math.max(0, member.pixelsPainted) + 1;
		}
		const laneRows = await Promise.all(lanes.map(async lane => await this.prisma.$queryRaw<{ memberId: unknown; n: unknown }[]>(Prisma.join(
			lane.members.map(member => {
				const joined = member.allianceJoinedAt!;
				const from = periodStart && periodStart > joined ? periodStart : joined;
				// CAST: a bare parameter in a UNION select list comes back as bytes.
				return Prisma.sql`SELECT CAST(${member.id} AS SIGNED) AS memberId, (SELECT COUNT(*) FROM Pixel WHERE paintedBy = ${member.id} AND paintedAt >= ${from}) AS n`;
			}),
			" UNION ALL "
		))));
		const counts = new Map<number, number>();
		for (const row of laneRows.flat()) counts.set(Number(row.memberId), Number(row.n));
		const memberStats = counted.map(member => ({ ...member, lifetimePixels: member.pixelsPainted, pixelsPainted: counts.get(member.id) ?? 0 }));

		// Filter out members with no pixels and sort by pixels painted
		const validMembers = memberStats
			.filter(m => m && m.pixelsPainted > 0)
			.sort((a, b) => b!.pixelsPainted - a!.pixelsPainted)
			.slice(0, 50);

		// The last pixel of each shown member in one statement: one backward
		// index read per member (it was one query per member, all at once).
		const lastPixels = new Map<number, { latitude: number; longitude: number }>();
		const shown = validMembers.filter(m => m.showLastPixel);
		if (shown.length > 0) {
			const lasts = await this.prisma.$queryRaw<{ paintedBy: unknown; tileX: number; tileY: number; x: number; y: number }[]>(Prisma.join(
				shown.map(m => Prisma.sql`(SELECT paintedBy, tileX, tileY, x, y FROM Pixel WHERE paintedBy = ${m.id} ORDER BY paintedAt DESC, id DESC LIMIT 1)`),
				" UNION ALL "
			));
			const blind = await loadBlindAreas(this.prisma);
			for (const last of lasts) {
				// Not inside a running blind canvas (services/blind-canvas.ts).
				if (isHiddenPixel(blind, last.tileX, last.tileY, last.x, last.y)) continue;
				const coords = RegionService.pixelsToCoordinates([last.tileX, last.tileY], [last.x, last.y]);
				lastPixels.set(Number(last.paintedBy), coords);
			}
		}

		const topId = await topPainterId();
		return validMembers.map(member => {
			const memberLastPixels = member?.showLastPixel ? lastPixels.get(member.id) : undefined;
			return {
				userId: member!.id,
				name: member!.nickname || member!.name || "Unknown",
				...(member!.picture && { picture: member!.picture }),
				equippedFlag: member!.equippedFlag,
				pixelsPainted: member!.pixelsPainted,
				...badgeFields(member!.id, member!.lifetimePixels, topId),
				lastLatitude: memberLastPixels?.latitude,
				lastLongitude: memberLastPixels?.longitude
			};
		});
	}
}
