import { Prisma, PrismaClient } from "@prisma/client";
import sharp from "sharp";
import { COLOR_PALETTE } from "../utils/colors.js";
import { TILE_SIZE } from "../config/pixel.js";

/** TILE_SIZE as SQL text: the preview queries keep their literal form. */
const TILE_SIZE_SQL = Prisma.raw(String(TILE_SIZE));

/**
 * Moderation audit log — every staff action lands here so admins can see who
 * did what, to whom, when, and (for pixel wipes/restores) a rendered preview
 * of the affected pixels. Logging is best-effort: a logging failure must
 * never break the action itself.
 */

export type ModerationAction =
	| "known-issue-add"
	| "known-issue-remove"
	| "wipe-user"
	| "area-wipe"
	| "erase"
	| "restore-batch"
	| "restore-user"
	| "purge"
	| "ban"
	| "unban"
	| "ticket-ignore"
	| "ticket-timeout"
	| "ticket-ban"
	| "remove-timeout"
	| "set-droplets"
	| "set-role"
	| "vpn-allow"
	| "vpn-disallow"
	| "notify"
	| "event-end"
	| "event-edit"
	| "event-create"
	| "event-payout"
	| "event-delete"
	| "event-poll"
	| "appeal-approve"
	| "appeal-reject"
	| "timeout"
	| "pfp-delete"
	| "pfp-restore"
	| "pfp-reset"
	| "name-reset"
	| "name-set"
	| "login-name-set"
	| "email-set"
	| "alliance-rename"
	| "alliance-ban-all"
	| "alliance-set-owner"
	| "alliance-image-delete"
	| "password-reset"
	| "recovery-code-check"
	| "botflag-clear"
	| "botflag-action"
	| "area-rollback"
	| "template-restore"
	| "palette-add"
	| "palette-edit"
	| "gallery-remove"
	| "link-approve"
	| "link-decline"
	| "link-remove"
	| "ticket-claim"
	| "ticket-release"
	| "ticket-reopen"
	| "ticket-warn"
	| "raid-alert"
	| "maintenance";

export interface ModLogInput {
	/** Staff user id; 0 = automatic/system. */
	actorId: number;
	action: ModerationAction;
	targetUserId?: number | null;
	details?: Record<string, unknown>;
	image?: Buffer | null;
}

/** Best-effort audit write — errors are logged, never thrown. */
export async function logModAction(prisma: PrismaClient, input: ModLogInput): Promise<void> {
	try {
		await prisma.moderationLog.create({
			data: {
				actorId: input.actorId,
				action: input.action,
				targetUserId: input.targetUserId ?? null,
				details: JSON.stringify(input.details ?? {}),
				image: input.image ? new Uint8Array(input.image) : null
			}
		});
	} catch (error) {
		console.error("[ModerationLog] failed to record action:", input.action, error);
	}
}

/** Largest preview edge; wipes bigger than this get details only, no image. */
const PREVIEW_MAX_WORLD = 512;
const PREVIEW_MAX_EDGE = 256;
/** Most bin rows one preview reads. */
const PREVIEW_MAX_ROWS = 300_000;

/**
 * A box in global pixels around the rows of a preview (audit P-38). `exact`:
 * the rows span exactly this box (a batch right after its wipe); otherwise it
 * only contains them (a batch that was partly restored since).
 */
export interface PreviewBounds {
	minX: number;
	minY: number;
	maxX: number;
	maxY: number;
	exact: boolean;
}

function fitsPreview(box: { minX: number; minY: number; maxX: number; maxY: number }): boolean {
	return box.maxX - box.minX + 1 <= PREVIEW_MAX_WORLD && box.maxY - box.minY + 1 <= PREVIEW_MAX_WORLD;
}

