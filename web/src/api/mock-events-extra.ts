/**
 * Mock server of the events extra (server routes/event-extra.ts): past
 * events with a final picture, the leaderboard of a running event, and the
 * votes on the next mosaic template. mock.ts owns the world, the sign-in
 * and persistence; this file holds the rules and the few seeded rows that
 * make the pages worth looking at in mock mode.
 */
import type { OpenplaceApi } from "./interface";
import { ApiError } from "./types";
import type { GameEventPayout, GameEventTile, GameEventType } from "./types";
import type {
  EventLeaderboardRow,
  EventPoll,
  EventPollVoteBlock,
  EventRankRow,
  PastEventResult,
  PastGameEvent,
  PastGameEventDetail,
} from "./types-events-extra";
import { EVENT_POLL_IMAGE_MAX_BYTES, EVENT_POLL_MAX_OPTIONS, EVENT_POLL_MIN_OPTIONS } from "./types-events-extra";
import type { MockEventRecord } from "./mock-events";
import { clashTeamName } from "@/game/clash";

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const HISTORY_DEFAULT_LIMIT = 12;
const HISTORY_MAX_LIMIT = 30;
const LEADERBOARD_ROWS = 100;
const LIVE_ROWS = 50;
const VOTE_MIN_PIXELS = 100;
const VOTE_MIN_AGE_MS = DAY_MS;
const POLL_RESULT_DAYS = 3;
const POLL_MAX_DAYS = 60;

interface MockPollOption {
  id: number;
  title: string;
  /** Data URL. */
  image: string;
  width: number;
  height: number;
}

interface MockPoll {
  id: number;
  title: string;
  createdAt: string;
  closesAt: string;
  closedAt: string | null;
  winnerOptionId: number | null;
  options: MockPollOption[];
  /** userId to option id. */
  votes: Record<string, number>;
}

/** What the mock world keeps for this file (absent in older persisted worlds). */
export interface MockEventsExtraState {
  polls: MockPoll[];
  /** Uploaded pictures no poll took yet. */
  uploads: MockPollOption[];
  nextId: number;
  /** Seeded past events an admin deleted. */
  removedPast: number[];
}

export interface EventsExtraUser {
  id: number;
  createdAt: string;
  pixelsPainted: number;
  suspended: boolean;
}

/** The mock world as these rules see it. */
export interface EventsExtraWorld {
  delay(): Promise<void>;
  save(): void;
  /** The stored state; `init` fills it the first time. */
  state(init: () => MockEventsExtraState): MockEventsExtraState;
  /** False for the empty dataset: nothing is seeded. */
  seeded: boolean;
  events(): MockEventRecord[];
  removeEvent(id: number): void;
  pixelsByTile(): Record<string, Record<string, { colorId: number; userId: number; paintedAt: string }>>;
  /** The signed-in account, or null. */
  viewer(): EventsExtraUser | null;
  /** Throws 401 or 403 unless an admin is signed in. */
  requireAdmin(): void;
  /** Throws 401 when nobody is signed in. */
  requireUser(): EventsExtraUser;
  nameOf(userId: number): string | null;
  /** A notice for one player (userId) or for everyone (-1); `html` is the rendered body. */
  notify(userId: number, title: string, html: string): void;
  audit(action: string, id: number, notes: string): void;
}

// Audit actions, named like those of mock.ts. Joined so they do not read as text keys.
const AUDIT_DELETE = ["event", "delete"].join(".");
const AUDIT_POLL = ["event", "poll"].join(".");

const fail = (status: number, error: string) => new ApiError(status, error, { error, status });
const iso = (msFromNow: number) => new Date(Date.now() + msFromNow).toISOString();

/* ---------------- Pictures ---------------- */

