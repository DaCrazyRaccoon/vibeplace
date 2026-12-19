import type { PrismaClient } from "@prisma/client";
import sharp, { type OverlayOptions } from "sharp";
import { brandName } from "../config/env.js";
import { aroundTheEdge, TILE_COUNT, TILE_SIZE } from "../config/pixel.js";
import { COUNTRIES } from "../utils/country.js";
import { escapeHtmlAndTrim } from "../utils/html.js";
import { getActiveEvents } from "./game-event.js";
import { percentOf } from "./game-event-types.js";
import { EMPTY_TILE_PNG, getOverviewTile, MAX_OVERVIEW_LEVEL } from "./overview.js";
import { RegionService } from "./region.js";
import { resetTemplateProgress, type TemplateProgress, templateProgress } from "./template-progress.js";

/**
 * Link previews: what a chat app shows when a link to the site is pasted.
 *
 * A crawler that asks for a page (Discord, Slack, Telegram and the like) gets
 * the SPA's index.html with two additions in <head>:
 *
 *   - Open Graph tags (title, description, picture), which every chat app reads;
 *   - a Discord component embed (docs.discord.com, Link Previews, Component
 *     Embeds): a small layout of text, one picture and link buttons.
 *
 * What the preview shows depends on the link:
 *
 *   /?lat&lng&zoom                 the place and a live picture of its pixels
 *   /?lat&lng&zoom&template=CODE   the same, as a template to open, with how much of it is painted
 *   /join?invite=ID                the alliance behind the invite
 *   /alliance/ID                   the public page of an alliance
 *   anything else                  the site, a running event (else the busiest place), the totals
 *
 * Browsers never get this: they load the static index.html as before.
 *
 * Rules of the layout (docs/UI-RULES.md of the frontend): one control per
 * action, so the title is plain text and the button opens the link; short
 * text; no em or en dashes.
 */

const WORLD_PIXELS = TILE_COUNT * TILE_SIZE;

export const PREVIEW_WIDTH = 800;
export const PREVIEW_HEIGHT = 450;
/** Behind the pixels: the dark map colour of the app (#38435C). */
const BACKGROUND = { r: 0x38, g: 0x43, b: 0x5C, alpha: 1 };
const ACCENT_COLOR = 0x6B_7F_DB;

/** Discord's limits for a component embed. */
export const MAX_EMBED_BYTES = 3000;
const MAX_EMBED_COMPONENTS = 40;

const SHARE_CODE = /^[\dA-Za-z]{10}$/;
const INVITE_ID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;

/** User agents of the link-preview crawlers that get the tags. */
const CRAWLERS = /discordbot|twitterbot|facebookexternalhit|slackbot|telegrambot|whatsapp|linkedinbot|mastodon|bluesky|skypeuripreview|iframely|embedly/i;

export function isPreviewCrawler(userAgent: string | undefined): boolean {
	return userAgent !== undefined && CRAWLERS.test(userAgent);
}

/* ------------------------------------------------------------------ */
/* Pictures                                                            */
/* ------------------------------------------------------------------ */

export interface SpotView {
	/** Pyramid level of the source tiles: 0 = native, 1..7 = overview. */
	level: number;
	/** Whole-number enlargement of each source pixel (1 at level 1 and above). */
	scale: number;
	/** Top-left corner of the picture in level pixels. */
	left: number;
	top: number;
	/** Size of the source area in level pixels. */
	width: number;
	height: number;
}

export function lngLatToWorld(lng: number, lat: number): { x: number; y: number } {
	const clampedLat = Math.min(85.051_128_78, Math.max(-85.051_128_78, lat));
	const wrappedLng = ((((lng + 180) % 360) + 360) % 360) - 180;
	const x = ((wrappedLng + 180) / 360) * WORLD_PIXELS;
	const rad = (clampedLat * Math.PI) / 180;
	const y = ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * WORLD_PIXELS;
	return { x: Math.min(WORLD_PIXELS - 1, Math.max(0, x)), y: Math.min(WORLD_PIXELS - 1, Math.max(0, y)) };
}

