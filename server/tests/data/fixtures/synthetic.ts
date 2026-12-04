/**
 * Building blocks for the synthetic fixtures (build-preview-sample.ts and
 * build-upstream-sample.ts): a seeded random generator, bcrypt with seeded
 * salts, the app's email encryption with seeded IVs, real PNG/JPEG images,
 * the app's pixel-to-coordinate formula and a SQL writer in the style of
 * `mariadb-dump --compact` (one row per line).
 *
 * Same seed, same bytes: the builders can be run again and the fixture files
 * do not change unless the generator changes. Nothing here reads a database.
 */
import { createCipheriv, createHmac, scryptSync } from "node:crypto";
import { crc32 } from "node:zlib";
import bcrypt from "bcryptjs";
import sharp from "sharp";
import { TILE_SIZE } from "../../../src/config/pixel.js";
import { RegionService } from "../../../src/services/region.js";
import { COLOR_PALETTE } from "../../../src/utils/colors.js";

/** Midnight UTC of a date: the day bucket of UserRegionStats.timePeriod. */
export { dayBucket } from "../../../src/utils/day-bucket.js";

/* ------------------------------------------------------------------ */
/* Seeded random numbers                                              */
/* ------------------------------------------------------------------ */

export interface Rng {
	/** Uniform in [0, 1). */
	next(): number;
	/** Integer in [min, max] (both inclusive). */
	int(min: number, max: number): number;
	/** Float in [min, max). */
	float(min: number, max: number): number;
	chance(probability: number): boolean;
	pick<T>(items: readonly T[]): T;
	bytes(length: number): Buffer;
}

