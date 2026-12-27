import { Prisma, type PrismaClient } from "@prisma/client";
import sharp from "sharp";
import { TILE_COUNT, TILE_SIZE } from "../config/pixel.js";
import { dayBucket, startOfUtcWeekWindow } from "../utils/day-bucket.js";
import { decodeTemplateImage, TemplateInputError } from "./user-templates.js";
import { announceLevel, logActivity } from "./alliance-activity.js";
import { ALLIANCE_LEVELS, allianceLevel, discountedCost, levelDiscount, TOP_LEVEL, TOP_LEVEL_PAYBACK } from "./alliance-levels.js";

/**
 * Alliance additions (routes/alliance-additions.ts): the treasury and its
 * ledger, goals and missions, avatar and banner, the public headquarters and
 * the headquarters cashback. Tables AllianceExtra, AllianceLedger,
 * AllianceImage, AllianceClaim and AllianceCashback (migration
 * 20261211000000_alliance_additions).
 *
 * Every write locks the user row, then the alliance row: the order of the
 * paint path and of detachFromAlliance (services/alliance.ts). This file must
 * not import alliance.ts or pixel.ts (both import it).
 */

/**
 * Treasury base prices in droplets. An alliance above level 1 pays less
 * (alliance-levels.ts); GET /alliance sends the prices of the alliance as
 * `costs` and these as `baseCosts`.
 */
export const ALLIANCE_COSTS = { avatar: 5000, banner: 10_000, hqShow: 10_000, hqMove: 5000 } as const;
/** Cashback near the headquarters: `pixelsPerDroplet` pixels inside the square of `radius` world pixels pay 1 droplet. */
export const HQ_BONUS = { radius: 500, pixelsPerDroplet: 20 } as const;
/** A member claims rewards after this long in the alliance. */
export const CLAIM_MEMBERSHIP_MS = 24 * 60 * 60 * 1000;
/** Rows GET /alliance/treasury shows. */
export const LEDGER_PAGE = 50;
/** Decoded bytes of an avatar or banner at most. */
export const ALLIANCE_IMAGE_MAX_BYTES = 300 * 1024;
export const ALLIANCE_IMAGE_MAX_SIZE = { avatar: { w: 256, h: 256 }, banner: { w: 960, h: 320 } } as const;
/** A treasury never holds more (the column is a signed 32-bit integer). */
const TREASURY_MAX = 2_000_000_000;
/** How long the public headquarters list and the headquarters pixel of an alliance are kept. */
const HQ_LIST_TTL_MS = 60_000;
const HQ_PIXEL_TTL_MS = 30_000;
const HQ_PIXEL_CACHE_MAX = 5000;
/** Mission claims are kept this long (goal claims stay for ever). */
const MISSION_CLAIM_KEEP_MS = 60 * 24 * 60 * 60 * 1000;

const WORLD_PIXELS = TILE_COUNT * TILE_SIZE;

export type AllianceImageKind = "avatar" | "banner";
export type LedgerKind = "donate" | "avatar" | "banner" | "hq-show" | "hq-move";

/** A refusal with its own status and text; the routes answer `{ error, status }`. */
export class AllianceActionError extends Error {
	constructor(message: string, readonly status: 400 | 403 | 404 | 409 | 410 | 429) {
		super(message);
		this.name = "AllianceActionError";
	}
}

const MEMBERSHIP_TX = { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted } as const;

type Db = PrismaClient | Prisma.TransactionClient;

interface LockedMember {
	userId: number;
	droplets: number;
	allianceId: number;
	leader: boolean;
	joinedAt: Date | null;
	hqLatitude: number | null;
	hqLongitude: number | null;
	/** Level of the alliance (1 when its row was not locked). */
	level: number;
}

