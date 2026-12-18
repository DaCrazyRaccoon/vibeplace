import { Prisma, type PrismaClient } from "@prisma/client";
import sharp from "sharp";
import { TILE_COUNT, TILE_SIZE } from "../config/pixel.js";
import { imageTarget, type TemplateTarget } from "./template-progress.js";
import { MAX_IMAGE_PIXELS } from "./user-templates.js";
import { onPaletteChange } from "../utils/colors.js";
import { logActivitySafe, signalMembers } from "./alliance-activity.js";
import { hiddenPredicate } from "./blind-canvas.js";

/**
 * The template of an alliance (table AllianceTemplate): one picture on the
 * canvas that the members paint together, how far it is, and who painted how
 * much of it. Routes: routes/alliance-template.ts.
 *
 * The row is a COPY of an account template of the alliance admin who set it,
 * so it stays when that player deletes theirs or leaves. Only members read
 * it; only alliance admins (allianceRole "admin", the rule of every other
 * alliance management action) set or remove it.
 *
 * The board counts STANDING pixels: a template pixel that has its colour on
 * the canvas now gives one point to the player who painted it. A pixel that
 * was painted over stops counting, and painting the same pixel again gives
 * nothing more.
 */

/** How long the counted canvas of one alliance is kept. */
export const ALLIANCE_TEMPLATE_TTL_MS = 60_000;
/** Rows of the board. */
export const ALLIANCE_TEMPLATE_BOARD_SIZE = 50;
/** Pixel rows one statement of the count reads at most. */
const STRIP_ROWS = 200_000;
/** Decoded templates kept, in pixels (one byte each). */
const TARGET_BUDGET_PIXELS = 8_000_000;

const WORLD_PIXELS = TILE_COUNT * TILE_SIZE;

export const NO_ALLIANCE_TEMPLATE_SOURCE = "Template not found";

/** The caller's template id does not name one of their account templates. */
export class AllianceTemplateSourceError extends Error {
	constructor() {
		super(NO_ALLIANCE_TEMPLATE_SOURCE);
		this.name = "AllianceTemplateSourceError";
	}
}

/** The canvas under a template: correct pixels, and how many of them each painter holds. */
interface Standing {
	total: number;
	correct: number;
	points: Map<number, number>;
}

export interface AllianceTemplateRow {
	userId: number;
	name: string;
	picture?: string;
	pixels: number;
	/** Share of the template's pixels, one decimal. */
	percent: number;
}

const META = {
	name: true,
	imageHash: true,
	imageMime: true,
	naturalW: true,
	naturalH: true,
	gx: true,
	gy: true,
	w: true,
	h: true,
	setByUserId: true,
	setAt: true
} as const satisfies Prisma.AllianceTemplateSelect;

const standings = new Map<number, { stamp: string; at: number; value: Promise<Standing> }>();
const targets = new Map<number, { stamp: string; target: TemplateTarget | null }>();
// A kept target or count was matched to the palette of its time.
onPaletteChange(() => {
	standings.clear();
	targets.clear();
});
/** One count at a time on this process: each can read millions of rows. */
let lane: Promise<unknown> = Promise.resolve();

/** Forgets what was counted for an alliance (its template was set or removed). */
export function dropAllianceTemplateCache(allianceId: number): void {
	standings.delete(allianceId);
	targets.delete(allianceId);
}

/** For tests: forget everything. */
export function resetAllianceTemplateCache(): void {
	standings.clear();
	targets.clear();
}

/** Whole percent painted, never 100 while a pixel is left (as the template tool shows it). */
function wholePercent(correct: number, total: number): number {
	if (total <= 0) return 0;
	if (correct >= total) return 100;
	return Math.min(99, Math.floor((correct / total) * 100));
}

const share = (pixels: number, total: number) => total > 0 ? Math.floor((pixels / total) * 1000) / 10 : 0;

