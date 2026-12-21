import { aroundTheEdge, TILE_COUNT, TILE_SIZE } from "../config/pixel.js";
import { isPaintableColor } from "../utils/colors.js";

/**
 * Event types: the settings (`config`) and progress (`state`) of each kind
 * of site event, their validation, and the view a player may see.
 *
 * - classic: an area and a droplet pool split by pixels painted.
 * - mosaic: one template; milestones pay everyone who helped.
 * - tour: a chain of templates anywhere on the map, one unlocked at a time.
 * - tilebuild: one large image cut into game tiles, built one tile at a time.
 * - clash: teams with a palette of up to three colours each; the team whose
 *   colours hold most pixels wins.
 * - treasure: hidden spots; the first players to paint there win.
 * - hill: king of the hill. One small square; every few minutes the alliance
 *   whose members hold most of its pixels holds the hill. The alliance that
 *   held it longest wins.
 * - blind: blind canvas. Nobody sees the pixels inside the area while it
 *   runs (services/blind-canvas.ts); they are revealed when it ends. Every
 *   painter with enough pixels there gets the prize.
 *
 * Treasure coordinates stay in `config` and are only shown once a spot is
 * found (publicEventView).
 */

export const EVENT_TYPES = ["classic", "mosaic", "tour", "tilebuild", "clash", "treasure", "hill", "blind"] as const;
export type EventType = typeof EVENT_TYPES[number];

export function isEventType(value: unknown): value is EventType {
	return typeof value === "string" && (EVENT_TYPES as readonly string[]).includes(value);
}

/** Types that follow a template stored in GameEventTarget. */
export function usesTargets(type: EventType): type is "mosaic" | "tour" | "tilebuild" {
	return type === "mosaic" || type === "tour" || type === "tilebuild";
}

export interface EventTile {
	x: number;
	y: number;
}

export interface Milestone {
	percent: number;
	droplets: number;
}

export interface MosaicConfig {
	milestones: Milestone[];
	/** Correct pixels a player must hold to receive a milestone. */
	minPixels: number;
}

export interface StopConfig {
	title: string | null;
	templateCode: string | null;
	/** Droplet pool of this stop, split by correct pixels when it completes. */
	reward: number;
	/** Filled by the server from the uploaded template. */
	tiles: EventTile[];
	lat: number;
	lng: number;
}

export interface StopsConfig {
	stops: StopConfig[];
	/** Percent of a stop's template that completes it. */
	completePercent: number;
}

/**
 * One clash team. `colorId` is the team's main colour (what a badge shows);
 * `colors` is every colour that scores for the team. A clash made before
 * palettes existed has only `colorId`: read teams with teamColors().
 */
export interface ClashTeam {
	colorId: number;
	colors?: number[];
	name?: string | null;
}

export interface ClashPreset {
	key: string;
	name: string;
	/** The main colour: one of `colors`. */
	colorId: number;
	colors: [number, number, number];
}

/** The team palettes an admin picks from (palette indexes of utils/colors.ts). */
export const CLASH_PRESETS: readonly ClashPreset[] = [
	{ key: "red", name: "Red", colorId: 7, colors: [6, 7, 33] },
	{ key: "yellow", name: "Yellow", colorId: 10, colors: [9, 10, 11] },
	{ key: "green", name: "Green", colorId: 13, colors: [12, 13, 14] },
	{ key: "teal", name: "Teal", colorId: 16, colors: [15, 16, 17] },
	{ key: "blue", name: "Blue", colorId: 19, colors: [18, 19, 20] },
	{ key: "indigo", name: "Indigo", colorId: 21, colors: [21, 22, 46] },
	{ key: "purple", name: "Purple", colorId: 24, colors: [23, 24, 25] },
	{ key: "pink", name: "Pink", colorId: 27, colors: [26, 27, 28] },
	{ key: "brown", name: "Brown", colorId: 30, colors: [29, 30, 31] },
	{ key: "gray", name: "Gray", colorId: 3, colors: [2, 3, 4] }
];

export const MAX_TEAM_COLORS = 3;

/** Every colour that scores for a team (a team stored with one colour has a one-colour palette). */
export function teamColors(team: ClashTeam | undefined): number[] {
	if (!team) return [];
	return Array.isArray(team.colors) && team.colors.length > 0 ? team.colors : [team.colorId];
}

/** "Red" for a preset team, "Team 2" for a team without a name. */
export function teamName(team: ClashTeam | undefined, index: number): string {
	return team?.name || `Team ${index + 1}`;
}