/** The box that the DeletionBatch summary row recorded for a batch, or null. */
export async function batchPreviewBounds(prisma: PrismaClient, batchId: string, exact: boolean): Promise<PreviewBounds | null> {
	const batch = await prisma.deletionBatch.findUnique({
		where: { id: batchId },
		select: { minX: true, minY: true, maxX: true, maxY: true }
	});
	if (!batch || batch.minX === null || batch.minY === null || batch.maxX === null || batch.maxY === null) return null;
	return { minX: batch.minX, minY: batch.minY, maxX: batch.maxX, maxY: batch.maxY, exact };
}

/**
 * True when the rows the preview would read span at most
 * PREVIEW_MAX_WORLD pixels each way. The database computes the box over the
 * same first PREVIEW_MAX_ROWS rows, so no row travels to Node for a
 * preview that is refused anyway (audit P-38).
 */
async function selectionFitsPreview(prisma: PrismaClient, where: Prisma.Sql): Promise<boolean> {
	const [box] = await prisma.$queryRaw<{ n: unknown; minX: unknown; minY: unknown; maxX: unknown; maxY: unknown }[]>(Prisma.sql`
		SELECT COUNT(*) AS n, MIN(gx) AS minX, MIN(gy) AS minY, MAX(gx) AS maxX, MAX(gy) AS maxY
		FROM (SELECT tileX * ${TILE_SIZE_SQL} + x AS gx, tileY * ${TILE_SIZE_SQL} + y AS gy FROM DeletedPixel WHERE ${where} LIMIT ${PREVIEW_MAX_ROWS}) rows_in_preview
	`);
	if (!box || Number(box.n) === 0) return true; // nothing to draw: the render below returns null
	return fitsPreview({ minX: Number(box.minX), minY: Number(box.minY), maxX: Number(box.maxX), maxY: Number(box.maxY) });
}

/**
 * Render the pixels of a recycle-bin batch (or any bin selection) as a small
 * PNG — the "what was erased / restored" preview attached to the log entry.
 * Returns null when the batch is empty or spans more than PREVIEW_MAX_WORLD.
 * `bounds` (a batch's recorded box) lets a large batch be refused before any
 * row is read, and a small one skip the box check (audit P-38).
 */
export async function renderBinPreview(prisma: PrismaClient, where: Prisma.Sql, bounds?: PreviewBounds | null): Promise<Buffer | null> {
	try {
		if (bounds && !fitsPreview(bounds)) {
			if (bounds.exact || !(await selectionFitsPreview(prisma, where))) return null;
		} else if (!bounds && !(await selectionFitsPreview(prisma, where))) {
			return null;
		}
		const rows = await prisma.$queryRaw<{ tileX: number; tileY: number; x: number; y: number; colorId: number }[]>(
			Prisma.sql`SELECT tileX, tileY, x, y, colorId FROM DeletedPixel WHERE ${where} LIMIT ${PREVIEW_MAX_ROWS}`
		);
		if (rows.length === 0) return null;

		let minX = Infinity; let minY = Infinity; let maxX = -Infinity; let maxY = -Infinity;
		for (const r of rows) {
			const gx = r.tileX * TILE_SIZE + r.x;
			const gy = r.tileY * TILE_SIZE + r.y;
			if (gx < minX) minX = gx;
			if (gx > maxX) maxX = gx;
			if (gy < minY) minY = gy;
			if (gy > maxY) maxY = gy;
		}
		const width = maxX - minX + 1;
		const height = maxY - minY + 1;
		if (width > PREVIEW_MAX_WORLD || height > PREVIEW_MAX_WORLD) return null;

		// Integer upscale for small previews so single pixels stay visible.
		// The pixels go straight into an RGBA buffer (audit P-38: one fillRect
		// per pixel before) and sharp writes the PNG: no canvas library, whose
		// prebuilt binary needs AVX. The PNG is truecolour and lossless: the
		// picture is the same, pixel for pixel.
		const scale = Math.max(1, Math.floor(PREVIEW_MAX_EDGE / Math.max(width, height)));
		const canvasWidth = width * scale;
		const canvasHeight = height * scale;
		const data = Buffer.alloc(canvasWidth * canvasHeight * 4);
		for (const r of rows) {
			const color = COLOR_PALETTE[r.colorId];
			if (!color || r.colorId === 0) continue;
			const [red, green, blue] = color.rgb;
			const left = (r.tileX * TILE_SIZE + r.x - minX) * scale;
			const top = (r.tileY * TILE_SIZE + r.y - minY) * scale;
			for (let dy = 0; dy < scale; dy++) {
				let offset = ((top + dy) * canvasWidth + left) * 4;
				for (let dx = 0; dx < scale; dx++) {
					data[offset] = red;
					data[offset + 1] = green;
					data[offset + 2] = blue;
					data[offset + 3] = 255;
					offset += 4;
				}
			}
		}
		return await sharp(data, { raw: { width: canvasWidth, height: canvasHeight, channels: 4 } })
			.png({ compressionLevel: 9 })
			.toBuffer();
	} catch (error) {
		console.error("[ModerationLog] preview render failed:", error);
		return null;
	}
}

