import type { PrismaClient } from "@prisma/client";
import sharp, { type OverlayOptions } from "sharp";
import { LEVEL_BASE_PIXEL, LEVEL_EXPONENT, TILE_COUNT, TILE_SIZE } from "../config/pixel.js";
import { isBlockedRole } from "../utils/roles.js";
import { achievementsView } from "./achievements.js";
import { badgeFields, topPainterId } from "./badges.js";
import { friendState } from "./friends.js";
import { kudosView } from "./kudos.js";
import type { LinkPreview } from "./link-preview.js";
import { isHiddenPixel, loadBlindAreas } from "./blind-canvas.js";
import { RegionService } from "./region.js";
import { shownStreak, SocialError, socialSettings, syncStreak } from "./streak.js";
import { UserService } from "./user.js";

/**
 * Public profiles (routes/users.ts): what GET /users/:id shows of a player,
 * and the showcase of three favourite artworks (table ProfileShowcase,
 * migration 20261215000000_profiles_social).
 *
 * A profile holds only what the leaderboards and the pixel card show
 * already (display name, picture, flag, alliance, lifetime pixels, badges),
 * plus the numbers made for it: rank, streak, achievements, showcase. Never
 * the e-mail, an address, the login name of a player who set a display name,
 * the Discord id, the role or the unlocked flags.
 */

export const SHOWCASE_SLOTS = 3;
export const SHOWCASE_MIN_SIDE = 16;
export const SHOWCASE_MAX_SIDE = 512;
export const SHOWCASE_TITLE_MAX = 40;

const WORLD_PIXELS = TILE_COUNT * TILE_SIZE;
const MAX_USER_ID = 2_147_483_647;
/** How long a player's rank is kept. */
const RANK_TTL_MS = 5 * 60_000;
const RANK_CACHE_MAX = 20_000;
/** How long a rendered artwork is kept. */
const PICTURE_TTL_MS = 60_000;
const PICTURE_CACHE_MAX = 200;

/** A player id from a path ("/users/12"), or null. */
export function pathUserId(raw: string | undefined): number | null {
	if (raw === undefined || !/^[1-9]\d{0,9}$/.test(raw)) return null;
	const id = Number(raw);
	return id <= MAX_USER_ID ? id : null;
}

/** The level the app shows: derived from lifetime pixels (see maxFavoriteLocationsFor in user.ts). */
export function shownLevel(pixelsPainted: number): number {
	return Math.floor((Math.max(0, pixelsPainted) / LEVEL_BASE_PIXEL) ** LEVEL_EXPONENT + 1);
}

const ranks = new Map<number, { at: number; pixels: number; rank: number }>();

/** Tests: forget the kept ranks and pictures. */
export function resetProfileCaches(): void {
	ranks.clear();
	pictures.clear();
}

/**
 * The place on the all-time player board (its order: more pixels first, the
 * lower id wins a tie), or null without a pixel. Two index counts, kept
 * RANK_TTL_MS per player.
 */
export async function globalRank(prisma: PrismaClient, userId: number, pixelsPainted: number): Promise<number | null> {
	if (pixelsPainted <= 0) return null;
	const kept = ranks.get(userId);
	if (kept && kept.pixels === pixelsPainted && Date.now() - kept.at < RANK_TTL_MS) return kept.rank;
	const [above, tied] = await Promise.all([
		prisma.user.count({ where: { pixelsPainted: { gt: pixelsPainted } } }),
		prisma.user.count({ where: { pixelsPainted, id: { lt: userId } } })
	]);
	const rank = above + tied + 1;
	if (ranks.size >= RANK_CACHE_MAX) ranks.clear();
	ranks.set(userId, { at: Date.now(), pixels: pixelsPainted, rank });
	return rank;
}

function showcaseEntry(row: { slot: number; title: string; x: number; y: number; w: number; h: number; createdAt: Date }) {
	// The middle of the area, for "Show on map".
	const cx = row.x + Math.floor(row.w / 2);
	const cy = row.y + Math.floor(row.h / 2);
	const center = RegionService.pixelsToCoordinates([Math.floor(cx / TILE_SIZE), Math.floor(cy / TILE_SIZE)], [cx % TILE_SIZE, cy % TILE_SIZE]);
	return {
		slot: row.slot,
		title: row.title,
		x: row.x,
		y: row.y,
		w: row.w,
		h: row.h,
		latitude: center.latitude,
		longitude: center.longitude,
		/** Changes when the slot is set again: part of the picture address. */
		version: row.createdAt.getTime()
	};
}

async function showcaseOf(prisma: PrismaClient, userId: number) {
	const rows = await prisma.profileShowcase.findMany({ where: { userId, slot: { lt: SHOWCASE_SLOTS } }, orderBy: { slot: "asc" } });
	return rows.map(showcaseEntry);
}

