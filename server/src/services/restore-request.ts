import { type PrismaClient } from "@prisma/client";
import sharp, { type OverlayOptions } from "sharp";
import { TILE_SIZE } from "../config/pixel.js";
import { ValidationError } from "../utils/error.js";
import { getArchivedTile, listSnapshots } from "./archive.js";
import { NotificationService } from "./notification.js";
import { validateClearArea } from "./pixel-moderation.js";
import { previewTemplateRestore, type RestoreActor, restoreFromTemplate, type RestoreTemplate } from "./template-restore.js";

/**
 * Restore requests: a player marks a griefed area and picks a canvas archive
 * snapshot (services/archive.ts) from a day it looked right. The area as that
 * snapshot shows it is stored as a PNG; staff (moderators and up) look at it
 * and paint it back with the template restore (services/template-restore.ts),
 * or dismiss the request. The player gets a notification either way.
 */

/** The most pixels a request may cover (the restore has its own cap too). */
export const MAX_RESTORE_REQUEST_AREA = 250_000;
/** The oldest snapshot a request may pick. */
export const RESTORE_REQUEST_MAX_DAYS = 14;
/** Open requests one player may have at a time. */
export const MAX_OPEN_RESTORE_REQUESTS = 3;

export type RestoreRequestStatus = "open" | "restored" | "dismissed";

export interface RestoreRequestInput {
	x0: number;
	y0: number;
	x1: number;
	y1: number;
	snapshotId: string;
	notes: string;
}

/** Reads and checks a request body; throws ValidationError with the text the player sees. */
export function readRestoreRequest(raw: unknown): RestoreRequestInput {
	const body = (raw ?? {}) as Record<string, unknown>;
	const [x0, y0, x1, y1] = ["x0", "y0", "x1", "y1"].map(key => Number(body[key])) as [number, number, number, number];
	const areaError = validateClearArea({ x0, y0, x1, y1 });
	if (areaError) throw new ValidationError(areaError);
	if ((x1 - x0 + 1) * (y1 - y0 + 1) > MAX_RESTORE_REQUEST_AREA) {
		throw new ValidationError(`The area is too large for a restore request (${MAX_RESTORE_REQUEST_AREA.toLocaleString()} pixels at most)`);
	}
	const snapshotId = typeof body["snapshotId"] === "string" ? body["snapshotId"] : "";
	if (!snapshotId) throw new ValidationError("Pick the day the area looked right");
	const notes = typeof body["notes"] === "string"
		? body["notes"].trim()
			.slice(0, 500)
		: "";
	return { x0, y0, x1, y1, snapshotId, notes };
}

/** The area as one snapshot shows it: a w × h PNG, transparent where nothing was painted. */
export async function snapshotArea(snapshotId: string, area: { x0: number; y0: number; x1: number; y1: number }): Promise<Buffer> {
	const width = area.x1 - area.x0 + 1;
	const height = area.y1 - area.y0 + 1;
	const layers: OverlayOptions[] = [];
	for (let tileY = Math.floor(area.y0 / TILE_SIZE); tileY <= Math.floor(area.y1 / TILE_SIZE); tileY++) {
		for (let tileX = Math.floor(area.x0 / TILE_SIZE); tileX <= Math.floor(area.x1 / TILE_SIZE); tileX++) {
			const tile = await getArchivedTile(snapshotId, 0, tileX, tileY);
			if (!tile) continue;
			const left = Math.max(area.x0, tileX * TILE_SIZE);
			const top = Math.max(area.y0, tileY * TILE_SIZE);
			const right = Math.min(area.x1, tileX * TILE_SIZE + TILE_SIZE - 1);
			const bottom = Math.min(area.y1, tileY * TILE_SIZE + TILE_SIZE - 1);
			const piece = await sharp(tile)
				.ensureAlpha()
				.extract({ left: left - tileX * TILE_SIZE, top: top - tileY * TILE_SIZE, width: right - left + 1, height: bottom - top + 1 })
				.png()
				.toBuffer();
			layers.push({ input: piece, left: left - area.x0, top: top - area.y0 });
		}
	}
	return sharp({ create: { width, height, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
		.composite(layers)
		.png()
		.toBuffer();
}

/** Files a request: the snapshot must be a recent one, and a player has a few open requests at most. */
export async function createRestoreRequest(prisma: PrismaClient, userId: number, input: RestoreRequestInput, now = new Date()): Promise<{ id: number }> {
	const snapshot = (await listSnapshots()).find(entry => entry.id === input.snapshotId);
	if (!snapshot) throw new ValidationError("That day has no saved picture of the canvas");
	if (now.getTime() - Date.parse(snapshot.takenAt) > RESTORE_REQUEST_MAX_DAYS * 24 * 60 * 60_000) {
		throw new ValidationError(`Pick a day from the last ${RESTORE_REQUEST_MAX_DAYS} days`);
	}
	const open = await prisma.restoreRequest.count({ where: { userId, status: "open" } });
	if (open >= MAX_OPEN_RESTORE_REQUESTS) {
		throw new ValidationError(`You have ${MAX_OPEN_RESTORE_REQUESTS} restore requests waiting already. Staff will get to them`);
	}
	const image = await snapshotArea(input.snapshotId, input);
	const row = await prisma.restoreRequest.create({ data: { userId, ...input, image: new Uint8Array(image) }, select: { id: true } });
	return row;
}

/** The staff list: newest first, 100 at most, without the pictures (GET .../image has them). */
export async function listRestoreRequests(prisma: PrismaClient, status: RestoreRequestStatus) {
	const rows = await prisma.restoreRequest.findMany({
		where: { status },
		orderBy: { createdAt: status === "open" ? "asc" : "desc" },
		take: 100,
		select: { id: true, userId: true, x0: true, y0: true, x1: true, y1: true, snapshotId: true, notes: true, status: true, resolvedBy: true, resolvedAt: true, restored: true, createdAt: true }
	});
	const ids = [...new Set(rows.flatMap(row => [row.userId, row.resolvedBy ?? 0]))].filter(id => id > 0);
	const users = await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, nickname: true } });
	const nameOf = new Map(users.map(user => [user.id, user.nickname || user.name]));
	return rows.map(row => ({
		...row,
		userName: nameOf.get(row.userId) ?? `#${row.userId}`,
		resolvedByName: row.resolvedBy ? nameOf.get(row.resolvedBy) ?? `#${row.resolvedBy}` : null
	}));
}