/**
 * The area a picture of (lat, lng) at map zoom `zoom` shows. Pixels are never
 * blended: zoomed in, each world pixel becomes a square of `scale` picture
 * pixels; zoomed out, the picture is cut 1:1 from the overview level whose
 * resolution is closest (where any painted pixel of a block stays visible).
 */
export function spotView(lat: number, lng: number, zoom: number): SpotView {
	const center = lngLatToWorld(lng, lat);
	// World pixels per screen pixel on the map at this zoom (512 px tiles at z0).
	const worldPerPixel = WORLD_PIXELS / (512 * 2 ** zoom);
	let level = 0;
	let scale = 1;
	if (worldPerPixel < 1) {
		scale = Math.min(16, Math.max(1, Math.round(1 / worldPerPixel)));
	} else {
		level = Math.min(MAX_OVERVIEW_LEVEL, Math.max(0, Math.round(Math.log2(worldPerPixel))));
	}
	const width = Math.ceil(PREVIEW_WIDTH / scale);
	const height = Math.ceil(PREVIEW_HEIGHT / scale);
	const levelSize = WORLD_PIXELS / 2 ** level;
	const clampStart = (value: number, size: number) => Math.round(Math.min(Math.max(0, levelSize - size), Math.max(0, value)));
	return {
		level,
		scale,
		left: clampStart(center.x / 2 ** level - width / 2, width),
		top: clampStart(center.y / 2 ** level - height / 2, height),
		width,
		height
	};
}

async function tileImage(prisma: PrismaClient, level: number, x: number, y: number): Promise<Buffer | null> {
	if (level === 0) {
		const row = await prisma.tile.findFirst({ where: { season: 0, x, y }, select: { id: true } });
		if (!row) return null;
		const { pixelService } = await import("./pixel.js");
		return (await pixelService.getTileImage(x, y)).buffer;
	}
	const { buffer } = await getOverviewTile(prisma, level, x, y);
	return buffer.equals(EMPTY_TILE_PNG) ? null : buffer;
}

async function renderView(prisma: PrismaClient, view: SpotView): Promise<Buffer> {
	const pieces: OverlayOptions[] = [];
	const lastTile = Math.ceil(TILE_COUNT / 2 ** view.level) - 1;
	const x0 = Math.floor(view.left / TILE_SIZE);
	const y0 = Math.floor(view.top / TILE_SIZE);
	const x1 = Math.min(lastTile, Math.floor((view.left + view.width - 1) / TILE_SIZE));
	const y1 = Math.min(lastTile, Math.floor((view.top + view.height - 1) / TILE_SIZE));
	for (let ty = y0; ty <= y1; ty++) {
		for (let tx = x0; tx <= x1; tx++) {
			const png = await tileImage(prisma, view.level, tx, ty);
			if (!png) continue;
			// The part of this tile inside the view, in tile and in view coordinates.
			const left = Math.max(view.left, tx * TILE_SIZE);
			const top = Math.max(view.top, ty * TILE_SIZE);
			const right = Math.min(view.left + view.width, (tx + 1) * TILE_SIZE);
			const bottom = Math.min(view.top + view.height, (ty + 1) * TILE_SIZE);
			if (right <= left || bottom <= top) continue;
			const input = await sharp(png)
				.ensureAlpha()
				.extract({ left: left - tx * TILE_SIZE, top: top - ty * TILE_SIZE, width: right - left, height: bottom - top })
				.png()
				.toBuffer();
			pieces.push({ input, left: left - view.left, top: top - view.top });
		}
	}
	const area = await sharp({ create: { width: view.width, height: view.height, channels: 4, background: BACKGROUND } })
		.composite(pieces)
		.png()
		.toBuffer();
	return await sharp(area)
		.resize(view.width * view.scale, view.height * view.scale, { kernel: "nearest" })
		.extract({ left: 0, top: 0, width: PREVIEW_WIDTH, height: PREVIEW_HEIGHT })
		.png({ compressionLevel: 9, palette: true, colors: 256, dither: 0 })
		.toBuffer();
}