export interface ClashConfig {
	teams: ClashTeam[];
	/** Droplets for each qualifying member of a winning team. */
	prize: number;
	/** Droplets for each qualifying member of another team. */
	participation: number;
	/** Pixels in the team's colours a member must hold to qualify. */
	minPixels: number;
}

export interface TreasureSpot {
	tileX: number;
	tileY: number;
	x: number;
	y: number;
	radius: number;
	clue: string;
	winners: number;
	droplets: number;
}

export interface TreasureConfig {
	spots: TreasureSpot[];
	/** The only colours that can be painted in the event's area (see paintColorsOf). */
	paintColors?: number[];
}

/** A classic event only has a config when it limits the colours. */
export interface ClassicConfig {
	paintColors: number[];
}

/** King of the hill: one whole game tile and a prize pool. */
export interface HillConfig {
	tileX: number;
	tileY: number;
	/** Droplets shared by points among everyone who scored. */
	prize: number;
	paintColors?: number[];
}

/** Blind canvas: the hidden box, inside one game tile. */
export interface BlindConfig {
	tileX: number;
	tileY: number;
	/** Top-left pixel of the box in the tile. */
	x: number;
	y: number;
	width: number;
	height: number;
	/** Droplets for each painter with minPixels standing in the box at the end. */
	prize: number;
	minPixels: number;
	paintColors?: number[];
}

export type EventConfig = ClassicConfig | MosaicConfig | StopsConfig | ClashConfig | TreasureConfig | HillConfig | BlindConfig | null;

/** Most colours a colour-limited event allows. */
export const MAX_PAINT_COLORS = 8;
/** The event types that can limit the colours of their area; the others have colour rules of their own. */
export const COLOR_LIMIT_TYPES: readonly EventType[] = ["classic", "treasure", "hill", "blind"];

/** The only colours paintable in the event's area, or null when any colour goes. */
export function paintColorsOf(event: { type: string; config: unknown }): number[] | null {
	if (!COLOR_LIMIT_TYPES.includes(event.type as EventType)) return null;
	const colors = (event.config as { paintColors?: unknown } | null)?.paintColors;
	return Array.isArray(colors) && colors.length > 0 ? colors.map(Number) : null;
}

export interface MosaicState {
	correct: number;
	total: number;
	percent: number;
	/** Indexes of the milestones already paid. */
	hit: number[];
}

export interface StopsState {
	/** Index of the stop being built; equals the stop count once all are done. */
	stop: number;
	correct: number;
	total: number;
	percent: number;
}

export interface ClashState {
	scores: number[];
	sizes: number[];
}

export interface TreasureState {
	spots: { winners: { userId: number; name: string }[] }[];
}

export interface HillPlayer {
	userId: number;
	name: string;
	points: number;
}

export interface HillState {
	/** When the tile was last counted, ISO; null before the first count. */
	checkedAt: string | null;
	/** Points (pixel-seconds) per painter, by user id. */
	points: Record<string, number>;
	/** Standing pixels per painter at the last count, by user id. */
	standing: Record<string, number>;
	/** The painters with the most points, named. */
	top: HillPlayer[];
	/** Standing pixels painted during the event at the last count. */
	pixels: number;
}

export interface BlindState {
	/** When the box was cleared at the start, ISO; null before. */
	maskedAt: string | null;
	/** Painters and pixels so far, for the panel (no picture). */
	painters: number;
	pixels: number;
}

export type EventState = MosaicState | StopsState | ClashState | TreasureState | HillState | BlindState | null;

export const MAX_MILESTONES = 10;
export const MAX_STOPS = 100;
export const MAX_TEAMS = 8;
export const MAX_SPOTS = 20;
export const MAX_SPOT_RADIUS = 50;
export const MAX_SPOT_WINNERS = 100;
export const MAX_DROPLETS = 100_000_000;

function wholeNumber(value: unknown, min: number, max: number): number | null {
	const n = Number(value);
	return typeof value !== "boolean" && value !== null && value !== "" && Number.isInteger(n) && n >= min && n <= max ? n : null;
}

function shortText(value: unknown, max: number): string | null {
	return typeof value === "string" && value.trim() !== ""
		? value.trim()
			.slice(0, max)
		: null;
}

/** True for a palette colour a player can paint with (never 0, the eraser). */
export function isPaintColor(colorId: number): boolean {
	return isPaintableColor(colorId);
}

type Validated<T> = { config: T } | { error: string };

