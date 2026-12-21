/**
 * Mock rules of the typed site events (server services/game-event.ts and
 * services/game-event-types.ts): template progress, milestones, stops,
 * colour clash teams and scores, treasure spots, and the payouts. The mock
 * server (mock.ts) owns the data; this file only holds the rules, so they
 * can be tested without the rest of the mock.
 */
import type {
  AdminGameEvent,
  ClashEventConfig,
  ClashPlay,
  GameEventConfig,
  GameEventPayout,
  GameEventPlay,
  GameEventTile,
  GameEventType,
  MosaicEventConfig,
  StopsEventConfig,
  TreasureEventConfig,
  BlindEventConfig,
  HillEventConfig,
} from "./types";
import { COLOR_LIMIT_TYPES, GAME_EVENT_TYPES, MAX_EVENT_COLORS } from "./types";
import { CLASH_PRESETS, MAX_CLASH_TEAM_COLORS, clashTeamColors, clashTeamName } from "@/game/clash";
import { isPickableColor } from "@/game/palette";

const TILE_SIZE = 1000;
const TILE_COUNT = 2048;
const MAX_DROPLETS = 100_000_000;

export interface MockEventPixel {
  colorId: number;
  userId: number;
  paintedAt: string;
}

/** Template of one tile of one stop: "x,y" to colour id. */
export interface MockEventTarget {
  stop: number;
  tileX: number;
  tileY: number;
  total: number;
  pixels: Record<string, number>;
}

export interface MockEventAward {
  userId: number;
  kind: string;
  refKey: string;
  droplets: number;
  pixels: number;
}

interface MosaicState {
  correct: number;
  total: number;
  percent: number;
  hit: number[];
}
interface StopsState {
  stop: number;
  correct: number;
  total: number;
  percent: number;
}
interface ClashState {
  scores: number[];
  sizes: number[];
}
interface TreasureState {
  spots: Array<{ winners: Array<{ userId: number; name: string }> }>;
}

export interface MockEventRecord extends AdminGameEvent {
  awards?: MockEventAward[];
  members?: Array<{ userId: number; team: number }>;
  targets?: MockEventTarget[];
}

/** What the rules need from the mock world. */
export interface MockEventWorld {
  pixelsByTile: Record<string, Record<string, MockEventPixel>>;
  credit(userId: number, droplets: number): void;
  nameOf(userId: number): string;
  /** userId -1 = everyone. */
  notify(
    userId: number,
    title: string,
    message: string,
    attach?: { location?: { lat: number; lng: number; zoom: number }; templateCode?: string | null; eventId?: number },
  ): void;
  /** A tile build's start notice moves to the tile that just opened. */
  moveStartNotice(eventId: number, stop: number, stops: number, attach: { location: { lat: number; lng: number; zoom: number }; templateCode: string | null }): void;
  /** The broadcasts of an ended event leave every inbox. */
  clearNotices(eventId: number): void;
}

export function isGameEventType(value: unknown): value is GameEventType {
  return typeof value === "string" && (GAME_EVENT_TYPES as readonly string[]).includes(value);
}

export function usesTargets(type: GameEventType): boolean {
  return type === "mosaic" || type === "tour" || type === "tilebuild";
}

/** Percent with one decimal, rounded down: 100 only when every pixel is right. */
export function percentOf(correct: number, total: number): number {
  return total > 0 ? Math.floor((correct / total) * 1000) / 10 : 0;
}

export function worldPixelToLatLng(gx: number, gy: number): { lat: number; lng: number } {
  const world = TILE_COUNT * TILE_SIZE;
  const lng = (gx / world) * 360 - 180;
  const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * gy) / world))) * 180) / Math.PI;
  return { lat, lng };
}

/** The middle of the target pixels of some template tiles (server targetsCenter). */
export function targetsCenter(targets: MockEventTarget[]): { lat: number; lng: number } | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const target of targets) {
    for (const key of Object.keys(target.pixels)) {
      const [x, y] = key.split(",").map(Number);
      const gx = target.tileX * TILE_SIZE + x;
      const gy = target.tileY * TILE_SIZE + y;
      if (gx < minX) minX = gx;
      if (gx > maxX) maxX = gx;
      if (gy < minY) minY = gy;
      if (gy > maxY) maxY = gy;
    }
  }
  if (minX === Infinity) return null;
  return worldPixelToLatLng((minX + maxX + 1) / 2, (minY + maxY + 1) / 2);
}

export function tilesCenter(tiles: GameEventTile[]): { lat: number; lng: number } {
  if (tiles.length === 0) return { lat: 0, lng: 0 };
  const minX = Math.min(...tiles.map((t) => t.x));
  const maxX = Math.max(...tiles.map((t) => t.x));
  const minY = Math.min(...tiles.map((t) => t.y));
  const maxY = Math.max(...tiles.map((t) => t.y));
  return worldPixelToLatLng(((minX + maxX + 1) / 2) * TILE_SIZE, ((minY + maxY + 1) / 2) * TILE_SIZE);
}