/** Rendered pictures of the last minute, so a link pasted in a busy channel renders once. */
const PICTURE_TTL_MS = 60_000;
const PICTURE_LIMIT = 100;
const pictures = new Map<string, { at: number; image: Promise<Buffer> }>();

/** PNG (PREVIEW_WIDTH x PREVIEW_HEIGHT) of the canvas around (lat, lng) at map zoom `zoom`. */
export function renderSpotPreview(prisma: PrismaClient, lat: number, lng: number, zoom: number): Promise<Buffer> {
	const view = spotView(lat, lng, zoom);
	const key = `${view.level}/${view.scale}/${view.left}/${view.top}`;
	const now = Date.now();
	const cached = pictures.get(key);
	if (cached && now - cached.at < PICTURE_TTL_MS) return cached.image;
	for (const [k, entry] of pictures) {
		if (now - entry.at >= PICTURE_TTL_MS) pictures.delete(k);
	}
	while (pictures.size >= PICTURE_LIMIT) pictures.delete(pictures.keys()
		.next().value as string);
	const image = renderView(prisma, view);
	pictures.set(key, { at: now, image });
	image.catch(() => pictures.delete(key));
	return image;
}

/** A finite number from a query value, or null (Number("") is 0). */
export function queryNumber(value: unknown): number | null {
	if (typeof value !== "string" || value.trim() === "") return null;
	const number = Number(value);
	return Number.isFinite(number) ? number : null;
}

/* ------------------------------------------------------------------ */
/* What a link shows                                                   */
/* ------------------------------------------------------------------ */

export interface PreviewButton {
	label: string;
	url: string;
}

export interface LinkPreview {
	title: string;
	/** One short line under the title. */
	description: string;
	/** Absolute URL of the picture, or null. */
	image: string | null;
	/** The page the preview stands for (its main button opens it). */
	url: string;
	buttons: PreviewButton[];
	/** A line under the picture (site totals), or null. */
	footnote: string | null;
	/** A running event shown under the picture, or null. */
	event: { title: string; endsAt: Date; rewardDroplets: number; url: string } | null;
	/** How much of the linked template is painted, or null. */
	progress: TemplateProgress | null;
	/** A small line under the title in the Discord card, in place of the description. */
	subtitle?: string;
	/** Lists under the title (the changelog's new, changed and fixed), each cut to a few lines. */
	sections?: PreviewSection[];
}

export interface PreviewSection {
	heading: string;
	lines: string[];
	/** Lines left out. */
	more: number;
}

/** How long a preview waits for a template's progress before it goes without. */
const PROGRESS_WAIT_MS = 2500;

/** A text bar like the Discord bot's: 16 blocks, filled by the percentage. */
export function progressBar(percent: number, width = 16): string {
	const filled = Math.round((Math.min(100, Math.max(0, percent)) / 100) * width);
	return "█".repeat(filled) + "░".repeat(width - filled);
}

/** The progress of a template, or null when it is not there in time (it is then ready for the next preview). */
async function progressInTime(prisma: PrismaClient, code: string): Promise<TemplateProgress | null> {
	let timer: NodeJS.Timeout | undefined;
	const late = new Promise<null>((resolve) => {
		timer = setTimeout(() => resolve(null), PROGRESS_WAIT_MS);
	});
	try {
		return await Promise.race([templateProgress(prisma, code), late]);
	} finally {
		clearTimeout(timer);
	}
}

const TAGLINE = "A real-time pixel art canvas on the world map";
const HOME_ZOOM = 10;
const EVENT_ZOOM = 12;
const MIN_EVENT_ZOOM = 4;

