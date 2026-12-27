import { BanReason } from "../types/index.js";
import { Prisma, PrismaClient } from "@prisma/client";
import { badgeFields, topPainterId } from "./badges.js";
import { hiddenDiscordIds } from "./discord-visibility.js";
import { createHash, randomUUID } from "node:crypto";
import { closeDeletionBatch, isLockConflict, openDeletionBatch, PIXEL_APPEAL_DAYS, settleWipeChunk } from "./pixel-moderation.js";
import { EMPTY_TILE_PNG, markOverviewDirty, OVERVIEW_TTL_MS, TILE_PNG_OPTIONS } from "./overview.js";
import { clashRuleFor, colorLimitFor, effectiveCooldownMs, onPaintCommitted } from "./game-event.js";
import { ValidationError } from "../utils/error.js";
import { logModAction, renderBinPreview } from "./moderation-log.js";
import sharp from "sharp";
import { checkColorUnlocked, COLOR_PALETTE, colorIsPaid, colorUsesBitmap, ensurePaletteLoaded, isPaintableColor } from "../utils/colors.js";
import { calculateChargeRecharge, type ChargeSuspension } from "../utils/charges.js";
import { Region, RegionService } from "./region.js";
import { LEVEL_BASE_PIXEL, LEVEL_EXPONENT, LEVEL_UP_DROPLETS_REWARD, LEVEL_UP_MAX_CHARGES_REWARD, MAX_PIXELS_PER_REQUEST, PAINTED_DROPLETS_REWARD, TILE_SIZE } from "../config/pixel.js";
import { AuthService } from "./auth.js";
import { isAdminRole } from "../utils/roles.js";
import { UserService } from "./user.js";
import { WplaceBitMap } from "../utils/bitmap.js";
import { prisma as sharedPrisma } from "../config/database.js";
import { accountCooldownMs } from "../config/cooldown.js";
import { paintArea, tileInPaintArea } from "../config/paint-area.js";
import { liveStreakSql } from "./streak.js";
import { dayBucket } from "../utils/day-bucket.js";
import { bookHqCashback, hqPixelOf, paybackMultiplierOf } from "./alliance-additions.js";
import { countPaybackPixels, heldCitiesOf } from "./region-claims.js";
import { isVpnAllowed } from "./vpn-allowance.js";
import { hiddenPredicate, isHiddenPixel, loadBlindAreas } from "./blind-canvas.js";

/**
 * Worth another attempt (audit B-24): MariaDB deadlocks and lock-wait
 * timeouts (1213, 1205; Prisma P2034, or P2010 with the server code and
 * message for raw queries), MariaDB write conflicts, and a transaction that
 * could not START in time (P2028 "Unable to start", P2024 pool timeout).
 * A transaction that ran into its 30 s timeout is not retried: it already
 * held its locks that long.
 */
function isRetryablePaintError(error: unknown): boolean {
	if (isLockConflict(error)) return true;
	const e = error as { code?: unknown; message?: string } | null | undefined;
	const message: string = e?.message ?? "";
	if (e?.code === "P2028") return /unable to start a transaction/i.test(message);
	return e?.code === "P2024" || message.includes("Record has changed since last read");
}

/** Paint transaction limits: time to get a connection, time to run. */
const PAINT_TX_MAX_WAIT_MS = 5000;
const PAINT_TX_TIMEOUT_MS = 30_000;
/** Attempts and total time a paint may spend on retries (audit B-24). */
const PAINT_MAX_ATTEMPTS = 5;
const PAINT_RETRY_BUDGET_MS = 10_000;
/** A failed tile draw is tried once more before the stored image is dropped (audit B-10). */
const TILE_DRAW_ATTEMPTS = 2;

/** Draws that update one tile PNG pass this many coordinates per re-read statement. */
const DRAW_READ_BATCH = 500;

/**
 * User columns that the paint route and paintPixels read before the paint
 * transaction (audit P-16, S-1): one narrow read per paint instead of a
 * precheck read plus a full row with the profile picture.
 */
const PAINT_USER_SELECT = {
	id: true,
	name: true,
	nickname: true,
	lastIP: true,
	banned: true,
	timeoutUntil: true,
	suspensionReason: true,
	role: true,
	maxCharges: true,
	currentCharges: true,
	extraColorsBitmap: true,
	flagsBitmap: true,
	createdAt: true,
	// For REQUIRE_LINKED_TO_PAINT (services/link.ts).
	emailVerified: true,
	discordUserId: true,
	// For the headquarters cashback (services/alliance-additions.ts).
	allianceId: true
} satisfies Prisma.UserSelect;

export type PaintUser = Prisma.UserGetPayload<{ select: typeof PAINT_USER_SELECT }>;

/** Public profile columns of a painter (audit P-12): no hashes, secrets or e-mail in memory. */
const PAINTER_PROFILE_SELECT = {
	id: true,
	name: true,
	nickname: true,
	allianceId: true,
	alliance: { select: { name: true } },
	equippedFlag: true,
	picture: true,
	discord: true,
	discordUserId: true,
	// Lifetime count: only for the badge fields, never sent.
	pixelsPainted: true
} satisfies Prisma.UserSelect;

interface PixelCoord {
	x: number;
	y: number;
}

/** Draws of one tile that wait for the PNG (audit P-3). */
interface TileDrawQueue {
	/** Coordinates of the paints that committed and are not drawn yet, by y * TILE_SIZE + x. */
	pending: Map<number, PixelCoord>;
	/** Callers whose coordinates are in `pending`. */
	waiters: { resolve: () => void; reject: (error: unknown) => void }[];
	running: boolean;
}

function sha256Hex(data: Uint8Array): string {
	return createHash("sha256")
		.update(data)
		.digest("hex");
}

/**
 * RGBA of a stored tile PNG, or null when the image is not a TILE_SIZE²
 * 8-bit image (then the tile is rendered from the table instead). sharp
 * decodes on the libuv pool, off the main thread (audit S-2).
 */
async function decodeTileRgba(png: Uint8Array): Promise<Uint8ClampedArray | null> {
	const { data, info } = await sharp(png)
		.ensureAlpha()
		.raw()
		.toBuffer({ resolveWithObject: true });
	if (info.width !== TILE_SIZE || info.height !== TILE_SIZE || info.channels !== 4 || data.length !== TILE_SIZE * TILE_SIZE * 4) {
		return null;
	}
	return new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength);
}

/**
 * Writes the table colours of these coordinates into an RGBA tile: colour 0
 * and a coordinate without a row are transparent, an unknown colour leaves
 * the pixel as it is.
 */
function drawCommittedColors(data: Uint8ClampedArray, pixels: PixelCoord[], colors: Map<number, number>): void {
	for (const pixel of pixels) {
		const colorId = colors.get(pixel.y * TILE_SIZE + pixel.x) ?? 0;
		const color = COLOR_PALETTE[colorId];
		if (!color) continue;

		const [r, g, b] = color.rgb;
		const index = (pixel.y * TILE_SIZE + pixel.x) * 4;
		data[index + 0] = r;
		data[index + 1] = g;
		data[index + 2] = b;
		data[index + 3] = colorId === 0 ? 0 : 255;
	}
}

function sameColors(a: Map<number, number>, b: Map<number, number>, pixels: PixelCoord[]): boolean {
	for (const pixel of pixels) {
		const key = pixel.y * TILE_SIZE + pixel.x;
		if ((a.get(key) ?? 0) !== (b.get(key) ?? 0)) return false;
	}
	return true;
}

export interface PaintPixelsInput {
	tileX: number;
	tileY: number;
	colors: number[];
	coords: number[];
}