/** Locks the user row, then the row of their alliance. A player in no alliance is "Forbidden". */
async function lockMember(tx: Prisma.TransactionClient, userId: number, lockAlliance = true): Promise<LockedMember> {
	const [user] = await tx.$queryRaw<{ droplets: number; allianceId: number | null; allianceRole: string; allianceJoinedAt: Date | null }[]>(
		Prisma.sql`SELECT droplets, allianceId, allianceRole, allianceJoinedAt FROM User WHERE id = ${userId} LIMIT 1 FOR UPDATE`
	);
	if (!user?.allianceId) {
		throw new Error("Forbidden");
	}
	let alliance: { hqLatitude: number | null; hqLongitude: number | null; pixelsPainted: number } | undefined;
	if (lockAlliance) {
		[alliance] = await tx.$queryRaw<{ hqLatitude: number | null; hqLongitude: number | null; pixelsPainted: number }[]>(
			Prisma.sql`SELECT hqLatitude, hqLongitude, pixelsPainted FROM Alliance WHERE id = ${user.allianceId} LIMIT 1 FOR UPDATE`
		);
		if (!alliance) {
			throw new Error("Forbidden");
		}
	}
	return {
		userId,
		droplets: Number(user.droplets),
		allianceId: user.allianceId,
		leader: user.allianceRole === "admin",
		joinedAt: user.allianceJoinedAt,
		hqLatitude: alliance?.hqLatitude ?? null,
		hqLongitude: alliance?.hqLongitude ?? null,
		level: allianceLevel(Number(alliance?.pixelsPainted ?? 0))
	};
}

/** The caller's alliance without a lock. A player in no alliance is "Forbidden". */
async function membership(prisma: PrismaClient, userId: number): Promise<{ allianceId: number; leader: boolean }> {
	const user = await prisma.user.findUnique({ where: { id: userId }, select: { allianceId: true, allianceRole: true } });
	if (!user?.allianceId) {
		throw new Error("Forbidden");
	}
	return { allianceId: user.allianceId, leader: user.allianceRole === "admin" };
}

/* ---------------- Treasury ------------------------------------------- */

/**
 * Takes the price of `baseCost` at the alliance's level out of the treasury
 * and writes the ledger row and the activity row. Call inside a transaction
 * that holds the alliance row lock. Returns what is left.
 */
async function spend(tx: Prisma.TransactionClient, member: LockedMember, kind: LedgerKind, baseCost: number, purpose: string): Promise<number> {
	const cost = discountedCost(baseCost, member.level);
	const extra = await tx.allianceExtra.findUnique({ where: { allianceId: member.allianceId }, select: { treasury: true } });
	const treasury = extra?.treasury ?? 0;
	if (treasury < cost) {
		throw new AllianceActionError(`The treasury needs ${cost} droplets to ${purpose}`, 403);
	}
	await tx.allianceExtra.update({ where: { allianceId: member.allianceId }, data: { treasury: { decrement: cost } } });
	await tx.allianceLedger.create({ data: { allianceId: member.allianceId, userId: member.userId, kind, amount: -cost } });
	await logActivity(tx, member.allianceId, "treasury", member.userId, { kind, amount: cost });
	return treasury - cost;
}

/** Gives `amount` of the caller's droplets to the treasury of their alliance. */
export async function donateToTreasury(prisma: PrismaClient, userId: number, amount: unknown) {
	if (typeof amount !== "number" || !Number.isInteger(amount) || amount < 1) {
		throw new AllianceActionError("The amount must be a whole number of at least 1", 400);
	}
	return await prisma.$transaction(async (tx) => {
		const member = await lockMember(tx, userId);
		if (amount > member.droplets) {
			throw new AllianceActionError("Not enough droplets", 403);
		}
		const extra = await tx.allianceExtra.findUnique({ where: { allianceId: member.allianceId }, select: { treasury: true } });
		const treasury = (extra?.treasury ?? 0) + amount;
		if (treasury > TREASURY_MAX) {
			throw new AllianceActionError("The treasury is full", 400);
		}
		await tx.user.update({ where: { id: userId }, data: { droplets: { decrement: amount } } });
		await tx.allianceExtra.upsert({
			where: { allianceId: member.allianceId },
			create: { allianceId: member.allianceId, treasury },
			update: { treasury }
		});
		await tx.allianceLedger.create({ data: { allianceId: member.allianceId, userId, kind: "donate", amount } });
		return { success: true, treasury, droplets: member.droplets - amount };
	}, MEMBERSHIP_TX);
}

/** The treasury of the caller's alliance and its newest ledger rows (members). */
export async function treasuryView(prisma: PrismaClient, userId: number) {
	const { allianceId } = await membership(prisma, userId);
	const [extra, rows] = await Promise.all([
		prisma.allianceExtra.findUnique({ where: { allianceId }, select: { treasury: true } }),
		prisma.allianceLedger.findMany({ where: { allianceId }, orderBy: { id: "desc" }, take: LEDGER_PAGE })
	]);
	const users = await prisma.user.findMany({
		where: { id: { in: [...new Set(rows.map(row => row.userId))] } },
		select: { id: true, name: true, nickname: true }
	});
	const names = new Map(users.map(user => [user.id, user.nickname || user.name || "Unknown"]));
	return {
		treasury: extra?.treasury ?? 0,
		entries: rows.map(row => ({
			id: row.id,
			userId: row.userId,
			name: names.get(row.userId) ?? "Unknown",
			kind: row.kind,
			amount: row.amount,
			createdAt: row.createdAt.toISOString()
		}))
	};
}