async function membership(prisma: PrismaClient, userId: number): Promise<{ allianceId: number; admin: boolean }> {
	const user = await prisma.user.findUnique({ where: { id: userId }, select: { allianceId: true, allianceRole: true } });
	if (!user?.allianceId) {
		throw new Error("Forbidden");
	}
	return { allianceId: user.allianceId, admin: user.allianceRole === "admin" };
}

/** The decoded template of an alliance, kept while its row stays the same. */
async function targetOf(prisma: PrismaClient, allianceId: number, stamp: string): Promise<TemplateTarget | null> {
	const kept = targets.get(allianceId);
	if (kept?.stamp === stamp) {
		// Most recently used last.
		targets.delete(allianceId);
		targets.set(allianceId, kept);
		return kept.target;
	}
	const row = await prisma.allianceTemplate.findUnique({
		where: { allianceId },
		select: { image: true, naturalW: true, naturalH: true, gx: true, gy: true, w: true, h: true }
	});
	if (!row) return null;
	let target: TemplateTarget | null = null;
	try {
		let bytes = Buffer.from(row.image);
		// A template placed at another size than its picture is scaled here.
		// The template tool scales in the browser, so a few edge pixels of a
		// resized template can want another colour than the tool shows.
		if (row.w !== row.naturalW || row.h !== row.naturalH) {
			bytes = await sharp(bytes, { pages: 1, limitInputPixels: MAX_IMAGE_PIXELS })
				.rotate()
				.resize(row.w, row.h, { fit: "fill" })
				.png()
				.toBuffer();
		}
		target = await imageTarget(bytes, { gx: row.gx, gy: row.gy, w: row.w, h: row.h });
	} catch (error) {
		console.error(`[AllianceTemplate] template of alliance ${allianceId} could not be read:`, error instanceof Error ? error.message : error);
	}
	targets.set(allianceId, { stamp, target });
	let pixels = 0;
	for (const entry of targets.values()) pixels += entry.target?.grid.length ?? 0;
	for (const [key, entry] of targets) {
		if (pixels <= TARGET_BUDGET_PIXELS) break;
		if (key === allianceId) continue;
		pixels -= entry.target?.grid.length ?? 0;
		targets.delete(key);
	}
	return target;
}

/**
 * One pass over the Pixel rows under the template: a row with the wanted
 * colour is a correct pixel and a point for its painter. The rows come by
 * tile in strips of columns of at most STRIP_ROWS, along the unique index
 * (season, tileX, tileY, x, y).
 *
 * Worst case: the largest template (4,000,000 pixels, MAX_IMAGE_PIXELS) on a
 * fully painted area reads 4,000,000 rows in 20 or more statements, a few
 * seconds of one connection, never more than STRIP_ROWS rows in memory. That
 * is why one count runs at a time and its answer is kept for a minute.
 */
