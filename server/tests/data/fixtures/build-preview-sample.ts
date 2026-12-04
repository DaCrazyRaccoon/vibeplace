/**
 * Generates the synthetic pre-upgrade data sample in the CURRENT schema
 * (audit X-31, owner answer Q18: the old sample held real player data).
 *
 *   npx tsx tests/data/fixtures/build-preview-sample.ts
 *
 * Output: preview-sample.sql (INSERTs only, one row per line) and
 * preview-sample.json (the expected numbers). Both come from one seeded
 * generator, so a second run writes the same bytes. The script reads no
 * database: the expected numbers are computed from the generated rows here,
 * and the tests compute them again with SQL after the restore.
 *
 * Everything is invented: players, names, IPs (documentation ranges),
 * emails (example.com / example.org), pictures (generated block avatars),
 * regions (invented names in the open ocean) and tiles. Every account has
 * the password FIXTURE_PASSWORD (constants.ts).
 */
import { writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { crc32 } from "node:zlib";
import type { RowChecksum, TileChecksum, UserChecksumRow } from "../checksums.js";
import type { PreviewSampleSidecar, SidecarLeaderboardRow, SidecarRegion, SidecarSamplePixel, SidecarUserDetail } from "../sidecar.js";
import { FIXTURE_EMAIL_KEY, FIXTURE_PASSWORD, PREVIEW_REFERENCE_TIME, PREVIEW_SAMPLE_SEED } from "./constants.js";
import {
	avatarDataUrl,
	bcryptHash,
	crc32Text,
	createRng,
	dayBucket,
	FixtureEmailCrypto,
	insertStatements,
	levelFor,
	nearestRegion,
	pixelLatLng,
	randomTime,
	renderTilePng,
	round6,
	strokeCells,
	town,
	type GeoRegion,
	type SqlValue,
	uuidFrom
} from "./synthetic.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT_SQL = path.join(HERE, "preview-sample.sql");
const OUT_JSON = path.join(HERE, "preview-sample.json");
const GENERATOR = "tests/data/fixtures/build-preview-sample.ts";

const REFERENCE = new Date(PREVIEW_REFERENCE_TIME);
const PAINT_FROM = new Date("2026-03-01T00:00:00.000Z");
const PAINT_TO = new Date("2026-08-31T22:00:00.000Z");
/** Paints before this day predate the region lookup: their Pixel rows carry no region. */
const REGIONS_FROM = new Date("2026-03-10T00:00:00.000Z");
/** Day the patch stopped writing UserRegionStatsDaily (audit D15); the table keeps older rows. */
const DAILY_STOPPED = new Date("2026-07-19T00:00:00.000Z");
const PIXEL_LIMIT = 5000;
const REGION_FILLER = 60;
/** The corner of the first sample tile that no stroke touches (the empty-pixel probe). */
const RESERVED_CORNER = 12;

const SAMPLE_TILES = [{ x: 600, y: 1100 }, { x: 601, y: 1100 }, { x: 600, y: 1101 }] as const;
/** Tiles with a stored PNG whose Pixel rows are not in the sample (as in a partial dump). */
const BLOB_ONLY_TILES = [{ x: 602, y: 1100 }, { x: 700, y: 900 }] as const;
const SOLO_TILE = BLOB_ONLY_TILES[1];
const ABSENT_TILE = { x: 5, y: 5 };

/** The plaintext of every generated email (the rows hold only ciphertext). */
const PLAINTEXT_EMAILS: Record<string, string> = {
	player1: "Player1@Example.com",
	player5: "player5@example.org"
};

/* ------------------------------------------------------------------ */
/* Model                                                              */
/* ------------------------------------------------------------------ */

interface UserRow {
	id: number;
	name: string;
	registrationIP: string | null;
	lastIP: string | null;
	discord: string | null;
	discordUserId: string | null;
	nickname: string | null;
	country: string;
	email: string | null;
	passwordHash: string;
	banned: boolean;
	verified: boolean;
	suspensionReason: string | null;
	timeoutUntil: Date;
	needsPhoneVerification: boolean;
	isCustomer: boolean;
	role: string;
	pixelsPainted: number;
	droplets: number;
	maxCharges: number;
	currentCharges: number;
	chargesCooldownMs: number;
	chargesLastUpdatedAt: Date;
	extraColorsBitmap: number;
	flagsBitmap: Buffer | null;
	equippedFlag: number;
	showLastPixel: boolean;
	picture: string | null;
	level: number;
	allianceId: number | null;
	allianceRole: string;
	allianceJoinedAt: Date | null;
	createdAt: Date;
	updatedAt: Date;
	emailHash: string | null;
	emailVerified: boolean;
	suspendedAt: Date | null;
	recoveryCodeHash: string | null;
	recoveryCodeEnc: string | null;
	bannedViaUserId: number | null;
}

const USER_COLUMNS = [
	"id", "name", "registrationIP", "lastIP", "discord", "discordUserId", "nickname", "country", "email", "passwordHash",
	"banned", "verified", "suspensionReason", "timeoutUntil", "needsPhoneVerification", "isCustomer", "role", "pixelsPainted",
	"droplets", "maxCharges", "currentCharges", "chargesCooldownMs", "chargesLastUpdatedAt", "extraColorsBitmap", "flagsBitmap",
	"equippedFlag", "showLastPixel", "picture", "level", "allianceId", "allianceRole", "allianceJoinedAt", "createdAt", "updatedAt",
	"emailHash", "emailVerified", "suspendedAt", "recoveryCodeHash", "recoveryCodeEnc", "bannedViaUserId"
] as const satisfies readonly (keyof UserRow)[];

interface UserSpec {
	name: string;
	role?: string;
	nickname?: string;
	pixels: number;
	droplets: number;
	maxCharges?: number;
	currentCharges?: number;
	chargesLastUpdatedAt?: Date;
	allianceId?: number;
	allianceRole?: string;
	picture?: boolean;
	favorites?: number;
	emailVerified?: boolean;
	recoveryCode?: string;
	discord?: string;
	discordUserId?: string;
	verified?: boolean;
	banned?: boolean;
	suspensionReason?: string;
	suspendedAt?: Date;
	timeoutUntil?: Date;
	bannedViaUserId?: number;
	equippedFlag?: number;
	extraColorsBitmap?: number;
	flags?: boolean;
	country?: string;
}

interface AllianceRow {
	id: number;
	name: string;
	description: string | null;
	hqLatitude: number | null;
	hqLongitude: number | null;
	pixelsPainted: number;
	createdAt: Date;
	updatedAt: Date;
}

interface PixelRow {
	id: number;
	season: number;
	tileX: number;
	tileY: number;
	x: number;
	y: number;
	colorId: number;
	paintedBy: number;
	regionCityId: number | null;
	regionCountryId: number | null;
	paintedAt: Date;
}

interface Stroke {
	tileX: number;
	tileY: number;
	painter: number;
	colorId: number;
	at: Date;
	cells: [number, number][];
}

interface StatRow {
	id: number;
	userId: number;
	cityId: number;
	countryId: number;
	allianceId: number;
	day: Date;
	pixelsPainted: number;
	lastPaintedAt: Date;
}

interface TileRow {
	id: number;
	x: number;
	y: number;
	png: Buffer;
	createdAt: Date;
	updatedAt: Date;
}

/* ------------------------------------------------------------------ */
/* Helpers                                                            */
/* ------------------------------------------------------------------ */

function at(iso: string): Date {
	return new Date(iso);
}

function toSidecarRegion(r: GeoRegion): SidecarRegion {
	return { id: r.id, cityId: r.cityId, name: r.name, number: r.number, countryId: r.countryId };
}

const NAME_HEADS = ["Amber", "Birch", "Cedar", "Dun", "Elder", "Fern", "Glen", "Hazel", "Iron", "Juniper", "Kestrel", "Linden", "Maple", "Nettle", "Oak", "Pine", "Quill", "Raven", "Stone", "Thorn", "Umber", "Vetch", "Willow", "Yarrow"] as const;
const NAME_TAILS = ["ford", "mere", "wick", "dale", "holt", "by", "stead", "ton", "field", "brook", "gate", "moor"] as const;

/* ------------------------------------------------------------------ */
/* Generation                                                         */
/* ------------------------------------------------------------------ */

async function generate() {
	const rng = createRng(PREVIEW_SAMPLE_SEED);
	const emailCrypto = new FixtureEmailCrypto(FIXTURE_EMAIL_KEY);
	const [tileA, tileB, tileC] = SAMPLE_TILES;
	const [tileD] = BLOB_ONLY_TILES;

	// --- Regions: invented towns in the open ocean around the sample tiles,
	// plus filler towns far away that nothing references.
	const BUSY_COUNTRY = 301;
	const cities: GeoRegion[] = [
		town(61, 9_100_001, "Amberford", BUSY_COUNTRY, tileA, 250, 250, 48_200),
		town(62, 9_100_002, "Birchmere", BUSY_COUNTRY, tileA, 760, 310, 21_950),
		town(63, 9_100_003, "Cedarwick", BUSY_COUNTRY, tileA, 520, 820, 9310),
		town(64, 9_100_004, "Dunmore", BUSY_COUNTRY, tileB, 300, 200, 15_400),
		town(65, 9_100_005, "Elderholt", BUSY_COUNTRY, tileB, 810, 690, 7020),
		town(66, 9_100_006, "Fernstead", BUSY_COUNTRY, tileC, 210, 480, 30_600),
		town(67, 9_100_007, "Glenbrook", BUSY_COUNTRY, tileC, 690, 610, 12_870),
		town(68, 9_100_008, "Hazelton", 302, tileD, 420, 380, 5540),
		town(69, 9_100_009, "Ironfield", 302, tileB, 120, 930, 3180),
		town(70, 9_100_010, "Lonecrest", 303, SOLO_TILE, 500, 500, 880)
	];
	const soloCity = cities.at(-1)!;
	const usedNames = new Set(cities.map(c => c.name));
	const fillers: GeoRegion[] = [];
	for (let id = 1; id <= REGION_FILLER; id++) {
		let name = `${rng.pick(NAME_HEADS)}${rng.pick(NAME_TAILS)}`;
		if (usedNames.has(name)) name = `${name} ${id}`;
		usedNames.add(name);
		fillers.push({
			id,
			cityId: 9_200_000 + id,
			name,
			number: rng.int(1, 3),
			countryId: 310 + (id % 7),
			latitude: round6(rng.float(-55, 55)),
			longitude: round6(rng.float(10, 170)),
			population: rng.int(200, 90_000)
		});
	}
	const regions = [...fillers, ...cities];

	// --- Alliances. Alliance 9 existed and was deleted; player1's early stats rows still name it.
	const alliances: AllianceRow[] = [
		{ id: 1, name: "Harbor Lights", description: "We paint the coast. New members welcome.", hqLatitude: cities[0]!.latitude, hqLongitude: cities[0]!.longitude, pixelsPainted: 71_650, createdAt: at("2026-03-02T09:15:00.000Z"), updatedAt: at("2026-08-31T21:40:12.345Z") },
		{ id: 2, name: "Quiet Meadow", description: "Slow painters — 静かな草原 🌾", hqLatitude: null, hqLongitude: null, pixelsPainted: 24_896, createdAt: at("2026-04-11T18:00:00.000Z"), updatedAt: at("2026-08-29T07:05:00.500Z") },
		{ id: 3, name: "Empty Crew", description: null, hqLatitude: null, hqLongitude: null, pixelsPainted: 0, createdAt: at("2026-08-20T12:00:00.000Z"), updatedAt: at("2026-08-20T12:00:00.000Z") }
	];
	const DELETED_ALLIANCE = 9;
	const PLAYER1_JOINED = at("2026-06-01T10:00:00.000Z");

	// --- Users. pixelsPainted is the lifetime counter; the sample holds only a part of those pixels.
	const specs: UserSpec[] = [
		{ name: "staffadmin", role: "admin", pixels: 120, droplets: 5000, maxCharges: 40, currentCharges: 12.5, chargesLastUpdatedAt: at("2026-08-01T00:00:00.000Z"), country: "XX" },
		{ name: "player1", nickname: "Harbor Painter", pixels: 48_210, droplets: 9120, maxCharges: 64, currentCharges: 17.25, allianceId: 1, allianceRole: "admin", picture: true, favorites: 3, emailVerified: true, recoveryCode: "ABCD-EFGH-JKMN-PQRS", verified: true, extraColorsBitmap: 5, flags: true },
		{ name: "modtester", role: "moderator", nickname: "Mod Tester", pixels: 950, droplets: 300 },
		{ name: "player2", nickname: "Second Brush", pixels: 31_877, droplets: 4410 },
		{ name: "player3", nickname: "Tide & Ink", pixels: 20_544, droplets: 2980, allianceId: 1, picture: true, favorites: 1, discord: "player3.art", discordUserId: "700000000000000003", equippedFlag: 12, verified: true },
		{ name: "player4", pixels: 15_020, droplets: 1500, allianceId: 2 },
		{ name: "player5", nickname: "Meadow Lead", pixels: 9876, droplets: 820, allianceId: 2, allianceRole: "admin", emailVerified: false, extraColorsBitmap: 1 },
		{ name: "player6", pixels: 4321, droplets: 410 },
		{ name: "rechargeuser", pixels: 2100, droplets: 90, maxCharges: 25, currentCharges: 3.5, chargesLastUpdatedAt: at("2026-08-20T08:00:00.000Z") },
		{ name: "banneduser", pixels: 3050, droplets: 12, banned: true, suspensionReason: "griefing", suspendedAt: at("2026-08-15T16:20:00.000Z") },
		{ name: "cascadeuser", pixels: 12, droplets: 0, banned: true, suspensionReason: "multi-accounting", suspendedAt: at("2026-08-15T16:20:01.000Z"), bannedViaUserId: 10 },
		{ name: "timeoutuser", pixels: 777, droplets: 60, suspensionReason: "spam", suspendedAt: at("2026-08-30T10:00:00.000Z"), timeoutUntil: at("2030-01-01T00:00:00.000Z") },
		{ name: "deleteduser", role: "deleted", pixels: 1500, droplets: 0 },
		{ name: "recoveryuser", pixels: 55, droplets: 1000, recoveryCode: "TUVW-XYZ2-3456-789A" },
		{ name: "newuser", nickname: "newuser", pixels: 0, droplets: 1000 },
		{ name: "player7", pixels: 640, droplets: 75, allianceId: 3 }
	];

	const users: UserRow[] = [];
	const favoriteRows: SqlValue[][] = [];
	const favoriteNames = ["Home", "Harbor mural", "", "Reef sketch"];
	for (const [index, spec] of specs.entries()) {
		const id = index + 1;
		const createdAt = new Date(at("2026-03-01T08:00:00.000Z")
			.getTime() + id * 3_600_000 + rng.int(0, 3_599_999));
		const email = PLAINTEXT_EMAILS[spec.name] ?? null;
		const user: UserRow = {
			id,
			name: spec.name,
			registrationIP: `198.51.100.${10 + id}`,
			lastIP: id % 4 === 0 ? `2001:db8::${(0x10 + id).toString(16)}` : `203.0.113.${20 + id}`,
			discord: spec.discord ?? null,
			discordUserId: spec.discordUserId ?? null,
			nickname: spec.nickname ?? null,
			country: spec.country ?? rng.pick(["AQ", "BV", "HM", "TF"]),
			email: email === null ? null : emailCrypto.encrypt(email, rng),
			passwordHash: bcryptHash(FIXTURE_PASSWORD, rng),
			banned: spec.banned ?? false,
			verified: spec.verified ?? false,
			suspensionReason: spec.suspensionReason ?? null,
			timeoutUntil: spec.timeoutUntil ?? createdAt,
			needsPhoneVerification: false,
			isCustomer: false,
			role: spec.role ?? "user",
			pixelsPainted: spec.pixels,
			droplets: spec.droplets,
			maxCharges: spec.maxCharges ?? 20 + 2 * Math.floor(levelFor(spec.pixels) - 1),
			currentCharges: spec.currentCharges ?? 20,
			chargesCooldownMs: 30_000,
			chargesLastUpdatedAt: spec.chargesLastUpdatedAt ?? at("2026-08-31T20:00:00.000Z"),
			extraColorsBitmap: spec.extraColorsBitmap ?? 0,
			flagsBitmap: spec.flags ? Buffer.from([0x00, 0x04, 0x00, 0x81]) : null,
			equippedFlag: spec.equippedFlag ?? 0,
			showLastPixel: id % 5 !== 0,
			picture: spec.picture ? await avatarDataUrl(rng) : null,
			level: levelFor(spec.pixels),
			allianceId: spec.allianceId ?? null,
			allianceRole: spec.allianceRole ?? "member",
			allianceJoinedAt: spec.allianceId === undefined ? null : (spec.name === "player1" ? PLAYER1_JOINED : new Date(createdAt.getTime() + 86_400_000)),
			createdAt,
			updatedAt: new Date(PAINT_TO.getTime() - id * 60_000),
			emailHash: email === null ? null : emailCrypto.hash(email),
			emailVerified: spec.emailVerified ?? false,
			suspendedAt: spec.suspendedAt ?? null,
			recoveryCodeHash: spec.recoveryCode ? bcryptHash(spec.recoveryCode.replaceAll("-", ""), rng) : null,
			recoveryCodeEnc: spec.recoveryCode ? emailCrypto.encrypt(spec.recoveryCode, rng) : null,
			bannedViaUserId: spec.bannedViaUserId ?? null
		};
		users.push(user);
		for (let i = 0; i < (spec.favorites ?? 0); i++) {
			const point = pixelLatLng(tileA.x + rng.int(0, 1), tileA.y + rng.int(0, 1), rng.int(0, 999), rng.int(0, 999));
			favoriteRows.push([favoriteRows.length + 1, id, favoriteNames[(id + i) % favoriteNames.length]!, round6(point.latitude), round6(point.longitude)]);
		}
	}
	const byName = new Map(users.map(u => [u.name, u]));
	const userId = (name: string) => byName.get(name)!.id;

	// --- Strokes over six months; player1 alone paints near Lonecrest, first
	// while in the deleted alliance 9, then in Harbor Lights.
	const painters = ["player1", "player1", "player1", "player2", "player2", "player3", "player3", "player4", "player5", "player6", "rechargeuser", "banneduser", "timeoutuser", "player7", "deleteduser", "staffadmin", "modtester"].map(userId);
	const makeStrokes = (tile: { x: number; y: number }, count: number, painterFor: () => number, from = PAINT_FROM, to = PAINT_TO): Stroke[] => {
		const out: Stroke[] = [];
		for (let i = 0; i < count; i++) {
			out.push({
				tileX: tile.x,
				tileY: tile.y,
				painter: painterFor(),
				colorId: rng.chance(0.07) ? rng.int(32, 63) : rng.int(1, 31),
				at: randomTime(rng, from, to),
				cells: strokeCells(rng, RESERVED_CORNER)
			});
		}
		return out;
	};
	const anyPainter = () => rng.pick(painters);
	const strokes: Stroke[] = [
		...SAMPLE_TILES.flatMap(tile => makeStrokes(tile, 34, anyPainter)),
		...makeStrokes(tileD, 24, anyPainter),
		...makeStrokes(SOLO_TILE, 6, () => userId("player1"), at("2026-04-01T00:00:00.000Z"), at("2026-05-30T00:00:00.000Z")),
		...makeStrokes(SOLO_TILE, 6, () => userId("player1"), at("2026-06-02T00:00:00.000Z"), PAINT_TO)
	].sort((a, b) => a.at.getTime() - b.at.getTime());

	// --- Paint in time order: every paint takes an auto-increment id (a repaint
	// too, as INSERT … ON DUPLICATE KEY UPDATE does) and credits the day stats.
	const pixelsByTile = new Map<string, Map<string, PixelRow>>();
	const statByKey = new Map<string, StatRow>();
	let nextPixelId = 5_000_001;
	for (const stroke of strokes) {
		nextPixelId += rng.int(0, 400); // paints on tiles outside the sample
		const tileKey = `${stroke.tileX}/${stroke.tileY}`;
		const tilePixels = pixelsByTile.get(tileKey) ?? new Map<string, PixelRow>();
		pixelsByTile.set(tileKey, tilePixels);
		const painter = users[stroke.painter - 1]!;
		for (const [index, [x, y]] of stroke.cells.entries()) {
			const paintedAt = new Date(stroke.at.getTime() + index * 250);
			const city = paintedAt < REGIONS_FROM ? null : nearestRegion(regions, stroke.tileX, stroke.tileY, x, y);
			const id = nextPixelId++;
			const change = { colorId: stroke.colorId, paintedBy: painter.id, paintedAt, regionCityId: city?.cityId ?? null, regionCountryId: city?.countryId ?? null };
			const existing = tilePixels.get(`${x},${y}`);
			if (existing) {
				Object.assign(existing, change);
			} else {
				tilePixels.set(`${x},${y}`, { id, season: 0, tileX: stroke.tileX, tileY: stroke.tileY, x, y, ...change });
			}
			const allianceId = painter.name === "player1" && paintedAt < PLAYER1_JOINED ? DELETED_ALLIANCE : painter.allianceId ?? 0;
			const day = dayBucket(paintedAt);
			const statKey = `${painter.id}|${city?.cityId ?? 0}|${city?.countryId ?? 0}|${allianceId}|${day.getTime()}`;
			const row = statByKey.get(statKey);
			if (row) {
				row.pixelsPainted++;
				if (paintedAt > row.lastPaintedAt) row.lastPaintedAt = paintedAt;
			} else {
				statByKey.set(statKey, { id: statByKey.size + 1, userId: painter.id, cityId: city?.cityId ?? 0, countryId: city?.countryId ?? 0, allianceId, day, pixelsPainted: 1, lastPaintedAt: paintedAt });
			}
		}
	}

	const sampleKeys = new Set(SAMPLE_TILES.map(t => `${t.x}/${t.y}`));
	const pixels: PixelRow[] = [...pixelsByTile.entries()]
		.filter(([key]) => sampleKeys.has(key))
		.flatMap(([, rows]) => [...rows.values()])
		.sort((a, b) => a.id - b.id);
	if (pixels.length > PIXEL_LIMIT) throw new Error(`The sample has ${pixels.length} pixels; the limit is ${PIXEL_LIMIT}`);

	// --- Tiles: a real PNG of every painted tile, drawn from its final pixels.
	const tiles: TileRow[] = [];
	for (const [index, tile] of [...SAMPLE_TILES, ...BLOB_ONLY_TILES].entries()) {
		const rows = [...(pixelsByTile.get(`${tile.x}/${tile.y}`)?.values() ?? [])];
		if (rows.length === 0) throw new Error(`No pixels on tile ${tile.x}/${tile.y}`);
		const times = rows.map(r => r.paintedAt.getTime());
		tiles.push({ id: 101 + index * 7, x: tile.x, y: tile.y, png: await renderTilePng(rows), createdAt: new Date(Math.min(...times)), updatedAt: new Date(Math.max(...times)) });
	}

	// --- Stats tables. UserRegionStatsDaily keeps only the days before the patch stopped writing it.
	const stats = [...statByKey.values()].sort((a, b) => a.id - b.id);
	const daily = stats.filter(s => s.day < DAILY_STOPPED)
		.map((s, i) => ({ ...s, id: i + 1 }));

	const cityTotals = new Map<number, number>();
	const countryTotals = new Map<number, number>();
	for (const row of stats) {
		cityTotals.set(row.cityId, (cityTotals.get(row.cityId) ?? 0) + row.pixelsPainted);
		countryTotals.set(row.countryId, (countryTotals.get(row.countryId) ?? 0) + row.pixelsPainted);
	}
	for (const city of cities) {
		if (!cityTotals.get(city.cityId)) throw new Error(`Town ${city.name} has no stats; move it or change the seed`);
	}
	const soloPainters = new Set(stats.filter(s => s.cityId === soloCity.cityId)
		.map(s => s.userId));
	if (soloPainters.size !== 1 || !soloPainters.has(userId("player1"))) throw new Error("Only player1 may paint near Lonecrest");

	// --- LeaderboardView: the cache rows the warm-up writes (no regionId since Batch 6).
	// region all-time holds every city total, the cityId-0 fallback included.
	const view: SidecarLeaderboardRow[] = [];
	const addBoard = (type: string, mode: string, entries: [number, number][]) => {
		const sorted = [...entries].sort((a, b) => b[1] - a[1] || a[0] - b[0]);
		for (const [rank, [entityId, pixelsPainted]] of sorted.entries()) {
			view.push({ id: view.length + 1, type, mode, entityId, rank: rank + 1, pixelsPainted });
		}
	};
	addBoard("player", "today", [[userId("player1"), 120], [userId("player2"), 64], [userId("player4"), 20]]);
	addBoard("player", "week", [[userId("player1"), 910], [userId("player3"), 400], [userId("player5"), 150]]);
	addBoard("player", "month", [[userId("player1"), 3200], [userId("player2"), 2100], [userId("player3"), 900], [userId("player6"), 30]]);
	addBoard("alliance", "today", [[1, 140], [2, 22]]);
	addBoard("alliance", "week", [[1, 1300], [2, 160]]);
	addBoard("country", "all-time", [...countryTotals.entries()].filter(([id]) => id > 0));
	addBoard("country", "today", [[BUSY_COUNTRY, 150]]);
	addBoard("region", "all-time", [...cityTotals.entries()]);
	addBoard("region", "today", [[cities[0]!.cityId, 40], [cities[3]!.cityId, 12]]);
	addBoard("region", "week", [[cities[1]!.cityId, 300], [cities[0]!.cityId, 250], [cities[5]!.cityId, 20]]);
	addBoard("region", "month", [[cities[0]!.cityId, 1800], [cities[1]!.cityId, 950], [cities[6]!.cityId, 400], [cities[7]!.cityId, 35]]);

	const allianceInvite = { id: uuidFrom(rng), allianceId: 1, createdAt: at("2026-08-10T14:00:00.000Z") };

	return { users, alliances, allianceInvite, favoriteRows, tiles, regions, soloCity, pixels, stats, daily, view, busyCountry: BUSY_COUNTRY, byName };
}

type Generated = Awaited<ReturnType<typeof generate>>;

/* ------------------------------------------------------------------ */
/* Output                                                             */
/* ------------------------------------------------------------------ */

function sqlFile(data: Generated): string {
	const { users, alliances, allianceInvite, favoriteRows, tiles, regions, pixels, stats, daily, view } = data;
	const viewUpdated = new Date(REFERENCE.getTime() - 60_000);
	const header = [
		"-- openplace SYNTHETIC pre-upgrade data sample, current schema (tests/data/fixtures/preview-sample.sql)",
		`-- Generated by ${GENERATOR} (seed ${PREVIEW_SAMPLE_SEED}). Every row is invented; nothing comes from a real database.`,
		"-- Every account has the password FIXTURE_PASSWORD (constants.ts). Emails are enc:v1 ciphertext under FIXTURE_EMAIL_KEY.",
		"-- Expected numbers: preview-sample.json. Regenerate with the script; do not edit by hand.",
		""
	].join("\n");
	return header + [
		insertStatements("Alliance", ["id", "name", "description", "hqLatitude", "hqLongitude", "pixelsPainted", "createdAt", "updatedAt"],
			alliances.map(a => [a.id, a.name, a.description, a.hqLatitude, a.hqLongitude, a.pixelsPainted, a.createdAt, a.updatedAt])),
		insertStatements("AllianceInvite", ["id", "allianceId", "createdAt"], [[allianceInvite.id, allianceInvite.allianceId, allianceInvite.createdAt]]),
		insertStatements("User", USER_COLUMNS, users.map(u => USER_COLUMNS.map(c => u[c]))),
		insertStatements("FavoriteLocation", ["id", "userId", "name", "latitude", "longitude"], favoriteRows),
		insertStatements("Tile", ["id", "season", "x", "y", "imageData", "createdAt", "updatedAt"],
			tiles.map(t => [t.id, 0, t.x, t.y, t.png, t.createdAt, t.updatedAt])),
		insertStatements("Region", ["id", "cityId", "name", "number", "countryId", "latitude", "longitude", "population"],
			regions.map(r => [r.id, r.cityId, r.name, r.number, r.countryId, r.latitude, r.longitude, r.population])),
		insertStatements("Pixel", ["id", "season", "tileX", "tileY", "x", "y", "colorId", "paintedBy", "regionCityId", "regionCountryId", "paintedAt"],
			pixels.map(p => [p.id, p.season, p.tileX, p.tileY, p.x, p.y, p.colorId, p.paintedBy, p.regionCityId, p.regionCountryId, p.paintedAt])),
		insertStatements("UserRegionStats", ["id", "userId", "regionCityId", "regionCountryId", "allianceId", "timePeriod", "pixelsPainted", "lastPaintedAt"],
			stats.map(s => [s.id, s.userId, s.cityId, s.countryId, s.allianceId, s.day, s.pixelsPainted, s.lastPaintedAt])),
		// The legacy daily table keeps upstream's NULL keys.
		insertStatements("UserRegionStatsDaily", ["id", "userId", "regionCityId", "regionCountryId", "allianceId", "date", "pixelsPainted", "lastPaintedAt"],
			daily.map(s => [s.id, s.userId, s.cityId || null, s.countryId || null, s.allianceId || null, s.day, s.pixelsPainted, s.lastPaintedAt])),
		insertStatements("LeaderboardView", ["id", "type", "mode", "entityId", "rank", "pixelsPainted", "lastUpdated"],
			view.map(v => [v.id, v.type, v.mode, v.entityId, v.rank, v.pixelsPainted, viewUpdated]))
	].join("");
}

function sidecarOf(data: Generated): PreviewSampleSidecar {
	const { users, alliances, tiles, regions, soloCity, pixels, stats, daily, view, byName } = data;
	const regionByCity = new Map(regions.map(r => [r.cityId, r]));
	const allianceById = new Map(alliances.map(a => [a.id, a]));
	const userById = new Map(users.map(u => [u.id, u]));
	const [tileA, tileB, tileC] = SAMPLE_TILES;

	// Pixel checksum: SUM(CRC32(CONCAT_WS('|', id, tileX, tileY, x, y, colorId, paintedBy))).
	let crcSum = 0n;
	for (const p of pixels) crcSum += BigInt(crc32Text([p.id, p.tileX, p.tileY, p.x, p.y, p.colorId, p.paintedBy].join("|")));
	const pixelSummary: RowChecksum = { count: pixels.length, crcSum: crcSum.toString(), minId: pixels[0]!.id, maxId: pixels.at(-1)!.id };

	const perTile = new Map<string, { tileX: number; tileY: number; count: number; cities: Set<number> }>();
	for (const p of pixels) {
		const key = `${p.tileX}/${p.tileY}`;
		const entry = perTile.get(key) ?? { tileX: p.tileX, tileY: p.tileY, count: 0, cities: new Set<number>() };
		entry.count++;
		if (p.regionCityId !== null) entry.cities.add(p.regionCityId);
		perTile.set(key, entry);
	}
	const pixelsPerTile = [...perTile.values()]
		.sort((a, b) => a.tileX - b.tileX || a.tileY - b.tileY)
		.map(t => ({ tileX: t.tileX, tileY: t.tileY, count: t.count, cities: t.cities.size }));

	const tileSummary: TileChecksum[] = [...tiles]
		.sort((a, b) => a.x - b.x || a.y - b.y)
		.map(t => ({ id: t.id, season: 0, x: t.x, y: t.y, length: t.png.length, crc32: crc32(t.png), updatedAt: t.updatedAt.toISOString() }));

	const userSummary: UserChecksumRow[] = users.map(u => ({ id: u.id, name: u.name, droplets: u.droplets, pixelsPainted: u.pixelsPainted, level: u.level, role: u.role }));
	const favoritesPerUser = new Map<number, number>();
	for (const row of data.favoriteRows) favoritesPerUser.set(row[1] as number, (favoritesPerUser.get(row[1] as number) ?? 0) + 1);
	const userDetails: SidecarUserDetail[] = users.map(u => ({
		id: u.id,
		nickname: u.nickname,
		banned: u.banned,
		verified: u.verified,
		allianceId: u.allianceId,
		allianceRole: u.allianceRole,
		favoriteLocations: favoritesPerUser.get(u.id) ?? 0,
		currentCharges: u.currentCharges,
		maxCharges: u.maxCharges,
		emailVerified: u.emailVerified,
		hasEmail: u.email !== null,
		pictureLength: u.picture?.length ?? 0,
		equippedFlag: u.equippedFlag,
		discord: u.discord,
		discordUserId: u.discordUserId,
		extraColorsBitmap: u.extraColorsBitmap
	}));

	const pixelRegionCityIds = [...new Set(pixels.map(p => p.regionCityId)
		.filter((id): id is number => id !== null))].sort((a, b) => a - b);
	const referenced = new Set<number>([
		...pixelRegionCityIds,
		...stats.map(s => s.cityId),
		...daily.map(s => s.cityId),
		...view.filter(v => v.type === "region")
			.map(v => v.entityId)
	]);
	const referencedRegions = regions.filter(r => referenced.has(r.cityId))
		.sort((a, b) => a.id - b.id)
		.map(toSidecarRegion);

	const samplePixel = (p: PixelRow): SidecarSamplePixel => {
		const painter = userById.get(p.paintedBy)!;
		const city = p.regionCityId === null ? null : regionByCity.get(p.regionCityId) ?? null;
		return {
			id: p.id,
			season: p.season,
			tileX: p.tileX,
			tileY: p.tileY,
			x: p.x,
			y: p.y,
			colorId: p.colorId,
			paintedBy: p.paintedBy,
			regionCityId: p.regionCityId,
			regionCountryId: p.regionCountryId,
			paintedAt: p.paintedAt.toISOString(),
			painterName: painter.name,
			painterNickname: painter.nickname,
			painterBanned: painter.banned,
			painterVerified: painter.verified,
			painterEquippedFlag: painter.equippedFlag,
			painterDiscord: painter.discord,
			painterDiscordUserId: painter.discordUserId,
			painterHasPicture: painter.picture !== null,
			painterAllianceId: painter.allianceId,
			allianceName: painter.allianceId === null ? null : allianceById.get(painter.allianceId)?.name ?? null,
			regionId: city?.id ?? null,
			regionName: city?.name ?? null,
			regionNumber: city?.number ?? null
		};
	};
	// Three sample pixels with different painters: a picture and an alliance, a Discord link, neither.
	const onTile = (tile: { x: number; y: number }, painter: string) => pixels.filter(p => p.tileX === tile.x && p.tileY === tile.y && p.paintedBy === byName.get(painter)!.id && p.regionCityId !== null);
	const picks = [onTile(tileA, "player1")[0], onTile(tileB, "player3")[0], onTile(tileC, "player2").at(-1)];
	if (picks.includes(undefined)) throw new Error("A sample painter has no pixel on its tile; change the seed");

	if (pixels.some(p => p.tileX === tileA.x && p.tileY === tileA.y && p.x === 0 && p.y === 0)) throw new Error("The empty-pixel probe is painted");
	if (tiles.some(t => t.x === ABSENT_TILE.x && t.y === ABSENT_TILE.y)) throw new Error("The absent tile exists");

	const emails: Record<string, string> = {};
	for (const [name, email] of Object.entries(PLAINTEXT_EMAILS)) emails[name] = FixtureEmailCrypto.normalize(email);

	return {
		source: { kind: "synthetic", generator: GENERATOR, seed: PREVIEW_SAMPLE_SEED, referenceTime: REFERENCE.toISOString() },
		sample: {
			tiles: SAMPLE_TILES.map(t => ({ x: t.x, y: t.y })),
			pixelsWhere: SAMPLE_TILES.map(t => `(tileX=${t.x} AND tileY=${t.y})`)
				.join(" OR "),
			pixelLimit: PIXEL_LIMIT,
			regionFiller: REGION_FILLER
		},
		tables: {
			Alliance: alliances.length,
			AllianceInvite: 1,
			User: users.length,
			FavoriteLocation: data.favoriteRows.length,
			Tile: tiles.length,
			UserRegionStats: stats.length,
			UserRegionStatsDaily: daily.length,
			LeaderboardView: view.length,
			Region: regions.length,
			Pixel: pixels.length
		},
		pixels: pixelSummary,
		pixelsPerTile,
		tiles: tileSummary,
		users: userSummary,
		userDetails,
		alliances: alliances.map(a => ({ id: a.id, name: a.name, pixelsPainted: a.pixelsPainted })),
		leaderboardView: view,
		regions: referencedRegions,
		pixelRegionCityIds,
		samplePixels: picks.map(p => samplePixel(p!)),
		stats: {
			userRegionStats: stats.length,
			userRegionStatsDaily: daily.length,
			orphanAllianceStatsRows: stats.filter(s => s.allianceId > 0 && !allianceById.has(s.allianceId)).length,
			zeroCityStatsRows: stats.filter(s => s.cityId === 0).length
		},
		facts: {
			password: FIXTURE_PASSWORD,
			emailKey: FIXTURE_EMAIL_KEY,
			emails,
			rechargeUser: "rechargeuser",
			soloCity: toSidecarRegion(soloCity),
			busyCountryId: data.busyCountry,
			emptyPixel: { tileX: tileA.x, tileY: tileA.y, x: 0, y: 0, region: toSidecarRegion(nearestRegion(regions, tileA.x, tileA.y, 0, 0)) },
			absentTile: ABSENT_TILE
		}
	};
}

async function main(): Promise<void> {
	const data = await generate();
	const sql = sqlFile(data);
	const sidecar = sidecarOf(data);
	writeFileSync(OUT_SQL, sql);
	writeFileSync(OUT_JSON, `${JSON.stringify(sidecar, null, "\t")}\n`);
	console.log(`[build-preview-sample] wrote ${OUT_SQL} (${Buffer.byteLength(sql)} bytes) and ${OUT_JSON}`);
	console.log(`[build-preview-sample] tables: ${JSON.stringify(sidecar.tables)}`);
}

main()
	.catch((error) => {
		console.error(error);
		process.exit(1);
	});