export interface PaintPixelsResult {
	painted: number;
}

export interface RandomTileResult {
	pixel: { x: number; y: number };
	tile: { x: number; y: number };
}

export type PixelInfoParams = {
	season: number;
	tileX: number;
	tileY: number;
	/** The signed-in viewer: inside a running blind canvas only their own pixels are shown. */
	viewerId?: number | undefined;
	/** Staff see the Discord account of a player who hides it. */
	viewerStaff?: boolean;
} & ({
	x0: number;
	y0: number;
	x1: number;
	y1: number;
} | {
	x: number;
	y: number;
});

/** The painter shown for a pixel that a restore from template wrote: no account, no profile. */
export const RESTORED_PAINTER = { id: -2, name: "Admin" } as const;
/** What everyone sees as the painter while the real one is banned or timed out. */
export const BANNED_PAINTER = { id: -1, name: "Banned" } as const;

export interface PixelInfoResult {
	paintedBy?: {
		id: number;
		name?: string;
		allianceId?: number;
		allianceName?: string;
		equippedFlag?: number;
		picture?: string | null;
		discord?: string | null;
		discordUserId?: string | null;
		verified?: boolean;
		paintedAt?: Date;
		milestone?: number;
		topPainter?: true;
	}[];
	region: Region;
}

/**
 * The stored User.level. A negative count (legacy rows, audit D-13) counts
 * as 0: Math.pow of a negative base is NaN. The restore credit in
 * pixel-moderation.ts uses the same formula in SQL.
 */
function calculateLevel(pixelsPainted: number): number {
	return Math.pow(Math.max(0, pixelsPainted) / LEVEL_BASE_PIXEL, LEVEL_EXPONENT) + 1;
}

const BAN_ON_BANNED_IP = process.env["BAN_ON_BANNED_IP"] === "1";

export class PixelService {
	/** The PNG served for a tile without a row (shared with the overview, audit S-3). */
	public readonly emptyTile: Buffer = EMPTY_TILE_PNG;
	private readonly regionService: RegionService;
	private readonly authService: AuthService;
	private readonly userService: UserService;
	/** Pending PNG draws per tile (audit P-3). */
	private readonly tileDraws = new Map<string, TileDrawQueue>();
	/** Renders of tiles without a stored image, per tile (audit P-11). */
	private readonly missingTileRenders = new Map<string, Promise<{ buffer: Buffer; updatedAt: Date }>>();

	constructor(private prisma: PrismaClient) {
		this.regionService = new RegionService(prisma);
		this.authService = new AuthService(prisma);
		this.userService = new UserService(prisma);
	}

	async getRandomTile(): Promise<RandomTileResult> {
		const result = await this.prisma.pixel.aggregate({
			_max: { id: true }
		});

		// Number(): Pixel.id is INT today; the deferred BIGINT migration
		// (prisma/deferred, audit D-7) makes the client return a bigint.
		const maxId = Number(result._max.id ?? 0);
		if (!maxId) {
			console.log("Table is empty");
			return {
				pixel: { x: 500, y: 500 },
				tile: { x: 1024, y: 1024 }
			};
		}

		// One bounded read (audit P-46): the first row at or after a random id,
		// else the lowest id (rows above the random id were deleted meanwhile).
		// The old loop retried until it hit an existing id, without a limit.
		const select = { x: true, y: true, tileX: true, tileY: true };
		const randomId = Math.floor(Math.random() * maxId) + 1;
		const randomRow = await this.prisma.pixel.findFirst({ where: { id: { gte: randomId } }, orderBy: { id: "asc" }, select })
			?? await this.prisma.pixel.findFirst({ orderBy: { id: "asc" }, select });
		if (!randomRow) {
			return {
				pixel: { x: 500, y: 500 },
				tile: { x: 1024, y: 1024 }
			};
		}

		return {
			pixel: { x: randomRow.x, y: randomRow.y },
			tile: { x: randomRow.tileX, y: randomRow.tileY }
		};
	}

	/** Region of one pixel (KD-tree lookup, no database read). */
	async getRegionAt(tileX: number, tileY: number, x: number, y: number): Promise<Region> {
		return await this.regionService.getRegionForCoordinates([tileX, tileY], [x, y]);
	}

	async getPixelInfo(params: PixelInfoParams): Promise<PixelInfoResult> {
		const { season, tileX, tileY } = params;
		const paintedBy: PixelInfoResult["paintedBy"] = [];
		let x = 0;
		let y = 0;

		if ("x" in params) {
			x = params.x;
			y = params.y;

			// Inside a running blind canvas a pixel shows as unpainted, except to its own painter.
			if (season === 0 && isHiddenPixel(await loadBlindAreas(this.prisma), tileX, tileY, x, y)) {
				const own = await this.prisma.pixel.findUnique({
					where: { season_tileX_tileY_x_y: { season, tileX, tileY, x, y } },
					select: { paintedBy: true }
				});
				const { viewerId } = params;
				if (!own || viewerId === undefined || own.paintedBy !== viewerId) {
					return { region: await this.regionService.getRegionForCoordinates([tileX, tileY], [x, y]), paintedBy: [{ id: 0 }] };
				}
			}

			const pixel = await this.prisma.pixel.findUnique({
				where: {
					season_tileX_tileY_x_y: { season, tileX, tileY, x, y }
				},
				select: {
					paintedAt: true,
					user: {
						select: { ...PAINTER_PROFILE_SELECT, banned: true, timeoutUntil: true, verified: true }
					}
				}
			});

			if (pixel && await this.prisma.restoreStamp.findUnique({
				where: { actorId_paintedAt: { actorId: pixel.user.id, paintedAt: pixel.paintedAt } },
				select: { actorId: true }
			})) {
				paintedBy.push({ ...RESTORED_PAINTER, paintedAt: pixel.paintedAt });
			} else if (pixel) {
				if (pixel.user.banned || pixel.user.timeoutUntil.getTime() > Date.now()) {
					paintedBy.push({ ...BANNED_PAINTER, paintedAt: pixel.paintedAt });
				} else {
					const discordHidden = !params.viewerStaff && params.viewerId !== pixel.user.id
						&& (await hiddenDiscordIds(this.prisma, [pixel.user.id])).size > 0;
					paintedBy.push({
						id: pixel.user.id,
						name: pixel.user.nickname || pixel.user.name,
						allianceId: pixel.user.allianceId || 0,
						allianceName: pixel.user.alliance?.name || "",
						equippedFlag: pixel.user.equippedFlag,
						picture: pixel.user.picture,
						discord: discordHidden ? null : pixel.user.discord,
						// Kept (audit X-23, owner decision Q8i): the upstream Nuxt
						// frontend (frontend2 PixelInfo.vue, UserLine.vue) links
						// the painter's Discord profile with it. The painter can hide
						// both (UserSocialSettings.showDiscord).
						discordUserId: discordHidden ? null : pixel.user.discordUserId,
						verified: pixel.user.verified,
						paintedAt: pixel.paintedAt,
						...badgeFields(pixel.user.id, pixel.user.pixelsPainted, await topPainterId())
					});
				}
			} else {
				paintedBy.push({
					id: 0
				});
			}
		} else {
			const { x0, y0, x1, y1 } = params;
			x = x0;
			y = y0;

			// One range predicate over the unique (season, tileX, tileY, x, y) index
			// instead of up to 1,000 five-column OR tuples per statement (audit P30).
			// Only x, y and the painter per pixel, then each painter's public
			// profile once (audit P-12): a full tile has up to 10^6 pixels, and
			// every pixel used to carry a full User row.
			const width = x1 - x0 + 1;
			const cells = width * (y1 - y0 + 1);
			const owners = new Int32Array(cells);
			const painted = new Uint8Array(cells);
			const rows = await this.prisma.$queryRaw<{ x: number; y: number; paintedBy: number }[]>`
				SELECT x, y, paintedBy FROM Pixel
				WHERE season = ${season} AND tileX = ${tileX} AND tileY = ${tileY}
					AND x BETWEEN ${x0} AND ${x1} AND y BETWEEN ${y0} AND ${y1}
			`;
			const painterIds = new Set<number>();
			const hidden = season === 0 ? await hiddenPredicate(this.prisma, tileX, tileY) : null;
			for (const row of rows) {
				// A running blind canvas shows as unpainted (services/blind-canvas.ts).
				if (hidden?.(row.x, row.y)) continue;
				const cell = (row.y - y0) * width + (row.x - x0);
				owners[cell] = row.paintedBy;
				painted[cell] = 1;
				painterIds.add(row.paintedBy);
			}
			// Pixels written by a restore from template: the generic painter.
			const stamps = painterIds.size === 0
				? []
				: await this.prisma.restoreStamp.findMany({ where: { actorId: { in: [...painterIds] } } });
			const restoredCells = new Uint8Array(cells);
			if (stamps.length > 0) {
				const pairs = Prisma.join(stamps.map(s => Prisma.sql`(${s.actorId}, ${s.paintedAt})`));
				const restored = await this.prisma.$queryRaw<{ x: number; y: number }[]>`
					SELECT x, y FROM Pixel
					WHERE season = ${season} AND tileX = ${tileX} AND tileY = ${tileY}
						AND x BETWEEN ${x0} AND ${x1} AND y BETWEEN ${y0} AND ${y1}
						AND (paintedBy, paintedAt) IN (${pairs})
				`;
				for (const row of restored) restoredCells[(row.y - y0) * width + (row.x - x0)] = 1;
			}
			const painters = painterIds.size === 0
				? []
				: await this.prisma.user.findMany({
					where: { id: { in: [...painterIds] } },
					select: PAINTER_PROFILE_SELECT
				});
			// One entry object per painter, shared by that painter's cells.
			const topId = painters.length > 0 ? await topPainterId() : null;
			const discordHidden = await hiddenDiscordIds(this.prisma, painters.map(user => user.id));
			const entries = new Map(painters.map(user => [user.id, {
				id: user.id,
				name: user.nickname || user.name,
				allianceId: user.allianceId || 0,
				allianceName: user.alliance?.name || "",
				equippedFlag: user.equippedFlag,
				picture: user.picture,
				discord: discordHidden.has(user.id) ? null : user.discord,
				discordUserId: discordHidden.has(user.id) ? null : user.discordUserId,
				...badgeFields(user.id, user.pixelsPainted, topId)
			}]));

			for (let cell = 0; cell < cells; cell++) {
				const entry = painted[cell] ? (restoredCells[cell] ? RESTORED_PAINTER : entries.get(owners[cell]!)) : undefined;
				paintedBy.push(entry ?? { id: 0 });
			}
		}

		return {
			region: await this.regionService.getRegionForCoordinates([tileX, tileY], [x, y]),
			paintedBy
		};
	}