/* ---------------- Settings ---------------- */

function whole(value: unknown, min: number, max: number): number | null {
  const n = Number(value);
  return typeof value !== "boolean" && value !== null && value !== "" && Number.isInteger(n) && n >= min && n <= max
    ? n
    : null;
}

function shortText(value: unknown, max: number): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.trim().slice(0, max) : null;
}

type Validated = { config: GameEventConfig | null } | { error: string };

/** The server's checks and texts (validateEventConfig). */
export function validateMockEventConfig(type: GameEventType, raw: unknown): Validated {
  const object = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const base = validateTypeConfig(type, object);
  if (!COLOR_LIMIT_TYPES.includes(type) || "error" in base) return base;
  const list = object.paintColors;
  if (list === undefined || list === null || (Array.isArray(list) && list.length === 0)) return base;
  if (!Array.isArray(list)) return { error: "The event colours must be a list" };
  const colors = [...new Set(list.map(Number))];
  if (colors.length > MAX_EVENT_COLORS) return { error: `An event allows at most ${MAX_EVENT_COLORS} colours` };
  if (!colors.every((id) => isPickableColor(id))) return { error: "An event colour is not in the palette" };
  return { config: { ...base.config, paintColors: colors } as GameEventConfig };
}

function validateTypeConfig(type: GameEventType, object: Record<string, unknown>): Validated {
  if (type === "classic") return { config: null };
  if (type === "mosaic") {
    const list = Array.isArray(object.milestones) ? object.milestones : [];
    if (list.length > 10) return { error: "At most 10 milestones" };
    const milestones: MosaicEventConfig["milestones"] = [];
    for (const entry of list) {
      const percent = whole(entry?.percent, 1, 100);
      const droplets = whole(entry?.droplets, 1, MAX_DROPLETS);
      if (percent === null || droplets === null) {
        return { error: "Each milestone needs a percent from 1 to 100 and a droplet amount" };
      }
      if (milestones.some((m) => m.percent === percent)) return { error: "Two milestones have the same percent" };
      milestones.push({ percent, droplets });
    }
    milestones.sort((a, b) => a.percent - b.percent);
    const minPixels = whole(object.minPixels ?? 1, 1, 1_000_000);
    if (minPixels === null) return { error: "Minimum pixels must be between 1 and 1,000,000" };
    return { config: { milestones, minPixels } };
  }
  if (type === "tour" || type === "tilebuild") {
    const list = Array.isArray(object.stops) ? object.stops : [];
    if (list.length === 0 || list.length > 100) return { error: "Add between 1 and 100 stops" };
    const stops: StopsEventConfig["stops"] = [];
    for (const entry of list) {
      const reward = whole(entry?.reward ?? 0, 0, MAX_DROPLETS);
      if (reward === null) return { error: "A stop reward must be between 0 and 100,000,000 droplets" };
      const code = entry?.templateCode;
      if (code != null && code !== "" && !/^[\dA-Za-z]{6,20}$/.test(String(code))) {
        return { error: "That template share code doesn't look valid" };
      }
      stops.push({ title: shortText(entry?.title, 80), templateCode: code ? String(code) : null, reward, tiles: [], lat: 0, lng: 0 });
    }
    const completePercent = whole(object.completePercent ?? 95, 1, 100);
    if (completePercent === null) return { error: "The completion percent must be between 1 and 100" };
    return { config: { stops, completePercent } };
  }
  if (type === "clash") {
    const list = Array.isArray(object.teams) ? object.teams : [];
    if (list.length < 2 || list.length > 8) return { error: "Pick between 2 and 8 team colours" };
    // A team is `{ preset }`, `{ colors }` (1 to 3) or `{ colorId }` (server validateClash).
    const teams: ClashEventConfig["teams"] = [];
    const taken = new Set<number>();
    const isPaint = (colorId: number) => isPickableColor(colorId);
    for (const entry of list) {
      let team: ClashEventConfig["teams"][number];
      if (entry?.preset != null) {
        const preset = CLASH_PRESETS.find((p) => p.key === entry.preset);
        if (!preset) return { error: "A team palette is not known" };
        team = { colorId: preset.colorId, colors: [...preset.colors], name: preset.name };
      } else if (Array.isArray(entry?.colors)) {
        const colors = (entry.colors as unknown[]).map(Number);
        if (colors.length === 0 || colors.length > MAX_CLASH_TEAM_COLORS) return { error: `A team has between 1 and ${MAX_CLASH_TEAM_COLORS} colours` };
        if (!colors.every(isPaint)) return { error: "A team colour is not in the palette" };
        const main = Number(entry.colorId);
        team = { colorId: colors.includes(main) ? main : colors[0], colors };
      } else {
        const colorId = Number(entry?.colorId);
        if (!isPaint(colorId)) return { error: "A team colour is not in the palette" };
        team = { colorId, colors: [colorId] };
      }
      const ownName = team.name ? null : shortText(entry?.name, 30);
      if (ownName) team.name = ownName;
      for (const colorId of team.colors!) {
        if (taken.has(colorId)) return { error: "Two teams have the same colour" };
        taken.add(colorId);
      }
      teams.push(team);
    }
    const prize = whole(object.prize, 0, MAX_DROPLETS);
    const participation = whole(object.participation ?? 0, 0, MAX_DROPLETS);
    const minPixels = whole(object.minPixels ?? 1, 1, 1_000_000);
    if (prize === null || participation === null) return { error: "Prizes must be between 0 and 100,000,000 droplets" };
    if (minPixels === null) return { error: "Minimum pixels must be between 1 and 1,000,000" };
    return { config: { teams, prize, participation, minPixels } };
  }
  if (type === "blind") {
    // Server validateBlind.
    const tileX = whole(object.tileX, 0, TILE_COUNT - 1);
    const tileY = whole(object.tileY, 0, TILE_COUNT - 1);
    const x = whole(object.x, 0, TILE_SIZE - 1);
    const y = whole(object.y, 0, TILE_SIZE - 1);
    if (tileX === null || tileY === null || x === null || y === null) return { error: "The box's corner is not a valid pixel" };
    const width = whole(object.width ?? 100, 10, TILE_SIZE);
    const height = whole(object.height ?? 100, 10, TILE_SIZE);
    if (width === null || height === null) return { error: "The box is 10 to 1000 pixels on each side" };
    if (x + width > TILE_SIZE || y + height > TILE_SIZE) return { error: "The box must fit inside one tile" };
    const prize = whole(object.prize, 0, MAX_DROPLETS);
    if (prize === null) return { error: "Prizes must be between 0 and 100,000,000 droplets" };
    const minPixels = whole(object.minPixels ?? 1, 1, width * height);
    if (minPixels === null) return { error: "Minimum pixels must be between 1 and the box's pixel count" };
    return { config: { tileX, tileY, x, y, width, height, prize, minPixels } };
  }
  if (type === "hill") {
    // Server validateHill.
    const tileX = whole(object.tileX, 0, TILE_COUNT - 1);
    const tileY = whole(object.tileY, 0, TILE_COUNT - 1);
    if (tileX === null || tileY === null) return { error: "The hill's tile is not a valid tile" };
    const prize = whole(object.prize, 0, MAX_DROPLETS);
    if (prize === null) return { error: "Prizes must be between 0 and 100,000,000 droplets" };
    return { config: { tileX, tileY, prize } };
  }
  const list = Array.isArray(object.spots) ? object.spots : [];
  if (list.length === 0 || list.length > 20) return { error: "Add between 1 and 20 treasure spots" };
  const spots: TreasureEventConfig["spots"] = [];
  for (const spot of list) {
    const tileX = whole(spot?.tileX, 0, TILE_COUNT - 1);
    const tileY = whole(spot?.tileY, 0, TILE_COUNT - 1);
    const x = whole(spot?.x, 0, TILE_SIZE - 1);
    const y = whole(spot?.y, 0, TILE_SIZE - 1);
    if (tileX === null || tileY === null || x === null || y === null) return { error: "A treasure spot is not a valid pixel" };
    const radius = whole(spot?.radius ?? 0, 0, 50);
    if (radius === null) return { error: "A spot radius must be between 0 and 50 pixels" };
    const clue = shortText(spot?.clue, 500);
    if (!clue) return { error: "Each treasure spot needs a clue" };
    const winners = whole(spot?.winners ?? 1, 1, 100);
    if (winners === null) return { error: "Winners per spot must be between 1 and 100" };
    const droplets = whole(spot?.droplets, 0, MAX_DROPLETS);
    if (droplets === null) return { error: "A spot prize must be between 0 and 100,000,000 droplets" };
    spots.push({ tileX, tileY, x, y, radius, clue, winners, droplets });
  }
  return { config: { spots } };
}