/** What GET /alliance adds to the alliance of a member. */
export async function allianceAdditionsSummary(prisma: PrismaClient, allianceId: number) {
	const [extra, images, alliance, hqPaid] = await Promise.all([
		prisma.allianceExtra.findUnique({ where: { allianceId } }),
		prisma.allianceImage.findMany({ where: { allianceId }, select: { kind: true, hash: true } }),
		prisma.alliance.findUnique({ where: { id: allianceId }, select: { pixelsPainted: true } }),
		headquartersPaid(prisma, allianceId)
	]);
	const level = allianceLevel(Math.max(0, alliance?.pixelsPainted ?? 0));
	const price = (base: number) => discountedCost(base, level);
	return {
		treasury: extra?.treasury ?? 0,
		hqPublic: extra?.hqPublic ?? false,
		// Paid for already: making it public again is free.
		hqPaid,
		avatarHash: images.find(image => image.kind === "avatar")?.hash ?? null,
		bannerHash: images.find(image => image.kind === "banner")?.hash ?? null,
		// What this alliance pays at its level, and the prices before the discount.
		costs: { avatar: price(ALLIANCE_COSTS.avatar), banner: price(ALLIANCE_COSTS.banner), hqShow: price(ALLIANCE_COSTS.hqShow), hqMove: price(ALLIANCE_COSTS.hqMove) },
		baseCosts: ALLIANCE_COSTS,
		discountPercent: levelDiscount(level),
		hqBonus: HQ_BONUS
	};
}

/* ---------------- Goals and missions --------------------------------- */

type AchievementKind = "pixels" | "members" | "active";

const ACHIEVEMENTS: readonly { key: string; kind: AchievementKind; goal: number; reward: number }[] = [
	{ key: "pixels-100k", kind: "pixels", goal: 100_000, reward: 1000 },
	{ key: "pixels-1m", kind: "pixels", goal: 1_000_000, reward: 4000 },
	{ key: "pixels-10m", kind: "pixels", goal: 10_000_000, reward: 20_000 },
	{ key: "members-10", kind: "members", goal: 10, reward: 400 },
	{ key: "members-25", kind: "members", goal: 25, reward: 1000 },
	{ key: "members-50", kind: "members", goal: 50, reward: 2000 },
	{ key: "active-5", kind: "active", goal: 5, reward: 400 },
	{ key: "active-15", kind: "active", goal: 15, reward: 1200 },
	{ key: "active-30", kind: "active", goal: 30, reward: 3000 }
];

const MISSIONS: readonly { key: string; period: "daily" | "weekly"; goal: number; reward: number; minPixels: number }[] = [
	{ key: "daily-2k", period: "daily", goal: 2000, reward: 500, minPixels: 50 },
	{ key: "weekly-20k", period: "weekly", goal: 20_000, reward: 3000, minPixels: 300 }
];

const DAY_MS = 24 * 60 * 60 * 1000;

/** Start and end of the UTC day or ISO week (Monday 00:00 UTC) of `now`; `key` names it in AllianceClaim.period. */
export function missionPeriod(period: "daily" | "weekly", now: Date = new Date()): { start: Date; end: Date; key: string } {
	const today = dayBucket(now);
	const start = period === "daily" ? today : new Date(today.getTime() - ((today.getUTCDay() + 6) % 7) * DAY_MS);
	const end = new Date(start.getTime() + (period === "daily" ? 1 : 7) * DAY_MS);
	const key = start.toISOString()
		.slice(0, 10);
	return { start, end, key };
}

interface Standing {
	pixels: number;
	members: number;
	active: number;
	/** Per mission period: pixels of the alliance and of the caller. */
	painted: Record<"daily" | "weekly", { all: number; mine: number }>;
}

/**
 * The numbers the goals and missions are measured on. Pixels per day come
 * from UserRegionStats, the counter of the leaderboards: a pixel that
 * moderation removed is taken off there too, and the rows of a member carry
 * their alliance (they move with the player on a join or a leave).
 */