async function countStanding(prisma: PrismaClient, target: TemplateTarget): Promise<Standing> {
	const points = new Map<number, number>();
	let correct = 0;
	// Above and below the world nothing is painted. X goes round it: past
	// tile 2047 the target continues at tile 0.
	const left = Math.max(0, target.gx);
	const top = Math.max(0, target.gy);
	const right = target.gx + target.w;
	const bottom = Math.min(WORLD_PIXELS, target.gy + target.h);
	for (let ty = Math.floor(top / TILE_SIZE); ty * TILE_SIZE < bottom; ty++) {
		for (let tx = Math.floor(left / TILE_SIZE); tx * TILE_SIZE < right; tx++) {
			const x0 = Math.max(left, tx * TILE_SIZE) - tx * TILE_SIZE;
			const x1 = Math.min(right, (tx + 1) * TILE_SIZE) - tx * TILE_SIZE;
			const y0 = Math.max(top, ty * TILE_SIZE) - ty * TILE_SIZE;
			const y1 = Math.min(bottom, (ty + 1) * TILE_SIZE) - ty * TILE_SIZE;
			const strip = Math.max(1, Math.floor(STRIP_ROWS / (y1 - y0)));
			// A running blind canvas counts as unpainted (services/blind-canvas.ts).
			const hidden = await hiddenPredicate(prisma, tx % TILE_COUNT, ty);
			for (let from = x0; from < x1; from += strip) {
				const to = Math.min(x1, from + strip) - 1;
				const rows = await prisma.$queryRaw<{ x: number; y: number; colorId: number; paintedBy: number }[]>(
					Prisma.sql`SELECT x, y, colorId, paintedBy FROM Pixel WHERE season = 0 AND tileX = ${tx % TILE_COUNT} AND tileY = ${ty} AND x BETWEEN ${from} AND ${to} AND y BETWEEN ${y0} AND ${y1 - 1}`
				);
				for (const row of rows) {
					if (hidden?.(row.x, row.y)) continue;
					const wanted = target.grid[(ty * TILE_SIZE + row.y - target.gy) * target.w + (tx * TILE_SIZE + row.x - target.gx)]!;
					if (wanted === 0 || wanted !== row.colorId) continue;
					correct++;
					points.set(row.paintedBy, (points.get(row.paintedBy) ?? 0) + 1);
				}
			}
		}
	}
	return { total: target.total, correct, points };
}

/** The counted canvas of an alliance's template, at most a minute old. */
function standingOf(prisma: PrismaClient, allianceId: number, stamp: string): Promise<Standing> {
	const now = Date.now();
	const kept = standings.get(allianceId);
	if (kept && kept.stamp === stamp && now - kept.at < ALLIANCE_TEMPLATE_TTL_MS) return kept.value;
	for (const [key, entry] of standings) {
		if (now - entry.at >= ALLIANCE_TEMPLATE_TTL_MS) standings.delete(key);
	}
	const value = lane.then(async () => {
		const target = await targetOf(prisma, allianceId, stamp);
		return target ? await countStanding(prisma, target) : { total: 0, correct: 0, points: new Map<number, number>() };
	});
	lane = value.catch(() => null);
	const entry = { stamp, at: now, value };
	standings.set(allianceId, entry);
	// A failed count is not kept.
	value.catch(() => {
		if (standings.get(allianceId) === entry) standings.delete(allianceId);
	});
	return value;
}

const displayName = (user: { nickname: string | null; name: string | null } | null | undefined) => user?.nickname || user?.name || "Unknown";

/** The small summary the alliance view carries, or null without a template. */
export async function allianceTemplateSummary(prisma: PrismaClient, allianceId: number) {
	const row = await prisma.allianceTemplate.findUnique({ where: { allianceId }, select: { name: true, imageHash: true, setAt: true } });
	return row ? { name: row.name, imageHash: row.imageHash, setAt: row.setAt.toISOString() } : null;
}

/** Removes the template of an alliance that is being deleted. */
export async function deleteAllianceTemplate(tx: Prisma.TransactionClient, allianceId: number): Promise<void> {
	await tx.allianceTemplate.deleteMany({ where: { allianceId } });
	dropAllianceTemplateCache(allianceId);
}

/** Copies one of the caller's account templates as the template of their alliance (alliance admins). */
export async function setAllianceTemplate(prisma: PrismaClient, userId: number, templateId: number) {
	const { allianceId, admin } = await membership(prisma, userId);
	if (!admin) {
		throw new Error("Forbidden");
	}
	const source = await prisma.userTemplate.findFirst({
		where: { id: templateId, userId },
		select: { name: true, imageMime: true, image: true, imageHash: true, naturalW: true, naturalH: true, gx: true, gy: true, w: true, h: true }
	});
	if (!source) {
		throw new AllianceTemplateSourceError();
	}
	const copy = { ...source, setByUserId: userId, setAt: new Date() };
	await prisma.allianceTemplate.upsert({
		where: { allianceId },
		create: { allianceId, ...copy },
		update: copy
	});
	dropAllianceTemplateCache(allianceId);
	// The feed row, and the members' maps pick the new template up at once.
	await logActivitySafe(prisma, allianceId, "template-set", userId, { name: source.name.slice(0, 80) });
	void signalMembers(prisma, allianceId, "alliance-template");
	return { success: true };
}