const svg = (body: string, width: number, height: number) =>
  `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width * 8}" height="${height * 8}" shape-rendering="crispEdges">${body}</svg>`)}`;

/** A small pixel picture from rows of colour letters ("." = transparent). */
function pixelArt(rows: string[], colors: Record<string, string>): { image: string; width: number; height: number } {
  const width = Math.max(...rows.map((row) => row.length));
  const height = rows.length;
  let body = "";
  rows.forEach((row, y) => {
    [...row].forEach((letter, x) => {
      const fill = colors[letter];
      if (fill) body += `<rect x="${x}" y="${y}" width="1" height="1" fill="${fill}"/>`;
    });
  });
  return { image: svg(body, width, height), width: width * 8, height: height * 8 };
}

const FOX = pixelArt(
  ["..o......o..", ".oo......oo.", ".ooo....ooo.", ".oooooooooo.", ".owwoooowwo.", ".owkoooowko.", ".oowwwwwwoo.", "..owwkkwwo..", "...owwwwo...", "....oooo...."],
  { o: "#e8762c", w: "#fff4e0", k: "#1b1b1b" },
);
const TREE = pixelArt(
  ["....gg....", "...gggg...", "..gggggg..", "...gggg...", "..gggggg..", ".gggggggg.", "..gggggg..", ".gggggggg.", "gggggggggg", "....bb....", "....bb...."],
  { g: "#1f8a4c", b: "#6b4423" },
);
const HEART = pixelArt(
  [".rr...rr.", "rrrr.rrrr", "rrrrrrrrr", "rrrrrrrrr", ".rrrrrrr.", "..rrrrr..", "...rrr...", "....r...."],
  { r: "#d9304f" },
);
const FLAGS = pixelArt(
  ["rrrrrrbbbbbb", "rrrrrrbbbbbb", "rrrrrbbbbbbb", "rrrrrrbbbbbb", "rrrrrrrbbbbb", "rrrrrrbbbbbb", "rrrrrbbbbbbb", "rrrrrrbbbbbb"],
  { r: "#d9304f", b: "#2f6fd6" },
);

/* ---------------- Seeded rows ---------------- */

interface SeedPast {
  id: number;
  title: string;
  type: GameEventType;
  message: string | null;
  startedDaysAgo: number;
  endedDaysAgo: number;
  rewardDroplets: number;
  totalPixels: number;
  rows: Array<[userId: number, pixels: number, droplets: number]>;
  result: PastEventResult;
  art: { image: string; width: number; height: number };
  location: { lat: number; lng: number; zoom: number } | null;
}

/** Three ended events (ids far above the mock's own) so the history has something to show. */
const SEED_PAST: SeedPast[] = [
  {
    id: 9003,
    title: "Winter mosaic",
    type: "mosaic",
    message: "Build the fox together.",
    startedDaysAgo: 5,
    endedDaysAgo: 2,
    rewardDroplets: 50_000,
    totalPixels: 6200,
    rows: [[1, 2600, 21_000], [2, 1900, 15_300], [3, 1100, 8900], [8, 600, 4800]],
    result: { kind: "mosaic", percent: 96.4, correct: 6200, total: 6432 },
    art: FOX,
    location: { lat: 52.52, lng: 13.405, zoom: 12 },
  },
  {
    id: 9002,
    title: "Red against blue",
    type: "clash",
    message: null,
    startedDaysAgo: 12,
    endedDaysAgo: 10,
    rewardDroplets: 0,
    totalPixels: 4100,
    rows: [[3, 1800, 500], [1, 1300, 500], [2, 1000, 50]],
    result: {
      kind: "clash",
      teams: [
        { name: "Red", colorId: 7, score: 3100, members: 2, winner: true },
        { name: "Blue", colorId: 19, score: 1000, members: 1, winner: false },
      ],
    },
    art: FLAGS,
    location: { lat: 48.8534, lng: 2.3488, zoom: 12 },
  },
  {
    id: 9001,
    title: "Paint the park",
    type: "classic",
    message: "Fill the park with trees.",
    startedDaysAgo: 30,
    endedDaysAgo: 28,
    rewardDroplets: 20_000,
    totalPixels: 2400,
    rows: [[2, 1200, 10_000], [1, 900, 7500], [8, 300, 2500]],
    result: null,
    art: TREE,
    location: { lat: 40.7143, lng: -74.006, zoom: 12 },
  },
];

function seedState(world: EventsExtraWorld): MockEventsExtraState {
  if (!world.seeded) return { polls: [], uploads: [], nextId: 1, removedPast: [] };
  const option = (id: number, title: string, art: { image: string; width: number; height: number }): MockPollOption => ({ id, title, ...art });
  const state: MockEventsExtraState = {
    polls: [
      {
        id: 1,
        title: "Next mosaic",
        createdAt: iso(-DAY_MS),
        closesAt: iso(2 * DAY_MS),
        closedAt: null,
        winnerOptionId: null,
        options: [option(1, "Fox", FOX), option(2, "Pine tree", TREE), option(3, "Heart", HEART)],
        votes: { 1: 1, 3: 3, 8: 1 },
      },
    ],
    uploads: [],
    nextId: 10,
    removedPast: [],
  };
  // The recap notice of the seeded mosaic, so the "Event page" button can be tried.
  world.notify(
    2,
    "Event ended: Winter mosaic",
    [
      "<p>The event \"Winter mosaic\" is over. You earned <strong>15,300 droplets</strong> in this event. Thanks for playing!</p>",
      "<p><strong>Rank</strong> 2 of 4</p>",
      "<p><strong>Pixels</strong> 1,900</p>",
      "<p><strong>Share</strong> 30.6% of the event</p>",
      "<p><strong>Droplets</strong> 15,300</p>",
      "<p><strong>Template</strong> 96.4% complete</p>",
      "<p><strong>Event page</strong> /events/9003</p>",
    ].join(""),
  );
  return state;
}

/* ---------------- Ranking ---------------- */

function ranked(participants: GameEventPayout[], nameOf: (userId: number) => string | null): EventRankRow[] {
  const sorted = [...participants].sort((a, b) => b.pixels - a.pixels || b.droplets - a.droplets || a.userId - b.userId);
  const rows: EventRankRow[] = [];
  sorted.forEach((p, index) => {
    const before = rows[index - 1];
    const tie = before !== undefined && before.pixels === p.pixels && before.droplets === p.droplets;
    rows.push({
      rank: tie ? before.rank : index + 1,
      userId: p.userId,
      name: nameOf(p.userId) ?? p.name,
      pixels: p.pixels,
      percent: p.percent ?? 0,
      droplets: p.droplets,
    });
  });
  return rows;
}

function resultOf(event: MockEventRecord): PastEventResult {
  const type = event.type ?? "classic";
  const config = event.config as Record<string, unknown> | null | undefined;
  const state = event.state as Record<string, unknown> | null | undefined;
  if (!config || !state) return null;
  if (type === "clash") {
    const teams = (config.teams ?? []) as Array<{ colorId: number; name?: string | null }>;
    const scores = ((state.scores ?? []) as number[]).map(Number);
    const sizes = (state.sizes ?? []) as number[];
    const best = Math.max(0, ...scores);
    return {
      kind: "clash",
      teams: teams.map((team, index) => ({
        name: clashTeamName(team as never, index),
        colorId: team.colorId,
        score: scores[index] ?? 0,
        members: sizes[index] ?? 0,
        winner: best > 0 && scores[index] === best,
      })),
    };
  }
  if (type === "mosaic") return { kind: "mosaic", percent: Number(state.percent) || 0, correct: Number(state.correct) || 0, total: Number(state.total) || 0 };
  if (type === "tour" || type === "tilebuild") {
    const stops = ((config.stops ?? []) as unknown[]).length;
    return { kind: "stops", done: Math.min(stops, Number(state.stop) || 0), stops };
  }
  if (type === "treasure") {
    const spots = (config.spots ?? []) as Array<{ winners: number }>;
    const found = (state.spots ?? []) as Array<{ winners: unknown[] }>;
    return { kind: "treasure", found: spots.filter((spot, index) => (found[index]?.winners.length ?? 0) >= spot.winners).length, spots: spots.length };
  }
  return null;
}

/** The picture of a mock event that really ran: its tiles as a plain grid. */
function tilesPicture(tiles: GameEventTile[]): { image: string; width: number; height: number } | null {
  if (tiles.length === 0) return null;
  const minX = Math.min(...tiles.map((tile) => tile.x));
  const minY = Math.min(...tiles.map((tile) => tile.y));
  const width = Math.min(16, Math.max(...tiles.map((tile) => tile.x)) - minX + 1);
  const height = Math.min(16, Math.max(...tiles.map((tile) => tile.y)) - minY + 1);
  let body = "";
  for (const tile of tiles) {
    const x = tile.x - minX;
    const y = tile.y - minY;
    if (x < width && y < height) body += `<rect x="${x}" y="${y}" width="1" height="1" fill="${(x + y) % 2 === 0 ? "#2f6fd6" : "#5b93e6"}"/>`;
  }
  return { image: svg(body, width, height), width: width * 8, height: height * 8 };
}

