import type { PrismaClient } from "@prisma/client";
import { ColorPalette, PaletteEntry } from "../types/index.js";

/**
 * The palette, as a live registry. The 64 built-in colours keep their ids
 * and RGB for ever (0 transparent, 1 to 31 free by default, 32 to 63 premium
 * by default). The owner adds custom colours (ids 64 to 255, sequential,
 * never reused or deleted) and sets the name, premium flag and price of any
 * colour (table PaletteColor, routes/palette.ts). A colour id stays at 255 or
 * below: several grids hold one byte per pixel.
 */

export const MAX_COLOR_ID = 255;
export const FIRST_CUSTOM_COLOR_ID = 64;
/** The price of a built-in premium colour until the owner changes it. */
export const DEFAULT_PAID_PRICE = 2000;
export const MAX_COLOR_PRICE = 1_000_000;
export const MAX_COLOR_NAME_LENGTH = 32;

/** Name and RGB of the built-in colours, by id. */
const BUILT_IN: readonly (readonly [string, number, number, number])[] = [
	["Transparent", 0, 0, 0],
	["Black", 0, 0, 0],
	["Dark Gray", 60, 60, 60],
	["Gray", 120, 120, 120],
	["Light Gray", 210, 210, 210],
	["White", 255, 255, 255],
	["Deep Red", 96, 0, 24],
	["Red", 237, 28, 36],
	["Orange", 255, 127, 39],
	["Gold", 246, 170, 9],
	["Yellow", 249, 221, 59],
	["Light Yellow", 255, 250, 188],
	["Dark Green", 14, 185, 104],
	["Green", 19, 230, 123],
	["Light Green", 135, 255, 94],
	["Dark Teal", 12, 129, 110],
	["Teal", 16, 174, 166],
	["Light Teal", 19, 225, 190],
	["Dark Blue", 40, 80, 158],
	["Blue", 64, 147, 228],
	["Cyan", 96, 247, 242],
	["Indigo", 107, 80, 246],
	["Light Indigo", 153, 177, 251],
	["Dark Purple", 120, 12, 153],
	["Purple", 170, 56, 185],
	["Light Purple", 224, 159, 249],
	["Dark Pink", 203, 0, 122],
	["Pink", 236, 31, 128],
	["Light Pink", 243, 141, 169],
	["Dark Brown", 104, 70, 52],
	["Brown", 149, 104, 42],
	["Beige", 248, 178, 119],
	["Medium Gray", 170, 170, 170],
	["Dark Red", 165, 14, 30],
	["Light Red", 250, 128, 114],
	["Dark Orange", 228, 92, 26],
	["Light Tan", 214, 181, 148],
	["Dark Goldenrod", 156, 132, 49],
	["Goldenrod", 197, 173, 49],
	["Light Goldenrod", 232, 212, 95],
	["Dark Olive", 74, 107, 58],
	["Olive", 90, 148, 74],
	["Light Olive", 132, 197, 115],
	["Dark Cyan", 15, 121, 159],
	["Light Cyan", 187, 250, 242],
	["Light Blue", 125, 199, 255],
	["Dark Indigo", 77, 49, 184],
	["Dark Slate Blue", 74, 66, 132],
	["Slate Blue", 122, 113, 196],
	["Light Slate Blue", 181, 174, 241],
	["Light Brown", 219, 164, 99],
	["Dark Beige", 209, 128, 81],
	["Light Beige", 255, 197, 165],
	["Dark Peach", 155, 82, 73],
	["Peach", 209, 128, 120],
	["Light Peach", 250, 182, 164],
	["Dark Tan", 123, 99, 82],
	["Tan", 156, 132, 107],
	["Dark Slate", 51, 57, 65],
	["Slate", 109, 117, 141],
	["Light Slate", 179, 185, 209],
	["Dark Stone", 109, 100, 63],
	["Stone", 148, 140, 107],
	["Light Stone", 205, 197, 158]
];

function defaultEntry(id: number): PaletteEntry {
	const [name, r, g, b] = BUILT_IN[id]!;
	const paid = id >= 32;
	return { rgb: [r, g, b], paid, price: paid ? DEFAULT_PAID_PRICE : 0, name, enabled: true, custom: false };
}

/** The built-in colours as they are without any owner change. */
export const DEFAULT_PALETTE: Readonly<Record<number, Readonly<PaletteEntry>>> = Object.freeze(
	Object.fromEntries(BUILT_IN.map((_, id) => {
		const entry = defaultEntry(id);
		Object.freeze(entry.rgb);
		return [id, Object.freeze(entry)];
	}))
);

/**
 * Every known colour by id, disabled ones included. Always this same object:
 * loadPalette changes it in place, so readers look an id up when they need it.
 */
export const COLOR_PALETTE: ColorPalette = {};
for (let id = 0; id < BUILT_IN.length; id++) COLOR_PALETTE[id] = defaultEntry(id);

interface PaletteRow {
	id: number;
	name: string;
	r: number;
	g: number;
	b: number;
	paid: boolean;
	price: number;
	enabled: boolean;
	custom: boolean;
	updatedAt: Date;
}

const signatureOf = (rows: PaletteRow[]) => JSON.stringify(rows.map(row => [row.id, row.name, row.r, row.g, row.b, row.paid, row.price, row.enabled, row.custom]));