/** Text for Discord markdown: one line, nothing that formats, pings or links. */
export function plainText(text: string, max = 80): string {
	const oneLine = text.replaceAll(/\s+/g, " ")
		.trim();
	const cut = oneLine.length > max
		? `${oneLine.slice(0, max - 1)
			.trimEnd()}…`
		: oneLine;
	return cut.replaceAll(/[#()*:<>@[\\\]_`|~]/g, char => `\\${char}`);
}

function flagEmoji(countryCode: string): string {
	return [...countryCode.toUpperCase()].map(letter => String.fromCodePoint(0x1_F1_E6 + letter.codePointAt(0)! - 65))
		.join("");
}

const regionService = (prisma: PrismaClient) => new RegionService(prisma);

/** "Montréal 🇨🇦" for a place, or the site name far from any city. */
async function placeName(prisma: PrismaClient, lat: number, lng: number): Promise<string> {
	try {
		const world = lngLatToWorld(lng, lat);
		const tile: [number, number] = [Math.floor(world.x / TILE_SIZE), Math.floor(world.y / TILE_SIZE)];
		const pixel: [number, number] = [Math.floor(world.x) % TILE_SIZE, Math.floor(world.y) % TILE_SIZE];
		const region = await regionService(prisma)
			.getRegionForCoordinates(tile, pixel);
		const country = COUNTRIES.find(entry => entry.id === region.countryId);
		return country ? `${region.name} ${flagEmoji(country.code)}` : region.name;
	} catch {
		return brandName();
	}
}

function compactNumber(value: number): string {
	if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)
		.replace(/\.0$/, "")}M`;
	if (value >= 10_000) return `${Math.round(value / 1000)}k`;
	return value.toLocaleString("en-US");
}

const STATS_TTL_MS = 10 * 60_000;
let stats: { at: number; value: Promise<{ players: number; pixels: number; busiest: { lat: number; lng: number } | null }> } | null = null;

/** The place on the map of a world pixel (the reverse of lngLatToWorld). */
export function worldToLngLat(x: number, y: number): { lat: number; lng: number } {
	return {
		lng: (x / WORLD_PIXELS) * 360 - 180,
		lat: (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / WORLD_PIXELS))) * 180) / Math.PI
	};
}

/**
 * The picture of a running event: its tiles, framed whole with a margin, or
 * its location at EVENT_ZOOM when it names no tiles.
 */
export function eventSpot(event: { tiles: { x: number; y: number }[]; locationLat: number; locationLng: number }): { lat: number; lng: number; zoom: number } {
	const tiles = event.tiles.filter(tile => Number.isFinite(tile.x) && Number.isFinite(tile.y));
	if (tiles.length === 0) return { lat: event.locationLat, lng: event.locationLng, zoom: EVENT_ZOOM };
	const xs = aroundTheEdge(tiles.map(tile => tile.x));
	const ys = tiles.map(tile => tile.y);
	const left = Math.min(...xs) * TILE_SIZE;
	const top = Math.min(...ys) * TILE_SIZE;
	const width = (Math.max(...xs) + 1) * TILE_SIZE - left;
	const height = (Math.max(...ys) + 1) * TILE_SIZE - top;
	// World pixels per picture pixel that shows the whole area plus a tenth around it.
	const worldPerPixel = Math.max(width / PREVIEW_WIDTH, height / PREVIEW_HEIGHT) * 1.1;
	const zoom = Math.min(EVENT_ZOOM, Math.max(MIN_EVENT_ZOOM, Math.floor(Math.log2(WORLD_PIXELS / (512 * worldPerPixel)))));
	return { ...worldToLngLat((left + width / 2) % WORLD_PIXELS, top + height / 2), zoom };
}

/**
 * The tile with the most pixels painted in the last day (the paint log), or,
 * when nothing was logged in that time, the tile painted most recently.
 */
async function busiestTile(prisma: PrismaClient): Promise<{ x: number; y: number } | null> {
	try {
		const busy = await prisma.$queryRaw<{ x: number; y: number }[]>`
			SELECT tileX AS x, tileY AS y FROM PaintEvent
			WHERE createdAt > NOW(3) - INTERVAL 1 DAY
			GROUP BY tileX, tileY ORDER BY SUM(pixels) DESC, MAX(createdAt) DESC LIMIT 1
		`;
		if (busy[0]) return { x: Number(busy[0].x), y: Number(busy[0].y) };
	} catch (error) {
		// No paint log (the anti-bot migration is not there): the latest tile will do.
		console.error("[LinkPreview] busiest tile lookup failed:", error);
	}
	// Raw SQL: a tile row may hold the zero date, which Prisma cannot read (audit D-12).
	const latest = await prisma.$queryRaw<{ x: number; y: number }[]>`
		SELECT x, y FROM Tile WHERE season = 0 AND updatedAt > '1000-01-01' ORDER BY updatedAt DESC LIMIT 1
	`;
	return latest[0] ? { x: Number(latest[0].x), y: Number(latest[0].y) } : null;
}

/** Site totals and the busiest tile, kept ten minutes. */
function siteStats(prisma: PrismaClient) {
	if (stats && Date.now() - stats.at < STATS_TTL_MS) return stats.value;
	const value = (async () => {
		const totals = await prisma.user.aggregate({ _count: { id: true }, _sum: { pixelsPainted: true } });
		const tile = await busiestTile(prisma);
		const busiest = tile ? worldToLngLat((tile.x + 0.5) * TILE_SIZE, (tile.y + 0.5) * TILE_SIZE) : null;
		return { players: totals._count.id, pixels: Number(totals._sum.pixelsPainted ?? 0), busiest };
	})();
	stats = { at: Date.now(), value };
	value.catch(() => {
		stats = null;
	});
	return value;
}

/** For tests: forget the cached totals and pictures. */
export function resetLinkPreviewCaches(): void {
	stats = null;
	pictures.clear();
	resetTemplateProgress();
}

function spotImageUrl(origin: string, lat: number, lng: number, zoom: number): string {
	return `${origin}/preview/spot.png?lat=${lat.toFixed(5)}&lng=${lng.toFixed(5)}&zoom=${zoom.toFixed(2)}`;
}

function mapUrl(origin: string, lat: number, lng: number, zoom: number, template?: string): string {
	return `${origin}/?lat=${lat.toFixed(5)}&lng=${lng.toFixed(5)}&zoom=${zoom.toFixed(2)}${template ? `&template=${template}` : ""}`;
}

/**
 * The preview of a page of the site. `origin` is the public address
 * ("https://example.org"); `path` and `query` are those of the request.
 */
/** Pages that carry a private one-time link (a password reset, an email check): no preview at all. */
export const NO_PREVIEW_PATHS = new Set(["/login/reset", "/verify-email"]);

interface ChangelogRelease {
	date: string;
	added?: string[];
	changed?: string[];
	fixed?: string[];
}

/** The changelog preview's line: the newest release's date and its first changes. */
export function changelogSummary(releases: ChangelogRelease[]): string | null {
	const latest = releases[0];
	if (!latest || typeof latest.date !== "string") return null;
	const lines = [...(latest.added ?? []), ...(latest.changed ?? []), ...(latest.fixed ?? [])].filter(line => typeof line === "string");
	if (lines.length === 0) return null;
	const date = new Date(`${latest.date}T12:00:00Z`)
		.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
	const shown = lines.slice(0, 3)
		.join(", ");
	const more = lines.length > 3 ? ` and ${lines.length - 3} more` : "";
	return plainText(`${date} · ${shown}${more}`, 200);
}

/** Lines per changelog section in the card. */
const CHANGELOG_LINES = 4;

/** The newest release as the card's date line and its sections, or null. */
export function changelogCard(releases: ChangelogRelease[]): { subtitle: string; sections: PreviewSection[] } | null {
	const latest = releases[0];
	if (!latest || typeof latest.date !== "string") return null;
	const pick = (list: unknown) => (Array.isArray(list) ? list.filter((line): line is string => typeof line === "string") : []);
	const groups: [string, string[]][] = [["New", pick(latest.added)], ["Changed", pick(latest.changed)], ["Fixed", pick(latest.fixed)]];
	const sections = groups
		.filter(([, lines]) => lines.length > 0)
		.map(([heading, lines]) => ({ heading, lines: lines.slice(0, CHANGELOG_LINES), more: Math.max(0, lines.length - CHANGELOG_LINES) }));
	if (sections.length === 0) return null;
	const date = new Date(`${latest.date}T12:00:00Z`)
		.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
	const counts = groups
		.filter(([, lines]) => lines.length > 0)
		.map(([heading, lines]) => `${lines.length} ${heading.toLowerCase()}`)
		.join(" · ");
	return { subtitle: `${date} · ${counts}`, sections };
}

/** Where the site's picture is: the running event, else the busiest place of the last day. */
async function sitePictureSpot(prisma: PrismaClient): Promise<{ lat: number; lng: number; zoom: number } | null> {
	const event = (await getActiveEvents(prisma))[0];
	if (event) return eventSpot(event);
	const { busiest } = await siteStats(prisma);
	return busiest ? { ...busiest, zoom: HOME_ZOOM } : null;
}

/**
 * The preview of a page, or null when the page must have none. `readStatic`
 * reads a file the site's build published (the changelog data).
 */
export async function buildLinkPreview(prisma: PrismaClient, origin: string, path: string, query: URLSearchParams, readStatic?: (name: string) => Promise<string>): Promise<LinkPreview | null> {
	const brand = brandName();
	const page = path.length > 1 ? path.replace(/\/+$/, "") : path;
	if (NO_PREVIEW_PATHS.has(page)) return null;

	if (page === "/changelog") {
		let description = `Every change to ${brand}, newest first`;
		let card: ReturnType<typeof changelogCard> = null;
		try {
			const releases = JSON.parse(await (readStatic?.("changelog.json") ?? Promise.reject(new Error("no file")))) as ChangelogRelease[];
			if (Array.isArray(releases)) {
				description = changelogSummary(releases) ?? description;
				card = changelogCard(releases);
			}
		} catch {
			// No published changelog data: the general line.
		}
		const url = `${origin}/changelog`;
		const spot = await sitePictureSpot(prisma)
			.catch(() => null);
		return {
			title: `What's new on ${brand}`,
			description,
			image: spot ? spotImageUrl(origin, spot.lat, spot.lng, spot.zoom) : null,
			...(card ? { sections: card.sections, subtitle: card.subtitle } : {}),
			url,
			buttons: [{ label: "Read the changelog", url }],
			footnote: null,
			event: null,
			progress: null
		};
	}

	// A profile link ("/u/12"): services/profile.ts. Loaded here: it imports this file's types.
	if (path.startsWith("/u/")) {
		const profile = await (await import("./profile.js")).profileLinkPreview(prisma, origin, path);
		if (profile) return profile;
	}

	// The public alliance page (group A, services/alliance-social.ts): public fields only.
	const alliancePage = /^\/alliance\/(\d{1,10})\/?$/.exec(path);
	if (alliancePage) {
		const alliance = await prisma.alliance.findUnique({
			where: { id: Number(alliancePage[1]) },
			select: { id: true, name: true, pixelsPainted: true, hqLatitude: true, hqLongitude: true, _count: { select: { members: true } } }
		});
		if (alliance) {
			const members = alliance._count.members;
			const shown = (await prisma.allianceExtra.findUnique({ where: { allianceId: alliance.id }, select: { hqPublic: true } }))?.hqPublic === true
				&& alliance.hqLatitude !== null && alliance.hqLongitude !== null;
			const url = `${origin}/alliance/${alliance.id}`;
			return {
				title: alliance.name,
				description: `Alliance · ${members.toLocaleString("en-US")} ${members === 1 ? "member" : "members"} · ${compactNumber(Math.max(0, alliance.pixelsPainted))} pixels`,
				image: shown ? spotImageUrl(origin, alliance.hqLatitude!, alliance.hqLongitude!, HOME_ZOOM) : null,
				url,
				buttons: [{ label: "Open", url }],
				footnote: null,
				event: null,
				progress: null
			};
		}
	}

	if (path === "/join") {
		const invite = query.get("invite") ?? query.get("code") ?? "";
		if (INVITE_ID.test(invite)) {
			const row = await prisma.allianceInvite.findUnique({
				where: { id: invite },
				select: { alliance: { select: { id: true, name: true, pixelsPainted: true, hqLatitude: true, hqLongitude: true, _count: { select: { members: true } } } } }
			});
			if (row) {
				const { alliance } = row;
				const members = alliance._count.members;
				// The HQ picture only when the alliance made its HQ public, as on its page.
				const hqPublic = (await prisma.allianceExtra.findUnique({ where: { allianceId: alliance.id }, select: { hqPublic: true } }))?.hqPublic === true;
				const hasHq = hqPublic && alliance.hqLatitude !== null && alliance.hqLongitude !== null;
				return {
					title: `Join ${alliance.name}`,
					description: `${members.toLocaleString("en-US")} ${members === 1 ? "member" : "members"} · ${compactNumber(alliance.pixelsPainted)} pixels`,
					image: hasHq ? spotImageUrl(origin, alliance.hqLatitude!, alliance.hqLongitude!, HOME_ZOOM) : null,
					url: `${origin}/join?invite=${invite}`,
					buttons: [{ label: "Join", url: `${origin}/join?invite=${invite}` }],
					footnote: null,
					event: null,
					progress: null
				};
			}
		}
	}

	const lat = queryNumber(query.get("lat"));
	const lng = queryNumber(query.get("lng"));
	if (path === "/" && lat !== null && lng !== null) {
		const zoom = Math.min(22, Math.max(0, queryNumber(query.get("zoom")) ?? 11));
		const template = query.get("template") ?? "";
		const isTemplate = SHARE_CODE.test(template);
		const [place, progress] = await Promise.all([placeName(prisma, lat, lng), isTemplate ? progressInTime(prisma, template) : null]);
		const url = mapUrl(origin, lat, lng, zoom, isTemplate ? template : undefined);
		return {
			title: place,
			description: isTemplate ? `A template to paint on ${brand}` : `Pixel art on ${brand}`,
			image: spotImageUrl(origin, lat, lng, zoom),
			url,
			buttons: [{ label: isTemplate ? "Open template" : "Open map", url }],
			footnote: null,
			event: null,
			progress
		};
	}

	// Everything else: the site itself.
	const { players, pixels, busiest } = await siteStats(prisma);
	const events = await getActiveEvents(prisma);
	const event = events[0];
	// The picture: where the running event is, else the busiest place of the last day.
	const spot = event ? eventSpot(event) : (busiest ? { ...busiest, zoom: HOME_ZOOM } : null);
	return {
		title: brand,
		description: TAGLINE,
		image: spot ? spotImageUrl(origin, spot.lat, spot.lng, spot.zoom) : null,
		url: `${origin}/`,
		buttons: [{ label: "Play", url: `${origin}/` }],
		footnote: `${compactNumber(players)} players · ${compactNumber(pixels)} pixels`,
		event: event
			? {
					title: event.title,
					endsAt: new Date(event.endsAt),
					rewardDroplets: event.rewardDroplets,
					url: mapUrl(origin, event.locationLat, event.locationLng, EVENT_ZOOM)
				}
			: null,
		progress: null
	};
}