async function standingOf(db: Db, allianceId: number, userId: number, now: Date): Promise<Standing> {
	const alliance = await db.alliance.findUnique({ where: { id: allianceId }, select: { pixelsPainted: true } });
	const members = await db.user.count({ where: { allianceId } });
	const [active] = await db.$queryRaw<{ n: unknown }[]>(Prisma.sql`
		SELECT COUNT(DISTINCT s.userId) AS n
		FROM UserRegionStats s
		JOIN User u ON u.id = s.userId AND u.allianceId = ${allianceId}
		WHERE s.allianceId = ${allianceId} AND s.timePeriod >= ${startOfUtcWeekWindow(now)} AND s.pixelsPainted > 0
	`);
	const painted = { daily: { all: 0, mine: 0 }, weekly: { all: 0, mine: 0 } };
	for (const period of ["daily", "weekly"] as const) {
		const [row] = await db.$queryRaw<{ everyone: unknown; mine: unknown }[]>(Prisma.sql`
			SELECT COALESCE(SUM(pixelsPainted), 0) AS everyone, COALESCE(SUM(IF(userId = ${userId}, pixelsPainted, 0)), 0) AS mine
			FROM UserRegionStats
			WHERE allianceId = ${allianceId} AND timePeriod >= ${missionPeriod(period, now).start}
		`);
		painted[period] = { all: Math.max(0, Number(row?.everyone ?? 0)), mine: Math.max(0, Number(row?.mine ?? 0)) };
	}
	return { pixels: Math.max(0, alliance?.pixelsPainted ?? 0), members, active: Number(active?.n ?? 0), painted };
}

/** Goals and missions of the caller's alliance, and what the caller claimed (members). */
export async function progressView(prisma: PrismaClient, userId: number) {
	const { allianceId } = await membership(prisma, userId);
	const now = new Date();
	const standing = await standingOf(prisma, allianceId, userId, now);
	// A level the alliance reached since the last look is announced once.
	void announceLevel(prisma, allianceId, standing.pixels);
	const claims = await prisma.allianceClaim.findMany({ where: { userId }, select: { claimKey: true, period: true } });
	const claimed = new Set(claims.map(claim => `${claim.claimKey}|${claim.period}`));
	// A new member sees when rewards open, instead of a refused claim.
	const joinedAt = (await prisma.user.findUnique({ where: { id: userId }, select: { allianceJoinedAt: true } }))?.allianceJoinedAt;
	const opens = joinedAt ? joinedAt.getTime() + CLAIM_MEMBERSHIP_MS : 0;
	return {
		claimFrom: opens > now.getTime()
			? new Date(opens)
				.toISOString()
			: null,
		achievements: ACHIEVEMENTS.map((achievement) => {
			const progress = Math.min(achievement.goal, standing[achievement.kind]);
			return {
				key: achievement.key,
				kind: achievement.kind,
				goal: achievement.goal,
				progress,
				reward: achievement.reward,
				done: progress >= achievement.goal,
				claimed: claimed.has(`${achievement.key}|`)
			};
		}),
		missions: MISSIONS.map((mission) => {
			const period = missionPeriod(mission.period, now);
			const painted = standing.painted[mission.period];
			const progress = Math.min(mission.goal, painted.all);
			return {
				key: mission.key,
				period: mission.period,
				goal: mission.goal,
				progress,
				reward: mission.reward,
				myPixels: painted.mine,
				minPixels: mission.minPixels,
				done: progress >= mission.goal,
				claimed: claimed.has(`${mission.key}|${period.key}`),
				endsAt: period.end.toISOString()
			};
		})
	};
}

/**
 * Pays the reward of a finished goal or mission once. The AllianceClaim row
 * and the droplets commit together; the unique key (player, key, period)
 * refuses a second payout, also from another alliance (a goal has period "").
 */