function validateMosaic(raw: Record<string, unknown>): Validated<MosaicConfig> {
	const list = Array.isArray(raw["milestones"]) ? raw["milestones"] : [];
	if (list.length > MAX_MILESTONES) return { error: `At most ${MAX_MILESTONES} milestones` };
	const milestones: Milestone[] = [];
	for (const entry of list) {
		const percent = wholeNumber((entry as Milestone)?.percent, 1, 100);
		const droplets = wholeNumber((entry as Milestone)?.droplets, 1, MAX_DROPLETS);
		if (percent === null || droplets === null) return { error: "Each milestone needs a percent from 1 to 100 and a droplet amount" };
		if (milestones.some(m => m.percent === percent)) return { error: "Two milestones have the same percent" };
		milestones.push({ percent, droplets });
	}
	milestones.sort((a, b) => a.percent - b.percent);
	const minPixels = wholeNumber(raw["minPixels"] ?? 1, 1, 1_000_000);
	if (minPixels === null) return { error: "Minimum pixels must be between 1 and 1,000,000" };
	return { config: { milestones, minPixels } };
}

function validateStops(raw: Record<string, unknown>): Validated<StopsConfig> {
	const list = Array.isArray(raw["stops"]) ? raw["stops"] : [];
	if (list.length === 0 || list.length > MAX_STOPS) return { error: `Add between 1 and ${MAX_STOPS} stops` };
	const stops: StopConfig[] = [];
	for (const entry of list) {
		const reward = wholeNumber((entry as StopConfig)?.reward ?? 0, 0, MAX_DROPLETS);
		if (reward === null) return { error: "A stop reward must be between 0 and 100,000,000 droplets" };
		const code = (entry as StopConfig)?.templateCode;
		if (code != null && code !== "" && !/^[\dA-Za-z]{6,20}$/.test(String(code))) {
			return { error: "That template share code doesn't look valid" };
		}
		stops.push({ title: shortText((entry as StopConfig)?.title, 80), templateCode: code ? String(code) : null, reward, tiles: [], lat: 0, lng: 0 });
	}
	const completePercent = wholeNumber(raw["completePercent"] ?? 95, 1, 100);
	if (completePercent === null) return { error: "The completion percent must be between 1 and 100" };
	return { config: { stops, completePercent } };
}

function validateClash(raw: Record<string, unknown>): Validated<ClashConfig> {
	const list = Array.isArray(raw["teams"]) ? raw["teams"] : [];
	if (list.length < 2 || list.length > MAX_TEAMS) return { error: `Pick between 2 and ${MAX_TEAMS} team colours` };
	// A team is `{ preset }` (a named palette), `{ colors }` (1 to 3 colours)
	// or `{ colorId }` (one colour, as before palettes existed).
	const teams: ClashTeam[] = [];
	const taken = new Set<number>();
	for (const entry of list) {
		const raw = (entry ?? {}) as { preset?: unknown; colors?: unknown; colorId?: unknown; name?: unknown };
		let team: ClashTeam;
		if (raw.preset !== undefined && raw.preset !== null) {
			const preset = CLASH_PRESETS.find(p => p.key === raw.preset);
			if (!preset) return { error: "A team palette is not known" };
			team = { colorId: preset.colorId, colors: [...preset.colors], name: preset.name };
		} else if (Array.isArray(raw.colors)) {
			const colors = raw.colors.map(Number);
			if (colors.length === 0 || colors.length > MAX_TEAM_COLORS) return { error: `A team has between 1 and ${MAX_TEAM_COLORS} colours` };
			if (!colors.every(isPaintColor)) return { error: "A team colour is not in the palette" };
			const main = Number(raw.colorId);
			team = { colorId: colors.includes(main) ? main : colors[0]!, colors };
		} else {
			const colorId = Number(raw.colorId);
			if (!isPaintColor(colorId)) return { error: "A team colour is not in the palette" };
			team = { colorId, colors: [colorId] };
		}
		// A team without a preset may carry its own short name.
		const ownName = team.name ? null : shortText(raw.name, 30);
		if (ownName) team.name = ownName;
		for (const colorId of team.colors!) {
			if (taken.has(colorId)) return { error: "Two teams have the same colour" };
			taken.add(colorId);
		}
		teams.push(team);
	}
	const prize = wholeNumber(raw["prize"], 0, MAX_DROPLETS);
	const participation = wholeNumber(raw["participation"] ?? 0, 0, MAX_DROPLETS);
	const minPixels = wholeNumber(raw["minPixels"] ?? 1, 1, 1_000_000);
	if (prize === null || participation === null) return { error: "Prizes must be between 0 and 100,000,000 droplets" };
	if (minPixels === null) return { error: "Minimum pixels must be between 1 and 1,000,000" };
	return { config: { teams, prize, participation, minPixels } };
}

