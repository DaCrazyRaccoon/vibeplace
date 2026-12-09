import { createHash } from "node:crypto";
import sharp from "sharp";
import { TILE_COUNT, TILE_SIZE } from "../config/pixel.js";
import { MAX_COLOR_ID } from "../utils/colors.js";

/**
 * Templates a player saves to the account (table UserTemplate): the limits,
 * and the checks that turn a request body into the stored fields. No HTTP and
 * no database here, so other template features can use the same rules on the
 * same fields. The routes are routes/user-templates.ts.
 *
 * The picture is stored as the bytes the client sent, never re-encoded: the
 * template tool derives the identity of a template from the exact data URL,
 * so the same bytes must come back.
 */

/** Most templates one account keeps. */
export const MAX_TEMPLATES_PER_USER = 30;
/** Largest picture, in decoded bytes (2 MiB). */
export const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
/** Largest picture and largest placed size, in pixels (width x height). */
export const MAX_IMAGE_PIXELS = 4_000_000;
/** Longest side of the picture and of the placed size. */
export const MAX_SIDE = 4000;
/** Longest name, in characters. */
export const MAX_NAME_LENGTH = 200;
/** Palette colour ids a template can hide. */
export const MIN_COLOR_INDEX = 1;
export const MAX_COLOR_INDEX = MAX_COLOR_ID;
/** Width and height of the canvas in pixels. */
export const WORLD_PIXELS = TILE_COUNT * TILE_SIZE;

/**
 * JSON body limit of the two routes that take a picture: the base64 text of
 * MAX_IMAGE_BYTES (about 2.8 MB) and the other fields.
 */
export const TEMPLATE_BODY_LIMIT = 3 * 1024 * 1024;

/** The limits as the list route answers them. */
export const TEMPLATE_LIMITS = {
	maxTemplates: MAX_TEMPLATES_PER_USER,
	maxImageBytes: MAX_IMAGE_BYTES,
	maxImagePixels: MAX_IMAGE_PIXELS,
	maxSide: MAX_SIDE
} as const;

export const TEMPLATE_MIMES = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const;
export type TemplateMime = typeof TEMPLATE_MIMES[number];

/** A request that the rules refuse: 400, or 413 for a picture that is too large. */
export class TemplateInputError extends Error {
	readonly status: 400 | 413;

	constructor(message: string, status: 400 | 413 = 400) {
		super(message);
		this.name = "TemplateInputError";
		this.status = status;
	}
}

export interface DecodedTemplateImage {
	mime: TemplateMime;
	/** The bytes as sent. */
	bytes: Buffer;
	/** SHA-256 of the bytes, lower-case hex. */
	hash: string;
	naturalW: number;
	naturalH: number;
}

/** The stored fields of a template, without the picture. */
export interface TemplateFields {
	name: string;
	gx: number;
	gy: number;
	w: number;
	h: number;
	opacity: number;
	visible: boolean;
	locked: boolean;
	aspectLock: boolean;
	easyPaint: boolean;
	/** Hidden palette ids, ascending, joined with commas; "" when none. */
	disabled: string;
	sortOrder: number;
}

export const IMAGE_TOO_LARGE = `Image too large (max ${MAX_IMAGE_BYTES / (1024 * 1024)} MB)`;

const DATA_URL = /^data:(image\/(?:png|jpeg|webp|gif));base64,/;
const BASE64_TEXT = /^[\d+/A-Za-z]*={0,2}$/;
/** Base64 characters of MAX_IMAGE_BYTES. */
const MAX_BASE64_CHARS = Math.ceil(MAX_IMAGE_BYTES / 3) * 4;

const SHARP_FORMAT: Record<TemplateMime, string> = {
	"image/png": "png",
	"image/jpeg": "jpeg",
	"image/webp": "webp",
	"image/gif": "gif"
};