export async function claimReward(prisma: PrismaClient, userId: number, key: unknown) {
	const achievement = ACHIEVEMENTS.find(entry => entry.key === key);
	const mission = MISSIONS.find(entry => entry.key === key);
	if (typeof key !== "string" || (!achievement && !mission)) {
		// Still only for members, like every other answer of this route.
		await membership(prisma, userId);
		throw new AllianceActionError("Unknown goal", 400);
	}
	const now = new Date();
	try {
		const paid = await prisma.$transaction(async (tx) => {
			// The user row lock makes two claims of one player run one at a time.
			const member = await lockMember(tx, userId, false);
			const period = mission ? missionPeriod(mission.period, now).key : "";
			const taken = await tx.allianceClaim.findUnique({
				where: { userId_claimKey_period: { userId, claimKey: key, period } },
				select: { id: true }
			});
			if (taken) {
				throw new AllianceActionError("Already claimed", 409);
			}
			const standing = await standingOf(tx, member.allianceId, userId, now);
			const done = achievement
				? standing[achievement.kind] >= achievement.goal
				: standing.painted[mission!.period].all >= mission!.goal;
			if (!done) {
				throw new AllianceActionError("Not completed yet", 400);
			}
			// A member from before the join date existed (NULL) is old enough.
			if (member.joinedAt && now.getTime() - member.joinedAt.getTime() < CLAIM_MEMBERSHIP_MS) {
				throw new AllianceActionError("Rewards can be claimed after 24 hours in the alliance", 403);
			}
			if (mission && standing.painted[mission.period].mine < mission.minPixels) {
				throw new AllianceActionError(`Paint at least ${mission.minPixels} pixels in this period to claim`, 403);
			}
			const reward = (achievement ?? mission!).reward;
			await tx.allianceClaim.create({ data: { userId, claimKey: key, period, allianceId: member.allianceId, droplets: reward } });
			await tx.user.update({ where: { id: userId }, data: { droplets: { increment: reward } } });
			await logActivity(tx, member.allianceId, "claim", userId, { key, reward });
			return { result: { success: true, reward, droplets: member.droplets + reward }, allianceId: member.allianceId, pixels: standing.pixels };
		}, MEMBERSHIP_TX);
		void announceLevel(prisma, paid.allianceId, paid.pixels);
		return paid.result;
	} catch (error) {
		if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
			throw new AllianceActionError("Already claimed", 409);
		}
		throw error;
	}
}

/** Drops mission claims of periods long over (hourly job in index.ts). Returns the rows removed. */
export async function purgeOldMissionClaims(prisma: PrismaClient): Promise<number> {
	const removed = await prisma.allianceClaim.deleteMany({
		where: { period: { not: "" }, createdAt: { lt: new Date(Date.now() - MISSION_CLAIM_KEEP_MS) } }
	});
	return removed.count;
}

/* ---------------- Avatar and banner ---------------------------------- */

const isImageKind = (kind: unknown): kind is AllianceImageKind => kind === "avatar" || kind === "banner";

/** Reads an avatar or banner data URL; the bytes are kept as sent. */
async function decodeAllianceImage(kind: AllianceImageKind, dataUrl: unknown) {
	let image;
	try {
		image = await decodeTemplateImage(dataUrl);
	} catch (error) {
		if (error instanceof TemplateInputError) {
			throw new AllianceActionError(error.message, 400);
		}
		throw error;
	}
	if (image.mime === "image/gif") {
		throw new AllianceActionError("Image must be a PNG, JPEG or WebP picture", 400);
	}
	if (image.bytes.length > ALLIANCE_IMAGE_MAX_BYTES) {
		throw new AllianceActionError(`Image too large (max ${ALLIANCE_IMAGE_MAX_BYTES / 1024} KB)`, 400);
	}
	const max = ALLIANCE_IMAGE_MAX_SIZE[kind];
	if (image.naturalW > max.w || image.naturalH > max.h) {
		throw new AllianceActionError(`Image dimensions too large (max ${max.w}x${max.h})`, 400);
	}
	try {
		// The whole picture, not only its header.
		await sharp(image.bytes, { pages: 1 })
			.raw()
			.toBuffer();
	} catch {
		throw new AllianceActionError("Image could not be read", 400);
	}
	return image;
}

/** Sets the avatar or banner of the caller's alliance, paid from its treasury (leaders). */
export async function setAllianceImage(prisma: PrismaClient, userId: number, kind: AllianceImageKind, dataUrl: unknown) {
	if (!(await membership(prisma, userId)).leader) {
		throw new Error("Forbidden");
	}
	const image = await decodeAllianceImage(kind, dataUrl);
	const result = await prisma.$transaction(async (tx) => {
		const member = await lockMember(tx, userId);
		if (!member.leader) {
			throw new Error("Forbidden");
		}
		const treasury = await spend(tx, member, kind, ALLIANCE_COSTS[kind], `set the ${kind}`);
		const data = { mime: image.mime, image: new Uint8Array(image.bytes), hash: image.hash, setByUserId: userId, setAt: new Date() };
		await tx.allianceImage.upsert({
			where: { allianceId_kind: { allianceId: member.allianceId, kind } },
			create: { allianceId: member.allianceId, kind, ...data },
			update: data
		});
		return { success: true, hash: image.hash, treasury };
	}, MEMBERSHIP_TX);
	resetPublicHqCache();
	return result;
}