function validateTreasure(raw: Record<string, unknown>): Validated<TreasureConfig> {
	const list = Array.isArray(raw["spots"]) ? raw["spots"] : [];
	if (list.length === 0 || list.length > MAX_SPOTS) return { error: `Add between 1 and ${MAX_SPOTS} treasure spots` };
	const spots: TreasureSpot[] = [];
	for (const entry of list) {
		const spot = entry as TreasureSpot;
		const tileX = wholeNumber(spot?.tileX, 0, TILE_COUNT - 1);
		const tileY = wholeNumber(spot?.tileY, 0, TILE_COUNT - 1);
		const x = wholeNumber(spot?.x, 0, TILE_SIZE - 1);
		const y = wholeNumber(spot?.y, 0, TILE_SIZE - 1);
		if (tileX === null || tileY === null || x === null || y === null) return { error: "A treasure spot is not a valid pixel" };
		const radius = wholeNumber(spot?.radius ?? 0, 0, MAX_SPOT_RADIUS);
		if (radius === null) return { error: `A spot radius must be between 0 and ${MAX_SPOT_RADIUS} pixels` };
		const clue = shortText(spot?.clue, 500);
		if (!clue) return { error: "Each treasure spot needs a clue" };
		const winners = wholeNumber(spot?.winners ?? 1, 1, MAX_SPOT_WINNERS);
		if (winners === null) return { error: `Winners per spot must be between 1 and ${MAX_SPOT_WINNERS}` };
		const droplets = wholeNumber(spot?.droplets, 0, MAX_DROPLETS);
		if (droplets === null) return { error: "A spot prize must be between 0 and 100,000,000 droplets" };
		spots.push({ tileX, tileY, x, y, radius, clue, winners, droplets });
	}
	return { config: { spots } };
}

function validateHill(raw: Record<string, unknown>): Validated<HillConfig> {
	const tileX = wholeNumber(raw["tileX"], 0, TILE_COUNT - 1);
	const tileY = wholeNumber(raw["tileY"], 0, TILE_COUNT - 1);
	if (tileX === null || tileY === null) return { error: "The hill's tile is not a valid tile" };
	const prize = wholeNumber(raw["prize"], 0, MAX_DROPLETS);
	if (prize === null) return { error: "Prizes must be between 0 and 100,000,000 droplets" };
	return { config: { tileX, tileY, prize } };
}

export const MIN_BLIND_SIZE = 10;

function validateBlind(raw: Record<string, unknown>): Validated<BlindConfig> {
	const tileX = wholeNumber(raw["tileX"], 0, TILE_COUNT - 1);
	const tileY = wholeNumber(raw["tileY"], 0, TILE_COUNT - 1);
	const x = wholeNumber(raw["x"], 0, TILE_SIZE - 1);
	const y = wholeNumber(raw["y"], 0, TILE_SIZE - 1);
	if (tileX === null || tileY === null || x === null || y === null) return { error: "The box's corner is not a valid pixel" };
	const width = wholeNumber(raw["width"] ?? 100, MIN_BLIND_SIZE, TILE_SIZE);
	const height = wholeNumber(raw["height"] ?? 100, MIN_BLIND_SIZE, TILE_SIZE);
	if (width === null || height === null) return { error: `The box is ${MIN_BLIND_SIZE} to ${TILE_SIZE} pixels on each side` };
	if (x + width > TILE_SIZE || y + height > TILE_SIZE) return { error: "The box must fit inside one tile" };
	const prize = wholeNumber(raw["prize"], 0, MAX_DROPLETS);
	if (prize === null) return { error: "Prizes must be between 0 and 100,000,000 droplets" };
	const minPixels = wholeNumber(raw["minPixels"] ?? 1, 1, width * height);
	if (minPixels === null) return { error: "Minimum pixels must be between 1 and the box's pixel count" };
	return { config: { tileX, tileY, x, y, width, height, prize, minPixels } };
}

/** World position of the blind box's centre, for the location link. */
export function blindCenter(config: BlindConfig): { lat: number; lng: number } {
	return worldPixelToLatLng(config.tileX * TILE_SIZE + config.x + config.width / 2, config.tileY * TILE_SIZE + config.y + config.height / 2);
}

