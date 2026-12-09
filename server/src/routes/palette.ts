import { App } from "@tinyhttp/app";
import { Prisma } from "@prisma/client";
import { prisma } from "../config/database.js";
import { authMiddleware, requireRole } from "../middleware/auth.js";
import { logModAction } from "../services/moderation-log.js";
import { AuthenticatedRequest } from "../types/index.js";
import {
	COLOR_PALETTE,
	DEFAULT_PALETTE,
	FIRST_CUSTOM_COLOR_ID,
	loadPalette,
	MAX_COLOR_ID,
	MAX_COLOR_NAME_LENGTH,
	MAX_COLOR_PRICE,
	paletteIds,
	paletteVersion
} from "../utils/colors.js";
import { isOwnerRole } from "../utils/roles.js";

/**
 * The palette (utils/colors.ts). Everyone reads it; the owner adds custom
 * colours and sets the name, premium flag and price of any colour. A colour
 * is never deleted and its id never reused; a custom colour can be disabled.
 */

export const PALETTE_FULL = `The palette is full (colour ids end at ${MAX_COLOR_ID})`;
export const COLOR_NOT_FOUND = "Colour not found";
export const COLOR_IN_USE = "This colour is on the canvas or in the recycle bin, so its hex cannot change";

class PaletteError extends Error {
	constructor(readonly status: number, message: string) {
		super(message);
	}
}

const hexByte = (value: number) => value.toString(16)
	.padStart(2, "0")
	.toUpperCase();

/** One colour as GET /palette lists it. */
export function publicColor(id: number) {
	const color = COLOR_PALETTE[id]!;
	return {
		id,
		name: color.name,
		hex: `#${hexByte(color.rgb[0])}${hexByte(color.rgb[1])}${hexByte(color.rgb[2])}`,
		paid: color.paid,
		price: color.price,
		enabled: color.enabled,
		custom: color.custom
	};
}

function nameOf(value: unknown): string {
	const name = typeof value === "string" ? value.trim() : "";
	if (name.length === 0 || name.length > MAX_COLOR_NAME_LENGTH) {
		throw new PaletteError(400, `The name must have 1 to ${MAX_COLOR_NAME_LENGTH} characters`);
	}
	return name;
}

function rgbOf(value: unknown): [number, number, number] {
	if (typeof value !== "string" || !/^#[\dA-Fa-f]{6}$/.test(value)) {
		throw new PaletteError(400, "The hex must look like #RRGGBB");
	}
	return [Number.parseInt(value.slice(1, 3), 16), Number.parseInt(value.slice(3, 5), 16), Number.parseInt(value.slice(5, 7), 16)];
}

function flagOf(value: unknown, field: string): boolean {
	if (typeof value !== "boolean") {
		throw new PaletteError(400, `${field} must be true or false`);
	}
	return value;
}

function priceOf(value: unknown): number {
	if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > MAX_COLOR_PRICE) {
		throw new PaletteError(400, `The price must be a whole number from 0 to ${MAX_COLOR_PRICE}`);
	}
	return value;
}

function checkPaidPrice(paid: boolean, price: number): void {
	if (paid && price < 1) {
		throw new PaletteError(400, `A premium colour needs a price from 1 to ${MAX_COLOR_PRICE} droplets`);
	}
}

/** Canvas readers map an RGB back to one id, so no two colours share one (transparent 0 aside). */
function checkRgbFree(rgb: [number, number, number], exceptId: number): void {
	for (const id of paletteIds()) {
		const other = COLOR_PALETTE[id]!;
		if (id !== exceptId && other.rgb[0] === rgb[0] && other.rgb[1] === rgb[1] && other.rgb[2] === rgb[2]) {
			throw new PaletteError(409, `Colour ${id} (${other.name}) already has this hex`);
		}
	}
}

async function colorInUse(id: number): Promise<boolean> {
	const [pixel] = await prisma.$queryRaw<unknown[]>(Prisma.sql`SELECT 1 AS used FROM Pixel WHERE colorId = ${id} LIMIT 1`);
	if (pixel) return true;
	const [deleted] = await prisma.$queryRaw<unknown[]>(Prisma.sql`SELECT 1 AS used FROM DeletedPixel WHERE colorId = ${id} LIMIT 1`);
	return deleted !== undefined;
}

/** One owner write at a time: the next id and the hex check read the palette the write before left. */
let lane: Promise<unknown> = Promise.resolve();
function inLane<T>(work: () => Promise<T>): Promise<T> {
	const run = lane.then(work);
	lane = run.catch(() => null);
	return run;
}