/** True when the bytes start like a file of `mime`. */
export function hasImageMagic(bytes: Buffer, mime: TemplateMime): boolean {
	const startsWith = (signature: number[], offset = 0) => bytes.length >= offset + signature.length &&
		signature.every((byte, i) => bytes[offset + i] === byte);
	switch (mime) {
	case "image/png":
		return startsWith([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);

	case "image/jpeg":
		return startsWith([0xFF, 0xD8, 0xFF]);

	case "image/gif":
		// GIF87a or GIF89a
		return startsWith([0x47, 0x49, 0x46, 0x38]) && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61;

	case "image/webp":
		// RIFF....WEBP
		return startsWith([0x52, 0x49, 0x46, 0x46]) && startsWith([0x57, 0x45, 0x42, 0x50], 8);
	}
}

/**
 * Reads the picture of a template from its data URL
 * (`data:image/<png|jpeg|webp|gif>;base64,...`): the size, the file
 * signature against the named type, and the header as sharp reads it, which
 * gives the real width and height (the first frame of an animation; a JPEG
 * with an EXIF rotation counts as a browser shows it). The bytes are returned
 * as they came. Throws TemplateInputError.
 */
export async function decodeTemplateImage(dataUrl: unknown): Promise<DecodedTemplateImage> {
	if (typeof dataUrl !== "string") {
		throw new TemplateInputError("Image is required (a PNG, JPEG, WebP or GIF data URL)");
	}
	const match = DATA_URL.exec(dataUrl.slice(0, 40));
	if (!match) {
		throw new TemplateInputError("Image must be a base64 data URL of a PNG, JPEG, WebP or GIF picture");
	}
	const mime = match[1] as TemplateMime;
	const text = dataUrl.slice(match[0].length);
	if (text.length > MAX_BASE64_CHARS) {
		throw new TemplateInputError(IMAGE_TOO_LARGE, 413);
	}
	if (text.length === 0 || !BASE64_TEXT.test(text)) {
		throw new TemplateInputError("Image is not valid base64");
	}
	const bytes = Buffer.from(text, "base64");
	// Only the one standard spelling: the client builds the data URL again
	// from the stored bytes and must get the same text.
	if (bytes.toString("base64") !== text) {
		throw new TemplateInputError("Image is not valid base64");
	}
	if (bytes.length > MAX_IMAGE_BYTES) {
		throw new TemplateInputError(IMAGE_TOO_LARGE, 413);
	}
	if (!hasImageMagic(bytes, mime)) {
		throw new TemplateInputError("Image content does not match its type");
	}

	let naturalW: number;
	let naturalH: number;
	try {
		const meta = await sharp(bytes, { pages: 1, limitInputPixels: false })
			.metadata();
		if (meta.format !== SHARP_FORMAT[mime]) {
			throw new Error("format");
		}
		naturalW = meta.autoOrient?.width ?? meta.width;
		naturalH = meta.autoOrient?.height ?? meta.height;
	} catch {
		throw new TemplateInputError("Image could not be read");
	}
	if (!Number.isInteger(naturalW) || !Number.isInteger(naturalH) || naturalW < 1 || naturalH < 1) {
		throw new TemplateInputError("Image could not be read");
	}
	if (naturalW > MAX_SIDE || naturalH > MAX_SIDE || naturalW * naturalH > MAX_IMAGE_PIXELS) {
		throw new TemplateInputError(`Image dimensions too large (max ${MAX_SIDE} per side and ${MAX_IMAGE_PIXELS} pixels)`);
	}

	return {
		mime,
		bytes,
		hash: createHash("sha256")
			.update(bytes)
			.digest("hex"),
		naturalW,
		naturalH
	};
}

/** The hidden colours of a stored template as numbers. */
export function parseDisabled(stored: string): number[] {
	return stored === ""
		? []
		: stored.split(",")
			.map(Number);
}

const has = (input: Record<string, unknown>, key: string) => input[key] !== undefined;

function integerOf(value: unknown, field: string): number {
	if (typeof value !== "number" || !Number.isFinite(value)) {
		throw new TemplateInputError(`Invalid ${field}`);
	}
	return Math.round(value);
}

function booleanOf(value: unknown, field: string): boolean {
	if (typeof value !== "boolean") {
		throw new TemplateInputError(`Invalid ${field}`);
	}
	return value;
}

function nameOf(value: unknown): string {
	if (typeof value !== "string") {
		throw new TemplateInputError("Invalid name");
	}
	// Control characters become spaces; the length counts whole characters.
	const clean = [...value.replaceAll(/\p{Cc}/gu, " ")
		.trim()]
		.slice(0, MAX_NAME_LENGTH)
		.join("")
		.trim();
	if (clean.length === 0) {
		throw new TemplateInputError("Name is required");
	}
	return clean;
}

function sideOf(value: unknown, field: string): number {
	const side = integerOf(value, field);
	if (side < 1 || side > MAX_SIDE) {
		throw new TemplateInputError(`Invalid ${field} (1 to ${MAX_SIDE})`);
	}
	return side;
}

function disabledOf(value: unknown): string {
	if (!Array.isArray(value)) {
		throw new TemplateInputError("Invalid disabled");
	}
	const ids = new Set<number>();
	for (const id of value as unknown[]) {
		if (typeof id !== "number" || !Number.isInteger(id) || id < MIN_COLOR_INDEX || id > MAX_COLOR_INDEX) {
			throw new TemplateInputError(`Invalid disabled (colour ids ${MIN_COLOR_INDEX} to ${MAX_COLOR_INDEX})`);
		}
		ids.add(id);
	}
	return [...ids].sort((a, b) => a - b)
		.join(",");
}

const INT32_MAX = 2_147_483_647;
const wrapX = (gx: number) => ((gx % WORLD_PIXELS) + WORLD_PIXELS) % WORLD_PIXELS;
const clampY = (gy: number, h: number) => Math.min(Math.max(gy, 0), WORLD_PIXELS - h);

/**
 * Checks and normalises the fields of a template (everything but the
 * picture). Throws TemplateInputError.
 *
 * Without `current` the input is a new template: name, gx, gy, w and h are
 * required; opacity 1, visible, not locked, aspect lock on, easy paint off,
 * no hidden colour and sort order 0 are the defaults of the others. With
 * `current` (the stored size and place) the input is a change: only the
 * fields in it are returned, and gy is clamped again when the height changes.
 *
 * Rules: the name loses control characters and outer spaces and is cut to
 * MAX_NAME_LENGTH; numbers are rounded to whole pixels; w and h are 1 to
 * MAX_SIDE and at most MAX_IMAGE_PIXELS together; gx wraps around the world,
 * gy is clamped so the template stays on it; opacity is clamped to 0..1;
 * disabled is unique colour ids, ascending.
 */
export function normalizeTemplateInput(input: unknown): TemplateFields;
export function normalizeTemplateInput(input: unknown, current: Pick<TemplateFields, "gy" | "w" | "h">): Partial<TemplateFields>;
export function normalizeTemplateInput(input: unknown, current?: Pick<TemplateFields, "gy" | "w" | "h">): Partial<TemplateFields> {
	if (typeof input !== "object" || input === null || Array.isArray(input)) {
		throw new TemplateInputError("Invalid template");
	}
	const body = input as Record<string, unknown>;
	const create = current === undefined;
	const out: Partial<TemplateFields> = {};

	if (create || has(body, "name")) out.name = nameOf(body["name"]);
	if (create || has(body, "gx")) out.gx = wrapX(integerOf(body["gx"], "gx"));
	if (create || has(body, "w")) out.w = sideOf(body["w"], "w");
	if (create || has(body, "h")) out.h = sideOf(body["h"], "h");

	const w = out.w ?? current?.w ?? 0;
	const h = out.h ?? current?.h ?? 0;
	if (w * h > MAX_IMAGE_PIXELS) {
		throw new TemplateInputError(`Template too large (max ${MAX_IMAGE_PIXELS} pixels)`);
	}

	if (create || has(body, "gy")) {
		out.gy = clampY(integerOf(body["gy"], "gy"), h);
	} else if (out.h !== undefined && current && clampY(current.gy, h) !== current.gy) {
		out.gy = clampY(current.gy, h);
	}

	if (has(body, "opacity")) {
		const opacity = body["opacity"];
		if (typeof opacity !== "number" || !Number.isFinite(opacity)) {
			throw new TemplateInputError("Invalid opacity");
		}
		out.opacity = Math.min(Math.max(opacity, 0), 1);
	} else if (create) {
		out.opacity = 1;
	}

	const flags = { visible: true, locked: false, aspectLock: true, easyPaint: false } as const;
	for (const [key, fallback] of Object.entries(flags) as [keyof typeof flags, boolean][]) {
		if (has(body, key)) out[key] = booleanOf(body[key], key);
		else if (create) out[key] = fallback;
	}

	if (has(body, "disabled")) out.disabled = disabledOf(body["disabled"]);
	else if (create) out.disabled = "";

	if (has(body, "sortOrder")) {
		const sortOrder = integerOf(body["sortOrder"], "sortOrder");
		if (Math.abs(sortOrder) > INT32_MAX) {
			throw new TemplateInputError("Invalid sortOrder");
		}
		out.sortOrder = sortOrder;
	} else if (create) {
		out.sortOrder = 0;
	}

	return out;
}