/** Removes the avatar or banner of the caller's alliance (leaders; free, no refund). */
export async function removeAllianceImage(prisma: PrismaClient, userId: number, kind: AllianceImageKind) {
	const { allianceId, leader } = await membership(prisma, userId);
	if (!leader) {
		throw new Error("Forbidden");
	}
	await prisma.allianceImage.deleteMany({ where: { allianceId, kind } });
	resetPublicHqCache();
	return { success: true };
}

/** The picture with this hash, or null. Public: the hash is the address. */
export async function allianceImageByHash(prisma: PrismaClient, hash: string) {
	if (!/^[\da-f]{64}$/.test(hash)) return null;
	return await prisma.allianceImage.findFirst({ where: { hash }, select: { image: true, mime: true, hash: true } });
}

/** Staff removal of an avatar or banner. Returns the removed picture's hash, or null when there was none. */
export async function adminRemoveAllianceImage(prisma: PrismaClient, allianceId: number, kind: unknown): Promise<string | null> {
	if (!isImageKind(kind)) {
		throw new AllianceActionError("Bad Request", 400);
	}
	const row = await prisma.allianceImage.findUnique({ where: { allianceId_kind: { allianceId, kind } }, select: { hash: true } });
	if (!row) return null;
	await prisma.allianceImage.deleteMany({ where: { allianceId, kind } });
	resetPublicHqCache();
	return row.hash;
}

/* ---------------- Headquarters --------------------------------------- */

/**
 * Sets the headquarters of the caller's alliance (leaders). The first one is
 * free; another place costs ALLIANCE_COSTS.hqMove from the treasury. The same
 * place again changes and costs nothing.
 */
export async function setHeadquarters(prisma: PrismaClient, userId: number, latitude: number, longitude: number) {
	const result = await prisma.$transaction(async (tx) => {
		const member = await lockMember(tx, userId);
		if (!member.leader) {
			throw new Error("Forbidden");
		}
		const extra = await tx.allianceExtra.findUnique({ where: { allianceId: member.allianceId }, select: { treasury: true } });
		let treasury = extra?.treasury ?? 0;
		const placed = member.hqLatitude !== null && member.hqLongitude !== null;
		if (placed && member.hqLatitude === latitude && member.hqLongitude === longitude) {
			return { success: true, treasury, allianceId: member.allianceId };
		}
		if (placed) {
			treasury = await spend(tx, member, "hq-move", ALLIANCE_COSTS.hqMove, "move the headquarters");
		}
		await tx.alliance.update({ where: { id: member.allianceId }, data: { hqLatitude: latitude, hqLongitude: longitude } });
		return { success: true, treasury, allianceId: member.allianceId };
	}, MEMBERSHIP_TX);
	hqPixels.delete(result.allianceId);
	resetPublicHqCache();
	return { success: result.success, treasury: result.treasury };
}

/** The one payment stands in the ledger, which is kept as long as the alliance. */
async function headquartersPaid(db: PrismaClient | Prisma.TransactionClient, allianceId: number): Promise<boolean> {
	return await db.allianceLedger.findFirst({ where: { allianceId, kind: "hq-show" }, select: { id: true } }) !== null;
}

/**
 * Puts the headquarters of the caller's alliance on the public map (leaders).
 * Paid once from the treasury; after hiding it, showing it again is free.
 */
export async function showHeadquarters(prisma: PrismaClient, userId: number) {
	const result = await prisma.$transaction(async (tx) => {
		const member = await lockMember(tx, userId);
		if (!member.leader) {
			throw new Error("Forbidden");
		}
		if (member.hqLatitude === null || member.hqLongitude === null) {
			throw new AllianceActionError("Set a headquarters first", 400);
		}
		const extra = await tx.allianceExtra.findUnique({ where: { allianceId: member.allianceId }, select: { hqPublic: true, treasury: true } });
		if (extra?.hqPublic) {
			throw new AllianceActionError("The headquarters is already shown", 409);
		}
		const treasury = await headquartersPaid(tx, member.allianceId)
			? extra?.treasury ?? 0
			: await spend(tx, member, "hq-show", ALLIANCE_COSTS.hqShow, "show the headquarters");
		await tx.allianceExtra.update({ where: { allianceId: member.allianceId }, data: { hqPublic: true } });
		return { success: true, treasury };
	}, MEMBERSHIP_TX);
	resetPublicHqCache();
	return result;
}