	/**
	 * The painter id of every cell of a rectangle of one tile, row by row,
	 * as little-endian uint32 values (0 = not painted): the moderator area
	 * view. Only x, y and paintedBy are read (audit P-12). The Pixel → User
	 * foreign key keeps every id a real account, so the ids are the ones
	 * of getPixelInfo's rectangle mode, without the profile reads.
	 */
	async getAreaPainterIds(season: number, tileX: number, tileY: number, area: { x0: number; y0: number; x1: number; y1: number }): Promise<Buffer> {
		const { x0, y0, x1, y1 } = area;
		const width = x1 - x0 + 1;
		const cells = width * (y1 - y0 + 1);
		const view = new DataView(new ArrayBuffer(cells * 4));
		const rows = await this.prisma.$queryRaw<{ x: number; y: number; paintedBy: number }[]>`
			SELECT x, y, paintedBy FROM Pixel
			WHERE season = ${season} AND tileX = ${tileX} AND tileY = ${tileY}
				AND x BETWEEN ${x0} AND ${x1} AND y BETWEEN ${y0} AND ${y1}
		`;
		for (const row of rows) {
			view.setUint32(((row.y - y0) * width + (row.x - x0)) * 4, row.paintedBy, true);
		}
		return Buffer.from(view.buffer);
	}

	/**
	 * Tiles that were never painted report a fixed date so conditional
	 * requests can answer 304 for them too (audit P2).
	 */
	static readonly EMPTY_TILE_DATE = new Date(0);

	/**
	 * UNIX_TIMESTAMP() arrives as a Decimal/string from the MariaDB driver
	 * (audit P0a). Rounded to the millisecond: seconds × 1000 in floating
	 * point can land just below the stored value, and the tile ETag is built
	 * from this number (audit B-20).
	 */
	private static tileTimestamp(raw: unknown): Date | null {
		const n = typeof raw === "number" ? raw : Number(raw);
		return Number.isFinite(n) ? new Date(Math.round(n * 1000)) : null;
	}

	/**
	 * Last-modified time of a tile without reading its PNG, so the route can
	 * answer If-Modified-Since with 304 before touching the blob (audit P2).
	 */
	async getTileUpdatedAt(tileX: number, tileY: number, season = 0): Promise<{ exists: boolean; hasImage: boolean; updatedAt: Date }> {
		const rows = await this.prisma.$queryRaw<{ ts: unknown; hasImage: unknown }[]>(
			Prisma.sql`SELECT UNIX_TIMESTAMP(updatedAt) as ts, (imageData IS NOT NULL) as hasImage FROM Tile WHERE season = ${season} AND x = ${tileX} AND y = ${tileY} LIMIT 1`
		);
		const row = rows[0];
		if (!row) return { exists: false, hasImage: false, updatedAt: PixelService.EMPTY_TILE_DATE };
		const updatedAt = PixelService.tileTimestamp(row.ts) ?? new Date();
		return { exists: true, hasImage: Number(row.hasImage) === 1, updatedAt };
	}

	async getTileImage(tileX: number, tileY: number, season = 0): Promise<{ buffer: Buffer; updatedAt: Date }> {
		const rows = await this.prisma.$queryRaw<{ imageData: Buffer | null; ts: unknown }[]>(
			Prisma.sql`SELECT imageData, UNIX_TIMESTAMP(updatedAt) as ts FROM Tile WHERE season = ${season} AND x = ${tileX} AND y = ${tileY} LIMIT 1`
		);
		const row = rows[0];
		if (!row) {
			return { buffer: this.emptyTile, updatedAt: PixelService.EMPTY_TILE_DATE };
		}
		const updatedAt = PixelService.tileTimestamp(row.ts) ?? new Date();
		if (row.imageData) {
			return { buffer: Buffer.from(row.imageData), updatedAt };
		}
		return await this.renderMissingTile(tileX, tileY, season);
	}

	/**
	 * Renders a tile whose stored image is NULL once for all concurrent
	 * readers (audit P-11): each reader of such a tile used to render it
	 * again, and the densest tile reads 814,627 rows.
	 */
	private renderMissingTile(tileX: number, tileY: number, season: number): Promise<{ buffer: Buffer; updatedAt: Date }> {
		const key = `${season}/${tileX}/${tileY}`;
		const pending = this.missingTileRenders.get(key);
		if (pending) return pending;
		const task = this.renderTile(tileX, tileY, season, true)
			.finally(() => this.missingTileRenders.delete(key));
		this.missingTileRenders.set(key, task);
		return task;
	}

