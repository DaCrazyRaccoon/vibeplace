import { Prisma, PrismaClient } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { TILE_SIZE } from "../config/pixel.js";
import { UserRole } from "../types/index.js";
import { isAdminRole, isOwnerRole, mayActOn } from "../utils/roles.js";
import { batchPreviewBounds, logModAction, renderBinPreview } from "./moderation-log.js";
import {
	closeDeletionBatch, MAX_ROLLBACK_PIXELS, moveChunk, openDeletionBatch, PIXEL_APPEAL_DAYS, redrawTiles, settleWipeChunk, type TileRef
} from "./pixel-moderation.js";
import { RegionService } from "./region.js";
import { CANVAS_CORRECT, CANVAS_MISSING, imageTarget, MAX_PROGRESS_TILES, scanCanvas, type TemplateTarget } from "./template-progress.js";
import { WORLD_PIXELS } from "./user-templates.js";

/**
 * Restore from template (moderators and up): repaint the pixels of an area
 * from one of the staff member's own account templates. The area rollback
 * can only remove pixels; this puts the picture back.
 *
 * - The picture is the source: its hidden colours are restored too, its
 *   see-through pixels are left alone. Read by imageTarget, compared with the
 *   stored tile pictures by scanCanvas (services/template-progress.ts), so
 *   the counts are those of the template tool. A template placed at another
 *   size than its picture is refused: the tool's resampling cannot be
 *   repeated here pixel for pixel.
 * - A written pixel has the staff member as painter and the run's time as
 *   paint time; the run is noted in RestoreStamp, and pixel info shows such
 *   a pixel as painted by "Admin", without the staff member's profile. Nobody's counters, charges, droplets, level, event scores or
 *   paint log change for it.
 * - The pixels that were there go to the recycle bin as one batch, cause
 *   "template-restore"; their painters lose them from their counters like in
 *   an area wipe. Restoring that batch undoes the run: restoreBatch
 *   (services/pixel-moderation.ts) first deletes the written pixels that
 *   still stand, then puts the old ones back. A run that only filled empty
 *   spots has no batch; the area rollback of its minute removes it.
 * - Staff pixels are kept like in the area tools (mayActOn): a moderator does
 *   not overwrite other staff, an admin not the owner. The staff member's own
 *   pixels are overwritten.
 */

/** The most pixels one restore may write: the cap of the area rollback. */
export const MAX_TEMPLATE_RESTORE_PIXELS = MAX_ROLLBACK_PIXELS;
/** A confirmed count may differ from the recount by this share before the run is refused. */
export const RESTORE_DRIFT = 0.1;
/** Coordinates per transaction. */
const CHUNK = 1000;

export interface TemplateRestorePreview {
	/** Template pixels that are not see-through. */
	total: number;
	/** The canvas has another colour. */
	wrong: number;
	/** The canvas is empty there. */
	missing: number;
	/** wrong + missing. */
	toRestore: number;
	/** Differing pixels of protected staff: these stay. */
	kept: number;
	cap: number;
	overCap: boolean;
}

export interface TemplateRestoreResult {
	/** Pixels written. */
	restored: number;
	/** Of those, pixels that replaced another one (now in the bin). */
	replaced: number;
	kept: number;
	/** The bin batch of the replaced pixels (null when none): restore it to undo the run. */
	batchId: string | null;
}

/** The template cannot be restored as it is (400). */
export class TemplateRestoreError extends Error {}

/** More pixels than the cap; nothing was changed. */
export class TemplateRestoreTooLargeError extends Error {
	constructor(readonly preview: TemplateRestorePreview) {
		super(`Too many pixels (${preview.toRestore}; max ${preview.cap})`);
	}
}

/** The canvas changed since the preview; nothing was changed. */
export class TemplateRestoreDriftError extends Error {
	constructor(readonly preview: TemplateRestorePreview) {
		super("The canvas changed since the preview");
	}
}

/** This staff member already has a restore running. */
export class TemplateRestoreBusyError extends Error {}

export interface RestoreTemplate {
	id: number;
	name: string;
	image: Uint8Array;
	gx: number;
	gy: number;
	w: number;
	h: number;
}

export interface RestoreActor {
	id: number;
	role: string;
}