export function initialMockState(type: GameEventType, config: GameEventConfig | null, firstStopTotal: number): unknown {
  if (type === "mosaic") return { correct: 0, total: firstStopTotal, percent: 0, hit: [] } satisfies MosaicState;
  if (type === "tour" || type === "tilebuild") {
    return { stop: 0, correct: 0, total: firstStopTotal, percent: 0 } satisfies StopsState;
  }
  if (type === "clash") {
    const teams = (config as ClashEventConfig).teams.length;
    return { scores: Array.from({ length: teams }, () => 0), sizes: Array.from({ length: teams }, () => 0) } satisfies ClashState;
  }
  if (type === "treasure") {
    return { spots: (config as TreasureEventConfig).spots.map(() => ({ winners: [] })) } satisfies TreasureState;
  }
  if (type === "hill") return { checkedAt: null, points: {}, standing: {}, top: [], pixels: 0 };
  if (type === "blind") return { maskedAt: null, painters: 0, pixels: 0 };
  return null;
}

/** The lines of the "Event started" notice that depend on the type (server startLines). */
export function mockStartLines(type: GameEventType, config: GameEventConfig | null, reward: number): string[] {
  const lines: Array<string | null> = [];
  if (type === "classic") {
    lines.push(reward > 0 ? `**Reward pool** ${reward.toLocaleString()} droplets, split by pixels painted in the event area.` : null);
  } else if (type === "mosaic") {
    const milestones = (config as MosaicEventConfig).milestones;
    lines.push(
      "Build the template together and watch the progress bar.",
      milestones.length > 0
        ? `**Milestones** Paid to everyone who helped.\n\n${milestones.map((m) => `- ${m.percent}%: ${m.droplets.toLocaleString()} droplets`).join("\n")}`
        : null,
      reward > 0 ? `**Final pool** ${reward.toLocaleString()} droplets, split by correct pixels.` : null,
    );
  } else if (type === "tour" || type === "tilebuild") {
    const stops = (config as StopsEventConfig).stops;
    const what = type === "tour" ? "stop" : "tile";
    lines.push(
      `Finish the open ${what} to unlock the next one.`,
      stops.some((s) => s.reward > 0) ? `**Each ${what}** Pays droplets to the players who built it.` : null,
      reward > 0 ? `**Bonus** ${reward.toLocaleString()} droplets for finishing them all.` : null,
    );
  } else if (type === "clash") {
    const clash = config as ClashEventConfig;
    lines.push(
      `**Teams** ${clash.teams.length}, ${clash.teams.some((team) => clashTeamColors(team).length > 1) ? "a few colours each" : "one colour each"}. Join from the event panel to get your team.`,
      `**Prize** ${clash.prize.toLocaleString()} droplets per player for the team holding the most pixels at the end.`,
    );
  } else if (type === "blind") {
    const blind = config as BlindEventConfig;
    lines.push(
      `**The box** ${blind.width} × ${blind.height} pixels. Nobody sees what is painted there, not even the painter, until it ends.`,
      blind.prize > 0 ? `**Prize** ${blind.prize.toLocaleString()} droplets for everyone with ${blind.minPixels.toLocaleString()}+ pixels standing there at the end.` : "",
    );
  } else if (type === "hill") {
    const hill = config as HillEventConfig;
    lines.push(
      "**The hill** One whole tile. Every pixel you paint there earns 1 point per second while it stands. Transparent pixels don't count.",
      hill.prize > 0 ? `**Prize** ${hill.prize.toLocaleString()} droplets shared by points among everyone who scored.` : "**Prize** None, just the glory.",
    );
  } else {
    const spots = (config as TreasureEventConfig).spots;
    lines.push(`**Hidden spots** ${spots.length}. Read the clues in the event panel and paint there first.`);
  }
  return lines.filter((line): line is string => !!line);
}