	/** Renders the tile PNG from the Pixel table and stores it (moderation redraws, scripts/redraw-tiles.ts). */
	async updatePixelTile(tileX: number, tileY: number, season = 0): Promise<{ buffer: Buffer; updatedAt: Date }> {
		await ensurePaletteLoaded(this.prisma);
		return await this.renderTile(tileX, tileY, season, false);
	}

	/**
	 * Full render of one tile from the Pixel table under the tile row lock.
	 * Same row lock as the draws (audit D27): a background redraw used to
	 * read the rows, render and overwrite the PNG while a paint was drawing
	 * onto the old image, which lost that paint's pixels. With
	 * `onlyIfMissing`, an image that was stored while this render waited for
	 * the lock is returned as it is (audit P-11).
	 */
	private async renderTile(tileX: number, tileY: number, season: number, onlyIfMissing: boolean): Promise<{ buffer: Buffer; updatedAt: Date }> {
		const result = await this.prisma.$transaction(async (tx) => {
			const rows = await tx.$queryRaw<{ id: number; hasImage: unknown; ts: unknown }[]>(
				Prisma.sql`SELECT id, (imageData IS NOT NULL) AS hasImage, UNIX_TIMESTAMP(updatedAt) AS ts FROM Tile WHERE season = ${season} AND x = ${tileX} AND y = ${tileY} LIMIT 1 FOR UPDATE`
			);
			const row = rows[0];
			if (onlyIfMissing && row && Number(row.hasImage) === 1) {
				const stored = await tx.$queryRaw<{ imageData: Buffer }[]>(Prisma.sql`SELECT imageData FROM Tile WHERE id = ${row.id}`);
				return { buffer: Buffer.from(stored[0]!.imageData), updatedAt: PixelService.tileTimestamp(row.ts) ?? new Date(), rendered: false };
			}
			// Build the RGBA buffer and encode once (audit P-44): the canvas PNG
			// that the palette encoder decoded again carried the same pixels.
			const buffer = await this.quantizeRaw(await this.tileRgbaFromTable(tx, tileX, tileY, season));
			const updatedAt = await this.storeTileImage(tx, row?.id ?? null, buffer, { tileX, tileY, season });
			return { buffer, updatedAt, rendered: true };
		}, {
			timeout: 60_000
		});
		if (result.rendered) {
			// The zoomed-out pyramid above this tile is rebuilt on its next request (audit P6).
			await markOverviewDirty(this.prisma, season, tileX, tileY);
		}
		return { buffer: result.buffer, updatedAt: result.updatedAt };
	}

	/**
	 * RGBA of a whole tile from its Pixel rows: x, y and colorId only, read
	 * raw (audit P-11). Colour 0 and unknown colours stay transparent.
	 */
	private async tileRgbaFromTable(tx: Prisma.TransactionClient, tileX: number, tileY: number, season: number): Promise<Uint8ClampedArray> {
		const pixels = await tx.$queryRaw<{ x: number; y: number; colorId: number }[]>(
			Prisma.sql`SELECT x, y, colorId FROM Pixel WHERE season = ${season} AND tileX = ${tileX} AND tileY = ${tileY}`
		);
		// A running blind canvas stays empty (services/blind-canvas.ts).
		const hidden = season === 0 ? await hiddenPredicate(this.prisma, tileX, tileY) : null;
		const data = new Uint8ClampedArray(TILE_SIZE * TILE_SIZE * 4);
		for (const pixel of pixels) {
			const color = COLOR_PALETTE[pixel.colorId];
			if (!color) continue;
			if (pixel.colorId === 0) continue;
			if (hidden?.(pixel.x, pixel.y)) continue;

			const [r, g, b] = color.rgb;
			const index = (pixel.y * TILE_SIZE + pixel.x) * 4;
			data[index + 0] = r;
			data[index + 1] = g;
			data[index + 2] = b;
			data[index + 3] = 255;
		}
		return data;
	}

	/**
	 * Stores a tile PNG under the row lock of the caller: a raw UPDATE by id
	 * when the row exists (audit P-16), an upsert when it does not. Returns
	 * the new updatedAt (the tile ETag, audit B-20).
	 */
	private async storeTileImage(tx: Prisma.TransactionClient, tileId: number | null, buffer: Buffer, tile: { tileX: number; tileY: number; season: number }): Promise<Date> {
		if (tileId !== null) {
			const updatedAt = new Date();
			await tx.$executeRaw`UPDATE Tile SET imageData = ${buffer}, updatedAt = ${updatedAt} WHERE id = ${tileId}`;
			return updatedAt;
		}
		const { updatedAt } = await tx.tile.upsert({
			where: {
				season_x_y: {
					season: tile.season,
					x: tile.tileX,
					y: tile.tileY
				}
			},
			create: {
				season: tile.season,
				x: tile.tileX,
				y: tile.tileY,
				imageData: new Uint8Array(buffer)
			},
			update: {
				imageData: new Uint8Array(buffer)
			},
			select: { updatedAt: true }
		});
		return updatedAt;
	}

	/**
	 * Redraws these coordinates of one tile PNG with the colours the Pixel
	 * table holds for them now (audit B-8): two paints of one pixel can take
	 * the tile lock in the other order than they committed, and drawing the
	 * request's own colour then left the PNG on the older paint. A coordinate
	 * without a row is drawn transparent; the passed colorId is not used.
	 *
	 * Draws of one tile run one at a time per service, and coordinates that
	 * arrive while a draw runs go into the next draw together (audit P-3): N
	 * waiting paints cost one decode and one encode. The promise resolves
	 * when a draw that started after this call stored the image, and the
	 * overview pyramid above the tile is marked dirty.
	 */
	async drawPixelsToTile(pixels: { x: number; y: number; colorId: number }[], tileX: number, tileY: number, season = 0): Promise<void> {
		const key = `${season}/${tileX}/${tileY}`;
		let queue = this.tileDraws.get(key);
		if (!queue) {
			queue = { pending: new Map(), waiters: [], running: false };
			this.tileDraws.set(key, queue);
		}
		for (const pixel of pixels) {
			queue.pending.set(pixel.y * TILE_SIZE + pixel.x, { x: pixel.x, y: pixel.y });
		}
		const target = queue;
		const drawn = new Promise<void>((resolve, reject) => {
			target.waiters.push({ resolve, reject });
		});
		if (!queue.running) {
			queue.running = true;
			void this.runTileDraws(key, queue, tileX, tileY, season);
		}
		await drawn;
	}

	/** Runs the queued draws of one tile until none is left. Never rejects: each batch settles its own callers. */
	private async runTileDraws(key: string, queue: TileDrawQueue, tileX: number, tileY: number, season: number): Promise<void> {
		try {
			while (queue.waiters.length > 0) {
				const pixels = [...queue.pending.values()];
				const waiters = queue.waiters;
				queue.pending = new Map();
				queue.waiters = [];
				try {
					await this.drawTile(pixels, tileX, tileY, season);
				} catch (error) {
					for (const waiter of waiters) waiter.reject(error);
					continue;
				}
				await this.markOverviewSafely(tileX, tileY, season);
				for (const waiter of waiters) waiter.resolve();
			}
		} finally {
			queue.running = false;
			this.tileDraws.delete(key);
		}
	}