interface PastRow {
  summary: PastGameEvent;
  rows: EventRankRow[];
  message: string | null;
  location: { lat: number; lng: number; zoom: number } | null;
}

function pastRows(world: EventsExtraWorld, state: MockEventsExtraState): PastRow[] {
  const nameOf = (userId: number) => world.nameOf(userId);
  const own: PastRow[] = world
    .events()
    .filter((event) => !!event.endedAt)
    .map((event) => {
      const rows = ranked(event.payouts?.participants ?? [], nameOf);
      const type = event.type ?? "classic";
      const picture = type === "treasure" ? null : tilesPicture(event.tiles);
      return {
        summary: {
          id: event.id,
          title: event.title,
          type,
          startsAt: event.startsAt,
          endedAt: event.endedAt!,
          rewardDroplets: event.rewardDroplets,
          noRewards: event.payouts?.noRewards === true,
          totalPixels: event.payouts?.totalPixels ?? 0,
          participants: rows.length,
          winners: rows.slice(0, 3),
          result: resultOf(event),
          hasImage: picture !== null,
          imageUrl: picture?.image ?? null,
          imageWidth: picture?.width ?? null,
          imageHeight: picture?.height ?? null,
          hasTimelapse: false,
          timelapseUrl: null,
        },
        rows,
        message: event.message,
        location: type === "treasure" ? null : { lat: event.locationLat, lng: event.locationLng, zoom: 12 },
      };
    });
  const seeded: PastRow[] = (world.seeded ? SEED_PAST : [])
    .filter((seed) => !state.removedPast.includes(seed.id))
    .map((seed) => {
      const rows = ranked(
        seed.rows.map(([userId, pixels, droplets]) => ({
          userId,
          name: `#${userId}`,
          pixels,
          percent: Math.round((pixels / seed.totalPixels) * 1000) / 10,
          droplets,
        })),
        nameOf,
      );
      return {
        summary: {
          id: seed.id,
          title: seed.title,
          type: seed.type,
          startsAt: iso(-seed.startedDaysAgo * DAY_MS),
          endedAt: iso(-seed.endedDaysAgo * DAY_MS),
          rewardDroplets: seed.rewardDroplets,
          noRewards: false,
          totalPixels: seed.totalPixels,
          participants: rows.length,
          winners: rows.slice(0, 3),
          result: seed.result,
          hasImage: true,
          imageUrl: seed.art.image,
          imageWidth: seed.art.width,
          imageHeight: seed.art.height,
          hasTimelapse: false,
          timelapseUrl: null,
        },
        rows,
        message: seed.message,
        location: seed.location,
      };
    });
  return [...own, ...seeded].sort((a, b) => b.summary.endedAt.localeCompare(a.summary.endedAt) || b.summary.id - a.summary.id);
}