/**
 * The notice parts as the server's markdown renders them: a paragraph per
 * part, a bold label at its start, "- " lines as a list.
 */
export function mockNoticeHtml(parts: string[], escape: (text: string) => string): string {
  const inline = (text: string) => escape(text).replace(/^\*\*(.+?)\*\*/, "<strong>$1</strong>");
  return parts
    .flatMap((part) => part.split("\n\n"))
    .map((block) =>
      block.startsWith("- ")
        ? `<ul>${block
            .split("\n")
            .map((line) => `<li>${escape(line.slice(2))}</li>`)
            .join("")}</ul>`
        : `<p>${inline(block)}</p>`,
    )
    .join("");
}

/* ---------------- What a player sees ---------------- */

/** Server publicEventView: later tour stops and unfound treasure spots are left out. */
export function mockPublicView(event: MockEventRecord): {
  tiles: GameEventTile[];
  activeTiles: GameEventTile[];
  locationLat: number;
  locationLng: number;
  templateCode: string | null;
  play: GameEventPlay | null;
} {
  const type = event.type ?? "classic";
  const base = {
    tiles: event.tiles,
    activeTiles: [] as GameEventTile[],
    locationLat: event.locationLat,
    locationLng: event.locationLng,
    templateCode: event.templateCode,
    paintColors: COLOR_LIMIT_TYPES.includes(type) ? ((event.config as { paintColors?: number[] } | null)?.paintColors ?? null) : null,
  };
  if (type === "mosaic") {
    const config = event.config as MosaicEventConfig;
    const state = event.state as MosaicState;
    return {
      ...base,
      activeTiles: event.tiles,
      play: {
        stop: 0,
        percent: state.percent,
        correct: state.correct,
        total: state.total,
        milestones: config.milestones.map((m, index) => ({ ...m, reached: state.hit.includes(index) })),
        minPixels: config.minPixels,
      },
    };
  }
  if (type === "tour" || type === "tilebuild") {
    const config = event.config as StopsEventConfig;
    const state = event.state as StopsState;
    const current = config.stops[state.stop] ?? null;
    const done = config.stops.slice(0, state.stop).flatMap((stop) => stop.tiles ?? []);
    return {
      ...base,
      tiles: type === "tour" ? [...done, ...(current?.tiles ?? [])] : event.tiles,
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
        doneTiles: done,
      },
    };
  }
  if (type === "clash") {
    const config = event.config as ClashEventConfig;
    const state = event.state as ClashState;
    const play: ClashPlay = {
      teams: config.teams.map((team, index) => ({
        colorId: team.colorId,
        colors: clashTeamColors(team),
        name: clashTeamName(team, index),
        score: state.scores[index] ?? 0,
        size: state.sizes[index] ?? 0,
      })),
      prize: config.prize,
      participation: config.participation,
      minPixels: config.minPixels,
    };
    return { ...base, play };
  }
  if (type === "treasure") {
    const config = event.config as TreasureEventConfig;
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
            winnerNames: winners.map((w) => w.name),
            location: found
              ? worldPixelToLatLng(spot.tileX * TILE_SIZE + spot.x + 0.5, spot.tileY * TILE_SIZE + spot.y + 0.5)
              : null,
          };
        }),
      },
    };
  }
  if (type === "blind") {
    const config = event.config as BlindEventConfig;
    const state = event.state as { painters: number; pixels: number };
    const center = worldPixelToLatLng(config.tileX * TILE_SIZE + config.x + config.width / 2, config.tileY * TILE_SIZE + config.y + config.height / 2);
    return {
      ...base,
      locationLat: center.lat,
      locationLng: center.lng,
      play: {
        box: { tileX: config.tileX, tileY: config.tileY, x: config.x, y: config.y, width: config.width, height: config.height },
        painters: state.painters,
        pixels: state.pixels,
        prize: config.prize,
        minPixels: config.minPixels,
      },
    };
  }
  if (type === "hill") {
    const config = event.config as HillEventConfig;
    const state = event.state as {
      points?: Record<string, number>;
      standing?: Record<string, number>;
      top?: Array<{ userId: number; name: string; points: number }>;
      pixels?: number;
    };
    const center = worldPixelToLatLng(config.tileX * TILE_SIZE + TILE_SIZE / 2, config.tileY * TILE_SIZE + TILE_SIZE / 2);
    const points = Object.values(state.points ?? {});
    return {
      ...base,
      locationLat: center.lat,
      locationLng: center.lng,
      play: {
        tile: { tileX: config.tileX, tileY: config.tileY },
        top: (state.top ?? []).slice(0, 10).map((player) => ({ ...player, standing: state.standing?.[player.userId] ?? 0 })),
        players: points.filter((n) => n > 0).length,
        points: points.reduce((sum, n) => sum + n, 0),
        pixels: state.pixels ?? 0,
        prize: config.prize,
      },
    };
  }
  return { ...base, play: null };
}