	/**
	 * One draw of a tile (audit P-3). The stored PNG is decoded, drawn and
	 * encoded WITHOUT the tile row lock. The lock is then held only to check
	 * that the stored image and the table colours of these coordinates are
	 * still the ones the draw used, and to store the new image. When
	 * something changed meanwhile (another process drew the tile, a redraw
	 * ran, a paint of these coordinates committed), the draw runs again under
	 * the lock, as before.
	 */
	private async drawTile(all: PixelCoord[], tileX: number, tileY: number, season: number): Promise<void> {
		// Pixels inside a running blind canvas are not drawn (services/blind-canvas.ts).
		const hidden = season === 0 ? await hiddenPredicate(this.prisma, tileX, tileY) : null;
		const pixels = hidden ? all.filter(p => !hidden(p.x, p.y)) : all;
		if (pixels.length === 0) return;
		const stored = await this.prisma.$queryRaw<{ imageData: Uint8Array | null }[]>(
			Prisma.sql`SELECT imageData FROM Tile WHERE season = ${season} AND x = ${tileX} AND y = ${tileY} LIMIT 1`
		);
		const base = stored[0]?.imageData ? Buffer.from(stored[0].imageData) : null;
		const data = base ? await decodeTileRgba(base) : null;
		if (base && data) {
			// The colours are read after the image: a paint that commits in
			// between is either in both reads or caught by the check below.
			const colors = await this.committedColors(this.prisma, pixels, tileX, tileY, season);
			drawCommittedColors(data, pixels, colors);
			const buffer = await this.quantizeRaw(data);
			const digest = sha256Hex(base);
			const written = await this.prisma.$transaction(async (tx) => {
				const rows = await tx.$queryRaw<{ id: number; digest: string | null }[]>(
					Prisma.sql`SELECT id, SHA2(imageData, 256) AS digest FROM Tile WHERE season = ${season} AND x = ${tileX} AND y = ${tileY} LIMIT 1 FOR UPDATE`
				);
				const row = rows[0];
				if (!row || row.digest !== digest) return false;
				// Read under the tile lock (audit B-8): the draw of any paint that
				// commits later takes the lock after this one.
				if (!sameColors(await this.committedColors(tx, pixels, tileX, tileY, season), colors, pixels)) return false;
				await this.storeTileImage(tx, row.id, buffer, { tileX, tileY, season });
				return true;
			});
			if (written) return;
		}
		await this.drawTileLocked(pixels, tileX, tileY, season);
	}

	/**
	 * A draw with every step under the tile row lock (the draw before audit
	 * P-3). A tile without a usable stored image is rendered from the table:
	 * drawing only these coordinates onto an empty image dropped every other
	 * pixel of a tile whose image had been reset (audit D28/B-10, P-11).
	 */
	private async drawTileLocked(all: PixelCoord[], tileX: number, tileY: number, season: number): Promise<void> {
		const hidden = season === 0 ? await hiddenPredicate(this.prisma, tileX, tileY) : null;
		const pixels = hidden ? all.filter(p => !hidden(p.x, p.y)) : all;
		await this.prisma.$transaction(async (tx) => {
			const rows = await tx.$queryRaw<{ id: number; imageData: Uint8Array | null }[]>(
				Prisma.sql`SELECT id, imageData FROM Tile WHERE season = ${season} AND x = ${tileX} AND y = ${tileY} LIMIT 1 FOR UPDATE`
			);
			const row = rows[0];
			let data = row?.imageData ? await decodeTileRgba(row.imageData) : null;
			if (data) {
				// Read under the tile lock (audit B-8).
				drawCommittedColors(data, pixels, await this.committedColors(tx, pixels, tileX, tileY, season));
			} else {
				data = await this.tileRgbaFromTable(tx, tileX, tileY, season);
			}
			await this.storeTileImage(tx, row?.id ?? null, await this.quantizeRaw(data), { tileX, tileY, season });
		}, {
			timeout: 60_000
		});
	}

	/** colorId per (y * TILE_SIZE + x) for the rows that exist at these coordinates. */
	private async committedColors(tx: Prisma.TransactionClient, pixels: PixelCoord[], tileX: number, tileY: number, season: number): Promise<Map<number, number>> {
		const colors = new Map<number, number>();
		for (let i = 0; i < pixels.length; i += DRAW_READ_BATCH) {
			const tuples = Prisma.join(pixels.slice(i, i + DRAW_READ_BATCH)
				.map(p => Prisma.sql`(${season}, ${tileX}, ${tileY}, ${p.x}, ${p.y})`));
			const rows = await tx.$queryRaw<{ x: number; y: number; colorId: number }[]>`
				SELECT x, y, colorId FROM Pixel WHERE (season, tileX, tileY, x, y) IN (${tuples})
			`;
			for (const row of rows) colors.set(row.y * TILE_SIZE + row.x, row.colorId);
		}
		return colors;
	}

	/** Palette PNG of an RGBA tile (the stored format of every tile). */
	private async quantizeRaw(data: Uint8ClampedArray): Promise<Buffer> {
		return await sharp(Buffer.from(data.buffer, data.byteOffset, data.byteLength), {
			raw: { width: TILE_SIZE, height: TILE_SIZE, channels: 4 }
		})
			.png(TILE_PNG_OPTIONS)
			.toBuffer();
	}

	/**
	 * The user columns a paint needs before its transaction (audit P-16,
	 * S-1). The paint route reads them once for its suspension checks and
	 * passes the row to paintPixels.
	 */
	async getPaintUser(userId: number): Promise<PaintUser | null> {
		return await this.prisma.user.findUnique({
			where: { id: userId },
			select: PAINT_USER_SELECT
		});
	}