/** mulberry32: small, fast and fully deterministic for a given 32-bit seed. */
export function createRng(seed: number): Rng {
	let state = seed >>> 0;
	const next = (): number => {
		state = (state + 0x6D_2B_79_F5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
	};
	return {
		next,
		int: (min, max) => min + Math.floor(next() * (max - min + 1)),
		float: (min, max) => min + next() * (max - min),
		chance: probability => next() < probability,
		pick: items => {
			if (items.length === 0) throw new Error("pick() from an empty list");
			return items[Math.floor(next() * items.length)]!;
		},
		bytes: length => {
			const out = Buffer.alloc(length);
			for (let i = 0; i < length; i++) out[i] = Math.floor(next() * 256);
			return out;
		}
	};
}

/** A millisecond instant in [from, to). */
export function randomTime(rng: Rng, from: Date, to: Date): Date {
	return new Date(from.getTime() + Math.floor(rng.next() * (to.getTime() - from.getTime())));
}

/** A version 4 UUID from the generator (the shape Prisma's uuid() default writes). */
export function uuidFrom(rng: Rng): string {
	const b = rng.bytes(16);
	b[6] = (b[6]! & 0x0F) | 0x40;
	b[8] = (b[8]! & 0x3F) | 0x80;
	const hex = b.toString("hex");
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/* ------------------------------------------------------------------ */
/* Passwords and emails                                               */
/* ------------------------------------------------------------------ */

/** bcrypt with a salt from the generator, so the hash is stable across builds. */
export function bcryptHash(password: string, rng: Rng, rounds = 10): string {
	const cost = rounds < 10 ? `0${rounds}` : String(rounds);
	const salt = `$2b$${cost}$${bcrypt.encodeBase64(rng.bytes(16), 16)}`;
	return bcrypt.hashSync(password, salt);
}

/**
 * The email encryption of src/services/account-security.ts (AES-256-GCM,
 * `enc:v1:<iv>:<tag>:<ciphertext>`, HMAC-SHA256 lookup hash, both keys
 * stretched from EMAIL_ENCRYPTION_KEY with scrypt). Only the IV differs: it
 * comes from the generator instead of randomBytes, so the output is stable.
 * The API tests decrypt these values through the app, which proves that the
 * format still matches.
 */
export class FixtureEmailCrypto {
	private readonly encKey: Buffer;
	private readonly macKey: Buffer;

	constructor(key: string) {
		this.encKey = scryptSync(key, "openplace-email-enc", 32);
		this.macKey = scryptSync(key, "openplace-email-mac", 32);
	}

	static normalize(value: string): string {
		return value.trim()
			.toLowerCase();
	}

	encrypt(value: string, rng: Rng): string {
		const iv = rng.bytes(12);
		const cipher = createCipheriv("aes-256-gcm", this.encKey, iv);
		const ciphertext = Buffer.concat([cipher.update(FixtureEmailCrypto.normalize(value), "utf8"), cipher.final()]);
		const tag = cipher.getAuthTag();
		return `enc:v1:${iv.toString("base64")}:${tag.toString("base64")}:${ciphertext.toString("base64")}`;
	}

	hash(value: string): string {
		return createHmac("sha256", this.macKey)
			.update(FixtureEmailCrypto.normalize(value))
			.digest("hex");
	}
}

/* ------------------------------------------------------------------ */
/* Images                                                             */
/* ------------------------------------------------------------------ */

export interface TilePixel {
	x: number;
	y: number;
	colorId: number;
}

/**
 * A 1000×1000 tile PNG of the given pixels, encoded exactly like the paint
 * path of the app (PixelService.quantizeRaw: palette PNG, 256 colours, no
 * dither), so a stored tile looks like one the game wrote.
 */
export async function renderTilePng(pixels: readonly TilePixel[]): Promise<Buffer> {
	const data = Buffer.alloc(TILE_SIZE * TILE_SIZE * 4);
	for (const pixel of pixels) {
		if (pixel.colorId === 0) continue;
		const color = COLOR_PALETTE[pixel.colorId];
		if (!color) throw new Error(`Unknown colour id ${pixel.colorId}`);
		const [r, g, b] = color.rgb;
		const index = (pixel.y * TILE_SIZE + pixel.x) * 4;
		data[index] = r;
		data[index + 1] = g;
		data[index + 2] = b;
		data[index + 3] = 255;
	}
	return await sharp(data, { raw: { width: TILE_SIZE, height: TILE_SIZE, channels: 4 } })
		.png({ palette: true, quality: 100, colors: 256, dither: 0, compressionLevel: 8, effort: 4 })
		.toBuffer();
}

/** A symmetric 8×8 block avatar scaled to `size` px, as raw RGB. */
function avatarRaw(rng: Rng, size: number): Buffer {
	const cells = 8;
	const colors = [rng.bytes(3), rng.bytes(3), Buffer.from([240, 240, 240])];
	const grid: number[][] = [];
	for (let y = 0; y < cells; y++) {
		const row: number[] = [];
		for (let x = 0; x < cells / 2; x++) row.push(rng.int(0, 2));
		grid.push([...row, ...row.toReversed()]);
	}
	const raw = Buffer.alloc(size * size * 3);
	for (let y = 0; y < size; y++) {
		for (let x = 0; x < size; x++) {
			const color = colors[grid[Math.floor(y * cells / size)]![Math.floor(x * cells / size)]!]!;
			color.copy(raw, (y * size + x) * 3);
		}
	}
	return raw;
}

/** A small real PNG avatar as the `data:` URL the app stores in User.picture / ProfilePicture.url. */
export async function avatarDataUrl(rng: Rng, size = 32): Promise<string> {
	const png = await sharp(avatarRaw(rng, size), { raw: { width: size, height: size, channels: 3 } })
		.png({ compressionLevel: 9 })
		.toBuffer();
	return `data:image/png;base64,${png.toString("base64")}`;
}

/** A small real JPEG (a report screenshot stand-in for Ticket.image). */
export async function jpegBytes(rng: Rng, size = 48): Promise<Buffer> {
	return await sharp(avatarRaw(rng, size), { raw: { width: size, height: size, channels: 3 } })
		.jpeg({ quality: 80 })
		.toBuffer();
}

/**
 * One paint stroke on a tile: a small rectangle, a line or a scatter, clear
 * of the square [0, reservedCorner) × [0, reservedCorner) (kept unpainted for
 * the empty-pixel probes).
 */
export function strokeCells(rng: Rng, reservedCorner: number): [number, number][] {
	const kind = rng.int(0, 2);
	const cells: [number, number][] = [];
	const ox = rng.int(reservedCorner, 960);
	const oy = rng.int(reservedCorner, 960);
	if (kind === 0) {
		const w = rng.int(3, 9);
		const h = rng.int(3, 9);
		for (let y = oy; y < oy + h; y++) {
			for (let x = ox; x < ox + w; x++) cells.push([x, y]);
		}
	} else if (kind === 1) {
		const length = rng.int(10, 38);
		const dx = rng.int(-1, 1);
		const dy = dx === 0 ? 1 : rng.int(-1, 1);
		for (let i = 0; i < length; i++) {
			const x = ox + dx * i;
			const y = oy + dy * i;
			if (x >= reservedCorner && x < TILE_SIZE && y >= reservedCorner && y < TILE_SIZE) cells.push([x, y]);
		}
	} else {
		const n = rng.int(8, 26);
		for (let i = 0; i < n; i++) cells.push([ox + rng.int(0, 38), oy + rng.int(0, 38)]);
	}
	return cells;
}

/* ------------------------------------------------------------------ */
/* Map geometry                                                       */
/* ------------------------------------------------------------------ */

export interface GeoRegion {
	id: number;
	cityId: number;
	name: string;
	number: number;
	countryId: number;
	latitude: number;
	longitude: number;
	population: number;
}

/** Latitude/longitude of a pixel centre: the app's own formula (RegionService.pixelsToCoordinates). */
export function pixelLatLng(tileX: number, tileY: number, x: number, y: number): { latitude: number; longitude: number } {
	return RegionService.pixelsToCoordinates([tileX, tileY], [x, y]);
}

export function round6(value: number): number {
	return Math.round(value * 1e6) / 1e6;
}

/** A Region row (number 1) whose centre is the given pixel of a tile. */
export function town(id: number, cityId: number, name: string, countryId: number, tile: { x: number; y: number }, px: number, py: number, population: number): GeoRegion {
	const { latitude, longitude } = pixelLatLng(tile.x, tile.y, px, py);
	return { id, cityId, name, number: 1, countryId, latitude: round6(latitude), longitude: round6(longitude), population };
}

/**
 * The region the app reports for a pixel: the nearest Region by squared
 * degree distance, the metric of the app's KD-tree (RegionService). Brute
 * force here; throws on a tie, because the KD-tree could pick the other one.
 */
export function nearestRegion(regions: readonly GeoRegion[], tileX: number, tileY: number, x: number, y: number): GeoRegion {
	const point = pixelLatLng(tileX, tileY, x, y);
	let best: GeoRegion | null = null;
	let bestD = Number.POSITIVE_INFINITY;
	let secondD = Number.POSITIVE_INFINITY;
	for (const region of regions) {
		const d = (point.latitude - region.latitude) ** 2 + (point.longitude - region.longitude) ** 2;
		if (d < bestD) {
			secondD = bestD;
			bestD = d;
			best = region;
		} else if (d < secondD) {
			secondD = d;
		}
	}
	if (!best) throw new Error("nearestRegion() needs at least one region");
	if (secondD - bestD < 1e-15) throw new Error(`Two regions are equally near to ${tileX}/${tileY} @ ${x},${y}; move one`);
	return best;
}

/* ------------------------------------------------------------------ */
/* SQL                                                                */
/* ------------------------------------------------------------------ */

export type SqlValue = string | number | boolean | Buffer | Date | null;

/** `YYYY-MM-DD HH:MM:SS.mmm` in UTC (a DATETIME(3) literal; the app reads DATETIME as UTC). */
export function formatDateTime(date: Date): string {
	return date.toISOString()
		.replace("T", " ")
		.replace("Z", "");
}

/** Backslash escapes of a MariaDB string literal (the default sql_mode): NUL, LF, CR, Ctrl-Z, quote, backslash. */
const SQL_STRING_ESCAPES: Record<string, string> = {
	[String.fromCodePoint(0)]: String.raw`\0`,
	[String.fromCodePoint(10)]: String.raw`\n`,
	[String.fromCodePoint(13)]: String.raw`\r`,
	[String.fromCodePoint(26)]: String.raw`\Z`,
	"'": String.raw`\'`,
	[String.fromCodePoint(92)]: String.raw`\\`
};

/** A MariaDB literal. Strings use backslash escapes, binaries X'…'. */
export function sqlLiteral(value: SqlValue): string {
	if (value === null) return "NULL";
	if (typeof value === "boolean") return value ? "1" : "0";
	if (typeof value === "number") {
		if (!Number.isFinite(value)) throw new Error(`Not a finite number: ${value}`);
		return String(value);
	}
	if (Buffer.isBuffer(value)) return `X'${value.toString("hex")
		.toUpperCase()}'`;
	if (value instanceof Date) return `'${formatDateTime(value)}'`;
	let escaped = "";
	for (const char of value) escaped += SQL_STRING_ESCAPES[char] ?? char;
	return `'${escaped}'`;
}

/**
 * INSERT statements for one table in the style of `mariadb-dump --compact
 * --complete-insert`: wrapped in `set autocommit=0;` … `commit;`, with one
 * row per line so a fixture diff stays readable.
 */
export function insertStatements(table: string, columns: readonly string[], rows: readonly SqlValue[][], rowsPerStatement = 500): string {
	if (rows.length === 0) return "";
	const head = `INSERT INTO \`${table}\` (${columns.map(c => `\`${c}\``)
		.join(", ")}) VALUES`;
	const parts: string[] = ["set autocommit=0;"];
	for (let i = 0; i < rows.length; i += rowsPerStatement) {
		const chunk = rows.slice(i, i + rowsPerStatement)
			.map((row) => {
				if (row.length !== columns.length) throw new Error(`${table}: row has ${row.length} values for ${columns.length} columns`);
				return `(${row.map(sqlLiteral)
					.join(",")})`;
			});
		parts.push(`${head}\n${chunk.join(",\n")};`);
	}
	parts.push("commit;");
	return `${parts.join("\n")}\n`;
}

/** CRC32 of a UTF-8 string, the value MariaDB's CRC32() returns for it. */
export function crc32Text(text: string): number {
	return crc32(Buffer.from(text, "utf8"));
}

/**
 * The stored User.level for a pixel count (calculateLevel in src/services/pixel.ts
 * with the default settings), rounded to 15 significant digits: MariaDB can
 * print a DOUBLE with fewer digits than JavaScript, and a rounded value reads
 * back as the same number on every path.
 */
export function levelFor(pixelsPainted: number): number {
	return Number(((pixelsPainted / 30) ** 0.65 + 1).toPrecision(15));
}