/** Removes the template of the caller's alliance (alliance admins). */
export async function removeAllianceTemplate(prisma: PrismaClient, userId: number) {
	const { allianceId, admin } = await membership(prisma, userId);
	if (!admin) {
		throw new Error("Forbidden");
	}
	const removed = await prisma.allianceTemplate.deleteMany({ where: { allianceId } });
	dropAllianceTemplateCache(allianceId);
	if (removed.count > 0) {
		await logActivitySafe(prisma, allianceId, "template-removed", userId);
		void signalMembers(prisma, allianceId, "alliance-template");
	}
	return { success: true };
}

/** The picture of the caller's alliance template, or null without one (members). */
export async function allianceTemplateImage(prisma: PrismaClient, userId: number) {
	const { allianceId } = await membership(prisma, userId);
	return await prisma.allianceTemplate.findUnique({ where: { allianceId }, select: { image: true, imageMime: true, imageHash: true } });
}

/** The template of the caller's alliance with its progress and board (members). */
export async function allianceTemplateView(prisma: PrismaClient, userId: number) {
	const { allianceId } = await membership(prisma, userId);
	const row = await prisma.allianceTemplate.findUnique({ where: { allianceId }, select: META });
	if (!row) {
		return { template: null };
	}
	const stamp = `${row.imageHash}:${row.gx}:${row.gy}:${row.w}:${row.h}:${row.setAt.getTime()}`;
	const standing = await standingOf(prisma, allianceId, stamp);

	// Membership is read now, not kept: a player who left is off the board at once.
	const members = await prisma.user.findMany({ where: { allianceId }, select: { id: true } });
	const ranked: { userId: number; pixels: number }[] = [];
	let byMembers = 0;
	for (const member of members) {
		const pixels = standing.points.get(member.id) ?? 0;
		if (pixels === 0) continue;
		ranked.push({ userId: member.id, pixels });
		byMembers += pixels;
	}
	ranked.sort((a, b) => b.pixels - a.pixels || a.userId - b.userId);
	const top = ranked.slice(0, ALLIANCE_TEMPLATE_BOARD_SIZE);
	const myRank = ranked.findIndex(entry => entry.userId === userId);
	const below = myRank >= ALLIANCE_TEMPLATE_BOARD_SIZE ? ranked[myRank]! : null;

	const shown = [...top.map(entry => entry.userId), ...(below ? [below.userId] : []), row.setByUserId];
	const users = await prisma.user.findMany({
		where: { id: { in: shown } },
		select: { id: true, name: true, nickname: true, picture: true }
	});
	const byId = new Map(users.map(user => [user.id, user]));
	const toRow = (entry: { userId: number; pixels: number }): AllianceTemplateRow => {
		const user = byId.get(entry.userId);
		return {
			userId: entry.userId,
			name: displayName(user),
			...(user?.picture && { picture: user.picture }),
			pixels: entry.pixels,
			percent: share(entry.pixels, standing.total)
		};
	};

	return {
		template: {
			name: row.name,
			gx: row.gx,
			gy: row.gy,
			w: row.w,
			h: row.h,
			naturalW: row.naturalW,
			naturalH: row.naturalH,
			imageHash: row.imageHash,
			imageMime: row.imageMime,
			setAt: row.setAt.toISOString(),
			setBy: { id: row.setByUserId, name: displayName(byId.get(row.setByUserId)) }
		},
		progress: {
			total: standing.total,
			correct: standing.correct,
			percent: wholePercent(standing.correct, standing.total)
		},
		board: top.map(entry => toRow(entry)),
		...(below && { me: { rank: myRank + 1, ...toRow(below) } }),
		others: standing.correct - byMembers
	};
}