	/**
	 * `paintUser`: the row of getPaintUser(account.userId) when the caller
	 * read it already; without it (or for another id) the row is read here.
	 */
	async paintPixels(account: { userId: number; ip: string; country?: string; }, input: PaintPixelsInput, season = 0, paintUser?: PaintUser): Promise<PaintPixelsResult> {
		const { userId } = account;
		const { tileX, tileY, colors, coords } = input;

		if (!colors || !coords || !Array.isArray(colors) || !Array.isArray(coords)) {
			throw new Error("Bad Request");
		}

		if (colors.length * 2 !== coords.length || colors.length > MAX_PIXELS_PER_REQUEST) {
			throw new Error("Bad Request");
		}

		const user = paintUser?.id === userId ? paintUser : await this.getPaintUser(userId);

		if (!user) {
			throw new Error("refresh");
		}

		// One entry per coordinate (audit B-5, owner decision Q8k): a
		// coordinate sent twice is charged and counted once. The LAST colour
		// wins, as before in the table and the PNG (the later value of the
		// multi-row upsert and the later draw won).
		const pixelsByCoord = new Map<number, { x: number; y: number; colorId: number; region?: Region | undefined }>();
		for (const [i, colorId] of colors.entries()) {
			const x = coords[i * 2];
			const y = coords[i * 2 + 1];
			if (x === undefined || y === undefined || x < 0 || x >= TILE_SIZE || y < 0 || y >= TILE_SIZE) {
				continue;
			}
			pixelsByCoord.set(y * TILE_SIZE + x, { x, y, colorId });
		}
		const validPixels = [...pixelsByCoord.values()];

		// Every pixel costs at least 0.9 charges, so a request the player can
		// never afford is refused before the per-pixel region lookups (D22).
		const chargeCeiling = Math.max(user.maxCharges, user.currentCharges) / 0.9;
		if (!isAdminRole(user.role) && validPixels.length > chargeCeiling + 1) {
			throw new Error("attempted to paint more pixels than there was charges.");
		}

		// Reject, never escalate: this used to CONVERT a timeout into a full
		// ban (pixel wipe + unconditional same-IP cascade) the moment a
		// timed-out player attempted one paint — which would also nuke anyone
		// sharing their IP. Suspended players are simply refused; they appeal
		// on the website.
		if (user.banned || user.timeoutUntil > new Date()) {
			throw new Error("banned");
		}

		let ban = await this.authService.getBan(account);
		if (ban?.reason === BanReason.IPList && await isVpnAllowed(this.prisma, userId)) {
			ban = await this.authService.getBan({ ...account, skipList: true });
		}
		if (ban) {
			if (BAN_ON_BANNED_IP) {
				// Recursive (audit X-11, owner decision Q7): the auto-ban writes no
				// BannedIP rows for the painter's other addresses and starts no
				// same-address cascade. The banned address already blocks painting.
				await this.userService.ban(userId, true, ban.reason, true);
				throw new Error("banned");
			}

			// A VPN or proxy address (the imported list, or Tor) is not a
			// suspension of the account: the player is told to turn it off.
			// The address of a banned player stays "banned".
			throw new Error(ban.reason === BanReason.IPList ? "vpn" : "banned");
		}

		// PAINT_AREA: the owner opened only some tiles. Admins are not bound.
		const area = isAdminRole(user.role) ? null : paintArea();
		if (area && !tileInPaintArea(area, tileX, tileY)) {
			throw new ValidationError("Painting is only open inside the marked area.");
		}

		// Colour clash (services/game-event.ts): inside its area a player paints
		// only the colours of their team, owned or not. Admins are not bound (clean-up).
		const clashRule = isAdminRole(user.role) ? null : await clashRuleFor(this.prisma, userId, tileX, tileY);
		if (clashRule) {
			const allowed = clashRule.colors;
			if (allowed === null) {
				throw new ValidationError("Join the colour clash to paint in its area.");
			}
			if (colors.some(colorId => !allowed.includes(colorId))) {
				throw new ValidationError("Only your team colours can be painted in the colour clash area.");
			}
		}

		// A colour-limited event (classic, hill, blind): only its colours
		// in its area, owned or not, the eraser included. Admins are not bound.
		const colorLimit = isAdminRole(user.role) ? null : await colorLimitFor(this.prisma, tileX, tileY);
		if (colorLimit && colors.some(colorId => !colorLimit.includes(colorId))) {
			throw new ValidationError("Only this event's colours can be painted in its area.");
		}

		// A premium colour outside 32 to 63 is owned through a UserColor row
		// (utils/colors.ts); the rows are read only when the request holds one.
		let ownedColors: ReadonlySet<number> | undefined;
		if (colors.some(colorId => colorIsPaid(colorId) && !colorUsesBitmap(colorId))) {
			const owned = await this.prisma.userColor.findMany({ where: { userId }, select: { colorId: true } });
			ownedColors = new Set(owned.map(row => row.colorId));
		}

		// A disabled or unknown colour is refused like one that is not owned.
		for (const colorId of colors) {
			// The event rules above already let only the event's colours through.
			if ((clashRule || colorLimit) && isPaintableColor(colorId)) continue;
			if (!checkColorUnlocked(colorId, user.extraColorsBitmap, ownedColors)) {
				throw new Error("attempted to paint with a colour that was not purchased.");
			}
		}

		const isClearingPixels = isAdminRole(user.role) && colors.every(id => id === 0);

		// One region lookup per coordinate (KD-tree): the index is awaited
		// once, then a synchronous loop (audit P-43).
		const regionAt = await this.regionService.regionLookup();
		for (const pixel of validPixels) {
			pixel.region = regionAt([tileX, tileY], [pixel.x, pixel.y]);
		}

		const painted = validPixels.length;
		if (painted === 0) {
			return { painted: 0 };
		}

		let totalChargeCost = 0;

		const flagsBitmap = user.flagsBitmap
			? WplaceBitMap.fromBase64(Buffer.from(user.flagsBitmap)
				.toString("base64"))
			: new WplaceBitMap();

		for (const pixel of validPixels) {
			totalChargeCost += pixel.region && flagsBitmap.get(pixel.region.flagId) ? 0.9 : 1;
		}

		// One transaction for the table side of the paint (audit D22/BUG-1,
		// D32, D-14): the charge check runs first under the user row lock, and
		// the Tile, Pixel, DeletedPixel and region-stats writes commit together
		// with it. A refused paint writes nothing. The PNG is drawn AFTER the
		// commit (below), so a crash between the two leaves the stored image
		// without these pixels until the tile is redrawn (audit B-9, B-10).
		const paintedAt = new Date();
		const clearBatchId = isClearingPixels ? randomUUID() : null;
		const clearExpiresAt = new Date(paintedAt.getTime() + PIXEL_APPEAL_DAYS * 24 * 60 * 60 * 1000);
		// Fixed row order: concurrent inserts on one tile then lock rows in the
		// same sequence (fewer deadlocks; the retry loop covers the rest).
		const values = [...validPixels]
			.sort((a, b) => a.y - b.y || a.x - b.x)
			.map(pixel => ({
				season,
				tileX,
				tileY,
				x: pixel.x,
				y: pixel.y,
				colorId: pixel.colorId,
				paintedBy: userId,
				paintedAt,
				regionCityId: pixel.region?.cityId,
				regionCountryId: pixel.region?.countryId
			}));
		const dbBatchSize = 500;

		const started = Date.now();
		for (let attempt = 1; ; attempt++) {
			try {
				// The event part of the recharge cooldown, read before the user
				// row is locked (audit P-16): it may need its own connection.
				const cooldownCapMs = isClearingPixels ? Number.POSITIVE_INFINITY : await effectiveCooldownMs(this.prisma, Number.POSITIVE_INFINITY);
				// Headquarters cashback (services/alliance-additions.ts): the
				// painted colours near the HQ of the painter's alliance, counted
				// before the user row is locked for the same reason.
				const hqAllianceId = !isClearingPixels && season === 0 ? user.allianceId : null;
				// The cities the alliance holds pay the same (services/region-claims.ts).
				const hq = hqAllianceId ? await hqPixelOf(this.prisma, hqAllianceId) : null;
				const held = hqAllianceId ? await heldCitiesOf(this.prisma, hqAllianceId) : null;
				const paybackPixels = held ? countPaybackPixels(hq, held, tileX, tileY, validPixels) : 0;
				// A top-level alliance earns double (services/alliance-levels.ts).
				const hqBonusPixels = paybackPixels > 0 ? paybackPixels * await paybackMultiplierOf(this.prisma, hqAllianceId!) : 0;
				await this.prisma.$transaction(async (tx) => {
					let allianceId: number | null = null;
					if (!isClearingPixels) {
						allianceId = await this.chargeForPaint(tx, userId, painted, totalChargeCost, cooldownCapMs);
					}

					// INSERT IGNORE: several players may create the same tile row at once.
					// updatedAt has no column default: without NOW(3) the row got the
					// zero date, which Prisma cannot read (audit D-12).
					await tx.$executeRaw(Prisma.sql`INSERT IGNORE INTO Tile (season, x, y, updatedAt) VALUES (${season}, ${tileX}, ${tileY}, NOW(3))`);

					if (clearBatchId) {
						// Admin erases go through the recycle bin (recoverable for the
						// appeal window). The summary row, the move and the painters'
						// debit commit together (audit B-1, B-6).
						await openDeletionBatch(tx, { batchId: clearBatchId, cause: "erase", deletedBy: userId, deletedAt: paintedAt, expiresAt: clearExpiresAt });
					}

					for (let i = 0; i < values.length; i += dbBatchSize) {
						const batch = values.slice(i, i + dbBatchSize);
						if (clearBatchId) {
							// Lock the rows first and move exactly those: a paint that
							// lands meanwhile is neither lost nor half-moved.
							const tuples = Prisma.join(batch.map(v =>
								Prisma.sql`(${v.season}, ${v.tileX}, ${v.tileY}, ${v.x}, ${v.y})`
							));
							const locked = await tx.$queryRaw<{ id: unknown }[]>`
								SELECT id FROM Pixel WHERE (season, tileX, tileY, x, y) IN (${tuples}) FOR UPDATE
							`;
							if (locked.length === 0) continue;
							const ids = Prisma.join(locked.map(row => Number(row.id)));
							await tx.$executeRaw`
								INSERT INTO DeletedPixel (batchId, season, tileX, tileY, x, y, colorId, paintedBy, paintedAt, regionCityId, regionCountryId, deletedBy, cause, deletedAt, expiresAt)
								SELECT ${clearBatchId}, season, tileX, tileY, x, y, colorId, paintedBy, paintedAt, regionCityId, regionCountryId, ${userId}, ${"erase"}, ${paintedAt}, ${clearExpiresAt}
								FROM Pixel
								WHERE id IN (${ids})
							`;
							await tx.$executeRaw`
								DELETE FROM Pixel
								WHERE id IN (${ids})
							`;
						} else {
							await tx.$executeRaw`
								INSERT INTO Pixel (season, tileX, tileY, x, y, colorId, paintedBy, paintedAt, regionCityId, regionCountryId)
								VALUES ${Prisma.join(batch.map(v =>
		Prisma.sql`(${v.season}, ${v.tileX}, ${v.tileY}, ${v.x}, ${v.y}, ${v.colorId}, ${v.paintedBy}, ${v.paintedAt}, ${v.regionCityId}, ${v.regionCountryId})`
	))}
								ON DUPLICATE KEY UPDATE
									colorId = VALUE(colorId),
									paintedBy = VALUE(paintedBy),
									paintedAt = VALUE(paintedAt),
									regionCityId = VALUE(regionCityId),
									regionCountryId = VALUE(regionCountryId)
							`;
						}
					}

					if (clearBatchId) {
						await settleWipeChunk(tx, clearBatchId, 0);
						await closeDeletionBatch(tx, clearBatchId);
					} else {
						// Region stats credit the painter only; an erase is not
						// painting (D32). Inside the paint transaction (audit D-14).
						await this.writeRegionStats(tx, userId, allianceId, validPixels);
						// Only for the alliance the locked user row is in.
						if (hqBonusPixels > 0 && allianceId !== null && allianceId === hqAllianceId) {
							await bookHqCashback(tx, userId, hqBonusPixels);
						}
					}

					if (allianceId) {
						// The alliance counter is the last statement (audit P-10): its
						// row lock is held until the commit only, not while the pixel
						// rows insert. A missing alliance row changes nothing, as before.
						await tx.$executeRaw`UPDATE Alliance SET pixelsPainted = pixelsPainted + ${painted}, updatedAt = ${new Date()} WHERE id = ${allianceId}`;
					}
				}, {
					maxWait: PAINT_TX_MAX_WAIT_MS,
					timeout: PAINT_TX_TIMEOUT_MS,
					isolationLevel: "ReadCommitted" // reduces lock contention
				});
				break;
			} catch (error) {
				const retryable = isRetryablePaintError(error);
				// Exponential backoff with jitter: 200, 400, 800, 1000 ms.
				const delay = Math.min(100 * Math.pow(2, attempt) + Math.random() * 50, 1000);
				if (retryable && attempt < PAINT_MAX_ATTEMPTS && Date.now() - started + delay < PAINT_RETRY_BUDGET_MS) {
					console.warn(`[PixelService] Retryable error on attempt ${attempt}/${PAINT_MAX_ATTEMPTS}: ${(error as Error).message}. Retrying in ${delay}ms`);
					await new Promise(resolve => setTimeout(resolve, delay));
					continue;
				}
				if (retryable) {
					console.error("[PixelService] Max retries exceeded:", error);
				}
				throw error;
			}
		}

		if (clearBatchId) {
			// Only the audit entry runs in the background (audit B-1).
			void (async () => {
				const image = await renderBinPreview(this.prisma, Prisma.sql`batchId = ${clearBatchId}`);
				await logModAction(this.prisma, {
					actorId: userId,
					action: "erase",
					details: { batchId: clearBatchId, pixels: painted, tileX, tileY },
					image
				});
			})()
				.catch(error => console.error(`[PixelService] erase ${clearBatchId}: audit entry failed:`, error));
		}

		await this.drawAfterPaint(validPixels, tileX, tileY, season);

		// Typed events: template scans and treasure spots (never fails the paint).
		if (season === 0) {
			await onPaintCommitted(this.prisma, userId, isAdminRole(user.role), tileX, tileY, validPixels);
		}

		return { painted };
	}

