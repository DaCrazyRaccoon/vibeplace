/**
 * Generates the synthetic data sample of an UPSTREAM openplace database
 * (openplaceteam/openplace 8918adc, the 28 upstream migrations) for the
 * upgrade compatibility test (tests/data/upgrade-compat.test.ts, audit T-3).
 *
 *   npx tsx tests/data/fixtures/build-upstream-sample.ts
 *
 * Output: upstream-sample.sql (INSERTs only, one row per line, upstream
 * columns only). The shape follows the upstream-transfer rehearsal of the
 * audit (Section 6d): the -1/-2 sentinel users of `npm run setup`, names
 * that upstream let several accounts share (carol / carol / Carol,
 * dave / dave), banned and timed-out players, two plaintext emails (upstream
 * never encrypted them), alliances, tiles with real PNGs, pixels with and
 * without a region, UserRegionStats with NULL keys and first-of-day race
 * duplicates, the daily copy, LeaderboardView rows with regionId NULL,
 * notifications with 4-byte characters, tickets, notes, IPv4/IPv6 bans,
 * sessions, a reset token and profile pictures.
 *
 * Everything is invented (documentation IP ranges, example.* emails,
 * generated avatars, invented towns in the open ocean). Every account has the
 * password FIXTURE_PASSWORD (constants.ts). Same seed, same bytes.
 */
import { writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { FIXTURE_PASSWORD, UPSTREAM_SAMPLE_SEED } from "./constants.js";
import {
	avatarDataUrl,
	bcryptHash,
	createRng,
	dayBucket,
	insertStatements,
	jpegBytes,
	levelFor,
	nearestRegion,
	randomTime,
	renderTilePng,
	strokeCells,
	town,
	type GeoRegion,
	type SqlValue,
	uuidFrom
} from "./synthetic.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT_SQL = path.join(HERE, "upstream-sample.sql");
const GENERATOR = "tests/data/fixtures/build-upstream-sample.ts";

const PAINT_FROM = new Date("2025-11-01T00:00:00.000Z");
const PAINT_TO = new Date("2026-02-28T20:00:00.000Z");
/** Paints before this day predate the region lookup (Pixel region NULL, stats keys NULL). */
const REGIONS_FROM = new Date("2025-11-15T00:00:00.000Z");
const TILES = [{ x: 800, y: 1200 }, { x: 801, y: 1200 }] as const;
/** A Tile row without an image and without pixels (upstream creates the row before it draws). */
const EMPTY_TILE = { x: 0, y: 0 };
const PLAYERS = 40;

function at(iso: string): Date {
	return new Date(iso);
}

async function main(): Promise<void> {
	const rng = createRng(UPSTREAM_SAMPLE_SEED);
	const [tile1, tile2] = TILES;

	// --- Regions: four invented towns around the tiles, one far away.
	const regions: GeoRegion[] = [
		town(1, 9_300_001, "Saltmarsh", 401, tile1, 300, 300, 12_000),
		town(2, 9_300_002, "Gullrock", 401, tile1, 700, 750, 4500),
		town(3, 9_300_003, "Driftwood Bay", 402, tile2, 400, 500, 8100),
		town(4, 9_300_004, "Kelp Harbor", 402, tile2, 850, 150, 2300),
		{ id: 5, cityId: 9_300_005, name: "Farshore", number: 2, countryId: 403, latitude: 45.5, longitude: 120.25, population: 700 }
	];

	// --- Alliances.
	const alliances: SqlValue[][] = [
		[1, "Night Owls", "d".repeat(191), regions[0]!.latitude, regions[0]!.longitude, 5000, at("2025-10-11T00:00:00.000Z"), at("2026-01-01T00:00:00.000Z")],
		[2, "Morning Larks", null, null, null, 12, at("2025-10-12T00:00:00.000Z"), at("2026-01-01T00:00:00.000Z")]
	];

	// --- Users: the sentinels of `npm run setup`, 40 players, two bystanders.
	const userColumns = [
		"id", "name", "discord", "country", "email", "passwordHash", "banned", "timeoutUntil", "needsPhoneVerification", "isCustomer", "role",
		"pixelsPainted", "droplets", "maxCharges", "currentCharges", "chargesCooldownMs", "chargesLastUpdatedAt", "extraColorsBitmap", "flagsBitmap",
		"equippedFlag", "showLastPixel", "picture", "level", "allianceId", "allianceRole", "createdAt", "updatedAt", "lastIP", "registrationIP",
		"suspensionReason", "allianceJoinedAt", "nickname", "discordUserId", "verified"
	];
	const sentinelTime = at("2025-10-05T00:00:00.000Z");
	const users: SqlValue[][] = [-1, -2].map(id => [
		id, id === -1 ? "System" : "Deleted Account", null, "XX", null, "", true, sentinelTime, false, false, "user",
		0, 0, 20, 20, 30_000, sentinelTime, 0, null, 0, true, null, 1, null, "member", sentinelTime, sentinelTime, null, null,
		null, null, null, null, false
	]);
	const duplicateNames: Record<number, string> = { 5: "carol", 6: "carol", 7: "Carol", 8: "dave", 9: "dave" };
	const emails: Record<number, string> = { 1: "Alice@Example.com", 2: "bob@example.org" };
	const banned = new Set([6, 12, 13]);
	for (let id = 1; id <= PLAYERS; id++) {
		const pixels = id * 137;
		const allianceId = id <= 10 ? 1 : (id <= 15 ? 2 : null);
		const picture = id === 3 || id === 11 ? await avatarDataUrl(rng, 64) : null;
		users.push([
			id,
			duplicateNames[id] ?? `player${id}`,
			id % 7 === 0 ? `disc${id}` : null,
			id % 3 === 0 ? "AQ" : "BV",
			emails[id] ?? null,
			bcryptHash(FIXTURE_PASSWORD, rng),
			banned.has(id),
			id === 14 ? at("2030-01-01T00:00:00.000Z") : at("2025-10-06T00:00:00.000Z"),
			false,
			false,
			id === 1 ? "admin" : (id === 2 ? "moderator" : "user"),
			pixels,
			id * 11,
			20 + id,
			3.5 + id / 10,
			30_000,
			at("2026-01-01T10:00:00.123Z"),
			id % 4,
			id % 5 === 0 ? Buffer.alloc(30, 0xA5) : null,
			id % 3,
			id % 2 === 1,
			picture,
			levelFor(pixels),
			allianceId,
			id === 1 || id === 11 ? "admin" : "member",
			new Date(at("2025-10-10T12:00:00.000Z")
				.getTime() + id * 60_000),
			at("2026-02-02T02:02:02.222Z"),
			id % 4 === 0 ? `2001:db8::${id.toString(16)}` : `203.0.113.${id}`,
			`198.51.100.${id}`,
			banned.has(id) ? "griefing" : null,
			allianceId === null ? null : at("2025-11-01T00:00:00.000Z"),
			id % 2 === 0 ? `Nick & <${id}>` : null,
			id % 7 === 0 || id === 5 ? `80000000000000${String(id).padStart(4, "0")}` : null,
			id % 2 === 1
		]);
	}
	// Two plain players on the ids that the dedupe rollback.sql names (audit D-2).
	for (const id of [3544, 10_153]) {
		users.push([
			id, `bystander${id}`, null, "HM", null, bcryptHash(FIXTURE_PASSWORD, rng), false, at("2026-01-01T00:00:00.000Z"), false, false, "user",
			id === 3544 ? 5 : 6, 0, 20, 20, 30_000, at("2026-01-01T00:00:00.000Z"), 0, null, 0, true, null, levelFor(id === 3544 ? 5 : 6), null, "member",
			at("2026-01-01T00:00:00.000Z"), at("2026-01-01T00:00:00.000Z"), "192.0.2.44", "192.0.2.44", null, null, null, null, false
		]);
	}
	const allianceOf = (userId: number): number | null => (userId <= 10 ? 1 : (userId <= 15 ? 2 : null));

	// --- Pixels: strokes by players 1..40 over four months, in paint order.
	interface PixelRow { id: number; tileX: number; tileY: number; x: number; y: number; colorId: number; paintedBy: number; paintedAt: Date; regionCityId: number | null; regionCountryId: number | null }
	const pixelsByTile = new Map<string, Map<string, PixelRow>>();
	const statByKey = new Map<string, { userId: number; cityId: number | null; countryId: number | null; allianceId: number | null; day: Date; pixelsPainted: number; lastPaintedAt: Date }>();
	const strokes = TILES.flatMap(tile => Array.from({ length: 70 }, () => ({
		tile,
		painter: rng.int(1, PLAYERS),
		colorId: rng.chance(0.07) ? rng.int(32, 63) : rng.int(1, 31),
		at: randomTime(rng, PAINT_FROM, PAINT_TO),
		cells: strokeCells(rng, 1)
	})))
		.sort((a, b) => a.at.getTime() - b.at.getTime());
	let nextId = 1;
	for (const stroke of strokes) {
		nextId += rng.int(0, 50);
		const key = `${stroke.tile.x}/${stroke.tile.y}`;
		const tilePixels = pixelsByTile.get(key) ?? new Map<string, PixelRow>();
		pixelsByTile.set(key, tilePixels);
		for (const [index, [x, y]] of stroke.cells.entries()) {
			const paintedAt = new Date(stroke.at.getTime() + index * 300);
			const city = paintedAt < REGIONS_FROM ? null : nearestRegion(regions, stroke.tile.x, stroke.tile.y, x, y);
			const change = { colorId: stroke.colorId, paintedBy: stroke.painter, paintedAt, regionCityId: city?.cityId ?? null, regionCountryId: city?.countryId ?? null };
			const id = nextId++;
			const existing = tilePixels.get(`${x},${y}`);
			if (existing) Object.assign(existing, change);
			else tilePixels.set(`${x},${y}`, { id, tileX: stroke.tile.x, tileY: stroke.tile.y, x, y, ...change });
			const allianceId = allianceOf(stroke.painter);
			const day = dayBucket(paintedAt);
			const statKey = `${stroke.painter}|${city?.cityId ?? "N"}|${city?.countryId ?? "N"}|${allianceId ?? "N"}|${day.getTime()}`;
			const stat = statByKey.get(statKey);
			if (stat) {
				stat.pixelsPainted++;
				if (paintedAt > stat.lastPaintedAt) stat.lastPaintedAt = paintedAt;
			} else {
				statByKey.set(statKey, { userId: stroke.painter, cityId: city?.cityId ?? null, countryId: city?.countryId ?? null, allianceId, day, pixelsPainted: 1, lastPaintedAt: paintedAt });
			}
		}
	}
	const pixels = [...pixelsByTile.values()].flatMap(m => [...m.values()])
		.sort((a, b) => a.id - b.id);

	const tiles: SqlValue[][] = [];
	for (const [index, tile] of TILES.entries()) {
		const rows = [...pixelsByTile.get(`${tile.x}/${tile.y}`)!.values()];
		tiles.push([index + 1, 0, tile.x, tile.y, await renderTilePng(rows), at("2025-11-01T00:00:00.000Z"), new Date(Math.max(...rows.map(r => r.paintedAt.getTime())))]);
	}
	tiles.push([3, 0, EMPTY_TILE.x, EMPTY_TILE.y, null, at("2025-11-01T00:00:00.000Z"), at("2025-11-01T00:00:00.000Z")]);

	// --- UserRegionStats: one row per (user, city, country, alliance, day), NULL
	// where upstream wrote NULL, then three first-of-day race duplicates that the
	// unique index let through because a key column is NULL:
	//   a) an exact copy of the first NULL-city row of an alliance member;
	//   b) three rows of player 5 with city, country and alliance NULL on one day;
	//   c) player 7 with city 0 and with city NULL (equal under NULL-as-0).
	const stats = [...statByKey.values()];
	const nullCityRow = stats.find(s => s.cityId === null && s.allianceId !== null && s.userId !== 5 && s.userId !== 7);
	if (!nullCityRow) throw new Error("No alliance member has a NULL-city stats row; change the seed");
	const raceDay = at("2026-01-01T00:00:00.000Z");
	stats.push(
		{ ...nullCityRow, pixelsPainted: 7, lastPaintedAt: new Date(nullCityRow.lastPaintedAt.getTime() + 1000) },
		{ userId: 5, cityId: null, countryId: null, allianceId: null, day: raceDay, pixelsPainted: 9, lastPaintedAt: at("2026-01-01T15:00:00.000Z") },
		{ userId: 5, cityId: null, countryId: null, allianceId: null, day: raceDay, pixelsPainted: 10, lastPaintedAt: at("2026-01-01T16:00:00.000Z") },
		{ userId: 5, cityId: null, countryId: null, allianceId: null, day: raceDay, pixelsPainted: 11, lastPaintedAt: at("2026-01-01T17:00:00.000Z") },
		{ userId: 7, cityId: 0, countryId: 401, allianceId: null, day: at("2026-01-02T00:00:00.000Z"), pixelsPainted: 12, lastPaintedAt: at("2026-01-02T12:00:00.000Z") },
		{ userId: 7, cityId: null, countryId: 401, allianceId: null, day: at("2026-01-02T00:00:00.000Z"), pixelsPainted: 13, lastPaintedAt: at("2026-01-02T13:00:00.000Z") }
	);
	const statRows: SqlValue[][] = stats.map((s, i) => [i + 1, s.userId, s.cityId, s.countryId, s.allianceId, s.day, s.pixelsPainted, s.lastPaintedAt]);

	const sql = [
		"-- openplace SYNTHETIC data sample in the UPSTREAM 8918adc schema (tests/data/fixtures/upstream-sample.sql)",
		`-- Generated by ${GENERATOR} (seed ${UPSTREAM_SAMPLE_SEED}). Every row is invented; nothing comes from a real database.`,
		"-- Load it into a database built by the 28 upstream migrations only. Every account has the password FIXTURE_PASSWORD (constants.ts).",
		"-- Regenerate with the script; do not edit by hand.",
		"",
		insertStatements("Alliance", ["id", "name", "description", "hqLatitude", "hqLongitude", "pixelsPainted", "createdAt", "updatedAt"], alliances),
		insertStatements("User", userColumns, users),
		insertStatements("AllianceInvite", ["id", "allianceId", "createdAt"], [[uuidFrom(rng), 1, at("2025-10-11T00:00:00.000Z")]]),
		insertStatements("BannedUser", ["id", "userId", "allianceId", "createdAt"], [[1, 20, 1, at("2025-12-01T00:00:00.000Z")], [2, 21, 2, at("2025-12-01T00:00:00.000Z")]]),
		insertStatements("FavoriteLocation", ["id", "userId", "name", "latitude", "longitude"], [
			[1, 1, "home", regions[0]!.latitude, regions[0]!.longitude],
			[2, 1, "", -30.125, -39.5],
			[3, 4, "x", 0, 0]
		]),
		insertStatements("Region", ["id", "cityId", "name", "number", "countryId", "latitude", "longitude", "population"],
			regions.map(r => [r.id, r.cityId, r.name, r.number, r.countryId, r.latitude, r.longitude, r.population])),
		insertStatements("Tile", ["id", "season", "x", "y", "imageData", "createdAt", "updatedAt"], tiles),
		insertStatements("Pixel", ["id", "season", "tileX", "tileY", "x", "y", "colorId", "paintedBy", "paintedAt", "regionCityId", "regionCountryId"],
			pixels.map(p => [p.id, 0, p.tileX, p.tileY, p.x, p.y, p.colorId, p.paintedBy, p.paintedAt, p.regionCityId, p.regionCountryId]), 1000),
		insertStatements("UserRegionStats", ["id", "userId", "regionCityId", "regionCountryId", "allianceId", "timePeriod", "pixelsPainted", "lastPaintedAt"], statRows),
		// The daily rollup is a copy, race duplicates included (upstream wrote both tables the same way).
		insertStatements("UserRegionStatsDaily", ["id", "userId", "regionCityId", "regionCountryId", "allianceId", "date", "pixelsPainted", "lastPaintedAt"], statRows),
		insertStatements("LeaderboardView", ["id", "type", "mode", "entityId", "regionId", "rank", "pixelsPainted", "lastUpdated"], [
			[1, "player", "today", 3, null, 1, 100, at("2026-03-01T00:00:00.000Z")],
			[2, "player", "today", 4, null, 2, 90, at("2026-03-01T00:00:00.000Z")],
			[3, "alliance", "week", 1, null, 1, 500, at("2026-03-01T00:00:00.000Z")],
			[4, "country", "month", 401, null, 1, 900, at("2026-03-01T00:00:00.000Z")],
			[5, "region", "today", regions[0]!.cityId, null, 1, 50, at("2026-03-01T00:00:00.000Z")]
		]),
		insertStatements("Notification", ["id", "userId", "read", "icon", "title", "message", "createdAt", "sendingUserId"], [
			[1, 1, false, "info", "Welcome", "Hello from System", at("2026-01-01T00:00:00.000Z"), -1],
			[2, 2, true, "warn", "Warning", "m".repeat(5000), at("2026-01-02T00:00:00.000Z"), 1],
			[3, 2, false, "info", "Unicode ✓ 日本 🎨", "emoji 🎨 and a clef 𝄞 in the text", at("2026-01-03T00:00:00.000Z"), -1]
		]),
		insertStatements("SystemNotification", ["id", "icon", "title", "message", "createdAt"], [[1, "info", "Maintenance", "Tonight **at 22:00** UTC", at("2026-01-01T00:00:00.000Z")]]),
		insertStatements("SystemNotificationRead", ["id", "systemNotificationId", "userId", "readAt"], [[1, 1, 1, at("2026-01-01T01:00:00.000Z")], [2, 1, 2, at("2026-01-01T02:00:00.000Z")]]),
		insertStatements("Ticket", ["id", "userId", "reportedUserId", "latitude", "longitude", "zoom", "reason", "notes", "image", "severe", "createdAt", "updatedAt", "moderatorUserId", "resolution"], [
			[uuidFrom(rng), 3, 6, -29.5, -39.3, 11.5, "griefing", "n".repeat(191), await jpegBytes(rng), true, at("2026-01-01T00:00:00.000Z"), at("2026-01-02T00:00:00.000Z"), 2, "ban"],
			[uuidFrom(rng), 4, 7, -29.6, -39.2, 9, "bot", "short", null, false, at("2026-01-03T00:00:00.000Z"), at("2026-01-03T00:00:00.000Z"), null, null]
		]),
		insertStatements("UserNote", ["id", "userId", "reportedUserId", "content", "createdAt", "updatedAt"], [[1, 2, 6, "c".repeat(191), at("2026-01-01T00:00:00.000Z"), at("2026-01-01T00:00:00.000Z")]]),
		insertStatements("BannedIP", ["id", "cidr", "ipv4Min", "ipv4Max", "ipv6Min", "ipv6Max", "suspensionReason", "createdAt", "userId"], [
			[1, "203.0.113.6/32", 3_405_803_782, 3_405_803_782, null, null, "griefing", at("2026-01-01T00:00:00.000Z"), 6],
			[2, "2001:db8::/32", null, null, Buffer.from("20010db8000000000000000000000000", "hex"), Buffer.from("20010db8ffffffffffffffffffffffff", "hex"), "vpn list", at("2026-01-01T00:00:00.000Z"), null]
		]),
		insertStatements("Session", ["id", "userId", "expiresAt", "createdAt"], [
			[uuidFrom(rng), 1, at("2030-01-01T00:00:00.000Z"), at("2026-01-01T00:00:00.000Z")],
			[uuidFrom(rng), 2, at("2020-01-01T00:00:00.000Z"), at("2019-12-01T00:00:00.000Z")]
		]),
		insertStatements("PasswordResetToken", ["id", "userId", "expiresAt", "createdAt"], [[uuidFrom(rng), 4, at("2030-01-01T00:00:00.000Z"), at("2026-01-01T00:00:00.000Z")]]),
		// Bought pictures: player1 owns one it does not wear; player4 has a legacy URL.
		insertStatements("ProfilePicture", ["id", "userId", "url"], [[1, 1, await avatarDataUrl(rng, 48)], [2, 4, "https://example.com/p.png"]])
	].join("");
	writeFileSync(OUT_SQL, sql);
	console.log(`[build-upstream-sample] wrote ${OUT_SQL} (${Buffer.byteLength(sql)} bytes): ${users.length} users, ${pixels.length} pixels, ${statRows.length} UserRegionStats rows`);
}

main()
	.catch((error) => {
		console.error(error);
		process.exit(1);
	});
