import { TILE_COUNT, TILE_SIZE } from "../config/pixel.js";
import { COLOR_PALETTE } from "../utils/colors.js";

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
 *
 * Treasure coordinates stay in `config` and are only shown once a spot is
 * found (publicEventView).
 */

export const EVENT_TYPES = ["classic", "mosaic", "tour", "tilebuild", "clash", "treasure"] as const;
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
}

export type EventConfig = MosaicConfig | StopsConfig | ClashConfig | TreasureConfig | null;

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

export type EventState = MosaicState | StopsState | ClashState | TreasureState | null;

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
	return Number.isInteger(colorId) && colorId >= 1 && COLOR_PALETTE[colorId] !== undefined;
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

/** Checks the settings of an event of `type`; `{ error }` names what is wrong. */
export function validateEventConfig(type: EventType, raw: unknown): Validated<EventConfig> {
	const object = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
	switch (type) {
	case "classic": return { config: null };
	case "mosaic": return validateMosaic(object);
	case "tour":
	case "tilebuild": return validateStops(object);
	case "clash": return validateClash(object);
	case "treasure": return validateTreasure(object);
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
	const minX = Math.min(...tiles.map(t => t.x));
	const maxX = Math.max(...tiles.map(t => t.x));
	const minY = Math.min(...tiles.map(t => t.y));
	const maxY = Math.max(...tiles.map(t => t.y));
	return worldPixelToLatLng(((minX + maxX + 1) / 2) * TILE_SIZE, ((minY + maxY + 1) / 2) * TILE_SIZE);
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
	const base = { tiles: event.tiles, activeTiles: [] as EventTile[], locationLat: event.locationLat, locationLng: event.locationLng, templateCode: event.templateCode };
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
	}
}