/** Takes the headquarters of the caller's alliance off the public map (leaders). Free. */
export async function hideHeadquarters(prisma: PrismaClient, userId: number) {
	await prisma.$transaction(async (tx) => {
		const member = await lockMember(tx, userId);
		if (!member.leader) {
			throw new Error("Forbidden");
		}
		await tx.allianceExtra.updateMany({ where: { allianceId: member.allianceId }, data: { hqPublic: false } });
	}, MEMBERSHIP_TX);
	resetPublicHqCache();
	return { success: true };
}

export interface PublicHeadquarters {
	id: number;
	name: string;
	latitude: number;
	longitude: number;
	avatarHash: string | null;
}

let publicHqs: { at: number; list: Promise<PublicHeadquarters[]> } | null = null;

/** Forgets the public headquarters list (a change on this process, and tests). */
export function resetPublicHqCache(): void {
	publicHqs = null;
}

/** Every headquarters that was put on the public map, at most a minute old. */
export function publicHeadquarters(prisma: PrismaClient): Promise<PublicHeadquarters[]> {
	if (publicHqs && Date.now() - publicHqs.at < HQ_LIST_TTL_MS) return publicHqs.list;
	const list = prisma.$queryRaw<{ id: number; name: string; latitude: number; longitude: number; avatarHash: string | null }[]>(Prisma.sql`
		SELECT a.id, a.name, a.hqLatitude AS latitude, a.hqLongitude AS longitude, i.hash AS avatarHash
		FROM AllianceExtra e
		JOIN Alliance a ON a.id = e.allianceId
		LEFT JOIN AllianceImage i ON i.allianceId = a.id AND i.kind = 'avatar'
		WHERE e.hqPublic = 1 AND a.hqLatitude IS NOT NULL AND a.hqLongitude IS NOT NULL
		ORDER BY a.id
	`)
		.then(rows => rows.map(row => ({ id: row.id, name: row.name, latitude: row.latitude, longitude: row.longitude, avatarHash: row.avatarHash ?? null })));
	const entry = { at: Date.now(), list };
	publicHqs = entry;
	// A failed read is not kept.
	list.catch(() => {
		if (publicHqs === entry) publicHqs = null;
	});
	return list;
}

/* ---------------- Headquarters cashback ------------------------------ */

/** The world pixel of a place: the reverse of RegionService.pixelsToCoordinates (as lngLatToWorld in link-preview.ts). */
export function hqWorldPixel(latitude: number, longitude: number): { x: number; y: number } {
	const lat = Math.min(85.051_128_78, Math.max(-85.051_128_78, latitude));
	const lng = ((((longitude + 180) % 360) + 360) % 360) - 180;
	const rad = (lat * Math.PI) / 180;
	const x = ((lng + 180) / 360) * WORLD_PIXELS;
	const y = ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * WORLD_PIXELS;
	const clamp = (value: number) => Math.min(WORLD_PIXELS - 1, Math.max(0, Math.floor(value)));
	return { x: clamp(x), y: clamp(y) };
}

const hqPixels = new Map<number, { at: number; hq: { x: number; y: number } | null }>();

/** For tests: forget the kept headquarters pixels. */
export function resetHqPixelCache(): void {
	hqPixels.clear();
}

/**
 * The headquarters pixel of an alliance, or null without one. Kept
 * HQ_PIXEL_TTL_MS: the paint path asks on every paint of a member.
 */
export async function hqPixelOf(prisma: PrismaClient, allianceId: number): Promise<{ x: number; y: number } | null> {
	const kept = hqPixels.get(allianceId);
	if (kept && Date.now() - kept.at < HQ_PIXEL_TTL_MS) return kept.hq;
	const alliance = await prisma.alliance.findUnique({ where: { id: allianceId }, select: { hqLatitude: true, hqLongitude: true } });
	const hq = alliance && alliance.hqLatitude !== null && alliance.hqLongitude !== null
		? hqWorldPixel(alliance.hqLatitude, alliance.hqLongitude)
		: null;
	if (hqPixels.size >= HQ_PIXEL_CACHE_MAX) hqPixels.clear();
	hqPixels.set(allianceId, { at: Date.now(), hq });
	return hq;
}