/* ---------------- Awards ---------------- */

function payAwards(world: MockEventWorld, event: MockEventRecord, awards: MockEventAward[]): MockEventAward[] {
  const list = (event.awards ??= []);
  const fresh = awards.filter(
    (award) => !list.some((a) => a.userId === award.userId && a.kind === award.kind && a.refKey === award.refKey),
  );
  for (const award of fresh) {
    list.push(award);
    if (award.droplets > 0) world.credit(award.userId, award.droplets);
  }
  return fresh;
}

/* ---------------- Template progress ---------------- */

interface Scan {
  correct: number;
  total: number;
  byUser: Map<number, number>;
}

function scanStop(world: MockEventWorld, event: MockEventRecord, stop: number): Scan {
  const scan: Scan = { correct: 0, total: 0, byUser: new Map() };
  for (const target of event.targets ?? []) {
    if (target.stop !== stop) continue;
    scan.total += target.total;
    const tile = world.pixelsByTile[`${target.tileX},${target.tileY}`];
    if (!tile) continue;
    for (const [key, wanted] of Object.entries(target.pixels)) {
      const pixel = tile[key];
      if (!pixel || pixel.colorId !== wanted) continue;
      scan.correct++;
      if (pixel.paintedAt >= event.startsAt) scan.byUser.set(pixel.userId, (scan.byUser.get(pixel.userId) ?? 0) + 1);
    }
  }
  return scan;
}

