import { PrismaClient } from "@prisma/client";
import { type LastPixel, lastPixelsOf } from "./last-pixel.js";
import { TILE_SIZE } from "../config/pixel.js";
import { worldPixelToLatLng } from "./game-event-types.js";
import { parseRaidAlert } from "./raid.js";

/**
 * Staff alerts for the Discord bot (GET /bot/alerts): three streams, each in
 * the order of a growing id the site already keeps.
 *   antibot       BotFlag.id        an account a detector flagged
 *   same_address  User.id           a new account on the address of a banned or timed-out account
 *   raid          ModerationLog.id  a "raid-alert" row (services/raid.ts)
 * The cursor is the three last-seen ids, "flag.user.raid". The bot stores the
 * cursor of each answer and sends it back, so after a restart of either side
 * it goes on where it stopped: nothing twice, nothing left out.
 *
 * Addresses, emails and device ids never leave the server: a same_address
 * alert names the accounts and says only that they share an address.
 */

export const ALERTS_DEFAULT_LIMIT = 50;
export const ALERTS_MAX_LIMIT = 200;
/**
 * A row younger than this is left for the next poll. Ids are handed out
 * before a row is committed; waiting a moment keeps a slow insert with a
 * smaller id from being skipped.
 */
export const FEED_SETTLE_MS = 3000;
/** Most banned or timed-out accounts named in one same_address alert. */
const SAME_ADDRESS_MATCHES = 5;

export interface AlertCursor {
	flag: number;
	user: number;
	raid: number;
}

const CURSOR = /^(\d{1,15})\.(\d{1,15})\.(\d{1,15})$/;

export function parseAlertCursor(raw: string): AlertCursor | null {
	const match = CURSOR.exec(raw);
	return match ? { flag: Number(match[1]), user: Number(match[2]), raid: Number(match[3]) } : null;
}

export function formatAlertCursor(cursor: AlertCursor): string {
	return `${cursor.flag}.${cursor.user}.${cursor.raid}`;
}

/** The public address of the site (EXTERNAL_URL), or null. */
export function siteOrigin(): string | null {
	try {
		return new URL(process.env["EXTERNAL_URL"] ?? "").origin;
	} catch {
		return null;
	}
}

/** A link that opens the map at a place, or null without EXTERNAL_URL. */
export function mapUrl(lat: number, lng: number, zoom: number): string | null {
	const origin = siteOrigin();
	return origin === null ? null : `${origin}/?lat=${lat.toFixed(5)}&lng=${lng.toFixed(5)}&zoom=${zoom.toFixed(2)}`;
}

/** The cursor of "now": everything that exists is behind it. */
export async function currentAlertCursor(prisma: PrismaClient): Promise<AlertCursor> {
	const [flag, user, raid] = await Promise.all([
		prisma.botFlag.findFirst({ orderBy: { id: "desc" }, select: { id: true } }),
		prisma.user.findFirst({ orderBy: { id: "desc" }, select: { id: true } }),
		prisma.moderationLog.findFirst({ where: { action: "raid-alert" }, orderBy: { id: "desc" }, select: { id: true } })
	]);
	return { flag: flag?.id ?? 0, user: Math.max(0, user?.id ?? 0), raid: raid?.id ?? 0 };
}

const playerName = (user: { name: string; nickname: string | null }) => user.nickname || user.name;

/** One sentence per detector, from the numbers the flag holds. Never an address or a device id. */
function flagSummary(kind: string, details: Record<string, unknown>): string {
	const number = (key: string) => (typeof details[key] === "number" ? details[key] : null);
	const count = (key: string) => (Array.isArray(details[key]) ? details[key].length : 0);
	const gap = number("medianGapMs");
	switch (kind) {
	case "cadence":
		return `${number("requests") ?? "Many"} paints in ${number("windowSeconds") ?? 120} s, one every ${gap === null ? "?" : (gap / 1000).toFixed(1)} s`;
	case "probe":
		return `1 test pixel, then all charges 30 s later: ${number("probesToday") ?? "several"} times today`;
	case "ring":
		return `Takes turns on one tile with ${count("partners")} linked account(s): ${number("handoffs") ?? "several"} handoffs in 24 h`;
	case "farm":
		return `Signed up in a burst with ${count("accounts")} account(s) on one ${details["sameSignup"] === "device" ? "device" : "address"}`;
	default:
		return "Flagged";
	}
}