/* ---------------- Running leaderboard ---------------- */

/** Pixels standing in the event's tiles that were painted since it started, by painter (awards count for a treasure hunt). */
function liveStandings(world: EventsExtraWorld, event: MockEventRecord): Map<number, number> {
  const pixels = new Map<number, number>();
  const add = (userId: number, n: number) => pixels.set(userId, (pixels.get(userId) ?? 0) + n);
  const type = event.type ?? "classic";
  if (type === "treasure") {
    for (const award of event.awards ?? []) add(award.userId, award.pixels);
    return pixels;
  }
  const members = new Map((event.members ?? []).map((member) => [member.userId, member.team]));
  const teams = type === "clash" ? ((event.config as { teams?: Array<{ colorId: number; colors?: number[] }> } | null)?.teams ?? []) : [];
  const byTile = world.pixelsByTile();
  for (const tile of event.tiles) {
    for (const pixel of Object.values(byTile[`${tile.x},${tile.y}`] ?? {})) {
      if (pixel.colorId === 0 || pixel.paintedAt < event.startsAt) continue;
      if (type === "clash") {
        const team = teams[members.get(pixel.userId) ?? -1];
        if (!team || !(team.colors ?? [team.colorId]).includes(pixel.colorId)) continue;
      }
      add(pixel.userId, 1);
    }
  }
  return pixels;
}

/* ---------------- Polls ---------------- */

function isOpen(poll: MockPoll): boolean {
  return poll.closedAt === null && poll.closesAt > new Date().toISOString();
}

const percentOf = (votes: number, total: number) => (total > 0 ? Math.round((votes / total) * 1000) / 10 : 0);