function stopTotal(event: MockEventRecord, stop: number): number {
  return (event.targets ?? []).filter((t) => t.stop === stop).reduce((sum, t) => sum + t.total, 0);
}

function advanceTargets(world: MockEventWorld, event: MockEventRecord): void {
  const type = event.type ?? "classic";
  if (type === "mosaic") {
    const config = event.config as MosaicEventConfig;
    const state = event.state as MosaicState;
    const scan = scanStop(world, event, 0);
    const percent = percentOf(scan.correct, scan.total);
    const awards: MockEventAward[] = [];
    config.milestones.forEach((milestone, index) => {
      if (state.hit.includes(index) || percent < milestone.percent) return;
      state.hit.push(index);
      for (const [userId, pixels] of scan.byUser) {
        if (pixels >= config.minPixels) {
          awards.push({ userId, kind: "milestone", refKey: String(milestone.percent), droplets: milestone.droplets, pixels });
        }
      }
    });
    Object.assign(state, { correct: scan.correct, total: scan.total, percent });
    for (const award of payAwards(world, event, awards)) {
      world.notify(
        award.userId,
        `Milestone reached: ${event.title}`,
        `The event "${event.title}" reached ${award.refKey}%. You earned **${award.droplets.toLocaleString()} droplets**. Keep painting!`,
      );
    }
    return;
  }
  const config = event.config as StopsEventConfig;
  const state = event.state as StopsState;
  // A paint can finish more than one stop only when a template is already built.
  while (state.stop < config.stops.length) {
    const stopIndex = state.stop;
    const scan = scanStop(world, event, stopIndex);
    const percent = percentOf(scan.correct, scan.total);
    if (percent < config.completePercent) {
      Object.assign(state, { correct: scan.correct, total: scan.total, percent });
      return;
    }
    const reward = config.stops[stopIndex].reward;
    const pixels = [...scan.byUser.values()].reduce((sum, n) => sum + n, 0);
    const written = payAwards(
      world,
      event,
      [...scan.byUser].map(([userId, n]) => ({
        userId,
        kind: "stop",
        refKey: String(stopIndex),
        droplets: Math.floor((reward * n) / pixels),
        pixels: n,
      })),
    );
    const last = stopIndex + 1 >= config.stops.length;
    Object.assign(state, { stop: stopIndex + 1, correct: 0, total: last ? 0 : stopTotal(event, stopIndex + 1), percent: 0 });
    const what = type === "tilebuild" ? "Tile" : "Stop";
    const label = `${what} ${stopIndex + 1} of ${config.stops.length}`;
    for (const award of written) {
      world.notify(
        award.userId,
        `${what} complete: ${event.title}`,
        `${label} of "${event.title}" is complete. You placed ${award.pixels.toLocaleString()} pixel(s) of it and earned **${award.droplets.toLocaleString()} droplets**.`,
      );
    }
    if (last) {
      // The last stop ends the event.
      const now = new Date().toISOString();
      if (event.endsAt > now) event.endsAt = now;
      return;
    }
    const next = config.stops[stopIndex + 1];
    if (type === "tilebuild") {
      world.moveStartNotice(event.id, stopIndex + 1, config.stops.length, {
        location: { lat: next.lat ?? 0, lng: next.lng ?? 0, zoom: 12 },
        templateCode: next.templateCode ?? null,
      });
      return;
    }
    world.notify(
      -1,
      `Next ${what.toLowerCase()} unlocked: ${event.title}`,
      `${label} is complete. ${what} ${stopIndex + 2}${next.title ? ` (${next.title})` : ""} is open now.`,
      { location: { lat: next.lat ?? 0, lng: next.lng ?? 0, zoom: 12 }, templateCode: next.templateCode ?? null, eventId: event.id },
    );
  }
}

/* ---------------- Colour clash ---------------- */

function inTiles(tiles: GameEventTile[], tileKey: string): boolean {
  return tiles.some((t) => `${t.x},${t.y}` === tileKey);
}

/** Pixels in these colours standing in the area, painted during the event, per painter. */
function colorPixels(world: MockEventWorld, event: MockEventRecord, colorIds: number[]): Map<number, number> {
  const byUser = new Map<number, number>();
  for (const tile of event.tiles) {
    for (const pixel of Object.values(world.pixelsByTile[`${tile.x},${tile.y}`] ?? {})) {
      if (!colorIds.includes(pixel.colorId) || pixel.paintedAt < event.startsAt || pixel.paintedAt > event.endsAt) continue;
      byUser.set(pixel.userId, (byUser.get(pixel.userId) ?? 0) + 1);
    }
  }
  return byUser;
}

function clashScores(world: MockEventWorld, event: MockEventRecord): number[] {
  return (event.config as ClashEventConfig).teams.map((team) =>
    [...colorPixels(world, event, clashTeamColors(team)).values()].reduce((sum, n) => sum + n, 0),
  );
}

