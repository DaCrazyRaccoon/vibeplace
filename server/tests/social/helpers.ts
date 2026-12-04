import { createCanvas } from "@napi-rs/canvas";
import type TestAgent from "supertest/lib/agent.js";
import { agent } from "../helpers/app.js";
import { createUser, prisma, TestUserInput } from "../helpers/db.js";
import { login } from "../helpers/session.js";

/**
 * Truncates the named tables only (the file-level resetDb already ran).
 * Runs inside one interactive transaction so that SET FOREIGN_KEY_CHECKS (a
 * per-connection variable) and the TRUNCATEs use the SAME pooled connection —
 * on separate connections the truncate can fail with MySQL error 1701.
 */
export async function clearTables(names: string[]): Promise<void> {
	await prisma.$transaction(async (tx) => {
		await tx.$executeRawUnsafe("SET FOREIGN_KEY_CHECKS = 0");
		for (const name of names) {
			await tx.$executeRawUnsafe(`TRUNCATE TABLE \`${name}\``);
		}
		await tx.$executeRawUnsafe("SET FOREIGN_KEY_CHECKS = 1");
	});
}

/** A fresh user plus a supertest agent that is logged in as that user. */
export async function signedIn(input: TestUserInput = {}) {
	const user = await createUser(input);
	const a = await agent();
	await login(a, user.name, user.password);
	return { user, agent: a };
}

let allianceCounter = 0;

/** A unique alliance name that passes the 16-character and profanity checks. */
export function allianceName(): string {
	allianceCounter += 1;
	return `al${allianceCounter}x${process.pid % 1000}`;
}

/** Creates an alliance through the real route; the agent's user becomes its admin. */
export async function createAllianceVia(a: TestAgent, name = allianceName()): Promise<number> {
	const res = await a.post("/alliance").send({ name });
	if (res.status !== 200) throw new Error(`create alliance failed: ${res.status} ${res.text}`);
	return res.body.id as number;
}

/** The (single) invite id of the agent's alliance — the agent must be an alliance admin. */
export async function inviteFor(a: TestAgent): Promise<string> {
	const res = await a.get("/alliance/invites");
	if (res.status !== 200) throw new Error(`invites failed: ${res.status} ${res.text}`);
	return res.body[0] as string;
}

/** Joins the alliance behind `invite` through the real GET route. */
export async function joinVia(a: TestAgent, invite: string): Promise<void> {
	const res = await a.get(`/alliance/join/${invite}`);
	if (res.status !== 200) throw new Error(`join failed: ${res.status} ${res.text}`);
}

let bulkCounter = 0;

/** Inserts `count` bare member rows straight into the alliance (no login needed). */
export async function addMembers(allianceId: number, count: number, role = "member"): Promise<void> {
	const rows = Array.from({ length: count }, () => {
		bulkCounter += 1;
		return {
			name: `bulk${allianceId}_${bulkCounter}_${process.pid % 1000}`,
			passwordHash: "",
			country: "XX",
			allianceId,
			allianceRole: role,
			allianceJoinedAt: new Date()
		};
	});
	await prisma.user.createMany({ data: rows });
}

export async function ensureTile(tileX: number, tileY: number): Promise<void> {
	await prisma.tile.upsert({
		where: { season_x_y: { season: 0, x: tileX, y: tileY } },
		update: {},
		create: { season: 0, x: tileX, y: tileY }
	});
}

let pixelCounter = 0;

export interface PaintInput {
	tileX?: number;
	tileY?: number;
	x?: number;
	y?: number;
	colorId?: number;
	paintedAt?: Date;
	regionCityId?: number | null;
	regionCountryId?: number | null;
}

/** Inserts one Pixel row (and its Tile) — a unique (x, y) per call unless given. */
export async function paintPixel(userId: number, input: PaintInput = {}) {
	pixelCounter += 1;
	const tileX = input.tileX ?? 1000;
	const tileY = input.tileY ?? 1000;
	const x = input.x ?? pixelCounter % 1000;
	const y = input.y ?? Math.floor(pixelCounter / 1000);
	await ensureTile(tileX, tileY);
	return prisma.pixel.create({
		data: {
			season: 0,
			tileX,
			tileY,
			x,
			y,
			colorId: input.colorId ?? 5,
			paintedBy: userId,
			paintedAt: input.paintedAt ?? new Date(),
			regionCityId: input.regionCityId ?? null,
			regionCountryId: input.regionCountryId ?? null
		}
	});
}

/** A small valid PNG (solid red) that @napi-rs/canvas can decode. */
export function pngBuffer(width = 4, height = 4): Buffer {
	const canvas = createCanvas(width, height);
	const ctx = canvas.getContext("2d");
	ctx.fillStyle = "#ff0000";
	ctx.fillRect(0, 0, width, height);
	return canvas.toBuffer("image/png");
}

/** UTC midnight `daysAgo` days back, plus `offsetMs` — mirrors the services' date filters (UTC since Batch 3, D30). */
export function utcMidnight(daysAgo = 0, offsetMs = 0): Date {
	const d = new Date();
	d.setUTCDate(d.getUTCDate() - daysAgo);
	d.setUTCHours(0, 0, 0, 0);
	return new Date(d.getTime() + offsetMs);
}