/** The ids of other accounts a flag names (ring partners, farm accounts), at most 20. */
function flagPartners(details: Record<string, unknown>): number[] {
	const list = Array.isArray(details["partners"]) ? details["partners"] : (Array.isArray(details["accounts"]) ? details["accounts"] : []);
	return list.filter((id): id is number => Number.isInteger(id))
		.slice(0, 20);
}

export type AlertItem =
	| { kind: "antibot"; id: string; createdAt: string; player: { id: number; name: string }; detector: string; hits: number; summary: string; partnerIds: number[]; /** Where the player last painted. */ location: LastPixel | null }
	| { kind: "same_address"; id: string; createdAt: string; player: { id: number; name: string }; matches: { id: number; name: string; state: "banned" | "timeout" }[]; matchCount: number }
	| {
		kind: "raid"; id: string; createdAt: string;
		tile: { x: number; y: number };
		/** Pixels inside the tile, 0 to 999. */
		bounds: { x0: number; y0: number; x1: number; y1: number };
		/** The same box in global pixels: the `area` of POST /bot/rollback/preview. */
		area: { x0: number; y0: number; x1: number; y1: number };
		url: string | null; pixels: number; accounts: number; windowMinutes: number; usualPixels: number; from: string; to: string;
	};

export interface AlertPage {
	items: AlertItem[];
	cursor: AlertCursor;
	more: boolean;
}