function clashSizes(event: MockEventRecord): number[] {
  const sizes = (event.config as ClashEventConfig).teams.map(() => 0);
  for (const member of event.members ?? []) sizes[member.team] = (sizes[member.team] ?? 0) + 1;
  return sizes;
}

/** Smallest team, a random one among equals; joining again answers the same team. */
export function joinMockClash(
  event: MockEventRecord,
  userId: number,
  random: () => number = Math.random,
): { team: number; teamColorId: number; teamColors: number[]; teamName: string } {
  const config = event.config as ClashEventConfig;
  const members = (event.members ??= []);
  const existing = members.find((m) => m.userId === userId);
  const answer = (team: number) => ({
    team,
    teamColorId: config.teams[team].colorId,
    teamColors: clashTeamColors(config.teams[team]),
    teamName: clashTeamName(config.teams[team], team),
  });
  if (existing) return answer(existing.team);
  const sizes = clashSizes(event);
  const smallest = Math.min(...sizes);
  const open = sizes.flatMap((size, team) => (size === smallest ? [team] : []));
  const team = open[Math.floor(random() * open.length)] ?? open[0];
  members.push({ userId, team });
  (event.state as ClashState).sizes = clashSizes(event);
  return answer(team);
}

/**
 * The clash rule for a paint in this tile: null when no clash runs there;
 * otherwise the only colours this player may use (null until they join).
 */
export function mockClashRule(events: MockEventRecord[], userId: number, tileX: number, tileY: number): { colors: number[] | null } | null {
  const event = runningEvents(events).find((e) => e.type === "clash" && inTiles(e.tiles, `${tileX},${tileY}`));
  if (!event) return null;
  const member = event.members?.find((m) => m.userId === userId);
  return { colors: member ? clashTeamColors((event.config as ClashEventConfig).teams[member.team]) : null };
}

/* ---------------- Treasure ---------------- */

/** After a paint: the spots this player just found (paid and recorded). */
export function mockTreasurePaint(
  world: MockEventWorld,
  events: MockEventRecord[],
  userId: number,
  isAdmin: boolean,
  tileX: number,
  tileY: number,
  ops: Array<{ x: number; y: number; color: number }>,
): void {
  if (isAdmin) return;
  for (const event of runningEvents(events)) {
    if (event.type !== "treasure") continue;
    const config = event.config as TreasureEventConfig;
    const state = event.state as TreasureState;
    config.spots.forEach((spot, index) => {
      const winners = state.spots[index].winners;
      if (winners.length >= spot.winners || winners.some((w) => w.userId === userId)) return;
      const sx = spot.tileX * TILE_SIZE + spot.x;
      const sy = spot.tileY * TILE_SIZE + spot.y;
      const hit = ops.some((op) => {
        if (op.color === 0) return false;
        const dx = tileX * TILE_SIZE + op.x - sx;
        const dy = tileY * TILE_SIZE + op.y - sy;
        return dx * dx + dy * dy <= spot.radius * spot.radius;
      });
      if (!hit) return;
      const written = payAwards(world, event, [{ userId, kind: "treasure", refKey: String(index), droplets: spot.droplets, pixels: 1 }]);
      if (written.length === 0) return;
      winners.push({ userId, name: world.nameOf(userId) });
      world.notify(
        userId,
        `Treasure found: ${event.title}`,
        `You found treasure ${index + 1} of "${event.title}" and earned **${spot.droplets.toLocaleString()} droplets**.`,
      );
      if (winners.length >= spot.winners) {
        const place = worldPixelToLatLng(sx + 0.5, sy + 0.5);
        world.notify(-1, `Treasure ${index + 1} found: ${event.title}`, `Found by ${winners.map((w) => w.name).join(", ")}.`, {
          location: { lat: place.lat, lng: place.lng, zoom: 16 },
        });
      }
    });
    if (config.spots.every((spot, index) => state.spots[index].winners.length >= spot.winners)) {
      const now = new Date().toISOString();
      if (event.endsAt > now) event.endsAt = now;
    }
  }
}

/* ---------------- Sweep and settlement ---------------- */

export function runningEvents(events: MockEventRecord[]): MockEventRecord[] {
  const now = new Date().toISOString();
  return events.filter((e) => !e.endedAt && e.endsAt > now);
}

/** The server's 30 s sweep: progress first, then every event whose end has passed is settled. */
export function advanceMockEvents(world: MockEventWorld, events: MockEventRecord[]): void {
  for (const event of runningEvents(events)) {
    const type = event.type ?? "classic";
    if (usesTargets(type)) advanceTargets(world, event);
    else if (type === "clash") event.state = { scores: clashScores(world, event), sizes: clashSizes(event) } satisfies ClashState;
  }
  const now = new Date().toISOString();
  for (const event of events) {
    if (!event.endedAt && event.endsAt <= now && (event.type ?? "classic") !== "classic") settleMockEvent(world, event);
  }
}

