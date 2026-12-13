import { createHash } from "node:crypto";
import { Prisma, PrismaClient } from "@prisma/client";
import sharp from "sharp";
import { MAX_IMAGE_BYTES, WORLD_PIXELS } from "./user-templates.js";
import { UserService } from "./user.js";

/**
 * The public template gallery (tables TemplateGalleryEntry and
 * TemplateGalleryImport, migration 20261214000000_gallery_bookmarks): the
 * limits, the checks of a publish request, the PNG copy of the picture and
 * the queries. The routes are routes/template-gallery.ts.
 *
 * An entry holds its own PNG copy of the template picture: changing or
 * deleting the source template later does not change the entry. The copy is
 * re-encoded, so no metadata of the uploaded file (EXIF, comments) becomes
 * public.
 */

export const GALLERY_PAGE_SIZE = 24;
export const GALLERY_MAX_ENTRIES_PER_USER = 10;
export const GALLERY_MIN_ACCOUNT_AGE_MS = 24 * 60 * 60 * 1000;
export const GALLERY_MIN_PIXELS = 500;
export const GALLERY_TITLE_MIN = 3;
export const GALLERY_TITLE_MAX = 40;
export const GALLERY_DESCRIPTION_MAX = 200;
export const GALLERY_MAX_TAGS = 5;
export const GALLERY_TAG_MIN = 2;
export const GALLERY_TAG_MAX = 16;
export const GALLERY_QUERY_MAX = 40;
export const GALLERY_MAX_OFFSET = 2400;
export const GALLERY_REPORT_NOTES_MAX = 500;
/** Longest side of the small picture of the grid. */
export const GALLERY_THUMB_SIDE = 256;

export const GALLERY_LIMITS = {
	maxEntries: GALLERY_MAX_ENTRIES_PER_USER,
	minAccountAgeHours: GALLERY_MIN_ACCOUNT_AGE_MS / (60 * 60 * 1000),
	minPixels: GALLERY_MIN_PIXELS,
	titleMin: GALLERY_TITLE_MIN,
	titleMax: GALLERY_TITLE_MAX,
	descriptionMax: GALLERY_DESCRIPTION_MAX,
	maxTags: GALLERY_MAX_TAGS,
	tagMin: GALLERY_TAG_MIN,
	tagMax: GALLERY_TAG_MAX
} as const;

export const GALLERY_NOT_FOUND = "Gallery template not found";
export const GALLERY_OFFENSIVE = "The text contains offensive words";
export const GALLERY_LIMIT_REACHED = `Gallery limit reached (max ${GALLERY_MAX_ENTRIES_PER_USER})`;
export const GALLERY_TOO_YOUNG = "Your account must be at least 24 hours old to publish";
export const GALLERY_TOO_FEW_PIXELS = `Paint at least ${GALLERY_MIN_PIXELS} pixels to publish`;
export const GALLERY_SUSPENDED = "Suspended accounts cannot use the gallery";
export const GALLERY_IMAGE_TOO_LARGE = `The picture is too large to publish (max ${MAX_IMAGE_BYTES / (1024 * 1024)} MB as PNG)`;

/** A refused gallery request. */
export class GalleryError extends Error {
	readonly status: number;

	constructor(message: string, status = 400) {
		super(message);
		this.name = "GalleryError";
		this.status = status;
	}
}

export interface GalleryText {
	title: string;
	description: string;
	/** Lower-case, unique, in the order given. */
	tags: string[];
}

const CONTROL = /\p{Cc}/u;
const TAG = /^[\p{L}\p{N}-]+$/u;

function cleanLine(value: unknown, field: string): string {
	if (typeof value !== "string") {
		throw new GalleryError(`Invalid ${field}`);
	}
	const text = value.replaceAll(/\s+/gu, " ")
		.trim();
	if (CONTROL.test(text)) {
		throw new GalleryError(`Invalid ${field}`);
	}
	return text;
}

/**
 * The title, description and tags of a publish request. Whitespace runs
 * become one space; control characters are refused; lengths count whole
 * characters; every text passes the word filter of user names. Throws
 * GalleryError (400).
 */