/** World position of the hill's centre, for the location link. */
export function hillCenter(config: HillConfig): { lat: number; lng: number } {
	return worldPixelToLatLng(config.tileX * TILE_SIZE + TILE_SIZE / 2, config.tileY * TILE_SIZE + TILE_SIZE / 2);
}

/** Checks the settings of an event of `type`; `{ error }` names what is wrong. */
/** The optional colour limit: absent or empty means any colour, else 1 to MAX_PAINT_COLORS palette colours. */
function readPaintColors(raw: unknown): { colors: number[] | null } | { error: string } {
	if (raw === undefined || raw === null || (Array.isArray(raw) && raw.length === 0)) return { colors: null };
	if (!Array.isArray(raw)) return { error: "The event colours must be a list" };
	const colors = [...new Set(raw.map(Number))];
	if (colors.length > MAX_PAINT_COLORS) return { error: `An event allows at most ${MAX_PAINT_COLORS} colours` };
	if (!colors.every(isPaintColor)) return { error: "An event colour is not in the palette" };
	return { colors };
}

export function validateEventConfig(type: EventType, raw: unknown): Validated<EventConfig> {
	const object = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
	const base = validateTypeConfig(type, object);
	if (!COLOR_LIMIT_TYPES.includes(type) || "error" in base) return base;
	const limit = readPaintColors(object["paintColors"]);
	if ("error" in limit) return limit;
	if (limit.colors === null) return base;
	return { config: { ...base.config, paintColors: limit.colors } as EventConfig };
}

function validateTypeConfig(type: EventType, object: Record<string, unknown>): Validated<EventConfig> {
	switch (type) {
	case "classic": return { config: null };
	case "mosaic": return validateMosaic(object);
	case "tour":
	case "tilebuild": return validateStops(object);
	case "clash": return validateClash(object);
	case "treasure": return validateTreasure(object);
	case "hill": return validateHill(object);
	case "blind": return validateBlind(object);
	}
}

/** The first state of a new event. */
export function initialState(type: EventType, config: EventConfig, firstStopTotal = 0): EventState {
	switch (type) {
	case "classic": return null;
	case "mosaic": return { correct: 0, total: firstStopTotal, percent: 0, hit: [] };
	case "tour":
	case "tilebuild": return { stop: 0, correct: 0, total: firstStopTotal, percent: 0 };
	case "clash": {
		const teams = (config as ClashConfig).teams.length;
		return { scores: Array.from({ length: teams }, () => 0), sizes: Array.from({ length: teams }, () => 0) };
	}
	case "treasure": return { spots: (config as TreasureConfig).spots.map(() => ({ winners: [] })) };
	case "hill": return { checkedAt: null, points: {}, standing: {}, top: [], pixels: 0 };
	case "blind": return { maskedAt: null, painters: 0, pixels: 0 };
	}
}

/** The last line of a tile build's start notice: which tile is open. */
export function openTileLine(stop: number, count: number): string {
	return `**Open now** Tile ${Math.min(stop + 1, count)} of ${count}`;
}

/** Percent with one decimal, rounded down: 100 only when every pixel is right. */
export function percentOf(correct: number, total: number): number {
	return total > 0 ? Math.floor((correct / total) * 1000) / 10 : 0;
}

const WORLD_PIXELS = TILE_COUNT * TILE_SIZE;

/** Latitude and longitude of a world pixel position. */
export function worldPixelToLatLng(gx: number, gy: number): { lat: number; lng: number } {
	const lng = (gx / WORLD_PIXELS) * 360 - 180;
	const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * gy) / WORLD_PIXELS))) * 180) / Math.PI;
	return { lat, lng };
}

/** Geographic centre of a tile set (for the player-facing location link). */
export function tilesCenter(tiles: EventTile[]): { lat: number; lng: number } {
	if (tiles.length === 0) return { lat: 0, lng: 0 };
	const xs = aroundTheEdge(tiles.map(t => t.x));
	const minX = Math.min(...xs);
	const maxX = Math.max(...xs);
	const minY = Math.min(...tiles.map(t => t.y));
	const maxY = Math.max(...tiles.map(t => t.y));
	return worldPixelToLatLng((((minX + maxX + 1) / 2) * TILE_SIZE) % WORLD_PIXELS, ((minY + maxY + 1) / 2) * TILE_SIZE);
}

interface ViewInput {
	type: EventType;
	tiles: EventTile[];
	locationLat: number;
	locationLng: number;
	templateCode: string | null;
	config: EventConfig;
	state: EventState;
}