/** The differing pixels of one tile. */
interface TilePlan {
	tileX: number;
	tileY: number;
	/** Colour to write per tile pixel (y * TILE_SIZE + x); 0: leave alone. */
	want: Uint8Array;
	/** 1 where the canvas is empty. */
	empty: Uint8Array;
	count: number;
}

interface Plan {
	preview: TemplateRestorePreview;
	tiles: TilePlan[];
	protectedIds: number[];
}

async function targetOf(template: RestoreTemplate): Promise<TemplateTarget> {
	// X goes round the world: a template may start before its edge and end after it.
	if (template.gx < 0 || template.gy < 0 || template.gx >= WORLD_PIXELS || template.gy + template.h > WORLD_PIXELS) {
		throw new TemplateRestoreError("This template crosses the edge of the map");
	}
	const tiles = (Math.floor((template.gx + template.w - 1) / TILE_SIZE) - Math.floor(template.gx / TILE_SIZE) + 1) *
		(Math.floor((template.gy + template.h - 1) / TILE_SIZE) - Math.floor(template.gy / TILE_SIZE) + 1);
	if (tiles > MAX_PROGRESS_TILES) {
		throw new TemplateRestoreError(`This template covers too many tiles (${tiles}; max ${MAX_PROGRESS_TILES})`);
	}
	let target: TemplateTarget | null;
	try {
		target = await imageTarget(Buffer.from(template.image), { gx: template.gx, gy: template.gy, w: template.w, h: template.h });
	} catch {
		throw new TemplateRestoreError("The template picture could not be read");
	}
	if (!target) {
		throw new TemplateRestoreError("Only a template at the size of its picture, with at least one pixel, can be restored");
	}
	return target;
}

/** Accounts whose pixels this staff member does not overwrite (the rule of the area wipe). */
async function protectedPainters(prisma: PrismaClient, actor: RestoreActor): Promise<number[]> {
	if (isOwnerRole(actor.role)) return [];
	const staff = await prisma.user.findMany({
		where: { role: { in: isAdminRole(actor.role) ? [UserRole.Owner] : [UserRole.Moderator, UserRole.Admin, UserRole.Owner] } },
		select: { id: true, role: true }
	});
	return staff.filter(account => account.id !== actor.id && !mayActOn(actor.role, account.role))
		.map(account => account.id);
}

/** Compares the template with the canvas: the counts and the pixels to write. */
async function plan(prisma: PrismaClient, template: RestoreTemplate, actor: RestoreActor, cap: number): Promise<Plan> {
	const target = await targetOf(template);
	const byTile = new Map<number, TilePlan>();
	let wrong = 0;
	let missing = 0;
	await scanCanvas(prisma, target, (x, y, wanted, state) => {
		if (state === CANVAS_CORRECT) return;
		const tileX = Math.floor(x / TILE_SIZE);
		const tileY = Math.floor(y / TILE_SIZE);
		const key = tileY * 4096 + tileX;
		let tile = byTile.get(key);
		if (!tile) {
			tile = { tileX, tileY, want: new Uint8Array(TILE_SIZE * TILE_SIZE), empty: new Uint8Array(TILE_SIZE * TILE_SIZE), count: 0 };
			byTile.set(key, tile);
		}
		const index = (y - tileY * TILE_SIZE) * TILE_SIZE + (x - tileX * TILE_SIZE);
		tile.want[index] = wanted;
		tile.count++;
		if (state === CANVAS_MISSING) {
			tile.empty[index] = 1;
			missing++;
		} else {
			wrong++;
		}
	});

	// Protected staff pixels among the differing ones stay as they are.
	const protectedIds = await protectedPainters(prisma, actor);
	let kept = 0;
	if (protectedIds.length > 0) {
		for (const tile of byTile.values()) {
			// A tile at the start of the world that the template reaches past its edge.
			const tileLeft = tile.tileX * TILE_SIZE + ((tile.tileX + 1) * TILE_SIZE <= template.gx ? WORLD_PIXELS : 0);
			const lx0 = Math.max(0, template.gx - tileLeft);
			const lx1 = Math.min(TILE_SIZE - 1, template.gx + template.w - 1 - tileLeft);
			const ly0 = Math.max(0, template.gy - tile.tileY * TILE_SIZE);
			const ly1 = Math.min(TILE_SIZE - 1, template.gy + template.h - 1 - tile.tileY * TILE_SIZE);
			const rows = await prisma.$queryRaw<{ x: number; y: number }[]>(Prisma.sql`
				SELECT x, y FROM Pixel
				WHERE season = 0 AND tileX = ${tile.tileX} AND tileY = ${tile.tileY}
					AND x BETWEEN ${lx0} AND ${lx1} AND y BETWEEN ${ly0} AND ${ly1}
					AND paintedBy IN (${Prisma.join(protectedIds)})
			`);
			for (const row of rows) {
				const index = Number(row.y) * TILE_SIZE + Number(row.x);
				if (tile.want[index] === 0) continue;
				tile.want[index] = 0;
				tile.count--;
				kept++;
				if (tile.empty[index] === 1) missing--;
				else wrong--;
			}
		}
	}

	const toRestore = wrong + missing;
	return {
		preview: { total: target.total, wrong, missing, toRestore, kept, cap, overCap: toRestore > cap },
		tiles: [...byTile.values()].filter(tile => tile.count > 0),
		protectedIds
	};
}