/* ------------------------------------------------------------------ */
/* Discord component embed                                             */
/* ------------------------------------------------------------------ */

type Component = Record<string, unknown>;

const linkButton = (button: PreviewButton): Component => ({ type: 2, style: 5, label: button.label, url: button.url });

function countComponents(component: Component): number {
	let count = 1;
	for (const key of ["components", "accessory"] as const) {
		const child = component[key];
		if (Array.isArray(child)) for (const entry of child) count += countComponents(entry as Component);
		else if (child && typeof child === "object") count += countComponents(child as Component);
	}
	return count;
}

/**
 * The component embed of a preview: `{ component: Container }`. Only the
 * component types and the button fields Discord allows in a link preview are
 * used; any other key invalidates the whole payload.
 */
export function buildComponentEmbed(preview: LinkPreview): { component: Component } {
	const lead = preview.subtitle ? `-# ${plainText(preview.subtitle, 120)}` : plainText(preview.description, 120);
	const components: Component[] = [
		{ type: 10, content: `## ${plainText(preview.title)}\n${lead}` }
	];
	if (preview.image) {
		components.push({ type: 12, items: [{ media: { url: preview.image }, description: plainText(preview.title, 100) }] });
	}
	for (const section of preview.sections ?? []) {
		const lines = section.lines.map(line => `- ${plainText(line, 80)}`);
		if (section.more > 0) lines.push(`-# and ${section.more} more`);
		components.push({ type: 10, content: `**${plainText(section.heading, 40)}**\n${lines.join("\n")}` });
	}
	if (preview.footnote) {
		components.push({ type: 10, content: `-# ${plainText(preview.footnote, 120)}` });
	}
	if (preview.progress) {
		const { correct, total, at } = preview.progress;
		const percent = percentOf(correct, total);
		components.push({
			type: 10,
			content: `**Progress**\n\`${progressBar(percent)}\` **${percent}%**\n${correct.toLocaleString("en-US")} of ${total.toLocaleString("en-US")} pixels, as of <t:${Math.floor(at.getTime() / 1000)}:R>`
		});
	}
	if (preview.event) {
		const { event } = preview;
		const ends = Math.floor(event.endsAt.getTime() / 1000);
		const reward = event.rewardDroplets > 0 ? ` · ${event.rewardDroplets.toLocaleString("en-US")} droplets` : "";
		components.push(
			{ type: 14 },
			{
				type: 9,
				components: [{ type: 10, content: `**${plainText(event.title, 60)}**\nEnds <t:${ends}:R>${reward}` }],
				accessory: linkButton({ label: "Go to event", url: event.url })
			},
			{ type: 14 }
		);
	}
	components.push({
		type: 1, components: preview.buttons.slice(0, 5)
			.map(button => linkButton(button)) 
	});
	return { component: { type: 17, accent_color: ACCENT_COLOR, components } };
}