/**
 * The public profile of a player, or null when there is none (unknown id,
 * system account, deleted or disabled account). `viewerId` is the signed-in
 * caller, if any: the answer then says how the two stand as friends.
 */
export async function publicProfile(prisma: PrismaClient, userId: number, viewerId: number | null) {
	const user = await prisma.user.findUnique({
		where: { id: userId },
		select: {
			id: true,
			name: true,
			nickname: true,
			picture: true,
			equippedFlag: true,
			banned: true,
			role: true,
			pixelsPainted: true,
			showLastPixel: true,
			createdAt: true,
			allianceId: true,
			alliance: { select: { id: true, name: true } }
		}
	});
	if (!user || isBlockedRole(user.role)) return null;
	const name = user.nickname || user.name;
	// A suspended account: the name and nothing else.
	if (user.banned) {
		return { id: user.id, name, suspended: true as const };
	}
	const own = viewerId === user.id;
	const [rank, topId, streak, achievements, showcase, settings, friend, last, kudos] = await Promise.all([
		globalRank(prisma, user.id, user.pixelsPainted),
		topPainterId(),
		syncStreak(prisma, user.id),
		achievementsView(prisma, user.id, own),
		showcaseOf(prisma, user.id),
		socialSettings(prisma, user.id),
		viewerId !== null && !own ? friendState(prisma, viewerId, user.id) : null,
		user.showLastPixel
			? prisma.pixel.findFirst({ where: { paintedBy: user.id }, orderBy: [{ paintedAt: "desc" }, { id: "desc" }], select: { tileX: true, tileY: true, x: true, y: true } })
				// Inside a running blind canvas only the painter sees where they painted.
				.then(async pixel => (pixel && !own && isHiddenPixel(await loadBlindAreas(prisma), pixel.tileX, pixel.tileY, pixel.x, pixel.y) ? null : pixel))
			: null,
		kudosView(prisma, user.id, viewerId)
	]);
	return {
		id: user.id,
		name,
		...(user.picture && { picture: user.picture }),
		equippedFlag: user.equippedFlag,
		level: shownLevel(user.pixelsPainted),
		pixelsPainted: Math.max(0, user.pixelsPainted),
		rank,
		...badgeFields(user.id, user.pixelsPainted, topId),
		alliance: user.alliance ? { id: user.alliance.id, name: user.alliance.name } : null,
		/** "YYYY-MM": the month the account was made. */
		memberSince: user.createdAt.toISOString()
			.slice(0, 7),
		streak: shownStreak(streak),
		achievements,
		showcase,
		...(last && { lastPixel: RegionService.pixelsToCoordinates([last.tileX, last.tileY], [last.x, last.y]) }),
		acceptsFriendRequests: settings.allowFriendRequests,
		kudos,
		...(own && { own: true as const }),
		...(friend !== null && { friend })
	};
}

/* ---------------- Showcase -------------------------------------------- */

/** A slot number from a path, or a 400. */
export function slotOf(raw: string | undefined): number {
	if (raw === undefined || !/^\d$/.test(raw) || Number(raw) >= SHOWCASE_SLOTS) {
		throw new SocialError(`The slot must be 0 to ${SHOWCASE_SLOTS - 1}`, 400);
	}
	return Number(raw);
}

// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTERS = /[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u2028-\u202E\u2066-\u2069]/;

function titleOf(value: unknown): string {
	const title = typeof value === "string" ? value.trim() : "";
	if (title.length === 0 || title.length > SHOWCASE_TITLE_MAX) {
		throw new SocialError(`The title must have 1 to ${SHOWCASE_TITLE_MAX} characters`, 400);
	}
	if (CONTROL_CHARACTERS.test(title)) {
		throw new SocialError("The title has characters that are not allowed", 400);
	}
	if (!UserService.isAcceptableUsername(title)) {
		throw new SocialError("The title contains offensive words", 400);
	}
	return title;
}

/** Sets one showcase slot of the caller to an area of the canvas (replaces what was there). */
export async function setShowcase(prisma: PrismaClient, userId: number, slot: number, body: unknown) {
	const input = (body !== null && typeof body === "object" ? body : {}) as Record<string, unknown>;
	const title = titleOf(input["title"]);
	const { x, y, w, h } = input;
	const whole = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value);
	if (!whole(x) || !whole(y) || !whole(w) || !whole(h)) {
		throw new SocialError("x, y, w and h must be whole numbers", 400);
	}
	if (w < SHOWCASE_MIN_SIDE || h < SHOWCASE_MIN_SIDE || w > SHOWCASE_MAX_SIDE || h > SHOWCASE_MAX_SIDE) {
		throw new SocialError(`Each side must be ${SHOWCASE_MIN_SIDE} to ${SHOWCASE_MAX_SIDE} pixels`, 400);
	}
	// X goes round the world: an area may start before its edge and end after it.
	if (x < 0 || y < 0 || x >= WORLD_PIXELS || y + h > WORLD_PIXELS) {
		throw new SocialError("The area is outside the canvas", 400);
	}
	const data = { title, x, y, w, h, createdAt: new Date() };
	const row = await prisma.profileShowcase.upsert({
		where: { userId_slot: { userId, slot } },
		create: { userId, slot, ...data },
		update: data
	});
	return { success: true, entry: showcaseEntry(row) };
}