/**
 * What a player may know about a typed event: `tiles` (the outline),
 * `activeTiles` (where to paint now, with a template image), the location to
 * jump to and the type's `play` data. Later tour stops and unfound treasure
 * spots are left out.
 */
export function publicEventView(event: ViewInput): { tiles: EventTile[]; activeTiles: EventTile[]; locationLat: number; locationLng: number; templateCode: string | null; play: unknown } {
	const base = { tiles: event.tiles, activeTiles: [] as EventTile[], locationLat: event.locationLat, locationLng: event.locationLng, templateCode: event.templateCode, paintColors: paintColorsOf(event) };
	switch (event.type) {
	case "classic":
		return { ...base, play: null };
	case "mosaic": {
		const config = event.config as MosaicConfig;
		const state = event.state as MosaicState;
		return { ...base, activeTiles: event.tiles, play: { stop: 0, percent: state.percent, correct: state.correct, total: state.total, milestones: config.milestones.map((m, index) => ({ ...m, reached: state.hit.includes(index) })), minPixels: config.minPixels } };
	}
	case "tour":
	case "tilebuild": {
		const config = event.config as StopsConfig;
		const state = event.state as StopsState;
		const current = config.stops[state.stop] ?? null;
		const done = config.stops.slice(0, state.stop)
			.flatMap(stop => stop.tiles);
		return {
			...base,
			// A tour shows only the stops reached so far; a tile build shows its whole area.
			tiles: event.type === "tour" ? [...done, ...(current?.tiles ?? [])] : event.tiles,
			activeTiles: current?.tiles ?? [],
			locationLat: current?.lat ?? event.locationLat,
			locationLng: current?.lng ?? event.locationLng,
			templateCode: current?.templateCode ?? null,
			play: {
				stop: state.stop,
				stops: config.stops.length,
				stopTitle: current?.title ?? null,
				stopReward: current?.reward ?? 0,
				percent: state.percent,
				correct: state.correct,
				total: state.total,
				completePercent: config.completePercent,
				doneTiles: done
			}
		};
	}
	case "clash": {
		const config = event.config as ClashConfig;
		const state = event.state as ClashState;
		return { ...base, play: { teams: config.teams.map((team, index) => ({ colorId: team.colorId, colors: teamColors(team), name: teamName(team, index), score: state.scores[index] ?? 0, size: state.sizes[index] ?? 0 })), prize: config.prize, participation: config.participation, minPixels: config.minPixels } };
	}
	case "treasure": {
		const config = event.config as TreasureConfig;
		const state = event.state as TreasureState;
		return {
			...base,
			play: {
				spots: config.spots.map((spot, index) => {
					const winners = state.spots[index]?.winners ?? [];
					const found = winners.length >= spot.winners;
					return {
						clue: spot.clue,
						winners: spot.winners,
						droplets: spot.droplets,
						found,
						winnerNames: winners.map(w => w.name),
						// The place is shown once every prize of the spot is taken.
						location: found ? worldPixelToLatLng(spot.tileX * TILE_SIZE + spot.x + 0.5, spot.tileY * TILE_SIZE + spot.y + 0.5) : null
					};
				})
			}
		};
	}
	case "hill": {
		const config = event.config as HillConfig;
		const state = event.state as HillState;
		const center = hillCenter(config);
		const points = Object.values(state.points ?? {});
		return {
			...base,
			locationLat: center.lat,
			locationLng: center.lng,
			play: {
				tile: { tileX: config.tileX, tileY: config.tileY },
				// Each leader's pixels standing on the tile at the last count, beside the points.
				top: (state.top ?? []).slice(0, 10)
					.map(player => ({ ...player, standing: Number(state.standing?.[player.userId]) || 0 })),
				players: points.filter(n => n > 0).length,
				points: points.reduce((sum, n) => sum + n, 0),
				pixels: Number(state.pixels) || 0,
				prize: config.prize
			}
		};
	}
	case "blind": {
		const config = event.config as BlindConfig;
		const state = event.state as BlindState;
		const center = blindCenter(config);
		return {
			...base,
			locationLat: center.lat,
			locationLng: center.lng,
			play: {
				box: { tileX: config.tileX, tileY: config.tileY, x: config.x, y: config.y, width: config.width, height: config.height },
				painters: state.painters,
				pixels: state.pixels,
				prize: config.prize,
				minPixels: config.minPixels
			}
		};
	}
	}
}
