import type { Prisma } from "@prisma/client";
import sharp from "sharp";
import type TestAgent from "supertest/lib/agent.js";
import { agent } from "../helpers/app.js";
import { createUser, prisma, type TestUserInput } from "../helpers/db.js";
import { login } from "../helpers/session.js";
import { COLOR_PALETTE } from "../../src/utils/colors.js";

/**
 * Helpers private to the paint area. They wrap the shared harness helpers
 * and add the image and tile plumbing the paint path needs.
 */

/** With this cooldown one charge takes ~11.5 days to regenerate, so charge maths stay exact inside a test. */
export const NO_RECHARGE_COOLDOWN_MS = 1_000_000_000;

export const TILE_SIZE = 1000;

export interface PainterOptions extends TestUserInput {
	extraColorsBitmap?: number;
	allianceId?: number | null;
	allianceJoinedAt?: Date | null;
	flagsBitmap?: Buffer | null;
	level?: number;
	chargesCooldownMs?: number;
	chargesLastUpdatedAt?: Date;
	timeoutUntil?: Date;
	suspensionReason?: string | null;
	nickname?: string | null;
	/** Skip the /login call (default: log in). */
	login?: boolean;
}

/** A user row tuned for paint tests (no noticeable recharge) plus a logged-in agent. */
export async function createPainter(options: PainterOptions = {}) {
	const {
		extraColorsBitmap, allianceId, allianceJoinedAt, flagsBitmap, level, chargesCooldownMs,
		chargesLastUpdatedAt, timeoutUntil, suspensionReason, nickname, login: doLogin = true, ...userInput
	} = options;
	const created = await createUser(userInput);
	const data: Prisma.UserUncheckedUpdateInput = { chargesCooldownMs: chargesCooldownMs ?? NO_RECHARGE_COOLDOWN_MS };
	if (extraColorsBitmap !== undefined) data.extraColorsBitmap = extraColorsBitmap;
	if (allianceId !== undefined) data.allianceId = allianceId;
	if (allianceJoinedAt !== undefined) data.allianceJoinedAt = allianceJoinedAt;
	if (flagsBitmap !== undefined) data.flagsBitmap = flagsBitmap === null ? null : new Uint8Array(flagsBitmap);
	if (level !== undefined) data.level = level;
	if (chargesLastUpdatedAt !== undefined) data.chargesLastUpdatedAt = chargesLastUpdatedAt;
	if (timeoutUntil !== undefined) data.timeoutUntil = timeoutUntil;
	if (suspensionReason !== undefined) data.suspensionReason = suspensionReason;
	if (nickname !== undefined) data.nickname = nickname;
	const user = await prisma.user.update({ where: { id: created.id }, data });
	const a = await agent();
	if (doLogin) {
		await login(a, created.name, created.password);
	}
	return { user, password: created.password, agent: a };
}

export type Painter = Awaited<ReturnType<typeof createPainter>>;

/** POST /s0/pixel/:x/:y with the given body (colors/coords are untyped on purpose: validation tests send junk). */
export function paint(a: TestAgent, tile: { x: number | string; y: number | string }, colors: unknown, coords: unknown, headers: Record<string, string> = {}) {
	let req = a.post(`/s0/pixel/${tile.x}/${tile.y}`);
	for (const [name, value] of Object.entries(headers)) {
		req = req.set(name, value);
	}
	return req.send({ colors, coords });
}

let tileCounter = 0;

/** A tile nobody else in this file has touched (each test file gets its own counter). */
export function nextTile(): { x: number; y: number } {
	tileCounter += 1;
	return { x: 100 + tileCounter, y: 300 };
}

export async function getUser(id: number) {
	return prisma.user.findUniqueOrThrow({ where: { id } });
}

/**
 * Reads a Tile row with a raw query. The paint path's `INSERT IGNORE INTO Tile`
 * leaves `updatedAt` as the zero date, and Prisma throws when it has to decode
 * that value, so `prisma.tile.findMany()` is unsafe once such a row exists.
 */
export async function readTile(x: number, y: number, season = 0) {
	const rows = await prisma.$queryRaw<{ id: number; imageData: Buffer | null; ts: unknown }[]>`
		SELECT id, imageData, UNIX_TIMESTAMP(updatedAt) AS ts FROM Tile WHERE season = ${season} AND x = ${x} AND y = ${y}`;
	const row = rows[0];
	if (!row) return null;
	return {
		id: row.id,
		imageData: row.imageData ? Buffer.from(row.imageData) : null,
		updatedAtSeconds: row.ts === null || row.ts === undefined ? null : Number(row.ts)
	};
}

export interface DecodedImage {
	width: number;
	height: number;
	data: Buffer;
}

export async function decodePng(png: Buffer): Promise<DecodedImage> {
	const { data, info } = await sharp(png)
		.ensureAlpha()
		.raw()
		.toBuffer({ resolveWithObject: true });
	return { width: info.width, height: info.height, data };
}

export function rgbaAt(image: DecodedImage, x: number, y: number): [number, number, number, number] {
	const index = (y * image.width + x) * 4;
	return [image.data[index]!, image.data[index + 1]!, image.data[index + 2]!, image.data[index + 3]!];
}

export function paletteRgba(colorId: number): [number, number, number, number] {
	const entry = COLOR_PALETTE[colorId];
	if (!entry) throw new Error(`no palette entry for ${colorId}`);
	return [entry.rgb[0], entry.rgb[1], entry.rgb[2], 255];
}

/**
 * Alpha channel of one pixel. The tile PNGs are palette-quantized by sharp, and
 * the RGB of a fully transparent palette entry is arbitrary, so transparency is
 * asserted on alpha alone.
 */
export function alphaAt(image: DecodedImage, x: number, y: number): number {
	return image.data[(y * image.width + x) * 4 + 3]!;
}

/** True when every pixel of the image has alpha 0. */
export function isFullyTransparent(image: DecodedImage): boolean {
	for (let i = 3; i < image.data.length; i += 4) {
		if (image.data[i] !== 0) return false;
	}
	return true;
}

/** UTC midnight of today — the day bucket the paint path uses for UserRegionStats(.Daily) since Batch 3 (D30). */
export function utcMidnight(date = new Date()): Date {
	return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

export function ipv4ToNumber(ip: string): number {
	return ip.split(".")
		.reduce((acc, part) => acc * 256 + Number.parseInt(part), 0);
}

/** TRUNCATE with foreign-key checks off (the shared resetDb does the same for every table). */
export async function truncate(...tables: string[]): Promise<void> {
	await prisma.$executeRawUnsafe("SET FOREIGN_KEY_CHECKS = 0");
	for (const table of tables) {
		await prisma.$executeRawUnsafe(`TRUNCATE TABLE \`${table}\``);
	}
	await prisma.$executeRawUnsafe("SET FOREIGN_KEY_CHECKS = 1");
}

/** A Tile row created through Prisma (valid updatedAt) so Pixel rows can reference it. */
export async function ensureTileRow(x: number, y: number, season = 0) {
	return prisma.tile.upsert({
		where: { season_x_y: { season, x, y } },
		update: {},
		create: { season, x, y }
	});
}

export function withinSeconds(date: Date, seconds: number, reference = Date.now()): boolean {
	return Math.abs(date.getTime() - reference) <= seconds * 1000;
}