/** What a restore would do, without doing it. */
export async function previewTemplateRestore(prisma: PrismaClient, template: RestoreTemplate, actor: RestoreActor, cap = MAX_TEMPLATE_RESTORE_PIXELS): Promise<TemplateRestorePreview> {
	return (await plan(prisma, template, actor, cap)).preview;
}

const running = new Set<number>();

/**
 * Runs the restore. `confirmCount`: the count the staff member confirmed;
 * when the recount is more than RESTORE_DRIFT away from it, nothing is done
 * (TemplateRestoreDriftError). One run at a time per staff member.
 */
export async function restoreFromTemplate(
	prisma: PrismaClient,
	template: RestoreTemplate,
	actor: RestoreActor,
	options: { confirmCount?: number; cap?: number } = {}
): Promise<TemplateRestoreResult> {
	if (running.has(actor.id)) throw new TemplateRestoreBusyError("A restore of yours is still running");
	running.add(actor.id);
	try {
		return await run(prisma, template, actor, options);
	} finally {
		running.delete(actor.id);
	}
}

async function run(
	prisma: PrismaClient,
	template: RestoreTemplate,
	actor: RestoreActor,
	options: { confirmCount?: number; cap?: number }
): Promise<TemplateRestoreResult> {
	const { preview, tiles, protectedIds } = await plan(prisma, template, actor, options.cap ?? MAX_TEMPLATE_RESTORE_PIXELS);
	if (preview.overCap) throw new TemplateRestoreTooLargeError(preview);
	if (options.confirmCount !== undefined && Math.abs(preview.toRestore - options.confirmCount) > options.confirmCount * RESTORE_DRIFT) {
		throw new TemplateRestoreDriftError(preview);
	}
	if (preview.toRestore === 0) return { restored: 0, replaced: 0, kept: preview.kept, batchId: null };

	const batchId = randomUUID();
	// Paint time of every written pixel and deletedAt of the batch: the undo finds the written pixels by it.
	const cutoff = new Date();
	const expiresAt = new Date(cutoff.getTime() + PIXEL_APPEAL_DAYS * 24 * 60 * 60 * 1000);
	const regionAt = await new RegionService(prisma)
		.regionLookup();
	const kept = new Set(protectedIds);

	let restored = 0;
	let replaced = 0;
	let keptNow = 0;
	const touched: TileRef[] = [];
	// Before the first pixel: pixel info shows a written pixel as "Admin" by this row.
	await prisma.$executeRaw`INSERT IGNORE INTO RestoreStamp (actorId, paintedAt) VALUES (${actor.id}, ${cutoff})`;
	await openDeletionBatch(prisma, { batchId, cause: "template-restore", deletedBy: actor.id, deletedAt: cutoff, expiresAt });
	try {
		let lastBinId = 0;
		for (const tile of tiles) {
			const { tileX, tileY, want } = tile;
			// updatedAt has no column default (audit D-12).
			await prisma.$executeRaw`INSERT IGNORE INTO Tile (season, x, y, updatedAt) VALUES (0, ${tileX}, ${tileY}, NOW(3))`;
			const coords: number[] = [];
			for (const [index, colorId] of want.entries()) {
				if (colorId !== 0) coords.push(index);
			}
			let wroteHere = 0;
			for (let start = 0; start < coords.length; start += CHUNK) {
				const slice = coords.slice(start, start + CHUNK);
				const afterId = lastBinId;
				const chunk = await moveChunk(prisma, `template-restore ${batchId}`, async (tx) => {
					// The rows are locked first (and the gaps of the empty spots): what
					// is moved to the bin is exactly what is replaced.
					const tuples = Prisma.join(slice.map(index => Prisma.sql`(0, ${tileX}, ${tileY}, ${index % TILE_SIZE}, ${Math.floor(index / TILE_SIZE)})`));
					const locked = await tx.$queryRaw<{ id: unknown; x: unknown; y: unknown; colorId: unknown; paintedBy: unknown }[]>`
						SELECT id, x, y, colorId, paintedBy FROM Pixel WHERE (season, tileX, tileY, x, y) IN (${tuples}) FOR UPDATE
					`;
					const skip = new Set<number>();
					const binIds: number[] = [];
					let protectedRows = 0;
					for (const row of locked) {
						const index = Number(row.y) * TILE_SIZE + Number(row.x);
						if (kept.has(Number(row.paintedBy))) {
							// Painted by protected staff since the count.
							skip.add(index);
							protectedRows++;
						} else if (Number(row.colorId) === want[index]) {
							// Painted right since the count.
							skip.add(index);
						} else {
							binIds.push(Number(row.id));
						}
					}
					let lastId = afterId;
					if (binIds.length > 0) {
						const ids = Prisma.join(binIds);
						await tx.$executeRaw`
							INSERT INTO DeletedPixel (batchId, season, tileX, tileY, x, y, colorId, paintedBy, paintedAt, regionCityId, regionCountryId, deletedBy, cause, deletedAt, expiresAt)
							SELECT ${batchId}, season, tileX, tileY, x, y, colorId, paintedBy, paintedAt, regionCityId, regionCountryId, ${actor.id}, ${"template-restore"}, ${cutoff}, ${expiresAt}
							FROM Pixel WHERE id IN (${ids})
						`;
						await tx.$executeRaw`DELETE FROM Pixel WHERE id IN (${ids})`;
						lastId = (await settleWipeChunk(tx, batchId, afterId)).lastId;
					}
					const values = slice.filter(index => !skip.has(index))
						.map((index) => {
							const x = index % TILE_SIZE;
							const y = Math.floor(index / TILE_SIZE);
							const region = regionAt([tileX, tileY], [x, y]);
							return Prisma.sql`(0, ${tileX}, ${tileY}, ${x}, ${y}, ${want[index]}, ${actor.id}, ${cutoff}, ${region.cityId}, ${region.countryId})`;
						});
					if (values.length > 0) {
						await tx.$executeRaw`
							INSERT INTO Pixel (season, tileX, tileY, x, y, colorId, paintedBy, paintedAt, regionCityId, regionCountryId)
							VALUES ${Prisma.join(values)}
						`;
					}
					return { written: values.length, binned: binIds.length, protectedRows, lastId };
				});
				lastBinId = chunk.lastId;
				restored += chunk.written;
				replaced += chunk.binned;
				keptNow += chunk.protectedRows;
				wroteHere += chunk.written;
			}
			if (wroteHere > 0) touched.push({ season: 0, tileX, tileY });
		}
	} finally {
		await closeDeletionBatch(prisma, batchId);
		// Also after a failure half-way: what was written is on the tile pictures.
		await redrawTiles(prisma, touched, `template-restore ${batchId}`);
	}

	const result: TemplateRestoreResult = { restored, replaced, kept: preview.kept + keptNow, batchId: replaced > 0 ? batchId : null };
	console.log(`[TemplateRestore] by ${actor.id}: template ${template.id} at (${template.gx},${template.gy}) ${template.w}x${template.h}: wrote ${restored}, replaced ${replaced}`);
	if (restored > 0) {
		await logModAction(prisma, {
			actorId: actor.id,
			action: "template-restore",
			details: {
				templateId: template.id,
				templateName: template.name,
				x0: template.gx, y0: template.gy, x1: template.gx + template.w - 1, y1: template.gy + template.h - 1,
				total: preview.total, wrong: preview.wrong, missing: preview.missing,
				...result,
				paintedAt: cutoff.toISOString()
			},
			// A picture of the replaced pixels.
			image: replaced > 0 ? await renderBinPreview(prisma, Prisma.sql`batchId = ${batchId}`, await batchPreviewBounds(prisma, batchId, true)) : null
		});
	}
	return result;
}