/** How many open requests wait (the staff badge). */
export function openRestoreRequestCount(prisma: PrismaClient): Promise<number> {
	return prisma.restoreRequest.count({ where: { status: "open" } });
}

async function openRequest(prisma: PrismaClient, id: number) {
	const row = await prisma.restoreRequest.findUnique({ where: { id } });
	if (!row) throw new ValidationError("Restore request not found");
	if (row.status !== "open") throw new ValidationError("This restore request was already handled");
	return row;
}

function templateOf(row: { id: number; x0: number; y0: number; x1: number; y1: number; image: Uint8Array }): RestoreTemplate {
	return { id: row.id, name: `Restore request ${row.id}`, image: row.image, gx: row.x0, gy: row.y0, w: row.x1 - row.x0 + 1, h: row.y1 - row.y0 + 1 };
}

export async function previewRestoreRequest(prisma: PrismaClient, id: number, actor: RestoreActor) {
	return previewTemplateRestore(prisma, templateOf(await openRequest(prisma, id)), actor);
}

async function notify(prisma: PrismaClient, userId: number, message: string): Promise<void> {
	await new NotificationService(prisma)
		.create(userId, "report", "Restore request", message);
}

/** Paints the snapshot back over the area, marks the request done and tells the player. */
export async function runRestoreRequest(prisma: PrismaClient, id: number, actor: RestoreActor, confirmCount?: number) {
	const row = await openRequest(prisma, id);
	const result = await restoreFromTemplate(prisma, templateOf(row), actor, confirmCount === undefined ? {} : { confirmCount });
	await prisma.restoreRequest.update({ where: { id }, data: { status: "restored", resolvedBy: actor.id, resolvedAt: new Date(), restored: result.restored } });
	await notify(prisma, row.userId, `Staff restored the area you asked about: **${(result.restored).toLocaleString()} pixels** were painted back. Thank you for the report.`);
	return result;
}

export async function dismissRestoreRequest(prisma: PrismaClient, id: number, actorId: number): Promise<void> {
	const row = await openRequest(prisma, id);
	await prisma.restoreRequest.update({ where: { id }, data: { status: "dismissed", resolvedBy: actorId, resolvedAt: new Date() } });
	await notify(prisma, row.userId, "Staff looked at the area you asked about and left it as it is. Thank you for the report.");
}

/** The stored picture of one request (staff). */
export async function restoreRequestImage(prisma: PrismaClient, id: number): Promise<Buffer | null> {
	const row = await prisma.restoreRequest.findUnique({ where: { id }, select: { image: true } });
	return row ? Buffer.from(row.image) : null;
}