const TOP_LEVEL_TTL_MS = 5 * 60 * 1000;
let topLevel: { at: number; list: Promise<{ id: number; name: string }[]> } | null = null;

/** The alliances at the top level (their crest), most pixels first; kept for five minutes. */
export function topLevelAlliances(prisma: PrismaClient): Promise<{ id: number; name: string }[]> {
	if (!topLevel || Date.now() - topLevel.at >= TOP_LEVEL_TTL_MS) {
		const list = prisma.alliance.findMany({
			where: { pixelsPainted: { gte: ALLIANCE_LEVELS[TOP_LEVEL - 1]! } },
			select: { id: true, name: true },
			orderBy: { pixelsPainted: "desc" }
		});
		topLevel = { at: Date.now(), list };
		list.catch(() => {
			topLevel = null;
		});
	}
	return topLevel.list;
}

/** Forgets the top-level list (tests, and after an alliance changes a lot). */
export function resetTopLevelCache(): void {
	topLevel = null;
}

/** How many times the normal payback this alliance earns: double at the top level. */
export async function paybackMultiplierOf(prisma: PrismaClient, allianceId: number): Promise<number> {
	return (await topLevelAlliances(prisma)).some(alliance => alliance.id === allianceId) ? TOP_LEVEL_PAYBACK : 1;
}

/** How many of the painted pixels of one tile count for the cashback: a colour (not the eraser, 0) inside the square around `hq`. */
export function countHqBonusPixels(hq: { x: number; y: number }, tileX: number, tileY: number, pixels: { x: number; y: number; colorId: number }[]): number {
	let count = 0;
	for (const pixel of pixels) {
		if (pixel.colorId === 0) continue;
		if (Math.abs(tileX * TILE_SIZE + pixel.x - hq.x) <= HQ_BONUS.radius && Math.abs(tileY * TILE_SIZE + pixel.y - hq.y) <= HQ_BONUS.radius) count++;
	}
	return count;
}

/**
 * Books `pixels` cashback pixels of one paint: every HQ_BONUS.pixelsPerDroplet
 * of them pay 1 droplet and the rest waits in AllianceCashback. Call inside
 * the paint transaction, which holds the user row lock. Returns the droplets paid.
 */
export async function bookHqCashback(tx: Prisma.TransactionClient, userId: number, pixels: number): Promise<number> {
	if (pixels <= 0) return 0;
	await tx.$executeRaw`INSERT INTO AllianceCashback (userId, pixels) VALUES (${userId}, ${pixels}) ON DUPLICATE KEY UPDATE pixels = pixels + VALUE(pixels)`;
	const [row] = await tx.$queryRaw<{ pixels: number }[]>(Prisma.sql`SELECT pixels FROM AllianceCashback WHERE userId = ${userId}`);
	const waiting = Number(row?.pixels ?? 0);
	const droplets = Math.floor(waiting / HQ_BONUS.pixelsPerDroplet);
	if (droplets === 0) return 0;
	await tx.$executeRaw`UPDATE AllianceCashback SET pixels = ${waiting - droplets * HQ_BONUS.pixelsPerDroplet} WHERE userId = ${userId}`;
	await tx.$executeRaw`UPDATE User SET droplets = droplets + ${droplets} WHERE id = ${userId}`;
	return droplets;
}

/* ---------------- Clean-up ------------------------------------------- */

/** The rows of a member who leaves their alliance (detachFromAlliance): the cashback pixels that have not paid yet. */
export async function deleteMemberAdditions(tx: Prisma.TransactionClient, userId: number): Promise<void> {
	await tx.allianceCashback.deleteMany({ where: { userId } });
}

/** The rows of an alliance that is being deleted. Claims stay: a goal pays a player once for ever. */
export async function deleteAllianceAdditions(tx: Prisma.TransactionClient, allianceId: number): Promise<void> {
	await tx.allianceExtra.deleteMany({ where: { allianceId } });
	await tx.allianceLedger.deleteMany({ where: { allianceId } });
	await tx.allianceImage.deleteMany({ where: { allianceId } });
	hqPixels.delete(allianceId);
	resetPublicHqCache();
}