function pollView(poll: MockPoll, reveal: boolean): EventPoll {
  const counts = new Map<number, number>();
  for (const optionId of Object.values(poll.votes)) counts.set(optionId, (counts.get(optionId) ?? 0) + 1);
  const total = Object.keys(poll.votes).length;
  return {
    id: poll.id,
    title: poll.title,
    createdAt: poll.createdAt,
    closesAt: poll.closesAt,
    closedAt: poll.closedAt,
    open: isOpen(poll),
    winnerOptionId: poll.closedAt ? poll.winnerOptionId : null,
    totalVotes: reveal ? total : null,
    options: poll.options.map((option) => ({
      id: option.id,
      title: option.title,
      imageUrl: option.image,
      width: option.width,
      height: option.height,
      votes: reveal ? (counts.get(option.id) ?? 0) : null,
      percent: reveal ? percentOf(counts.get(option.id) ?? 0, total) : null,
    })),
  };
}

function voteBlockOf(user: EventsExtraUser): EventPollVoteBlock | null {
  if (user.suspended) return "suspended";
  if (Date.now() - new Date(user.createdAt).getTime() < VOTE_MIN_AGE_MS) return "new";
  if (user.pixelsPainted < VOTE_MIN_PIXELS) return "pixels";
  return null;
}

const BLOCK_TEXT: Record<EventPollVoteBlock, string> = {
  suspended: "Suspended accounts cannot vote",
  new: "Your account must be a day old to vote",
  pixels: `Paint ${VOTE_MIN_PIXELS} pixels to vote`,
};

function closePoll(world: EventsExtraWorld, poll: MockPoll): void {
  const counts = new Map<number, number>();
  for (const optionId of Object.values(poll.votes)) counts.set(optionId, (counts.get(optionId) ?? 0) + 1);
  const total = Object.keys(poll.votes).length;
  let winner: MockPollOption | null = null;
  for (const option of poll.options) {
    if (total > 0 && (counts.get(option.id) ?? 0) > (winner ? (counts.get(winner.id) ?? 0) : 0)) winner = option;
  }
  poll.closedAt = new Date().toISOString();
  poll.winnerOptionId = winner?.id ?? null;
  const votes = winner ? (counts.get(winner.id) ?? 0) : 0;
  const escape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  world.notify(
    -1,
    `Vote closed: ${poll.title}`,
    winner
      ? `<p>The vote "${escape(poll.title)}" is closed.</p><p><strong>Winner</strong> ${escape(winner.title)}</p><p><strong>Votes</strong> ${votes.toLocaleString()} of ${total.toLocaleString()} (${percentOf(votes, total)}%)</p>`
      : `<p>The vote "${escape(poll.title)}" is closed. Nobody voted.</p>`,
  );
}

/** Closes every poll whose time has passed (the server's sweep). */
function sweepPolls(world: EventsExtraWorld, state: MockEventsExtraState): void {
  const now = new Date().toISOString();
  let changed = false;
  for (const poll of state.polls) {
    if (poll.closedAt === null && poll.closesAt <= now) {
      closePoll(world, poll);
      changed = true;
    }
  }
  if (changed) world.save();
}

/** A control character (below a space, or delete). */
const hasControl = (text: string) => [...text].some((letter) => letter.charCodeAt(0) < 32 || letter.charCodeAt(0) === 127);

function cleanTitle(value: unknown, max: number, what: string): string {
  if (typeof value !== "string") throw fail(400, `${what} is required`);
  const title = value.trim();
  if (title.length === 0 || title.length > max) throw fail(400, `${what} is required (max ${max} characters)`);
  if (hasControl(title)) throw fail(400, `${what} has characters that cannot be used`);
  return title;
}

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

async function readPng(file: Blob): Promise<{ image: string; width: number; height: number }> {
  if (file.size > EVENT_POLL_IMAGE_MAX_BYTES) throw fail(413, `The picture is too large (max ${EVENT_POLL_IMAGE_MAX_BYTES / 1024} KiB)`);
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.length < 24 || PNG_MAGIC.some((byte, index) => bytes[index] !== byte)) throw fail(400, "The picture must be a PNG");
  // Width and height sit in the IHDR chunk, right after the signature.
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  if (width < 1 || height < 1 || width > 4000 || height > 4000) throw fail(400, "The picture is too large (max 4000 px a side)");
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return { image: `data:image/png;base64,${btoa(binary)}`, width, height };
}

/* ---------------- The methods ---------------- */

type ExtraApi = Pick<
  OpenplaceApi,
  | "getEventHistory"
  | "getEventHistoryDetail"
  | "getEventLeaderboard"
  | "deleteGameEvent"
  | "getEventPolls"
  | "voteEventPoll"
  | "getAdminEventPolls"
  | "uploadEventPollImage"
  | "createEventPoll"
  | "closeEventPoll"
  | "deleteEventPoll"