/** The embed as it is written into the page: `<` escaped so it cannot close the script element. */
export function serializeEmbed(embed: { component: Component }): string {
	return JSON.stringify(embed)
		.replaceAll("<", String.raw`<`);
}

/** True when Discord would accept the payload's size and component count. */
export function embedFits(embed: { component: Component }): boolean {
	return Buffer.byteLength(serializeEmbed(embed), "utf8") <= MAX_EMBED_BYTES && countComponents(embed.component) <= MAX_EMBED_COMPONENTS;
}

/* ------------------------------------------------------------------ */
/* The page a crawler gets                                             */
/* ------------------------------------------------------------------ */

const attribute = (text: string) => escapeHtmlAndTrim(text);

/** The tags of a preview, to go right before `</head>`. */
export function previewHeadTags(preview: LinkPreview): string {
	// Apps that read Open Graph only have no bar: the number goes in the line of text.
	const description = preview.progress
		? `${preview.description} · ${percentOf(preview.progress.correct, preview.progress.total)}% painted`
		: preview.description;
	const tags = [
		`<meta property="og:site_name" content="${attribute(brandName())}" />`,
		`<meta property="og:type" content="website" />`,
		`<meta property="og:title" content="${attribute(preview.title)}" />`,
		`<meta property="og:description" content="${attribute(description)}" />`,
		`<meta property="og:url" content="${attribute(preview.url)}" />`
	];
	if (preview.image) {
		tags.push(
			`<meta property="og:image" content="${attribute(preview.image)}" />`,
			`<meta property="og:image:width" content="${PREVIEW_WIDTH}" />`,
			`<meta property="og:image:height" content="${PREVIEW_HEIGHT}" />`,
			`<meta name="twitter:card" content="summary_large_image" />`
		);
	}
	const embed = buildComponentEmbed(preview);
	// A payload over Discord's limits is left out: the Open Graph tags still give a preview.
	if (embedFits(embed)) {
		tags.push(`<script id="discord:component-embed" type="application/json">${serializeEmbed(embed)}</script>`);
	}
	return tags.join("\n    ");
}

/** index.html with the preview's tags in <head>; unchanged when it has no `</head>`. */
export function injectPreview(indexHtml: string, preview: LinkPreview): string {
	const at = indexHtml.indexOf("</head>");
	if (at === -1) return indexHtml;
	return `${indexHtml.slice(0, at)}  ${previewHeadTags(preview)}\n  ${indexHtml.slice(at)}`;
}