async function addColor(body: Record<string, unknown>) {
	const name = nameOf(body["name"]);
	const rgb = rgbOf(body["hex"]);
	const paid = flagOf(body["paid"], "paid");
	const price = body["price"] === undefined && !paid ? 0 : priceOf(body["price"]);
	checkPaidPrice(paid, price);

	await loadPalette(prisma);
	checkRgbFree(rgb, -1);
	const id = Math.max(FIRST_CUSTOM_COLOR_ID - 1, ...paletteIds()) + 1;
	if (id > MAX_COLOR_ID) {
		throw new PaletteError(409, PALETTE_FULL);
	}
	await prisma.paletteColor.create({ data: { id, name, r: rgb[0], g: rgb[1], b: rgb[2], paid, price, enabled: true, custom: true } });
	await loadPalette(prisma);
	return publicColor(id);
}

async function editColor(id: number, body: Record<string, unknown>) {
	await loadPalette(prisma);
	const current = Number.isInteger(id) && id >= 1 ? COLOR_PALETTE[id] : undefined;
	if (!current) {
		throw new PaletteError(404, COLOR_NOT_FOUND);
	}
	const has = (field: string) => body[field] !== undefined;
	if (!["name", "hex", "paid", "price", "enabled"].some(has)) {
		throw new PaletteError(400, "Nothing to change");
	}
	if (!current.custom && has("hex")) {
		throw new PaletteError(400, "The hex of a built-in colour cannot change");
	}
	if (!current.custom && has("enabled")) {
		throw new PaletteError(400, "A built-in colour cannot be disabled");
	}

	const name = has("name") ? nameOf(body["name"]) : current.name;
	const rgb = has("hex") ? rgbOf(body["hex"]) : current.rgb;
	const paid = has("paid") ? flagOf(body["paid"], "paid") : current.paid;
	const price = has("price") ? priceOf(body["price"]) : current.price;
	const enabled = has("enabled") ? flagOf(body["enabled"], "enabled") : current.enabled;
	checkPaidPrice(paid, price);

	if (rgb[0] !== current.rgb[0] || rgb[1] !== current.rgb[1] || rgb[2] !== current.rgb[2]) {
		checkRgbFree(rgb, id);
		if (await colorInUse(id)) {
			throw new PaletteError(409, COLOR_IN_USE);
		}
	}

	if (current.custom) {
		await prisma.paletteColor.update({ where: { id }, data: { name, r: rgb[0], g: rgb[1], b: rgb[2], paid, price, enabled } });
	} else {
		// A built-in gets a row once the owner changes it; the row stays even when it equals the defaults again.
		const [r, g, b] = DEFAULT_PALETTE[id]!.rgb;
		await prisma.paletteColor.upsert({
			where: { id },
			update: { name, paid, price },
			create: { id, name, r, g, b, paid, price, enabled: true, custom: false }
		});
	}
	await loadPalette(prisma);
	return publicColor(id);
}

export default function (app: App) {
	app.get("/palette", (_req, res) => {
		res.setHeader("Cache-Control", "public, max-age=30");
		return res.json({
			version: paletteVersion(),
			colors: paletteIds()
				.map(publicColor)
		});
	});

	const owner = [authMiddleware, requireRole(isOwnerRole)];
	const bodyOf = (req: AuthenticatedRequest) => (req.body !== null && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>;
	const fail = (res: Parameters<typeof authMiddleware>[1], error: unknown, what: string) => {
		if (error instanceof PaletteError) {
			return res.status(error.status)
				.json({ error: error.message, status: error.status });
		}
		console.error(`Error ${what}:`, error);
		return res.status(500)
			.json({ error: "Internal Server Error", status: 500 });
	};

	app.post("/owner/palette", ...owner, async (req: AuthenticatedRequest, res) => {
		try {
			const color = await inLane(() => addColor(bodyOf(req)));
			void logModAction(prisma, { actorId: req.user!.id, action: "palette-add", details: { ...color } });
			return res.json({ color });
		} catch (error) {
			return fail(res, error, "adding a palette colour");
		}
	});

	app.patch("/owner/palette/:id", ...owner, async (req: AuthenticatedRequest, res) => {
		try {
			const raw = req.params["id"] ?? "";
			const id = /^\d{1,3}$/.test(raw) ? Number(raw) : Number.NaN;
			const color = await inLane(() => editColor(id, bodyOf(req)));
			void logModAction(prisma, { actorId: req.user!.id, action: "palette-edit", details: { ...color } });
			return res.json({ color });
		} catch (error) {
			return fail(res, error, "changing a palette colour");
		}
	});
}
