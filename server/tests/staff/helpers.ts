import { EventEmitter } from "node:events";
import type TestAgent from "supertest/lib/agent.js";
import type { Request, Response } from "@tinyhttp/app";
import { agent } from "../helpers/app.js";
import { createUser, ensureRegion, ensureSystemUsers, prisma, resetDb, type TestUserInput } from "../helpers/db.js";
import { login } from "../helpers/session.js";
import { subscribeLive } from "../../src/services/live.js";
import { UserRole } from "../../src/types/index.js";

export { prisma };

/** Clean slate for one staff-area test file. */
export async function setupDb(): Promise<void> {
	await resetDb();
	await ensureSystemUsers();
	await ensureRegion();
}

/** A user of the given role plus a supertest agent already signed in as them. */
export async function staffAgent(role: UserRole, input: TestUserInput = {}): Promise<{ agent: TestAgent; user: Awaited<ReturnType<typeof createUser>> }> {
	const user = await createUser({ ...input, role });
	const a = await agent();
	await login(a, user.name, user.password);
	return { agent: a, user };
}

export interface TicketInput {
	userId: number;
	reportedUserId: number;
	reason?: string;
	notes?: string;
	resolution?: string | null;
	moderatorUserId?: number | null;
	severe?: boolean;
	image?: Buffer | null;
	latitude?: number;
	longitude?: number;
	zoom?: number;
	createdAt?: Date;
}

/** A Ticket row the way /report-user would leave it (image optional). */
export async function createTicket(input: TicketInput) {
	return prisma.ticket.create({
		data: {
			userId: input.userId,
			reportedUserId: input.reportedUserId,
			reason: input.reason ?? "griefing",
			notes: input.notes ?? "test notes",
			resolution: input.resolution ?? null,
			moderatorUserId: input.moderatorUserId ?? null,
			severe: input.severe ?? false,
			image: input.image ? new Uint8Array(input.image) : null,
			latitude: input.latitude ?? 48.85,
			longitude: input.longitude ?? 2.35,
			zoom: input.zoom ?? 12,
			...(input.createdAt ? { createdAt: input.createdAt } : {})
		}
	});
}

/** Pixel rows need their Tile parent (FK on season/tileX/tileY). */
export async function ensureTile(tileX: number, tileY: number, season = 0) {
	return prisma.tile.upsert({
		where: { season_x_y: { season, x: tileX, y: tileY } },
		update: {},
		create: { season, x: tileX, y: tileY }
	});
}

export interface PaintInput {
	userId: number;
	tileX: number;
	tileY: number;
	pixels: { x: number; y: number; colorId?: number }[];
	paintedAt?: Date;
	season?: number;
	regionCityId?: number | null;
	regionCountryId?: number | null;
}

/** Inserts Pixel rows directly (no charges, no stats) — the raw canvas state. */
export async function paintPixels(input: PaintInput): Promise<number> {
	const season = input.season ?? 0;
	await ensureTile(input.tileX, input.tileY, season);
	const result = await prisma.pixel.createMany({
		data: input.pixels.map(p => ({
			season,
			tileX: input.tileX,
			tileY: input.tileY,
			x: p.x,
			y: p.y,
			colorId: p.colorId ?? 5,
			paintedBy: input.userId,
			paintedAt: input.paintedAt ?? new Date(),
			regionCityId: input.regionCityId ?? null,
			regionCountryId: input.regionCountryId ?? null
		}))
	});
	return result.count;
}

/**
 * Polls a probe until it returns a truthy value. Several routes fire
 * fire-and-forget work (audit log rows, tile redraws, ban wipes) that the
 * response does not wait for; this is the only way to observe it settle.
 */
export async function waitFor<T>(
	probe: () => Promise<T | null | undefined | false>,
	options: { timeoutMs?: number; intervalMs?: number; label?: string } = {}
): Promise<T> {
	const timeoutMs = options.timeoutMs ?? 15_000;
	const intervalMs = options.intervalMs ?? 25;
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		const value = await probe();
		if (value) return value;
		if (Date.now() > deadline) {
			throw new Error(`waitFor: ${options.label ?? "condition"} not met within ${timeoutMs}ms`);
		}
		await new Promise(resolve => setTimeout(resolve, intervalMs));
	}
}

/**
 * A fake SSE subscriber registered in the live-update service, so the
 * "suspension"/"notification"/"ticket" signals a route emits in-process are
 * observable without a real socket. Always call close() when done.
 */
export function liveProbe(userId: number, staff = false): { chunks: string[]; close: () => void } {
	const req = new EventEmitter();
	const chunks: string[] = [];
	const res = Object.assign(new EventEmitter(), {
		statusCode: 0,
		setHeader() { return res; },
		write(chunk: string) { chunks.push(chunk); return true; },
		end() { return res; }
	});
	subscribeLive(req as unknown as Request, res as unknown as Response, userId, staff);
	return { chunks, close: () => { req.emit("close"); } };
}

/** Broadcasts carry per-user hidden/read rows (FK), so they go first. */
export async function clearSystemNotifications(): Promise<void> {
	await prisma.systemNotificationHidden.deleteMany();
	await prisma.systemNotificationRead.deleteMany();
	await prisma.systemNotification.deleteMany();
}

/** The newest ModerationLog row for an action (and optional target). */
export async function findLog(action: string, filter: { targetUserId?: number | null; actorId?: number } = {}) {
	return prisma.moderationLog.findFirst({
		where: { action, ...filter },
		orderBy: { id: "desc" }
	});
}

/** Waits for a background audit row to land. */
export async function waitForLog(action: string, filter: { targetUserId?: number | null; actorId?: number } = {}) {
	return waitFor(() => findLog(action, filter), { label: `moderation log "${action}"` });
}

/** Width/height from a PNG's IHDR chunk. */
export function pngSize(buffer: Buffer): { width: number; height: number } {
	return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

export const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);

export function isPng(buffer: Buffer): boolean {
	return buffer.subarray(0, 8).equals(PNG_MAGIC);
}

/** Milliseconds in one day. */
export const DAY_MS = 24 * 60 * 60 * 1000;

/** UTC midnight of a date — what SQL DATE() yields when compared back to a DATETIME. */
export function utcMidnight(date: Date): Date {
	return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

export { createUser, UserRole };