let signature = signatureOf([]);
let version = 0;
const listeners = new Set<() => void>();
let loading: Promise<unknown> = Promise.resolve();
let loaded = false;

/**
 * A number that differs whenever the palette differs. It comes from the rows
 * alone (newest change, then a checksum), so every process serving the same
 * database reports the same number, and it is 0 for the untouched defaults.
 */
function versionOf(rows: PaletteRow[], text: string): number {
	if (rows.length === 0) return 0;
	let hash = 0;
	for (let i = 0; i < text.length; i++) hash = (hash * 31 + text.codePointAt(i)!) % 1000;
	return Math.max(...rows.map(row => row.updatedAt.getTime())) * 1000 + hash;
}

export function paletteVersion(): number {
	return version;
}

/** Calls `listener` after every palette change; returns the function that stops it. */
export function onPaletteChange(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

/**
 * Reads PaletteColor and rebuilds COLOR_PALETTE in place: the defaults, then
 * the owner's changes to built-ins (name, premium, price; never the RGB),
 * then the custom colours. Resolves to true when the palette changed; an
 * unchanged table costs one small query and calls no listener.
 */
export function loadPalette(prisma: PrismaClient): Promise<boolean> {
	const run = loading.then(async () => {
		const rows: PaletteRow[] = await prisma.paletteColor.findMany({ orderBy: { id: "asc" } });
		const next = signatureOf(rows);
		loaded = true;
		if (next === signature) return false;

		const built: ColorPalette = {};
		for (let id = 0; id < BUILT_IN.length; id++) built[id] = defaultEntry(id);
		for (const row of rows) {
			if (!Number.isInteger(row.id) || row.id < 1 || row.id > MAX_COLOR_ID) continue;
			if (row.id < FIRST_CUSTOM_COLOR_ID) {
				const entry = built[row.id]!;
				entry.name = row.name;
				entry.paid = row.paid;
				entry.price = row.price;
			} else {
				built[row.id] = { rgb: [row.r, row.g, row.b], paid: row.paid, price: row.price, name: row.name, enabled: row.enabled, custom: true };
			}
		}
		// In place and in one go: no reader sees a half-built palette.
		for (const key of Object.keys(COLOR_PALETTE)) {
			if (!(key in built)) Reflect.deleteProperty(COLOR_PALETTE, key);
		}
		Object.assign(COLOR_PALETTE, built);
		signature = next;
		version = versionOf(rows, next);
		for (const listener of listeners) {
			try {
				listener();
			} catch (error) {
				console.error("[Palette] change listener failed:", error);
			}
		}
		return true;
	});
	loading = run.catch(() => false);
	return run;
}

/**
 * Reads the palette when this process never did. The server reads it at
 * boot; a script that redraws tiles (scripts/redraw-tiles.ts, clear-pixels.ts)
 * gets it here, or its redraw would leave the custom colours out.
 */
export async function ensurePaletteLoaded(prisma: PrismaClient): Promise<void> {
	if (!loaded) await loadPalette(prisma);
}

/** Reloads the palette every `intervalMs`, so a change written by another process arrives here too. */
export function startPaletteRefresh(prisma: PrismaClient, intervalMs = 60_000): NodeJS.Timeout {
	const timer = setInterval(() => {
		loadPalette(prisma)
			.catch(error => console.error("[Palette] refresh failed:", error));
	}, intervalMs);
	timer.unref();
	return timer;
}

/** Ids of every known colour but 0, ascending. */
export function paletteIds(): number[] {
	return Object.keys(COLOR_PALETTE)
		.map(Number)
		.filter(id => id > 0)
		.sort((a, b) => a - b);
}

/** A colour players can paint with now: a known, enabled id of 1 or more. */
export function isPaintableColor(colorId: number): boolean {
	return Number.isInteger(colorId) && colorId >= 1 && COLOR_PALETTE[colorId]?.enabled === true;
}

export function colorIsPaid(colorId: number): boolean {
	return COLOR_PALETTE[colorId]?.paid === true;
}

/** A premium colour owned through bit (id - 32) of User.extraColorsBitmap; the others are rows of UserColor. */
export function colorUsesBitmap(colorId: number): boolean {
	return colorId >= 32 && colorId <= 63;
}

/**
 * Whether a player may paint this colour. Colour 0 and every colour that is
 * not premium: yes. Unknown or disabled: no. Premium 32 to 63: the bitmap
 * bit. Any other premium colour: its id in `ownedColors` (UserColor).
 */
export const checkColorUnlocked = (colorId: number, extraColorsBitmap: number, ownedColors?: ReadonlySet<number>): boolean => {
	if (!Number.isInteger(colorId) || colorId < 0 || colorId > MAX_COLOR_ID) {
		return false;
	}
	if (colorId === 0) {
		return true;
	}
	const color = COLOR_PALETTE[colorId];
	if (!color?.enabled) {
		return false;
	}
	if (!color.paid) {
		return true;
	}
	if (colorUsesBitmap(colorId)) {
		const mask = 1 << (colorId - 32);
		return (extraColorsBitmap & mask) !== 0;
	}
	return ownedColors?.has(colorId) === true;
};