	/**
	 * Draws the committed paint onto the tile PNG. Each step has its own
	 * error handling (audit B-10): a failed overview mark never drops a
	 * correctly drawn image. A failed draw is tried once more; if it still
	 * fails, the stored PNG is dropped so the next read re-renders the tile
	 * from the table (audit D28/BUG-20). Every outcome marks the overview
	 * pyramid dirty: a successful draw marks it once per merged draw
	 * (drawPixelsToTile).
	 */
	private async drawAfterPaint(pixels: { x: number; y: number; colorId: number }[], tileX: number, tileY: number, season: number): Promise<void> {
		for (let attempt = 1; attempt <= TILE_DRAW_ATTEMPTS; attempt++) {
			try {
				await this.drawPixelsToTile(pixels, tileX, tileY, season);
				return;
			} catch (error) {
				console.error(`[PixelService] tile (${tileX}, ${tileY}) draw failed after paint (attempt ${attempt}/${TILE_DRAW_ATTEMPTS}):`, error);
				if (attempt < TILE_DRAW_ATTEMPTS) await new Promise(resolve => setTimeout(resolve, 100));
			}
		}
		try {
			await this.prisma.tile.updateMany({
				where: { season, x: tileX, y: tileY },
				data: { imageData: null }
			});
			console.error(`[PixelService] tile (${tileX}, ${tileY}): image reset for re-render`);
		} catch (error) {
			console.error(`[PixelService] tile (${tileX}, ${tileY}): image reset failed; the PNG misses the paint until the tile is redrawn:`, error);
		}
		await this.markOverviewSafely(tileX, tileY, season);
	}

	/** markOverviewDirty with its own error handling (audit B-10). */
	private async markOverviewSafely(tileX: number, tileY: number, season: number): Promise<void> {
		try {
			await markOverviewDirty(this.prisma, season, tileX, tileY);
		} catch (error) {
			console.error(`[PixelService] tile (${tileX}, ${tileY}): overview mark failed (the ${OVERVIEW_TTL_MS / 1000} s cache age limit refreshes it):`, error);
		}
	}