/** The final payouts of a typed event, and its end notices. */
export function settleMockEvent(world: MockEventWorld, event: MockEventRecord): void {
  if (event.endedAt) return;
  const type = event.type ?? "classic";
  event.endedAt = new Date().toISOString();
  const pixels = new Map<number, number>();
  const split = (pool: number): MockEventAward[] => {
    const total = [...pixels.values()].reduce((sum, n) => sum + n, 0);
    if (total === 0) return [];
    return [...pixels].map(([userId, n]) => ({ userId, kind: "final", refKey: "pool", droplets: Math.floor((pool * n) / total), pixels: n }));
  };
  let clashLine = "";
  if (type === "mosaic") {
    const scan = scanStop(world, event, 0);
    for (const [userId, n] of scan.byUser) pixels.set(userId, n);
    Object.assign(event.state as MosaicState, { correct: scan.correct, total: scan.total, percent: percentOf(scan.correct, scan.total) });
    if (event.rewardDroplets > 0) payAwards(world, event, split(event.rewardDroplets));
  } else if (type === "tour" || type === "tilebuild") {
    for (const award of event.awards ?? []) {
      if (award.kind === "stop") pixels.set(award.userId, (pixels.get(award.userId) ?? 0) + award.pixels);
    }
    const finished = (event.state as StopsState).stop >= (event.config as StopsEventConfig).stops.length;
    if (finished && event.rewardDroplets > 0) payAwards(world, event, split(event.rewardDroplets));
  } else if (type === "clash") {
    const config = event.config as ClashEventConfig;
    const scores = clashScores(world, event);
    const best = Math.max(...scores);
    const winners = best > 0 ? scores.flatMap((score, team) => (score === best ? [team] : [])) : [];
    const awards: MockEventAward[] = [];
    config.teams.forEach((entry, team) => {
      for (const [userId, n] of colorPixels(world, event, clashTeamColors(entry))) {
        if (event.members?.find((m) => m.userId === userId)?.team !== team) continue;
        pixels.set(userId, n);
        if (n < config.minPixels) continue;
        const won = winners.includes(team);
        const droplets = won ? config.prize : config.participation;
        if (droplets > 0) awards.push({ userId, kind: "clash", refKey: won ? "win" : "part", droplets, pixels: n });
      }
    });
    payAwards(world, event, awards);
    event.state = { scores, sizes: clashSizes(event) } satisfies ClashState;
    clashLine =
      winners.length === 0
        ? " No team scored."
        : ` ${winners.map((team) => clashTeamName(config.teams[team], team)).join(" and ")} won with ${best.toLocaleString()} pixel(s).`;
  } else {
    for (const award of event.awards ?? []) pixels.set(award.userId, (pixels.get(award.userId) ?? 0) + award.pixels);
  }
  const earned = new Map<number, number>();
  for (const award of event.awards ?? []) earned.set(award.userId, (earned.get(award.userId) ?? 0) + award.droplets);
  const totalPixels = [...pixels.values()].reduce((sum, n) => sum + n, 0);
  const participants: GameEventPayout[] = [...new Set([...pixels.keys(), ...earned.keys()])]
    .map((userId) => {
      const own = pixels.get(userId) ?? 0;
      return {
        userId,
        name: world.nameOf(userId),
        pixels: own,
        percent: totalPixels > 0 ? Math.round((own / totalPixels) * 1000) / 10 : 0,
        droplets: earned.get(userId) ?? 0,
      };
    })
    .sort((a, b) => b.droplets - a.droplets || b.pixels - a.pixels || a.userId - b.userId);
  event.payouts = { totalPixels, participants };
  world.clearNotices(event.id);
  // The recap lines of the server's settleEvent: rank by pixels, then the event's page.
  const byPixels = [...participants].sort((a, b) => b.pixels - a.pixels || b.droplets - a.droplets || a.userId - b.userId);
  for (const p of participants) {
    const first = byPixels.findIndex((other) => other.pixels === p.pixels && other.droplets === p.droplets);
    world.notify(
      p.userId,
      `Event ended: ${event.title}`,
      [
        `The event "${event.title}" is over.${clashLine} You earned **${p.droplets.toLocaleString()} droplets** in this event. Thanks for playing!`,
        `**Rank** ${first + 1} of ${participants.length}`,
        `**Pixels** ${p.pixels.toLocaleString()}`,
        `**Share** ${p.percent ?? 0}% of the event`,
        `**Droplets** ${p.droplets.toLocaleString()}`,
        `**Event page** /events/${event.id}`,
      ].join("\n\n"),
    );
  }
  world.notify(-1, `Event ended: ${event.title}`, `The event "${event.title}" is over.${clashLine} Thanks for playing!`);
}
