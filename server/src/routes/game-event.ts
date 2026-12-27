import { App, Request } from "@tinyhttp/app";
import { TILE_COUNT } from "../config/pixel.js";
import { COLOR_PALETTE } from "../utils/colors.js";
import { prisma } from "../config/database.js";
import { authMiddleware } from "../middleware/auth.js";
import { handleServiceError } from "../middleware/errorHandler.js";
import { adminMiddleware } from "./admin.js";
import { AuthenticatedRequest } from "../types/index.js";
import { makeEventShareCodes, shareKey } from "../services/event-share.js";
import { ownPixelsPng } from "../services/blind-canvas.js";
import { rateLimiter } from "../services/rate-limiter.js";
import { logModAction } from "../services/moderation-log.js";
import { NotificationService } from "../services/notification.js";

import {
	checkTargetUpload,
	editRunningEvent,
	endEventNow,
	endEventWithoutRewards,
	EVENT_LOW_COOLDOWN_MS,
	EventEdit,
	firstOpenStop,
	getActiveEvents,
	invalidateEventCache,
	joinClash,
	MAX_TARGET_UPLOAD_BYTES,
	PLAY_TX,
	renderTargetPng,
	renewStartNotice,
	serialize,
	targetsCenter,
	validateEventTiles,
	validEventCooldownMs
} from "../services/game-event.js";
import {
	blindCenter,
	BlindConfig,
	ClashConfig,
	EventConfig,
	EventState,
	EventTile,
	EventType,
	hillCenter,
	HillConfig,
	initialState,
	isEventType,
	MosaicConfig,
	openTileLine,
	paintColorsOf,
	publicEventView,
	StopsConfig,
	StopsState,
	teamColors,
	teamName,
	tilesCenter,
	TreasureConfig,
	usesTargets,
	validateEventConfig
} from "../services/game-event-types.js";

const MAX_EVENT_TILES = 100;
const UPLOAD_ID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/;

/** Reads a request body as bytes, up to `limit`; null when it is larger. */
function readBody(req: Request, limit: number): Promise<Buffer | null> {
	return new Promise((resolve, reject) => {
		const chunks: Buffer[] = [];
		let size = 0;
		let over = false;
		req.on("data", (chunk: Buffer) => {
			if (over) return;
			size += chunk.length;
			if (size > limit) {
				over = true;
				chunks.length = 0;
				return;
			}
			chunks.push(chunk);
		});
		req.on("end", () => resolve(over ? null : Buffer.concat(chunks)));
		req.on("error", reject);
	});
}

function intParam(value: unknown, min: number, max: number): number | null {
	const n = Number(value);
	return typeof value === "string" && /^\d+$/.test(value) && n >= min && n <= max ? n : null;
}

/**
 * The parts of the "Event started" notice that depend on the event type. A
 * part that starts with a bold label is shown as its own labelled block.
 */
/** Events where taking pixels from other players is the game say so. */
const PAINT_OVER_ALLOWED = "**Painting over others** Allowed in this event's area.";