	/**
	 * Charge the player for one paint under a row lock: recharge, check,
	 * deduct, then pixel/level/droplet rewards. Runs inside the paint
	 * transaction so a refused paint writes nothing. Returns the alliance of
	 * the locked user row; paintPixels books the alliance counter last
	 * (audit P-10). `cooldownCapMs`: the event part of the cooldown,
	 * effectiveCooldownMs(prisma, Infinity), read before the transaction.
	 */
	private async chargeForPaint(tx: Prisma.TransactionClient, userId: number, painted: number, totalChargeCost: number, cooldownCapMs: number): Promise<number | null> {
		// The user row is the first lock of every paint (the alliance comes last).
		const rows = await tx.$queryRaw<{ id: number; currentCharges: number; maxCharges: number; pixelsPainted: number; level: number; droplets: number; chargesLastUpdatedAt: Date; chargesCooldownMs: number; emailVerified: boolean | number; discordUserId: string | null; extraColorsBitmap: number; allianceId: number | null; formLinked: bigint | number }[]>(
			// formLinked: an approved link form (services/link.ts) recharges like a verified email. The subquery takes no lock.
			Prisma.sql`SELECT id, currentCharges, maxCharges, pixelsPainted, level, droplets, chargesLastUpdatedAt, timeoutUntil, banned, chargesCooldownMs, emailVerified, discordUserId, extraColorsBitmap, allianceId, EXISTS (SELECT 1 FROM UserLink WHERE UserLink.userId = User.id) AS formLinked, ${liveStreakSql()} AS streakDays FROM User WHERE id = ${userId} LIMIT 1 FOR UPDATE`
		);
		const u = rows[0];
		if (!u) {
			throw new Error("refresh");
		}

		// Lower-cooldown events drop the effective recharge to 2s, never
		// slower than the player's own cooldown (same as effectiveCooldownMs).
		const currentCharges = calculateChargeRecharge(
			u.currentCharges,
			u.maxCharges,
			u.chargesLastUpdatedAt || new Date(),
			Math.min(cooldownCapMs, accountCooldownMs(u.chargesCooldownMs, Boolean(Number(u.emailVerified)) || Boolean(Number(u.formLinked)), u.discordUserId != null, Number((u as unknown as { streakDays: number | bigint }).streakDays))),
			u as unknown as ChargeSuspension
		);

		if (currentCharges < totalChargeCost) {
			throw new Error("attempted to paint more pixels than there was charges.");
		}

		const newCharges = Math.max(0, currentCharges - totalChargeCost);
		const newPixelsPainted = u.pixelsPainted + painted;
		const newLevel = calculateLevel(newPixelsPainted);

		// Only a level GAIN is rewarded (audit D31): after a pixel wipe the
		// recomputed level can be below the stored one, and that drop must
		// neither pay droplets nor shrink maxCharges. A restore raises the
		// stored level again without a reward (audit B-15, pixel-moderation.ts).
		const levelsGained = Math.max(0, Math.floor(newLevel) - Math.floor(u.level));
		const levelUpRewards = {
			droplets: levelsGained > 0 ? LEVEL_UP_DROPLETS_REWARD : 0,
			maxCharges: LEVEL_UP_MAX_CHARGES_REWARD * levelsGained
		};

		// One raw UPDATE (audit P-16): the Prisma update also read the row
		// back. updatedAt is set as the Prisma @updatedAt field did.
		const now = new Date();
		await tx.$executeRaw`
			UPDATE User SET
				currentCharges = ${newCharges},
				pixelsPainted = ${newPixelsPainted},
				level = ${newLevel},
				droplets = ${u.droplets + levelUpRewards.droplets + painted * PAINTED_DROPLETS_REWARD},
				maxCharges = ${u.maxCharges + levelUpRewards.maxCharges},
				chargesLastUpdatedAt = ${now},
				updatedAt = ${now}
			WHERE id = ${userId}
		`;

		return u.allianceId ?? null;
	}

	/**
	 * Day-bucketed region stats of one paint, in the paint transaction
	 * (audit D-14): one multi-row upsert, rows in a fixed order.
	 */
	private async writeRegionStats(tx: Prisma.TransactionClient, userId: number, allianceId: number | null, pixels: { region?: Region | undefined }[]): Promise<void> {
		// Sentinel 0 = no alliance / no region (audit D14): every key column
		// is NOT NULL since Batch 6, so the unique key is enforced and one
		// INSERT ... ON DUPLICATE KEY UPDATE per (region, day) is race-free.
		// UserRegionStatsDaily is no longer written (audit D15): it held the
		// same rows under the same key.
		const allianceKey = allianceId ?? 0;

		const regionStatsMap = new Map<string, { regionCityId: number; regionCountryId: number; count: number }>();

		for (const pixel of pixels) {
			const regionCityId = pixel.region?.cityId ?? 0;
			const regionCountryId = pixel.region?.countryId ?? 0;
			const key = `${regionCityId}-${regionCountryId}`;
			const existing = regionStatsMap.get(key);

			if (existing) {
				existing.count++;
			} else {
				regionStatsMap.set(key, { regionCityId, regionCountryId, count: 1 });
			}
		}

		const todayDate = dayBucket();
		const rows = [...regionStatsMap.values()]
			.sort((a, b) => a.regionCityId - b.regionCityId || a.regionCountryId - b.regionCountryId)
			.map(stats => Prisma.sql`(${userId}, ${stats.regionCityId}, ${stats.regionCountryId}, ${allianceKey}, ${todayDate}, ${stats.count}, NOW())`);
		await tx.$executeRaw`
			INSERT INTO UserRegionStats (userId, regionCityId, regionCountryId, allianceId, timePeriod, pixelsPainted, lastPaintedAt)
			VALUES ${Prisma.join(rows)}
			ON DUPLICATE KEY UPDATE
				pixelsPainted = pixelsPainted + VALUE(pixelsPainted),
				lastPaintedAt = NOW()
		`;
	}

	async updateUserRegionStatsForAllianceChange(userId: number, oldAllianceId: number | null, newAllianceId: number | null): Promise<void> {
		// 0 is the "no alliance" key in UserRegionStats. A default parameter
		// cannot replace this: the callers pass null, not undefined.
		const oldKey = oldAllianceId ?? 0;
		// Pixels count for an alliance only when painted in it: joining one
		// brings nothing in (missions, region claims and the period boards
		// would otherwise pay for pixels from before), and leaving one takes
		// that alliance's rows back to "no alliance".
		if (oldKey === 0 || oldKey === (newAllianceId ?? 0)) return;
		const newKey = 0;
		try {
			const existingStats = await this.prisma.userRegionStats.findMany({
				where: { userId, allianceId: oldKey }
			});

			// Each row on its own: the re-stamped row merges into an existing
			// row of the new alliance for the same region and day instead of
			// failing on the unique key (audit BUG-34i, D14).
			for (const stat of existingStats) {
				try {
					await this.prisma.$transaction([
						this.prisma.$executeRaw`
							INSERT INTO UserRegionStats (userId, regionCityId, regionCountryId, allianceId, timePeriod, pixelsPainted, lastPaintedAt)
							VALUES (${stat.userId}, ${stat.regionCityId}, ${stat.regionCountryId}, ${newKey}, ${stat.timePeriod}, ${stat.pixelsPainted}, ${stat.lastPaintedAt})
							ON DUPLICATE KEY UPDATE
								pixelsPainted = pixelsPainted + VALUES(pixelsPainted),
								lastPaintedAt = GREATEST(lastPaintedAt, VALUES(lastPaintedAt))
						`,
						this.prisma.$executeRaw`DELETE FROM UserRegionStats WHERE id = ${stat.id}`
					]);
				} catch (error) {
					console.error(`[PixelService] alliance re-stamp skipped for user ${stat.userId} (${stat.timePeriod.toISOString()}):`, error);
				}
			}
		} catch (error) {
			console.error("Error updating user region stats for alliance change:", error);
		}
	}
}

/**
 * The app's single PixelService (audit S17): routes and services used to
 * construct their own copies, each with its own timers and caches.
 */
export const pixelService = new PixelService(sharedPrisma);