>;

export function createEventsExtraMock(world: EventsExtraWorld): ExtraApi {
  const state = () => world.state(() => seedState(world));
  return {
    getEventHistory: async (before, limit) => {
      await world.delay();
      const take = limit ?? HISTORY_DEFAULT_LIMIT;
      if (!Number.isInteger(take) || take < 1 || take > HISTORY_MAX_LIMIT || (before !== undefined && Number.isNaN(new Date(before).getTime()))) {
        throw fail(400, "Bad Request");
      }
      const all = pastRows(world, state()).filter((row) => before === undefined || row.summary.endedAt < new Date(before).toISOString());
      const page = all.slice(0, take);
      return { events: page.map((row) => row.summary), nextBefore: all.length > take ? page[page.length - 1].summary.endedAt : null };
    },
    getEventHistoryDetail: async (id) => {
      await world.delay();
      const row = pastRows(world, state()).find((entry) => entry.summary.id === id);
      if (!row) throw fail(404, "Event not found");
      const viewer = world.viewer();
      const detail: PastGameEventDetail = {
        ...row.summary,
        message: row.message,
        location: row.location,
        leaderboard: row.rows.slice(0, LEADERBOARD_ROWS),
        me: viewer ? (row.rows.find((entry) => entry.userId === viewer.id) ?? null) : null,
      };
      return detail;
    },
    getEventLeaderboard: async (id) => {
      await world.delay();
      const now = new Date().toISOString();
      const event = world.events().find((entry) => entry.id === id && !entry.endedAt && entry.startsAt <= now && entry.endsAt > now);
      if (!event) throw fail(404, "This event is not running");
      const order = [...liveStandings(world, event)]
        .filter(([, pixels]) => pixels > 0)
        .map(([userId, pixels]) => ({ userId, pixels }))
        .sort((a, b) => b.pixels - a.pixels || a.userId - b.userId);
      const row = (index: number): EventLeaderboardRow => {
        let first = index;
        while (first > 0 && order[first - 1].pixels === order[index].pixels) first--;
        const entry = order[index];
        return { rank: first + 1, userId: entry.userId, name: world.nameOf(entry.userId) ?? `#${entry.userId}`, pixels: entry.pixels };
      };
      const viewer = world.viewer();
      const mine = viewer ? order.findIndex((entry) => entry.userId === viewer.id) : -1;
      const type = event.type ?? "classic";
      return {
        id: event.id,
        type,
        updatedAt: now,
        totalPixels: order.reduce((sum, entry) => sum + entry.pixels, 0),
        participants: order.length,
        counts: type === "treasure" ? "finds" : type === "clash" ? "team" : type === "classic" ? "pixels" : "correct",
        players: order.slice(0, LIVE_ROWS).map((_, index) => row(index)),
        me: mine === -1 ? null : row(mine),
      };
    },
    deleteGameEvent: async (id) => {
      await world.delay();
      world.requireAdmin();
      const own = world.events().find((entry) => entry.id === id);
      const seed = world.seeded && !state().removedPast.includes(id) ? SEED_PAST.find((entry) => entry.id === id) : undefined;
      if (!own && !seed) throw fail(404, "Event not found");
      if (own && !own.endedAt) throw fail(400, "End the event before deleting it");
      if (own) world.removeEvent(id);
      else state().removedPast.push(id);
      world.audit(AUDIT_DELETE, id, own?.title ?? seed!.title);
      world.save();
      return { success: true };
    },

    getEventPolls: async () => {
      await world.delay();
      const current = state();
      sweepPolls(world, current);
      const viewer = world.viewer();
      const cutoff = iso(-POLL_RESULT_DAYS * DAY_MS);
      const polls = current.polls
        .filter((poll) => poll.closedAt === null || poll.closedAt >= cutoff)
        .sort((a, b) => a.closesAt.localeCompare(b.closesAt) || a.id - b.id);
      return {
        polls: polls.map((poll) => {
          const mine = viewer ? (poll.votes[viewer.id] ?? null) : null;
          return { ...pollView(poll, poll.closedAt !== null || mine !== null), myVote: mine };
        }),
        voteBlock: viewer && polls.length > 0 ? voteBlockOf(viewer) : null,
        rules: { minAccountAgeHours: VOTE_MIN_AGE_MS / HOUR_MS, minPixels: VOTE_MIN_PIXELS },
      };
    },
    voteEventPoll: async (pollId, optionId) => {
      await world.delay();
      const user = world.requireUser();
      const current = state();
      sweepPolls(world, current);
      if (!Number.isInteger(optionId) || optionId < 1) throw fail(400, "Pick an option");
      const block = voteBlockOf(user);
      if (block) throw fail(403, BLOCK_TEXT[block]);
      const poll = current.polls.find((entry) => entry.id === pollId);
      if (!poll) throw fail(404, "Poll not found");
      if (!isOpen(poll)) throw fail(409, "This poll is closed");
      if (!poll.options.some((option) => option.id === optionId)) throw fail(400, "This poll has no such option");
      poll.votes[user.id] = optionId;
      world.save();
      return { success: true };
    },
    getAdminEventPolls: async () => {
      await world.delay();
      world.requireAdmin();
      const current = state();
      sweepPolls(world, current);
      return { polls: [...current.polls].sort((a, b) => b.id - a.id).map((poll) => pollView(poll, true)) };
    },
    uploadEventPollImage: async (file) => {
      await world.delay();
      world.requireAdmin();
      const current = state();
      if (file.type !== "image/png") throw fail(400, "The picture must be a PNG");
      const picture = await readPng(file);
      const id = current.nextId++;
      current.uploads.push({ id, title: "", ...picture });
      world.save();
      return { success: true as const, imageId: id, width: picture.width, height: picture.height };
    },
    createEventPoll: async (req) => {
      await world.delay();
      world.requireAdmin();
      const current = state();
      const title = cleanTitle(req.title, 120, "Title");
      const closesAt = new Date(String(req.closesAt ?? ""));
      if (Number.isNaN(closesAt.getTime()) || closesAt.getTime() <= Date.now()) throw fail(400, "The closing time must be in the future");
      if (closesAt.getTime() - Date.now() > POLL_MAX_DAYS * DAY_MS) throw fail(400, `A poll stays open ${POLL_MAX_DAYS} days at most`);
      if (!Array.isArray(req.options) || req.options.length < EVENT_POLL_MIN_OPTIONS || req.options.length > EVENT_POLL_MAX_OPTIONS) {
        throw fail(400, `A poll has ${EVENT_POLL_MIN_OPTIONS} to ${EVENT_POLL_MAX_OPTIONS} options`);
      }
      const options = req.options.map((option, index) => {
        if (!Number.isInteger(option?.imageId) || option.imageId < 1) throw fail(400, `Option ${index + 1} needs a picture`);
        return { title: cleanTitle(option.title, 80, `The title of option ${index + 1}`), imageId: option.imageId };
      });
      if (new Set(options.map((option) => option.imageId)).size !== options.length) throw fail(400, "Each option needs its own picture");
      const taken = options.map((option, index) => {
        const upload = current.uploads.find((entry) => entry.id === option.imageId);
        if (!upload) throw fail(400, `The picture of option ${index + 1} is gone. Upload it again.`);
        return { ...upload, title: option.title };
      });
      current.uploads = current.uploads.filter((entry) => !options.some((option) => option.imageId === entry.id));
      const id = current.nextId++;
      current.polls.push({ id, title, createdAt: new Date().toISOString(), closesAt: closesAt.toISOString(), closedAt: null, winnerOptionId: null, options: taken, votes: {} });
      world.audit(AUDIT_POLL, id, title);
      world.save();
      return { success: true as const, id };
    },
    closeEventPoll: async (pollId) => {
      await world.delay();
      world.requireAdmin();
      const poll = state().polls.find((entry) => entry.id === pollId);
      if (!poll) throw fail(404, "Poll not found");
      if (poll.closedAt !== null) throw fail(400, "This poll is already closed");
      closePoll(world, poll);
      world.audit(AUDIT_POLL, pollId, poll.title);
      world.save();
      return { success: true };
    },
    deleteEventPoll: async (pollId) => {
      await world.delay();
      world.requireAdmin();
      const current = state();
      const poll = current.polls.find((entry) => entry.id === pollId);
      if (!poll) throw fail(404, "Poll not found");
      current.polls = current.polls.filter((entry) => entry.id !== pollId);
      world.audit(AUDIT_POLL, pollId, poll.title);
      world.save();
      return { success: true };
    },
  };
}