function startLines(type: EventType, config: EventConfig, reward: number): (string | null)[] {
	switch (type) {
	case "classic":
		return [reward > 0 ? `**Reward pool** ${reward.toLocaleString()} droplets, split by pixels painted in the event area.` : null];
	case "mosaic": {
		const milestones = (config as MosaicConfig).milestones;
		return [
			"Build the template together and watch the progress bar.",
			milestones.length > 0
				? `**Milestones** Paid to everyone who helped.\n\n${milestones.map(m => `- ${m.percent}%: ${m.droplets.toLocaleString()} droplets`)
					.join("\n")}`
				: null,
			reward > 0 ? `**Final pool** ${reward.toLocaleString()} droplets, split by correct pixels.` : null
		];
	}
	case "tour":
	case "tilebuild": {
		const stops = (config as StopsConfig).stops;
		const what = type === "tour" ? "stop" : "tile";
		const pool = stops.reduce((sum, stop) => sum + stop.reward, 0);
		return [
			`Finish the open ${what} to unlock the next one.`,
			pool > 0 ? `**Each ${what}** Pays droplets to the players who built it.` : null,
			reward > 0 ? `**Bonus** ${reward.toLocaleString()} droplets for finishing them all.` : null
		];
	}
	case "clash": {
		const clash = config as ClashConfig;
		return [
			`**Teams** ${clash.teams.length}, ${clash.teams.some(team => teamColors(team).length > 1) ? "a few colours each" : "one colour each"}. Join from the event panel to get your team.`,
			`**Prize** ${clash.prize.toLocaleString()} droplets per player for the team holding the most pixels at the end.`,
			PAINT_OVER_ALLOWED
		];
	}
	case "treasure": {
		const spots = (config as TreasureConfig).spots;
		return [`**Hidden spots** ${spots.length}. Read the clues in the event panel and paint there first.`];
	}
	case "hill": {
		const hill = config as HillConfig;
		return [
			"**The hill** One whole tile. Every pixel you paint there earns 1 point per second while it stands. Transparent pixels don't count.",
			hill.prize > 0 ? `**Prize** ${hill.prize.toLocaleString()} droplets shared by points among everyone who scored.` : "**Prize** None, just the glory.",
			PAINT_OVER_ALLOWED
		];
	}
	case "blind": {
		const blind = config as BlindConfig;
		return [
			`**The box** ${blind.width} × ${blind.height} pixels. Nobody sees what is painted there, not even the painter, until it ends.`,
			blind.prize > 0 ? `**Prize** ${blind.prize.toLocaleString()} droplets for everyone with ${blind.minPixels.toLocaleString()}+ pixels standing there at the end.` : null
		];
	}
	}
}

/** "**Colours** Only Red, Blue and Yellow can be painted in the area." for a colour-limited event. */
function colorsLine(colors: number[] | null): string | null {
	if (!colors) return null;
	const names = colors.map(id => COLOR_PALETTE[id]?.name ?? `#${id}`);
	const first = names.slice(0, -1)
		.join(", ");
	const list = names.length > 1 ? `${first} and ${names.at(-1)}` : names[0];
	return `**Colours** Only ${list} can be painted in the area.`;
}

/** Rolls back the creation of a tour or tile build with nothing left to paint. */
const ALREADY_PAINTED = new Error("already painted");

const COOLDOWN_RANGE = "The event cooldown must be a whole number of seconds from 1 to 30";

/** The text of the "Event started" notice. */
function startNotice(event: { message: string | null; type: EventType; config: EventConfig; state: EventState; rewardDroplets: number; lowerCooldown: boolean; cooldownMs: number; endsAt: Date }): string {
	const seconds = event.cooldownMs / 1000;
	return [
		event.message,
		...startLines(event.type, event.config, event.rewardDroplets),
		colorsLine(paintColorsOf(event)),
		event.lowerCooldown ? `**Boost** Pixel recharge is ${seconds} ${seconds === 1 ? "second" : "seconds"} for everyone while the event runs.` : null,
		// A UTC timestamp: the site writes it in the reader's own time zone.
		`**Ends** ${event.endsAt.toISOString()}`,
		event.type === "tilebuild" ? openTileLine((event.state as StopsState).stop, (event.config as StopsConfig).stops.length) : null
	].filter(Boolean)
		.join("\n\n");
}