/** The alerts after `after`, at most `limit`, and the cursor to send next. */
export async function alertsAfter(prisma: PrismaClient, after: AlertCursor, limit: number, now = Date.now()): Promise<AlertPage> {
	const settled = new Date(now - FEED_SETTLE_MS);
	const cursor = { ...after };
	const items: AlertItem[] = [];
	let more = false;

	// 1. Accounts flagged by a detector.
	const flags = await prisma.botFlag.findMany({
		where: { id: { gt: after.flag }, createdAt: { lte: settled } },
		orderBy: { id: "asc" },
		take: limit + 1,
		select: { id: true, userId: true, kind: true, hits: true, details: true, createdAt: true }
	});
	if (flags.length > limit) more = true;
	const flagPage = flags.slice(0, limit);
	const flagged = flagPage.length > 0
		? await prisma.user.findMany({ where: { id: { in: [...new Set(flagPage.map(flag => flag.userId))] } }, select: { id: true, name: true, nickname: true } })
		: [];
	const flaggedName = new Map(flagged.map(user => [user.id, playerName(user)]));
	const flaggedAt = await lastPixelsOf(prisma, flagPage.map(flag => flag.userId));
	for (const flag of flagPage) {
		cursor.flag = flag.id;
		let details: Record<string, unknown> = {};
		try {
			details = JSON.parse(flag.details ?? "{}") as Record<string, unknown>;
		} catch { /* the summary falls back to its plain form */ }
		items.push({
			kind: "antibot",
			id: `antibot-${flag.id}`,
			createdAt: flag.createdAt.toISOString(),
			player: { id: flag.userId, name: flaggedName.get(flag.userId) ?? `#${flag.userId}` },
			detector: flag.kind,
			hits: flag.hits,
			summary: flagSummary(flag.kind, details),
			partnerIds: flagPartners(details),
			location: flaggedAt.get(flag.userId) ?? null
		});
	}

	// 2. New accounts on the address of a banned or timed-out account. Every
	// new account is looked at once; the cursor passes those without a match.
	let room = limit - items.length;
	if (room > 0) {
		const scan = Math.min(ALERTS_MAX_LIMIT, Math.max(room, ALERTS_DEFAULT_LIMIT));
		const fresh = await prisma.user.findMany({
			where: { id: { gt: after.user }, createdAt: { lte: settled } },
			orderBy: { id: "asc" },
			take: scan + 1,
			select: { id: true, name: true, nickname: true, registrationIP: true, createdAt: true }
		});
		if (fresh.length > scan) more = true;
		const page = fresh.slice(0, scan);
		const addresses = [...new Set(page.map(user => user.registrationIP)
			.filter((ip): ip is string => typeof ip === "string" && ip !== ""))];
		const suspended = addresses.length > 0
			? await prisma.user.findMany({
				where: {
					AND: [
						{ OR: [{ banned: true }, { timeoutUntil: { gt: new Date(now) } }] },
						{ OR: [{ registrationIP: { in: addresses } }, { lastIP: { in: addresses } }] }
					]
				},
				orderBy: { id: "asc" },
				take: 2000,
				select: { id: true, name: true, nickname: true, banned: true, registrationIP: true, lastIP: true }
			})
			: [];
		for (const user of page) {
			const matches = user.registrationIP
				? suspended.filter(other => other.id !== user.id && (other.registrationIP === user.registrationIP || other.lastIP === user.registrationIP))
				: [];
			if (matches.length > 0) {
				if (room === 0) {
					more = true;
					break;
				}
				room--;
				items.push({
					kind: "same_address",
					id: `same_address-${user.id}`,
					createdAt: user.createdAt.toISOString(),
					player: { id: user.id, name: playerName(user) },
					matches: matches.slice(0, SAME_ADDRESS_MATCHES)
						.map(other => ({ id: other.id, name: playerName(other), state: other.banned ? "banned" as const : "timeout" as const })),
					matchCount: matches.length
				});
			}
			cursor.user = user.id;
		}
	} else {
		more = true;
	}

	// 3. Raid alerts.
	room = limit - items.length;
	if (room > 0) {
		const raids = await prisma.moderationLog.findMany({
			where: { action: "raid-alert", id: { gt: after.raid }, createdAt: { lte: settled } },
			orderBy: { id: "asc" },
			take: room + 1,
			select: { id: true, details: true, createdAt: true }
		});
		if (raids.length > room) more = true;
		for (const row of raids.slice(0, room)) {
			cursor.raid = row.id;
			const alert = parseRaidAlert(row.details);
			if (!alert) continue;
			const area = {
				x0: alert.tileX * TILE_SIZE + alert.x0,
				y0: alert.tileY * TILE_SIZE + alert.y0,
				x1: alert.tileX * TILE_SIZE + alert.x1,
				y1: alert.tileY * TILE_SIZE + alert.y1
			};
			const place = worldPixelToLatLng((area.x0 + area.x1 + 1) / 2, (area.y0 + area.y1 + 1) / 2);
			const size = Math.max(area.x1 - area.x0, area.y1 - area.y0, 1);
			const zoom = Math.min(17, Math.max(11, 11 + Math.log2(TILE_SIZE / size)));
			items.push({
				kind: "raid",
				id: `raid-${row.id}`,
				createdAt: row.createdAt.toISOString(),
				tile: { x: alert.tileX, y: alert.tileY },
				bounds: { x0: alert.x0, y0: alert.y0, x1: alert.x1, y1: alert.y1 },
				area,
				url: mapUrl(place.lat, place.lng, zoom),
				pixels: alert.pixels,
				accounts: alert.accounts,
				windowMinutes: alert.windowMinutes,
				usualPixels: alert.usualPixels,
				from: alert.from,
				to: alert.to
			});
		}
	} else {
		more = true;
	}

	return { items, cursor, more };
}