export function normalizeGalleryText(input: unknown): GalleryText {
	if (typeof input !== "object" || input === null || Array.isArray(input)) {
		throw new GalleryError("Invalid request");
	}
	const body = input as Record<string, unknown>;

	const title = cleanLine(body["title"], "title");
	const titleLength = [...title].length;
	if (titleLength < GALLERY_TITLE_MIN || titleLength > GALLERY_TITLE_MAX) {
		throw new GalleryError(`The title must be ${GALLERY_TITLE_MIN} to ${GALLERY_TITLE_MAX} characters`);
	}

	const description = body["description"] === undefined || body["description"] === null ? "" : cleanLine(body["description"], "description");
	if ([...description].length > GALLERY_DESCRIPTION_MAX) {
		throw new GalleryError(`The description must be at most ${GALLERY_DESCRIPTION_MAX} characters`);
	}

	const rawTags = body["tags"] ?? [];
	if (!Array.isArray(rawTags) || rawTags.length > GALLERY_MAX_TAGS) {
		throw new GalleryError(`At most ${GALLERY_MAX_TAGS} tags`);
	}
	const tags: string[] = [];
	for (const raw of rawTags as unknown[]) {
		if (typeof raw !== "string") {
			throw new GalleryError("Invalid tags");
		}
		const tag = raw.trim()
			.replace(/^#/, "")
			.toLowerCase();
		const length = [...tag].length;
		if (length < GALLERY_TAG_MIN || length > GALLERY_TAG_MAX || !TAG.test(tag)) {
			throw new GalleryError(`A tag is ${GALLERY_TAG_MIN} to ${GALLERY_TAG_MAX} letters, digits or hyphens`);
		}
		if (!tags.includes(tag)) tags.push(tag);
	}

	for (const text of [title, description, ...tags]) {
		if (text !== "" && !UserService.isAcceptableUsername(text)) {
			throw new GalleryError(GALLERY_OFFENSIVE);
		}
	}
	return { title, description, tags };
}

export interface GalleryPicture {
	png: Buffer;
	hash: string;
	thumb: Buffer;
}

/**
 * The public PNG copy of a template picture (first frame, turned as a
 * browser shows it) and its small picture. Throws GalleryError 413 when the
 * PNG is over the template byte limit, 400 when the picture cannot be read.
 */
export async function galleryPicture(bytes: Uint8Array): Promise<GalleryPicture> {
	let png: Buffer;
	let thumb: Buffer;
	try {
		png = await sharp(bytes, { pages: 1 })
			.rotate()
			.png({ compressionLevel: 9 })
			.toBuffer();
		thumb = await sharp(png)
			.resize({ width: GALLERY_THUMB_SIDE, height: GALLERY_THUMB_SIDE, fit: "inside", kernel: "nearest", withoutEnlargement: true })
			.png({ compressionLevel: 9 })
			.toBuffer();
	} catch {
		throw new GalleryError("The picture could not be read");
	}
	if (png.length > MAX_IMAGE_BYTES) {
		throw new GalleryError(GALLERY_IMAGE_TOO_LARGE, 413);
	}
	return {
		png,
		thumb,
		hash: createHash("sha256")
			.update(png)
			.digest("hex")
	};
}

export interface GalleryEntryView {
	id: number;
	title: string;
	description: string;
	tags: string[];
	author: { id: number; name: string };
	width: number;
	height: number;
	gx: number;
	gy: number;
	imports: number;
	imageHash: string;
	createdAt: string;
	/** Only in the caller's own list: taken down by staff. */
	removed?: boolean;
}

interface EntryRow {
	id: number;
	userId: number;
	title: string;
	description: string;
	tags: string;
	imageHash: string;
	width: number;
	height: number;
	gx: number;
	gy: number;
	imports: number;
	createdAt: Date;
	removedBy: number | null;
	authorName: string | null;
}

/** The columns of a view: everything but the pictures, with the public name of the author. */
const ENTRY_COLUMNS = Prisma.sql`e.id, e.userId, e.title, e.description, e.tags, e.imageHash, e.width, e.height, e.gx, e.gy, e.imports, e.createdAt, e.removedBy,
	COALESCE(NULLIF(u.nickname, ''), u.name) AS authorName`;
const ENTRY_FROM = Prisma.sql`FROM TemplateGalleryEntry e JOIN User u ON u.id = e.userId`;
/** What everyone may see: not taken down, and the author is not banned. */
const VISIBLE = Prisma.sql`e.removedBy IS NULL AND u.banned = 0`;

function toView(row: EntryRow, own = false): GalleryEntryView {
	return {
		id: row.id,
		title: row.title,
		description: row.description,
		tags: row.tags === "" ? [] : row.tags.split(","),
		author: { id: row.userId, name: row.authorName ?? "Unknown" },
		width: row.width,
		height: row.height,
		gx: row.gx,
		gy: row.gy,
		imports: Number(row.imports),
		imageHash: row.imageHash,
		createdAt: row.createdAt.toISOString(),
		...(own ? { removed: row.removedBy !== null } : {})
	};
}

export type GallerySort = "new" | "popular";

export interface GalleryListQuery {
	q: string;
	sort: GallerySort;
	/** Sort "new": only entries with a smaller id. */
	before: number | null;
	/** Sort "popular": rows to skip. */
	offset: number;
}

/** Reads ?q=&sort=&before=&offset= of the list route. Throws GalleryError (400). */
export function parseGalleryQuery(query: Record<string, unknown>): GalleryListQuery {
	const text = (value: unknown) => (typeof value === "string" ? value : "");
	const q = text(query["q"])
		.replaceAll(/\s+/gu, " ")
		.trim();
	if ([...q].length > GALLERY_QUERY_MAX || CONTROL.test(q)) {
		throw new GalleryError("Invalid search");
	}
	const sortText = text(query["sort"]) || "new";
	if (sortText !== "new" && sortText !== "popular") {
		throw new GalleryError("Invalid sort");
	}
	const whole = (value: unknown, field: string, max: number): number | null => {
		const raw = text(value);
		if (raw === "") return null;
		if (!/^\d{1,10}$/.test(raw) || Number(raw) > max) {
			throw new GalleryError(`Invalid ${field}`);
		}
		return Number(raw);
	};
	return {
		q,
		sort: sortText,
		before: whole(query["before"], "before", 2_147_483_647),
		offset: whole(query["offset"], "offset", GALLERY_MAX_OFFSET) ?? 0
	};
}

/** `%text%` with the LIKE wildcards of the text itself escaped. */
function likePattern(text: string): string {
	return `%${text.replaceAll(/[%\\_]/g, String.raw`\$&`)}%`;
}

export interface GalleryPage {
	entries: GalleryEntryView[];
	/** Pass as `before` (sort new) for the next page; null at the end. */
	nextBefore: number | null;
	/** Pass as `offset` (sort popular) for the next page; null at the end. */
	nextOffset: number | null;
}

export async function listGallery(prisma: PrismaClient, query: GalleryListQuery): Promise<GalleryPage> {
	const pattern = likePattern(query.q);
	const search = query.q === ""
		? Prisma.empty
		: Prisma.sql`AND (e.title LIKE ${pattern} OR e.tags LIKE ${pattern} OR COALESCE(NULLIF(u.nickname, ''), u.name) LIKE ${pattern})`;
	const rows = query.sort === "new"
		? await prisma.$queryRaw<EntryRow[]>(Prisma.sql`SELECT ${ENTRY_COLUMNS} ${ENTRY_FROM} WHERE ${VISIBLE} ${search}
			${query.before === null ? Prisma.empty : Prisma.sql`AND e.id < ${query.before}`}
			ORDER BY e.id DESC LIMIT ${GALLERY_PAGE_SIZE + 1}`)
		: await prisma.$queryRaw<EntryRow[]>(Prisma.sql`SELECT ${ENTRY_COLUMNS} ${ENTRY_FROM} WHERE ${VISIBLE} ${search}
			ORDER BY e.imports DESC, e.id DESC LIMIT ${GALLERY_PAGE_SIZE + 1} OFFSET ${query.offset}`);
	const more = rows.length > GALLERY_PAGE_SIZE;
	const page = rows.slice(0, GALLERY_PAGE_SIZE);
	const nextOffset = query.offset + GALLERY_PAGE_SIZE;
	return {
		entries: page.map(row => toView(row)),
		nextBefore: more && query.sort === "new" ? page.at(-1)!.id : null,
		nextOffset: more && query.sort === "popular" && nextOffset <= GALLERY_MAX_OFFSET ? nextOffset : null
	};
}

/** A visible entry, or null. */
export async function getGalleryEntry(prisma: PrismaClient | Prisma.TransactionClient, id: number): Promise<GalleryEntryView | null> {
	const [row] = await prisma.$queryRaw<EntryRow[]>(Prisma.sql`SELECT ${ENTRY_COLUMNS} ${ENTRY_FROM} WHERE e.id = ${id} AND ${VISIBLE} LIMIT 1`);
	return row ? toView(row) : null;
}

/** The caller's own entries, newest first, also the ones staff took down. */
export async function listOwnGallery(prisma: PrismaClient, userId: number): Promise<GalleryEntryView[]> {
	const rows = await prisma.$queryRaw<EntryRow[]>(Prisma.sql`SELECT ${ENTRY_COLUMNS} ${ENTRY_FROM} WHERE e.userId = ${userId} ORDER BY e.id DESC LIMIT 100`);
	return rows.map(row => toView(row, true));
}

/**
 * Publishes one of the caller's templates. Throws GalleryError: 403 for an
 * account that is too new or has painted too little, 404 for a template that
 * is not the caller's, 409 at the entry cap, 413 for a picture that is too
 * large as PNG.
 */
export async function publishTemplate(prisma: PrismaClient, userId: number, templateId: number, text: GalleryText): Promise<GalleryEntryView> {
	const user = await prisma.user.findUnique({ where: { id: userId }, select: { createdAt: true, pixelsPainted: true } });
	if (!user) {
		throw new GalleryError("User not found", 404);
	}
	if (Date.now() - user.createdAt.getTime() < GALLERY_MIN_ACCOUNT_AGE_MS) {
		throw new GalleryError(GALLERY_TOO_YOUNG, 403);
	}
	if (user.pixelsPainted < GALLERY_MIN_PIXELS) {
		throw new GalleryError(GALLERY_TOO_FEW_PIXELS, 403);
	}
	const template = await prisma.userTemplate.findFirst({
		where: { id: templateId, userId },
		select: { image: true, gx: true, gy: true, w: true, h: true }
	});
	if (!template) {
		throw new GalleryError("Template not found", 404);
	}
	const picture = await galleryPicture(template.image);

	// Count and insert under the user's row lock: parallel requests cannot
	// pass the cap together.
	const id = await prisma.$transaction(async (tx) => {
		await tx.$queryRaw(Prisma.sql`SELECT id FROM User WHERE id = ${userId} LIMIT 1 FOR UPDATE`);
		const count = await tx.templateGalleryEntry.count({ where: { userId, removedBy: null } });
		if (count >= GALLERY_MAX_ENTRIES_PER_USER) {
			throw new GalleryError(GALLERY_LIMIT_REACHED, 409);
		}
		const created = await tx.templateGalleryEntry.create({
			data: {
				userId,
				templateId,
				title: text.title,
				description: text.description,
				tags: text.tags.join(","),
				image: new Uint8Array(picture.png),
				imageHash: picture.hash,
				thumb: new Uint8Array(picture.thumb),
				width: template.w,
				height: template.h,
				gx: template.gx,
				gy: template.gy
			},
			select: { id: true }
		});
		return created.id;
	}, { isolationLevel: "ReadCommitted" });

	const [row] = await prisma.$queryRaw<EntryRow[]>(Prisma.sql`SELECT ${ENTRY_COLUMNS} ${ENTRY_FROM} WHERE e.id = ${id} LIMIT 1`);
	return toView(row!, true);
}

/**
 * Counts an import of a visible entry once per account; the author's own
 * imports never count. Answers the new count, or null when there is no such
 * entry.
 */
export async function countImport(prisma: PrismaClient, userId: number, entryId: number): Promise<{ imports: number; counted: boolean } | null> {
	return prisma.$transaction(async (tx) => {
		const entry = await getGalleryEntry(tx, entryId);
		if (!entry) return null;
		if (entry.author.id === userId) {
			return { imports: entry.imports, counted: false };
		}
		const inserted = await tx.$executeRaw`INSERT IGNORE INTO TemplateGalleryImport (entryId, userId) VALUES (${entryId}, ${userId})`;
		if (inserted === 0) {
			return { imports: entry.imports, counted: false };
		}
		await tx.$executeRaw`UPDATE TemplateGalleryEntry SET imports = imports + 1 WHERE id = ${entryId}`;
		const [row] = await tx.$queryRaw<{ imports: number }[]>(Prisma.sql`SELECT imports FROM TemplateGalleryEntry WHERE id = ${entryId}`);
		return { imports: Number(row?.imports ?? entry.imports + 1), counted: true };
	}, { isolationLevel: "ReadCommitted" });
}

/** Removes everything the gallery holds of an account. Call inside the transaction that deletes the account. */
export async function deleteGalleryOfUser(tx: Prisma.TransactionClient, userId: number): Promise<void> {
	const entries = await tx.templateGalleryEntry.findMany({ where: { userId }, select: { id: true } });
	if (entries.length > 0) {
		await tx.templateGalleryImport.deleteMany({ where: { entryId: { in: entries.map(entry => entry.id) } } });
		await tx.templateGalleryEntry.deleteMany({ where: { userId } });
	}
	await tx.templateGalleryImport.deleteMany({ where: { userId } });
}

/** The centre of an entry as latitude and longitude (Web Mercator, the canvas projection). */
export function galleryEntryLocation(entry: { gx: number; gy: number; width: number; height: number }): { latitude: number; longitude: number } {
	// X goes round the world: the centre of an entry across its edge is on the other side.
	const x = (((entry.gx + entry.width / 2) % WORLD_PIXELS) + WORLD_PIXELS) % WORLD_PIXELS;
	const y = Math.min(Math.max(entry.gy + entry.height / 2, 0), WORLD_PIXELS);
	const longitude = (x / WORLD_PIXELS) * 360 - 180;
	const latitude = Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / WORLD_PIXELS))) * (180 / Math.PI);
	return { latitude: Math.min(Math.max(latitude, -90), 90), longitude };
}