export default function (app: App) {
	/**
	 * Player-facing: running events (map outlines + info). The server keeps
	 * the list 15 s (services/game-event.ts); browsers and proxies may keep
	 * the answer 30 s (Cache-Control).
	 */
	app.get("/event/active", async (_req, res) => {
		try {
			const active = await getActiveEvents(prisma);
			res.setHeader("Cache-Control", "public, max-age=30");
			return res.json({
				events: active.map(event => ({
					id: event.id,
					title: event.title,
					message: event.message,
					type: event.type,
					rewardDroplets: event.rewardDroplets,
					lowerCooldown: event.lowerCooldown,
					cooldownMs: event.cooldownMs,
					startsAt: event.startsAt,
					endsAt: event.endsAt,
					// tiles, activeTiles, location, templateCode, play: what a player may see of the type.
					...publicEventView(event)
				}))
			});
		} catch (error) {
			console.error("Error listing active events:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});

	/** The signed-in player's part in the running events: clash team and droplets earned so far. */
	app.get("/event/mine", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const userId = req.user!.id;
			const active = await getActiveEvents(prisma);
			const ids = active.filter(event => event.type !== "classic")
				.map(event => event.id);
			if (ids.length === 0) return res.json({ events: [] });
			const [members, awards] = await Promise.all([
				prisma.gameEventMember.findMany({ where: { userId, eventId: { in: ids } } }),
				prisma.gameEventAward.findMany({ where: { userId, eventId: { in: ids } }, select: { eventId: true, droplets: true } })
			]);
			return res.json({
				events: active.filter(event => ids.includes(event.id))
					.map(event => {
						const member = members.find(m => m.eventId === event.id);
						return {
							id: event.id,
							team: member?.team ?? null,
							teamColorId: member && event.type === "clash" ? (event.config as ClashConfig).teams[member.team]?.colorId ?? null : null,
							teamColors: member && event.type === "clash" ? teamColors((event.config as ClashConfig).teams[member.team]) : null,
							teamName: member && event.type === "clash" ? teamName((event.config as ClashConfig).teams[member.team], member.team) : null,
							droplets: awards.filter(a => a.eventId === event.id)
								.reduce((sum, a) => sum + a.droplets, 0)
						};
					})
			});
		} catch (error) {
			console.error("Error reading event membership:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});

	/** Blind canvas: the viewer's own pixels in the box, a transparent tile-sized PNG (services/blind-canvas.ts). */
	app.get("/event/:id/blind/mine.png", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const id = /^\d{1,10}$/.test(req.params["id"] ?? "") ? Number(req.params["id"]) : 0;
			if (!rateLimiter.checkRateLimit(String(req.user!.id), 30, 60_000, "blind-mine").allowed) {
				return res.status(429)
					.json({ error: "Too many requests. Please try again later.", status: 429 });
			}
			const own = id > 0 ? await ownPixelsPng(prisma, id, req.user!.id) : null;
			if (!own) {
				return res.status(404)
					.json({ error: "Not Found", status: 404 });
			}
			res.setHeader("Content-Type", "image/png");
			res.setHeader("Cache-Control", "private, no-store");
			return res.send(own.png);
		} catch (error) {
			console.error("Error drawing own blind pixels:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});

	/** Colour clash: get a team (the smallest one; joining again answers the same team). */
	app.post("/event/:id/join", authMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const id = Number.parseInt(req.params["id"] ?? "") || 0;
			const user = await prisma.user.findUnique({ where: { id: req.user!.id }, select: { banned: true, timeoutUntil: true } });
			if (!user || user.banned || user.timeoutUntil > new Date()) {
				return res.status(403)
					.json({ error: "Suspended accounts cannot join events", status: 403 });
			}
			const joined = await joinClash(prisma, id, req.user!.id);
			return res.json({ success: true, team: joined.team, teamColorId: joined.colorId, teamColors: joined.colors, teamName: joined.name });
		} catch (error) {
			return handleServiceError(error as Error, res);
		}
	});

	/** Template image of one tile of an unlocked stop (transparent PNG), for the map overlay. */
	app.get("/event/:id/template/:stop/:tileX/:tileY", async (req, res) => {
		try {
			const id = intParam(req.params["id"], 1, 2 ** 31 - 1);
			const stop = intParam(req.params["stop"], 0, 99);
			const tileX = intParam(req.params["tileX"], 0, TILE_COUNT - 1);
			const tileY = intParam(req.params["tileY"], 0, TILE_COUNT - 1);
			const png = id === null || stop === null || tileX === null || tileY === null ? null : await renderTargetPng(prisma, id, stop, tileX, tileY);
			if (!png) {
				return res.status(404)
					.json({ error: "Not Found", status: 404 });
			}
			res.setHeader("Content-Type", "image/png");
			// A template never changes once its event exists.
			res.setHeader("Cache-Control", "public, max-age=86400, immutable");
			return res.send(png);
		} catch (error) {
			console.error("Error rendering event template:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});

	/** Admin: every event, newest first (payouts included once settled). */
	app.get("/admin/game-events", authMiddleware, adminMiddleware, async (_req, res) => {
		try {
			const rows = await prisma.gameEvent.findMany({
				orderBy: { createdAt: "desc" },
				// The admin page searches this list in the browser, so it gets every event a server realistically has.
				take: 1000
			});
			// "server": this server makes template share codes itself; "browser": the admin page does.
			return res.json({ events: rows.map(serialize), shareCodes: shareKey() ? "server" : "browser" });
		} catch (error) {
			console.error("Error listing events:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});

	/**
	 * Admin: upload the template of ONE tile of one stop before creating a
	 * mosaic, tour or tile build. Body: the deflated 1000x1000 colour id grid
	 * (application/octet-stream). `uploadId` is a UUID the client makes up
	 * and passes to POST /admin/game-events. Unused uploads go after a day.
	 */
	app.post("/admin/game-events/targets", authMiddleware, adminMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const uploadId = String(req.query["uploadId"] ?? "");
			const stop = intParam(req.query["stop"], 0, 99);
			const tileX = intParam(req.query["tileX"], 0, TILE_COUNT - 1);
			const tileY = intParam(req.query["tileY"], 0, TILE_COUNT - 1);
			if (!UPLOAD_ID.test(uploadId) || stop === null || tileX === null || tileY === null) {
				return res.status(400)
					.json({ error: "Bad upload address", status: 400 });
			}
			const body = await readBody(req, MAX_TARGET_UPLOAD_BYTES);
			if (!body) {
				return res.status(413)
					.json({ error: "This tile's template is too large", status: 413 });
			}
			const checked = checkTargetUpload(body);
			if (!checked) {
				return res.status(400)
					.json({ error: "That is not a tile template", status: 400 });
			}
			if (checked.total === 0) {
				return res.status(400)
					.json({ error: "This tile's template is empty", status: 400 });
			}
			const existing = await prisma.gameEventTarget.count({ where: { uploadId, eventId: null } });
			if (existing >= MAX_EVENT_TILES) {
				return res.status(400)
					.json({ error: "A template covers at most 100 tiles", status: 400 });
			}
			const data = new Uint8Array(body);
			await prisma.gameEventTarget.upsert({
				where: { uploadId_stop_tileX_tileY: { uploadId, stop, tileX, tileY } },
				update: { data, total: checked.total },
				create: { uploadId, stop, tileX, tileY, data, total: checked.total }
			});
			return res.json({ success: true, total: checked.total });
		} catch (error) {
			console.error("Error storing event template:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});

	app.post("/admin/game-events", authMiddleware, adminMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const { title, message, tiles, endsAt, templateCode, rewardDroplets, lowerCooldown, cooldownMs, uploadId } = req.body ?? {};
			const type: unknown = req.body?.type ?? "classic";
			const bad = (error: string) => res.status(400)
				.json({ error, status: 400 });
			if (!isEventType(type)) return bad("Unknown event type");
			if (typeof title !== "string" || title.trim().length === 0 || title.length > 120) {
				return bad("Title is required (max 120 characters)");
			}
			const ends = new Date(String(endsAt ?? ""));
			if (Number.isNaN(ends.getTime()) || ends <= new Date()) {
				return bad("The end date must be in the future");
			}
			const reward = Number(rewardDroplets);
			if (!Number.isInteger(reward) || reward < 0 || reward > 100_000_000) {
				return bad("Reward must be between 0 and 100,000,000 droplets");
			}
			const codeAllowed = type === "classic" || type === "mosaic";
			if (templateCode != null && templateCode !== "" && (!codeAllowed || !/^[\dA-Za-z]{6,20}$/.test(String(templateCode)))) {
				return bad("That template share code doesn't look valid");
			}
			const validated = validateEventConfig(type, req.body?.config);
			if ("error" in validated) return bad(validated.error);
			const config = validated.config;

			// Where the event is: picked tiles (classic, clash), the tiles of the
			// uploaded template (mosaic, tour, tile build) or nowhere (treasure).
			let validTiles: EventTile[] = [];
			let firstStopTotal = 0;
			let templateCenter: { lat: number; lng: number } | null = null;
			if (type === "classic" || type === "clash") {
				const picked = validateEventTiles(tiles);
				if (!picked) return bad("Pick between 1 and 100 valid tiles");
				validTiles = picked;
			} else if (usesTargets(type)) {
				if (typeof uploadId !== "string" || !UPLOAD_ID.test(uploadId)) return bad("Upload the template first");
				const targets = await prisma.gameEventTarget.findMany({
					where: { uploadId, eventId: null },
					select: { stop: true, tileX: true, tileY: true, total: true, data: true },
					orderBy: [{ stop: "asc" }, { tileY: "asc" }, { tileX: "asc" }]
				});
				const stopCount = type === "mosaic" ? 1 : (config as StopsConfig).stops.length;
				const perStop = Array.from({ length: stopCount }, () => [] as EventTile[]);
				for (const target of targets) {
					if (target.stop >= stopCount) return bad("The template has more stops than the event");
					perStop[target.stop]!.push({ x: target.tileX, y: target.tileY });
				}
				if (perStop.some(list => list.length === 0)) return bad("Every stop needs a template");
				if (targets.length > MAX_EVENT_TILES) return bad("A template covers at most 100 tiles");
				const seen = new Set<string>();
				for (const target of targets) {
					const key = `${target.tileX},${target.tileY}`;
					if (!seen.has(key)) validTiles.push({ x: target.tileX, y: target.tileY });
					seen.add(key);
				}
				firstStopTotal = targets.filter(t => t.stop === 0)
					.reduce((sum, t) => sum + t.total, 0);
				if (type !== "mosaic") {
					for (const [index, stop] of (config as StopsConfig).stops.entries()) {
						stop.tiles = perStop[index]!;
						Object.assign(stop, targetsCenter(targets.filter(t => t.stop === index)) ?? tilesCenter(stop.tiles));
					}
				}
				templateCenter = targetsCenter(targets.filter(t => t.stop === 0));
			}
			if (type === "hill") {
				const hill = config as HillConfig;
				validTiles = [{ x: hill.tileX, y: hill.tileY }];
				templateCenter = hillCenter(hill);
			}
			if (type === "blind") {
				const blind = config as BlindConfig;
				validTiles = [{ x: blind.tileX, y: blind.tileY }];
				templateCenter = blindCenter(blind);
			}
			// A blind canvas shares its tile with no other open event: another
			// event's progress, standings or template scan there would give away
			// what was painted in the hidden box.
			if (validTiles.length > 0) {
				const open = await prisma.gameEvent.findMany({ where: { endedAt: null, endsAt: { gt: new Date() } }, select: { type: true, tiles: true } });
				const mine = new Set(validTiles.map(tile => `${tile.x},${tile.y}`));
				const clash = open.some((other) => {
					if (type !== "blind" && other.type !== "blind") return false;
					let theirs: EventTile[] = [];
					try {
						theirs = JSON.parse(other.tiles) as EventTile[];
					} catch {
						return false;
					}
					return theirs.some(tile => mine.has(`${tile.x},${tile.y}`));
				});
				if (clash) return bad(type === "blind" ? "Another event is running on this tile" : "A blind canvas is running on one of these tiles");
			}
			const center = templateCenter ?? tilesCenter(validTiles);
			const cooldown = lowerCooldown === true;
			if (cooldownMs !== undefined && cooldownMs !== null && !validEventCooldownMs(cooldownMs)) return bad(COOLDOWN_RANGE);
			const eventCooldownMs: number | null = cooldownMs ?? null;
			const data = {
				title: title.trim(),
				message: typeof message === "string" && message.trim() !== ""
					? message.trim()
						.slice(0, 4000)
					: null,
				tiles: JSON.stringify(validTiles),
				locationLat: center.lat,
				locationLng: center.lng,
				templateCode: templateCode ? String(templateCode) : null,
				rewardDroplets: reward,
				lowerCooldown: cooldown,
				cooldownMs: eventCooldownMs,
				endsAt: ends,
				createdBy: req.user!.id,
				type,
				config: config ? JSON.stringify(config) : null,
				state: type === "classic" ? null : JSON.stringify(initialState(type, config, firstStopTotal))
			};
			// The event and its template rows commit together. A tour or tile
			// build starts at its first stop that is not painted yet.
			let firstStop = 0;
			const event = await prisma.$transaction(async (tx) => {
				const created = await tx.gameEvent.create({ data });
				if (usesTargets(type)) {
					await tx.gameEventTarget.updateMany({ where: { uploadId: String(uploadId), eventId: null }, data: { eventId: created.id } });
				}
				if (type === "tour" || type === "tilebuild") {
					const open = await firstOpenStop(tx, created.id, config as StopsConfig, created.startsAt);
					if (!open) throw ALREADY_PAINTED;
					firstStop = open.stop;
					if (open.stop > 0) {
						await tx.gameEvent.update({ where: { id: created.id }, data: { state: JSON.stringify({ stop: open.stop, correct: 0, total: open.total, percent: 0 }) } });
					}
				}
				return created;
			}, PLAY_TX)
				.catch((error: unknown) => {
					if (error === ALREADY_PAINTED) return null;
					throw error;
				});
			if (!event) return bad("This template is already painted on the canvas");
			// With the share service's key the server makes the codes the request left out.
			let eventCode = event.templateCode;
			let shareCodes: { made: number; wanted: number } | null = null;
			if (shareKey() && usesTargets(type)) {
				const shared = await makeEventShareCodes(prisma, event, type, type === "mosaic" ? null : config as StopsConfig, firstStop, invalidateEventCache);
				eventCode = shared.templateCode;
				shareCodes = { made: shared.made, wanted: shared.wanted };
			}
			invalidateEventCache();
			// Tell every player the event is on — with the location attached so
			// the notification's "Open event location" button jumps them there.
			try {
				const notifications = new NotificationService(prisma);
				const stops = type === "tour" || type === "tilebuild" ? (config as StopsConfig).stops : null;
				const firstCode = stops ? stops[firstStop]!.templateCode : eventCode;
				const place = stops && firstStop > 0 ? { lat: stops[firstStop]!.lat, lng: stops[firstStop]!.lng } : center;
				await notifications.createSystemNotification(
					"event",
					`Event started: ${event.title}`,
					startNotice({ message: event.message, type, config, state: { stop: firstStop, correct: 0, total: 0, percent: 0 }, rewardDroplets: reward, lowerCooldown: cooldown, cooldownMs: eventCooldownMs ?? EVENT_LOW_COOLDOWN_MS, endsAt: ends }),
					{
						// A treasure hunt has no place to jump to.
						...(type === "treasure" ? {} : { location: { lat: place.lat, lng: place.lng, zoom: 12 } }),
						...(firstCode ? { templateCode: firstCode } : {}),
						eventId: event.id
					}
				);
			} catch (notifyError) {
				console.error("[GameEvent] start broadcast failed:", notifyError);
			}
			void logModAction(prisma, {
				actorId: req.user!.id,
				action: "event-create",
				details: {
					eventId: event.id,
					title: event.title,
					...(type === "classic" ? {} : { type }),
					tiles: validTiles.length,
					rewardDroplets: reward,
					lowerCooldown: cooldown,
					...(cooldown && eventCooldownMs !== null ? { cooldownMs: eventCooldownMs } : {}),
					endsAt: ends.toISOString()
				}
			});
			return res.json({ success: true, id: event.id, ...(shareCodes ? { shareCodes } : {}) });
		} catch (error) {
			console.error("Error creating event:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});

	/**
	 * Admin: change a running event. Body: any of title, message, endsAt,
	 * rewardDroplets, lowerCooldown, templateCode (classic, mosaic),
	 * stopRewards (tour, tile build: one pool per stop) and prize,
	 * participation (clash). Where the event is and its template stay as
	 * they are. The "Event started" notice follows the change.
	 */
	app.post("/admin/game-events/:id/edit", authMiddleware, adminMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const id = Number.parseInt(req.params["id"] ?? "") || 0;
			const bad = (error: string, status = 400) => res.status(status)
				.json({ error, status });
			const body = (req.body ?? {}) as Record<string, unknown>;
			const droplets = (value: unknown) => typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 100_000_000;
			const edit: EventEdit = {};
			if (body["title"] !== undefined) {
				if (typeof body["title"] !== "string" || body["title"].trim().length === 0 || body["title"].length > 120) {
					return bad("Title is required (max 120 characters)");
				}
				edit.title = body["title"].trim();
			}
			if (body["message"] !== undefined) {
				if (body["message"] !== null && typeof body["message"] !== "string") return bad("The description must be text");
				const text = (body["message"] ?? "").trim();
				edit.message = text === "" ? null : text.slice(0, 4000);
			}
			if (body["endsAt"] !== undefined) {
				const ends = new Date(String(body["endsAt"]));
				if (Number.isNaN(ends.getTime()) || ends <= new Date()) return bad("The end date must be in the future");
				edit.endsAt = ends;
			}
			if (body["rewardDroplets"] !== undefined) {
				if (!droplets(body["rewardDroplets"])) return bad("Reward must be between 0 and 100,000,000 droplets");
				edit.rewardDroplets = body["rewardDroplets"] as number;
			}
			if (body["lowerCooldown"] !== undefined) {
				if (typeof body["lowerCooldown"] !== "boolean") return bad("lowerCooldown must be true or false");
				edit.lowerCooldown = body["lowerCooldown"];
			}
			if (body["cooldownMs"] !== undefined) {
				if (!validEventCooldownMs(body["cooldownMs"])) return bad(COOLDOWN_RANGE);
				edit.cooldownMs = body["cooldownMs"];
			}
			if (body["templateCode"] !== undefined) {
				const code = body["templateCode"];
				if (code !== null && code !== "" && (typeof code !== "string" || !/^[\dA-Za-z]{6,20}$/.test(code))) {
					return bad("That template share code doesn't look valid");
				}
				edit.templateCode = code ? String(code) : null;
			}
			if (body["stopRewards"] !== undefined) {
				const rewards = body["stopRewards"];
				if (!Array.isArray(rewards) || !rewards.every(droplets)) return bad("Every pool must be between 0 and 100,000,000 droplets");
				edit.stopRewards = rewards as number[];
			}
			for (const key of ["prize", "participation"] as const) {
				if (body[key] === undefined) continue;
				if (!droplets(body[key])) return bad("Prizes must be between 0 and 100,000,000 droplets");
				edit[key] = body[key] as number;
			}
			if (Object.keys(edit).length === 0) return bad("Nothing to change");
			const before = await prisma.gameEvent.findUnique({ where: { id } });
			if (!before) return bad("Event not found", 404);

			const result = await editRunningEvent(prisma, id, edit);
			if ("error" in result) return bad(result.error);
			const event = result.event;
			// The start notice says the new things, and comes back as new when a player would notice the change.
			try {
				const changed = [
					before.title === event.title ? null : "name",
					before.message === event.message ? null : "description",
					before.endsAt.getTime() === event.endsAt.getTime() ? null : "end time",
					before.rewardDroplets === event.rewardDroplets && before.config === (event.config ? JSON.stringify(event.config) : null) ? null : "rewards",
					before.lowerCooldown === event.lowerCooldown && (!event.lowerCooldown || (before.cooldownMs ?? 2000) === event.cooldownMs) ? null : "boost",
					before.templateCode === event.templateCode ? null : "template"
				].filter(Boolean);
				const notice = await prisma.systemNotification.findFirst({ where: { eventId: id, title: { startsWith: "Event started: " } }, select: { id: true } });
				if (notice && changed.length > 0) {
					await renewStartNotice(
						prisma,
						notice.id,
						{ title: `Event started: ${event.title}`, message: startNotice(event), ...(event.type === "tour" || event.type === "tilebuild" ? {} : { templateCode: event.templateCode }) },
						`Changed: ${changed.join(", ")}`
					);
				}
			} catch (notifyError) {
				console.error("[GameEvent] start notice update failed:", notifyError);
			}
			void logModAction(prisma, {
				actorId: req.user!.id,
				action: "event-edit",
				details: {
					eventId: id,
					title: event.title,
					...edit,
					...(edit.endsAt ? { endsAt: edit.endsAt.toISOString() } : {})
				}
			});
			return res.json({ success: true });
		} catch (error) {
			console.error("Error editing event:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});

	/**
	 * End an event immediately: pull endsAt to now and settle right away.
	 * Body `{ rewards: false }` ends it without paying anything instead.
	 */
	app.post("/admin/game-events/:id/end", authMiddleware, adminMiddleware, async (req: AuthenticatedRequest, res) => {
		try {
			const id = Number.parseInt(req.params["id"] ?? "") || 0;
			const event = await prisma.gameEvent.findUnique({ where: { id } });
			if (!event) {
				return res.status(404)
					.json({ error: "Event not found", status: 404 });
			}
			if (event.endedAt) {
				return res.status(400)
					.json({ error: "This event has already ended", status: 400 });
			}
			const endedEarly = event.endsAt > new Date();
			if (req.body?.rewards === false) {
				if (!await endEventWithoutRewards(prisma, id)) {
					return res.status(400)
						.json({ error: "This event has already ended", status: 400 });
				}
				void logModAction(prisma, {
					actorId: req.user!.id,
					action: "event-end",
					details: { eventId: id, title: event.title, scheduledEnd: event.endsAt.toISOString(), endedEarly, rewards: false }
				});
				return res.json({ success: true });
			}
			const outcome = await endEventNow(prisma, id);
			if (outcome === "busy") {
				return res.status(409)
					.json({ error: "This event is already ending", status: 409 });
			}
			if (outcome === "gone") {
				return res.status(400)
					.json({ error: "This event has already ended", status: 400 });
			}
			// Who ended it (audit B-29): the payout row names the system (actor
			// 0), so without this row the admin was not on record.
			void logModAction(prisma, {
				actorId: req.user!.id,
				action: "event-end",
				details: { eventId: id, title: event.title, scheduledEnd: event.endsAt.toISOString(), endedEarly }
			});
			return res.json({ success: true });
		} catch (error) {
			console.error("Error ending event:", error);
			return res.status(500)
				.json({ error: "Internal Server Error", status: 500 });
		}
	});
}