export async function removeShowcase(prisma: PrismaClient, userId: number, slot: number) {
	await prisma.profileShowcase.deleteMany({ where: { userId, slot } });
	return { success: true };
}

const pictures = new Map<string, { at: number; image: Promise<Buffer> }>();

/** The canvas inside the rectangle, as it is now: a PNG of w x h, empty pixels transparent. */
async function renderArea(area: { x: number; y: number; w: number; h: number }): Promise<Buffer> {
	// pixel.ts imports user.ts, which this file imports.
	const { pixelService } = await import("./pixel.js");
	const pieces: OverlayOptions[] = [];
	const x1 = Math.floor((area.x + area.w - 1) / TILE_SIZE);
	const y1 = Math.min(TILE_COUNT - 1, Math.floor((area.y + area.h - 1) / TILE_SIZE));
	for (let ty = Math.floor(area.y / TILE_SIZE); ty <= y1; ty++) {
		for (let tx = Math.floor(area.x / TILE_SIZE); tx <= x1; tx++) {
			const left = Math.max(area.x, tx * TILE_SIZE);
			const top = Math.max(area.y, ty * TILE_SIZE);
			const right = Math.min(area.x + area.w, (tx + 1) * TILE_SIZE);
			const bottom = Math.min(area.y + area.h, (ty + 1) * TILE_SIZE);
			if (right <= left || bottom <= top) continue;
			// Past tile 2047 the world starts again at tile 0.
			const tile = await pixelService.getTileImage(tx % TILE_COUNT, ty);
			const input = await sharp(tile.buffer)
				.ensureAlpha()
				.extract({ left: left - tx * TILE_SIZE, top: top - ty * TILE_SIZE, width: right - left, height: bottom - top })
				.png()
				.toBuffer();
			pieces.push({ input, left: left - area.x, top: top - area.y });
		}
	}
	return await sharp({ create: { width: area.w, height: area.h, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
		.composite(pieces)
		.png({ compressionLevel: 9 })
		.toBuffer();
}

/**
 * The picture of one showcase slot, or null when the slot is empty or the
 * account has no public profile. Rendered from the live tiles and kept
 * PICTURE_TTL_MS, so a profile that many open costs one render a minute.
 */
export async function showcasePicture(prisma: PrismaClient, userId: number, slot: number): Promise<Buffer | null> {
	const row = await prisma.profileShowcase.findUnique({ where: { userId_slot: { userId, slot } } });
	if (!row) return null;
	const owner = await prisma.user.findUnique({ where: { id: userId }, select: { banned: true, role: true } });
	if (!owner || owner.banned || isBlockedRole(owner.role)) return null;
	const key = `${row.x}/${row.y}/${row.w}/${row.h}`;
	const now = Date.now();
	const kept = pictures.get(key);
	if (kept && now - kept.at < PICTURE_TTL_MS) return await kept.image;
	for (const [k, entry] of pictures) {
		if (now - entry.at >= PICTURE_TTL_MS) pictures.delete(k);
	}
	if (pictures.size >= PICTURE_CACHE_MAX) pictures.clear();
	const image = renderArea(row);
	const entry = { at: now, image };
	pictures.set(key, entry);
	// A failed render is not kept.
	image.catch(() => {
		if (pictures.get(key) === entry) pictures.delete(key);
	});
	return await image;
}

/* ---------------- Link preview ---------------------------------------- */

/** The preview of a profile link ("/u/12"), or null when the path is none or the profile is not public. */
export async function profileLinkPreview(prisma: PrismaClient, origin: string, path: string): Promise<LinkPreview | null> {
	const id = /^\/u\/(\d+)$/.exec(path)?.[1];
	const userId = pathUserId(id);
	if (userId === null) return null;
	const user = await prisma.user.findUnique({ where: { id: userId }, select: { name: true, nickname: true, banned: true, role: true, pixelsPainted: true } });
	if (!user || user.banned || isBlockedRole(user.role)) return null;
	const url = `${origin}/u/${userId}`;
	const pixels = Math.max(0, user.pixelsPainted);
	return {
		title: user.nickname || user.name,
		description: `Level ${shownLevel(pixels)} · ${pixels.toLocaleString("en-US")} pixels`,
		image: null,
		url,
		buttons: [{ label: "Profile", url }],
		footnote: null,
		event: null,
		progress: null
	};
}