export interface ModLogEntry {
	id: number;
	actorId: number;
	actorName: string | null;
	action: string;
	targetUserId: number | null;
	targetName: string | null;
	details: Record<string, unknown>;
	hasImage: boolean;
	createdAt: Date;
}

/** Paged, filterable admin view of the audit trail. */
export async function listModLogs(
	prisma: PrismaClient,
	options: { page?: number; limit?: number; action?: string; actorId?: number; targetUserId?: number } = {}
): Promise<{ logs: ModLogEntry[]; pagination: { page: number; limit: number; total: number; totalPages: number } }> {
	const page = Math.max(1, options.page ?? 1);
	const limit = Math.min(100, Math.max(1, options.limit ?? 25));
	const where: Record<string, unknown> = {};
	if (options.action) where["action"] = options.action;
	if (options.actorId) where["actorId"] = options.actorId;
	if (options.targetUserId) where["targetUserId"] = options.targetUserId;

	const [total, rows] = await Promise.all([
		prisma.moderationLog.count({ where }),
		prisma.moderationLog.findMany({
			where,
			orderBy: { createdAt: "desc" },
			skip: (page - 1) * limit,
			take: limit,
			// image deliberately NOT selected — bytes ship via the image route.
			select: {
				id: true,
				actorId: true,
				action: true,
				targetUserId: true,
				details: true,
				createdAt: true
			}
		})
	]);
	// A second cheap query for hasImage (selecting the blob just to test null
	// would drag megabytes through the wire).
	const ids = rows.map(r => r.id);
	const withImage = ids.length > 0
		? await prisma.$queryRaw<{ id: number }[]>(
			Prisma.sql`SELECT id FROM ModerationLog WHERE id IN (${Prisma.join(ids)}) AND image IS NOT NULL`
		)
		: [];
	const imageIds = new Set(withImage.map(r => r.id));

	const userIds = [...new Set(rows.flatMap(r => [r.actorId, r.targetUserId ?? 0])
		.filter(id => id > 0))];
	const users = userIds.length > 0
		? await prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true, nickname: true } })
		: [];
	const names = new Map(users.map(u => [u.id, u.nickname || u.name]));

	return {
		logs: rows.map(r => {
			let details: Record<string, unknown> = {};
			try {
				details = JSON.parse(r.details);
			} catch {
				details = { raw: r.details };
			}
			return {
				id: r.id,
				actorId: r.actorId,
				actorName: r.actorId > 0 ? (names.get(r.actorId) ?? null) : null,
				action: r.action,
				targetUserId: r.targetUserId,
				targetName: r.targetUserId ? (names.get(r.targetUserId) ?? null) : null,
				details,
				hasImage: imageIds.has(r.id),
				createdAt: r.createdAt
			};
		}),
		pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) }
	};
}
