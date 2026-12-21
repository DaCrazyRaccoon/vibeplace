/**
 * Mock server rules of Group D: public profiles, friends, showcase,
 * achievements, the daily streak, the yearly wrap-up and the status of a
 * player's own reports. mock.ts owns the world, sign-in and persistence and
 * hands this file the parts it needs (SocialWorld).
 */
import { ApiError } from "./types";
import type { OpenplaceApi } from "./interface";
import type {
  AchievementView,
  FriendActionResponse,
  FriendCard,
  FriendState,
  KudosBlock,
  KudosView,
  MyReportMessage,
  MyReportStatus,
  PublicProfile,
  ShowcaseEntry,
  SocialSettings,
  StreakView,
  WrappedYear,
} from "./types-social";
import { TILE_SIZE, WORLD_PIXELS, globalPixelToLngLat, lngLatToTilePixel } from "@/game/coords";
import { levelForPixels } from "@/game/levels";
import { PALETTE } from "@/game/palette";
import { MOCK_DATASET } from "./mock-dataset";

const DAY_MS = 86_400_000;
export const MOCK_MAX_FRIENDS = 200;
export const MOCK_MAX_OUTGOING = 50;
const SHOWCASE_SLOTS = 3;
const SHOWCASE_MIN_SIDE = 16;
const SHOWCASE_MAX_SIDE = 512;
const SHOWCASE_TITLE_MAX = 40;
const MY_REPORTS_PAGE = 20;
import { latestWrappedYear, maySeeWrapped, WRAPPED_FIRST_YEAR } from "@/lib/wrapped";
/** Server services/streak.ts STREAK_REWARDS. */
const STREAK_REWARDS = [50, 100, 150, 200, 250, 300, 350] as const;

/** Server services/achievements.ts ACHIEVEMENTS. */
const ACHIEVEMENTS: ReadonlyArray<{ code: string; name: string; tiers: readonly number[] }> = [
  { code: "pixels", name: "Painter", tiers: [1000, 10_000, 100_000, 1_000_000, 10_000_000] },
  { code: "streak", name: "Daily streak", tiers: [3, 7, 30, 100, 365] },
  { code: "days", name: "Days active", tiers: [7, 30, 100, 365] },
  { code: "regions", name: "Explorer", tiers: [3, 10, 30, 100] },
  { code: "events", name: "Events joined", tiers: [1, 5, 15, 40] },
  { code: "event-wins", name: "Event wins", tiers: [1, 5, 15] },
  { code: "donations", name: "Alliance donor", tiers: [1000, 10_000, 50_000, 250_000] },
  { code: "friends", name: "Friends", tiers: [1, 5, 15, 50] },
  { code: "templates", name: "Template maker", tiers: [1, 3, 10] },
  { code: "colors", name: "Palette", tiers: [8, 16, 32, 64] },
  { code: "color-master", name: "Colour master", tiers: [1000, 10_000, 100_000] },
  { code: "kudos", name: "Helping hand", tiers: [1, 5, 15, 50] },
];

interface MockFriendship {
  requesterId: number;
  addresseeId: number;
  status: "pending" | "accepted";
  createdAt: string;
  acceptedAt?: string;
}

/** What the mock world keeps for this group (MockDB.social; absent in older stored worlds). */
export interface MockSocialState {
  friendships: MockFriendship[];
  settings: Record<number, SocialSettings>;
  showcase: Record<number, ShowcaseEntry[]>;
  /** UTC days painted before the mock recorded days (seeded streaks). */
  seedDays: Record<number, string[]>;
  /** UTC days whose streak reward was claimed. */
  claims: Record<number, string[]>;
  /** Droplets paid by streak claims. */
  claimed: Record<number, number>;
  /** Players shown as online (the mock has no live stream). */
  online: number[];
  /** Kudos given (server table Kudos). Older saved states have none. */
  kudos?: Array<{ fromId: number; toId: number; at: string }>;
}

/** The fields of a mock account this file reads or writes. */
export interface SocialUser {
  id: number;
  username: string;
  nickname: string | null;
  role: string;
  banned: boolean;
  timeoutUntil: string | null;
  pixelsPainted: number;
  droplets: number;
  equippedFlag: number;
  showLastPixel: boolean;
  picture: string | null;
  allianceId: number | null;
  paintDays?: Record<string, number>;
  templates?: unknown[];
  createdAt: string;
}

export interface SocialWorld {
  state(): MockSocialState;
  users(): SocialUser[];
  /** The signed-in account, or a 401. */
  me(): SocialUser;
  /** The signed-in account or null. */
  viewer(): SocialUser | null;
  allianceName(id: number): string | null;
  pixelsByTile(): Record<string, Record<string, { colorId: number; userId: number; paintedAt: string }>>;
  tickets(): Array<{ id: string; reporterId: number; reportedUserId: number; reason: string; resolution: string | null; createdAt: string; messages?: Array<{ id: number; kind: "staff" | "player" | "note" | "warning"; body: string; createdAt: string }> }>;
  badges(user: SocialUser): { milestone?: number; topPainter?: true };
  notify(userId: number, icon: string, title: string, message: string, senderId: number): void;
  save(): void;
  delay(): Promise<void>;
}

const dayKey = (ms: number) => new Date(ms).toISOString().slice(0, 10);

function fail(status: number, message: string): never {
  throw new ApiError(status, message, { error: message, status });
}

/** The state of a fresh world. `demo` seeds friends, a streak and one artwork. */
export function seedSocialState(demo: boolean, now = Date.now()): MockSocialState {
  const state: MockSocialState = { friendships: [], settings: {}, showcase: {}, seedDays: {}, claims: {}, claimed: {}, online: [] };
  if (!demo) return stressSocialState(state, now);
  const at = (daysAgo: number) => new Date(now - daysAgo * DAY_MS).toISOString();
  state.friendships.push(
    { requesterId: 2, addresseeId: 6, status: "accepted", createdAt: at(40), acceptedAt: at(39) },
    { requesterId: 7, addresseeId: 2, status: "accepted", createdAt: at(12), acceptedAt: at(12) },
    { requesterId: 11, addresseeId: 2, status: "accepted", createdAt: at(5), acceptedAt: at(5) },
    { requesterId: 10, addresseeId: 2, status: "pending", createdAt: at(1) },
    { requesterId: 2, addresseeId: 3, status: "pending", createdAt: at(2) },
  );
  state.online = [6, 3];
  // demo: four days in a row up to yesterday (the alliance seed adds today); the owner painted today too.
  state.seedDays[2] = [1, 2, 3, 4].map((d) => dayKey(now - d * DAY_MS));
  state.seedDays[11] = [0, 1, 2].map((d) => dayKey(now - d * DAY_MS));
  state.showcase[2] = [berlinArt(0, "Berlin corner", 48, 48)];
  return state;
}

/** An artwork around the seeded art in Berlin. */
function berlinArt(slot: number, title: string, w: number, h: number): ShowcaseEntry {
  const berlin = lngLatToTilePixel(13.405, 52.52);
  const x = berlin.tileX * TILE_SIZE + berlin.x + 8 - Math.floor(w / 2);
  const y = berlin.tileY * TILE_SIZE + berlin.y + 8 - Math.floor(h / 2);
  const centre = globalPixelToLngLat(x + w / 2, y + h / 2);
  return { slot, title, x, y, w, h, latitude: centre.lat, longitude: centre.lng, version: 1 };
}

/**
 * The stress worlds of the dev dataset switch (mock-dataset.ts), seen by
 * account 1, which mock.ts signs in. Tests always run "demo" and get the
 * empty state here.
 */
function stressSocialState(state: MockSocialState, now: number): MockSocialState {
  const at = (daysAgo: number) => new Date(now - daysAgo * DAY_MS).toISOString();
  const run = (length: number, endDaysAgo: number) => Array.from({ length }, (_, i) => dayKey(now - (endDaysAgo + i) * DAY_MS));
  const friend = (id: number, daysAgo: number): MockFriendship => ({ requesterId: 1, addresseeId: id, status: "accepted", createdAt: at(daysAgo), acceptedAt: at(daysAgo) });

  if (MOCK_DATASET === "worst") {
    // Every name shape of mock.ts applyDataset in one list; 8 and 10 ask, 3 is asked.
    state.friendships.push(
      ...[4, 6, 5, 7, 9, 2, 11].map((id, i) => friend(id, i * 40)),
      { requesterId: 10, addresseeId: 1, status: "pending", createdAt: at(0) },
      { requesterId: 8, addresseeId: 1, status: "pending", createdAt: at(400) },
      { requesterId: 1, addresseeId: 3, status: "pending", createdAt: at(2) },
    );
    state.online = [4, 5, 2];
    // A year to the day, today painted and not claimed: the top streak tier at exactly its threshold.
    state.seedDays[1] = run(365, 0);
    state.claimed[1] = 127_050;
    state.showcase[1] = [
      // The longest title (40, no space) on the widest area, the shortest on the tallest; the third picture does not load.
      berlinArt(0, "Wiśniewska-Kowalczyk_Schifffahrtsgesells", SHOWCASE_MAX_SIDE, SHOWCASE_MIN_SIDE),
      berlinArt(1, "J", SHOWCASE_MIN_SIDE, SHOWCASE_MAX_SIDE),
      berlinArt(2, "قلب 🦊 <b>pixel</b> heart", 48, 48),
    ];
    state.showcase[4] = [berlinArt(1, "Corner", 48, 48)];
  }

  if (MOCK_DATASET === "one") {
    state.friendships.push(friend(4, 0));
    state.seedDays[1] = run(1, 0);
    state.showcase[1] = [berlinArt(0, "J", 48, 48)];
  }

  if (MOCK_DATASET === "huge") {
    // Both server limits reached, and more requests than fit a screen.
    for (let i = 0; i < MOCK_MAX_FRIENDS; i++) state.friendships.push(friend(12 + i, i));
    for (let i = 0; i < 60; i++) state.friendships.push({ requesterId: 300 + i, addresseeId: 1, status: "pending", createdAt: at(i) });
    for (let i = 0; i < MOCK_MAX_OUTGOING; i++) state.friendships.push({ requesterId: 1, addresseeId: 400 + i, status: "pending", createdAt: at(i) });
    state.online = Array.from({ length: 70 }, (_, i) => 12 + i * 3);
    // A broken streak: 41 days that ended three days ago.
    state.seedDays[1] = run(41, 3);
    state.showcase[1] = [berlinArt(0, "Berlin corner", 48, 48), berlinArt(1, "Berlin wide", 256, 64), berlinArt(2, "Berlin tall", 64, 256)];
  }
  return state;
}

/** A ticket's conversation as the reporter sees it: no notes, no staff names. */
export function playerMessages(messages: ReturnType<SocialWorld["tickets"]>[number]["messages"] = []): MyReportMessage[] {
  return messages.flatMap((m) => (m.kind === "note" ? [] : [{ id: m.id, from: m.kind === "staff" ? ("staff" as const) : ("you" as const), body: m.body, createdAt: m.createdAt }]));
}

/** Reports only the stress worlds have: every status, the longest names, a reason this build does not know. */
function stressReports(me: SocialUser): ReturnType<SocialWorld["tickets"]> {
  const at = (hoursAgo: number) => new Date(Date.now() - hoursAgo * 3_600_000).toISOString();
  if (MOCK_DATASET === "worst") {
    return [
      { id: "stress-1", reporterId: me.id, reportedUserId: 10, reason: "coordinated-template-griefing-with-several-accounts", resolution: null, createdAt: at(0) },
      { id: "stress-2", reporterId: me.id, reportedUserId: 4, reason: "multi-accounting", resolution: "ban", createdAt: at(30) },
      { id: "stress-3", reporterId: me.id, reportedUserId: 5, reason: "inappropriate-content", resolution: "ignore", createdAt: at(24 * 400) },
      { id: "stress-4", reporterId: me.id, reportedUserId: 7, reason: "other", resolution: "timeout", createdAt: at(24 * 12) },
      // An account that is gone: the list shows its number.
      { id: "stress-5", reporterId: me.id, reportedUserId: 2_147_483_647, reason: "bot", resolution: null, createdAt: at(24 * 800) },
    ];
  }
  if (MOCK_DATASET === "huge") {
    const reasons = ["griefing", "bot", "hate-speech", "doxxing", "multi-accounting", "inappropriate-content", "other"];
    return Array.from({ length: 300 }, (_, i) => ({
      id: `stress-${String(i).padStart(3, "0")}`,
      reporterId: me.id,
      reportedUserId: 20 + ((i * 37) % 1200),
      reason: reasons[i % reasons.length]!,
      resolution: i % 3 === 0 ? null : i % 3 === 1 ? "ban" : "ignore",
      createdAt: at(i * 7),
    }));
  }
  return [];
}

const shown = (user: SocialUser | undefined): user is SocialUser =>
  user !== undefined && !user.banned && user.role !== "deleted" && user.role !== "disabled";

const nameOf = (user: SocialUser) => user.nickname || user.username;

function card(user: SocialUser): FriendCard {
  return { id: user.id, name: nameOf(user), ...(user.picture ? { picture: user.picture } : {}), equippedFlag: user.equippedFlag };
}

function suspended(user: SocialUser): boolean {
  return user.banned || (!!user.timeoutUntil && new Date(user.timeoutUntil).getTime() > Date.now());
}

/* ---------------- Streak ---------------- */

function paintedDays(world: SocialWorld, user: SocialUser): string[] {
  // The empty world: nobody painted, every streak is at day 0.
  if (MOCK_DATASET === "empty") return [];
  const days = new Set<string>(world.state().seedDays[user.id] ?? []);
  for (const [day, count] of Object.entries(user.paintDays ?? {})) if (count > 0) days.add(day);
  return [...days].sort();
}

function runs(days: string[], today: string): { current: number; best: number } {
  let best = 0;
  let run = 0;
  let last = "";
  for (const day of days) {
    run = last && dayKey(new Date(`${day}T00:00:00Z`).getTime() - DAY_MS) === last ? run + 1 : 1;
    best = Math.max(best, run);
    last = day;
  }
  const yesterday = dayKey(new Date(`${today}T00:00:00Z`).getTime() - DAY_MS);
  return { current: last === today || last === yesterday ? run : 0, best };
}

export function mockStreak(world: SocialWorld, user: SocialUser, now = Date.now()): StreakView {
  const today = dayKey(now);
  const days = paintedDays(world, user);
  const { current, best } = runs(days, today);
  const paintedToday = days.includes(today);
  const claimedToday = (world.state().claims[user.id] ?? []).includes(today);
  const step = paintedToday && !claimedToday ? current : current + 1;
  return {
    current,
    best,
    paintedToday,
    claimedToday,
    nextReward: STREAK_REWARDS[Math.min(Math.max(step, 1), STREAK_REWARDS.length) - 1]!,
    rewards: STREAK_REWARDS,
    resetsAt: new Date(new Date(`${today}T00:00:00Z`).getTime() + DAY_MS).toISOString(),
  };
}

export function mockSocialSettings(world: SocialWorld, userId: number): SocialSettings {
  const kept = world.state().settings[userId];
  return { showOnline: kept?.showOnline ?? true, allowFriendRequests: kept?.allowFriendRequests ?? true };
}

/** The two GET /me fields of this group. */
export function mockMeSocialFields(world: SocialWorld, user: SocialUser): { streak: StreakView; social: SocialSettings } {
  return { streak: mockStreak(world, user), social: mockSocialSettings(world, user.id) };
}

/* ---------------- Friends ---------------- */

function linkOf(world: SocialWorld, a: number, b: number): MockFriendship | undefined {
  return world.state().friendships.find(
    (row) => (row.requesterId === a && row.addresseeId === b) || (row.requesterId === b && row.addresseeId === a),
  );
}

function friendState(world: SocialWorld, viewerId: number, otherId: number): FriendState {
  const row = linkOf(world, viewerId, otherId);
  if (!row) return "none";
  if (row.status === "accepted") return "friends";
  return row.requesterId === viewerId ? "outgoing" : "incoming";
}

function friendCount(world: SocialWorld, userId: number): number {
  return world.state().friendships.filter((row) => row.status === "accepted" && (row.requesterId === userId || row.addresseeId === userId)).length;
}

function lastPixelOf(world: SocialWorld, userId: number): { latitude: number; longitude: number } | undefined {
  let latest = "";
  let found: { latitude: number; longitude: number } | undefined;
  for (const [tileKey, pixels] of Object.entries(world.pixelsByTile())) {
    for (const [pixelKey, pixel] of Object.entries(pixels)) {
      if (pixel.userId !== userId || pixel.paintedAt <= latest) continue;
      latest = pixel.paintedAt;
      const [tileX, tileY] = tileKey.split(",").map(Number) as [number, number];
      const [x, y] = pixelKey.split(",").map(Number) as [number, number];
      const at = globalPixelToLngLat(tileX * TILE_SIZE + x + 0.5, tileY * TILE_SIZE + y + 0.5);
      found = { latitude: at.lat, longitude: at.lng };
    }
  }
  return found;
}

function targetId(raw: unknown): number {
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw <= 0) fail(400, "userId must be a player id");
  return raw;
}

/* ---------------- Achievements ---------------- */

function achievementProgress(world: SocialWorld, user: SocialUser): Record<string, number> {
  const days = paintedDays(world, user);
  // Worst case for a big account: two kinds one step short of the top tier, the rest at it.
  const stress = MOCK_DATASET === "worst" && user.pixelsPainted >= 1_000_000 ? { regions: 100, events: 40, "event-wins": 14, donations: 249_999 } : null;
  return {
    pixels: user.pixelsPainted,
    streak: runs(days, dayKey(Date.now())).best,
    days: days.length,
    // The mock keeps no region stats: a rough figure from the pixel count.
    regions: Math.min(12, Math.floor(user.pixelsPainted / 2500)),
    events: 0,
    "event-wins": 0,
    donations: 0,
    friends: friendCount(world, user.id),
    templates: user.templates?.length ?? 0,
    // The mock keeps no colours per pixel: rough figures from the pixel count.
    colors: Math.min(40, Math.floor(user.pixelsPainted / 500)),
    "color-master": Math.floor(user.pixelsPainted / 4),
    kudos: (world.state().kudos ?? []).filter((k) => k.toId === user.id).length,
    ...stress,
  };
}

function achievementsOf(world: SocialWorld, user: SocialUser, own: boolean): AchievementView[] {
  const progress = achievementProgress(world, user);
  return ACHIEVEMENTS.map((kind) => {
    const value = progress[kind.code] ?? 0;
    const tier = kind.tiers.filter((need) => value >= need).length;
    return {
      code: kind.code,
      tiers: kind.tiers,
      tier,
      unlockedAt: tier > 0 ? user.createdAt : null,
      ...(own ? { progress: value } : {}),
    };
  });
}

/* ---------------- Showcase picture ---------------- */

/** An SVG data URL of the area as the mock canvas is now (the server sends a PNG). */
function showcasePicture(world: SocialWorld, entry: ShowcaseEntry): string {
  const rects: string[] = [];
  const tiles = world.pixelsByTile();
  for (let tileX = Math.floor(entry.x / TILE_SIZE); tileX <= Math.floor((entry.x + entry.w - 1) / TILE_SIZE); tileX++) {
    for (let tileY = Math.floor(entry.y / TILE_SIZE); tileY <= Math.floor((entry.y + entry.h - 1) / TILE_SIZE); tileY++) {
      for (const [pixelKey, pixel] of Object.entries(tiles[`${tileX},${tileY}`] ?? {})) {
        const [x, y] = pixelKey.split(",").map(Number) as [number, number];
        const gx = tileX * TILE_SIZE + x - entry.x;
        const gy = tileY * TILE_SIZE + y - entry.y;
        if (gx < 0 || gy < 0 || gx >= entry.w || gy >= entry.h || rects.length >= 20_000) continue;
        const hex = PALETTE[pixel.colorId]?.hex;
        if (hex) rects.push(`<rect x="${gx}" y="${gy}" width="1" height="1" fill="${hex}"/>`);
      }
    }
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${entry.w} ${entry.h}" shape-rendering="crispEdges">${rects.join("")}</svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

/* ---------------- Wrap-up ---------------- */

/**
 * A year's months spread over its days, the same every time: `density` is the
 * share of each month's days that were painted. Weekends weigh more and one
 * day a month spikes, so the calendar has a shape. Each month's days add up
 * to the month.
 */
function spreadDays(year: number, months: number[], density: number, seed: number, now = Date.now()): { date: string; pixels: number }[] {
  let a = (seed * 2654435761) >>> 0;
  const random = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const today = dayKey(now);
  const out: { date: string; pixels: number }[] = [];
  months.forEach((total, month) => {
    if (total <= 0) return;
    const prefix = `${year}-${String(month + 1).padStart(2, "0")}`;
    const all = Array.from({ length: new Date(Date.UTC(year, month + 1, 0)).getUTCDate() }, (_, i) => `${prefix}-${String(i + 1).padStart(2, "0")}`).filter((day) => day <= today);
    if (all.length === 0) all.push(`${prefix}-01`);
    const count = Math.max(1, Math.min(all.length, total, Math.round(all.length * density)));
    // The days with the highest draw are the painted ones; a full month keeps them all.
    const picked = all
      .map((day) => ({ day, draw: random() }))
      .sort((x, y) => y.draw - x.draw)
      .slice(0, count)
      .map((entry) => entry.day)
      .sort();
    const spike = Math.floor(random() * picked.length);
    const weights = picked.map((day, i) => {
      const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
      return (1 + random() * 3) * (weekday === 6 ? 2.4 : weekday === 0 ? 1.6 : 1) * (i === spike ? 4 : 1);
    });
    const sum = weights.reduce((x, y) => x + y, 0);
    const rest = total - picked.length;
    const pixels = weights.map((weight) => 1 + Math.floor((rest * weight) / sum));
    pixels[spike]! += total - pixels.reduce((x, y) => x + y, 0);
    picked.forEach((date, i) => out.push({ date, pixels: pixels[i]! }));
  });
  return out;
}

function bestOf(days: { date: string; pixels: number }[]): { date: string; pixels: number } | null {
  return days.reduce<{ date: string; pixels: number } | null>((best, day) => (best === null || day.pixels > best.pixels ? day : best), null);
}

/** The biggest year: nine digit sums and the longest place names the region tables hold. */
function stressWrapped(user: SocialUser, year: number): WrappedYear {
  const months = [412_004, 380_911, 1_204_556, 998_120, 1_650_003, 2_480_917, 1_120_450, 904_318, 1_301_772, 1_489_604, 560_275, 346_280];
  const pixels = months.reduce((a, b) => a + b, 0);
  // Every day of the year, whatever today is.
  const days = spreadDays(year, months, 1, 7, Date.UTC(year, 11, 31));
  return {
    year,
    name: nameOf(user),
    pixels,
    activeDays: days.length,
    days,
    bestDay: bestOf(days),
    longestStreak: days.length,
    busiestMonth: { month: 6, pixels: months[5]! },
    months,
    topRegions: [
      { cityId: 1, name: "Llanfairpwllgwyngyllgogerychwyrndrobwllllantysiliogogogoch", countryCode: "GB", latitude: 53.2245, longitude: -4.198, pixels: 6_424_605 },
      { cityId: 2, name: "Krung Thep Mahanakhon Amon Rattanakosin", countryCode: "TH", latitude: 13.7563, longitude: 100.5018, pixels: 3_854_763 },
      { cityId: 3, name: "Ho Chi Minh City", countryCode: "VN", latitude: 10.8231, longitude: 106.6297, pixels: 2_569_842 },
    ],
    topCountries: [
      { countryId: 1, name: "United Kingdom of Great Britain and Northern Ireland", code: "GB", pixels: 6_424_605 },
      { countryId: 2, name: "South Georgia and the South Sandwich Islands", code: "GS", pixels: 3_854_763 },
      { countryId: 3, name: "Democratic Republic of the Congo", code: "CD", pixels: 2_569_842 },
    ],
    countries: 249,
    rank: 1_284_921,
    rankedPlayers: 48_302_117,
    events: { joined: 1_284, droplets: 2_147_483_647 },
    alliance: { id: 1, name: "WWWWWWWWWWWWWWWW" },
    donated: 2_147_483_647,
    streakDroplets: 127_050,
    friendsMade: MOCK_MAX_FRIENDS,
    world: {
      pixels: 2_147_483_647,
      painters: 48_302_117,
      busiestDay: { date: `${year}-06-14`, pixels: 98_765_432 },
      crowdedDay: { date: `${year}-12-31`, players: 1_284_921 },
      topPainter: { name: "Aleksandra Wiśniewska-Kowalczyk", pixels: 999_999_999 },
    },
  };
}

/** The smallest year: one pixel on one day, and nothing else to tell. */
function oneWrapped(user: SocialUser, year: number): WrappedYear {
  const date = year === new Date().getUTCFullYear() ? dayKey(Date.now()) : `${year}-07-01`;
  const month = Number(date.slice(5, 7));
  const days = [{ date, pixels: 1 }];
  return {
    year,
    name: nameOf(user),
    pixels: 1,
    activeDays: 1,
    days,
    bestDay: days[0]!,
    longestStreak: 1,
    busiestMonth: { month, pixels: 1 },
    months: Array.from({ length: 12 }, (_, i) => (i === month - 1 ? 1 : 0)),
    topRegions: [{ cityId: 2950159, name: "Berlin", countryCode: "DE", latitude: 52.52, longitude: 13.405, pixels: 1 }],
    topCountries: [{ countryId: 82, name: "Germany", code: "DE", pixels: 1 }],
    countries: 1,
    rank: 1,
    rankedPlayers: 1,
    events: { joined: 0, droplets: 0 },
    alliance: null,
    donated: 0,
    streakDroplets: 0,
    friendsMade: 0,
    world: { pixels: 1, painters: 1, busiestDay: { date, pixels: 1 }, crowdedDay: { date, players: 1 }, topPainter: { name: nameOf(user), pixels: 1 } },
  };
}

function wrapped(world: SocialWorld, user: SocialUser, year: number): WrappedYear {
  if (MOCK_DATASET === "worst") return stressWrapped(user, year);
  if (MOCK_DATASET === "one") return oneWrapped(user, year);
  const current = new Date().getUTCFullYear();
  const lastMonth = year === current ? new Date().getUTCMonth() : 11;
  // The mock keeps no per-year history: the lifetime pixels are spread over the months of the year.
  const weights = [3, 2, 4, 6, 9, 12, 8, 5, 7, 11, 6, 4].slice(0, lastMonth + 1);
  const sum = weights.reduce((a, b) => a + b, 0);
  const months = Array.from({ length: 12 }, (_, i) => (i <= lastMonth ? Math.floor((user.pixelsPainted * weights[i]!) / sum) : 0));
  const pixels = months.reduce((a, b) => a + b, 0);
  const busiest = months.indexOf(Math.max(...months));
  const days = spreadDays(year, months, Math.min(0.85, 0.12 + pixels / 60_000), user.id + year);
  const ranked = world.users().filter(shown).sort((a, b) => b.pixelsPainted - a.pixelsPainted || a.id - b.id);
  const alliance = user.allianceId == null ? null : world.allianceName(user.allianceId);
  const share = (part: number) => Math.floor(pixels * part);
  // Events and gifts are not kept per year either: a few for an account that painted a lot.
  const busy = pixels >= 1000;
  const canvasPixels = ranked.reduce((sum, u) => sum + u.pixelsPainted, 0);
  return {
    year,
    name: nameOf(user),
    pixels,
    activeDays: days.length,
    days,
    bestDay: bestOf(days),
    longestStreak: runs(days.map((day) => day.date), dayKey(Date.now())).best,
    busiestMonth: pixels > 0 ? { month: busiest + 1, pixels: months[busiest]! } : null,
    months,
    topRegions: pixels > 0
      ? [
          { cityId: 2950159, name: "Berlin", countryCode: "DE", latitude: 52.52, longitude: 13.405, pixels: share(0.5) },
          { cityId: 2988507, name: "Paris", countryCode: "FR", latitude: 48.8534, longitude: 2.3488, pixels: share(0.3) },
          { cityId: 2643743, name: "London", countryCode: "GB", latitude: 51.5085, longitude: -0.1257, pixels: share(0.2) },
        ].filter((region) => region.pixels > 0)
      : [],
    topCountries: pixels > 0
      ? [
          { countryId: 82, name: "Germany", code: "DE", pixels: share(0.5) },
          { countryId: 75, name: "France", code: "FR", pixels: share(0.3) },
          { countryId: 234, name: "United Kingdom", code: "GB", pixels: share(0.2) },
        ].filter((country) => country.pixels > 0)
      : [],
    countries: pixels > 0 ? Math.max(1, [0.5, 0.3, 0.2].filter((part) => share(part) > 0).length) : 0,
    rank: pixels > 0 ? ranked.findIndex((u) => u.id === user.id) + 1 || null : null,
    rankedPlayers: pixels > 0 ? ranked.length : null,
    events: busy ? { joined: 3, droplets: 450 } : { joined: 0, droplets: 0 },
    alliance: alliance && user.allianceId != null ? { id: user.allianceId, name: alliance } : null,
    donated: busy && alliance ? 200 : 0,
    streakDroplets: world.state().claimed[user.id] ?? 0,
    friendsMade: world.state().friendships.filter(
      (row) => row.status === "accepted" && (row.requesterId === user.id || row.addresseeId === user.id) && (row.acceptedAt ?? row.createdAt).startsWith(String(year)),
    ).length,
    // The mock keeps no canvas history: the records are made from the players' totals.
    world: {
      pixels: canvasPixels,
      painters: ranked.length,
      busiestDay: { date: `${year}-06-14`, pixels: Math.max(1, Math.floor(canvasPixels / 40)) },
      crowdedDay: { date: `${year}-07-04`, players: Math.max(1, Math.ceil(ranked.length * 0.6)) },
      topPainter: ranked[0] ? { name: nameOf(ranked[0]), pixels: ranked[0].pixelsPainted } : null,
    },
  };
}

/* ---------------- Kudos (server services/kudos.ts) ---------------- */

const KUDOS_PER_WEEK = 3;
const KUDOS_DAY_MS = 24 * 60 * 60 * 1000;

function kudosBlock(world: SocialWorld, from: SocialUser, to: SocialUser): { blocked: KudosBlock | null; left: number } {
  const all = world.state().kudos ?? [];
  const now = Date.now();
  const left = Math.max(0, KUDOS_PER_WEEK - all.filter((k) => k.fromId === from.id && now - Date.parse(k.at) < 7 * KUDOS_DAY_MS).length);
  if (from.id === to.id) return { blocked: "self", left };
  if (from.banned || to.banned) return { blocked: "suspended", left };
  if (from.pixelsPainted < 500) return { blocked: "new-account", left };
  if (from.allianceId != null && from.allianceId === to.allianceId) return { blocked: "same-alliance", left };
  if (all.some((k) => k.fromId === from.id && k.toId === to.id && now - Date.parse(k.at) < 30 * KUDOS_DAY_MS)) return { blocked: "recently", left };
  if (left === 0) return { blocked: "weekly-limit", left };
  return { blocked: null, left };
}

function kudosOf(world: SocialWorld, user: SocialUser, viewer: SocialUser | null): KudosView {
  const count = (world.state().kudos ?? []).filter((k) => k.toId === user.id).length;
  if (!viewer || viewer.id === user.id) return { count };
  const { blocked, left } = kudosBlock(world, viewer, user);
  return { count, canGive: blocked === null, blocked, left };
}

/* ---------------- The API methods ---------------- */

type SocialApi = Pick<
  OpenplaceApi,
  | "getUserProfile"
  | "showcaseImageUrl"
  | "setShowcase"
  | "removeShowcase"
  | "getFriends"
  | "requestFriend"
  | "giveKudos"
  | "acceptFriend"
  | "declineFriend"
  | "removeFriend"
  | "setSocialSettings"
  | "claimStreak"
  | "getWrapped"
  | "getMyReports"
>;

export function createSocialMock(world: SocialWorld): SocialApi {
  const byId = (id: number) => world.users().find((u) => u.id === id);
  const done = (state: FriendState): FriendActionResponse => {
    world.save();
    return { success: true, state };
  };
  const makeFriends = (row: MockFriendship, a: SocialUser, b: SocialUser) => {
    if (friendCount(world, a.id) >= MOCK_MAX_FRIENDS) fail(409, `Your friends list is full (${MOCK_MAX_FRIENDS})`);
    if (friendCount(world, b.id) >= MOCK_MAX_FRIENDS) fail(409, "This player's friends list is full");
    row.status = "accepted";
    row.acceptedAt = new Date().toISOString();
    world.notify(row.requesterId, "friend", "Friend request accepted", `${nameOf(row.requesterId === a.id ? b : a)} is now your friend.`, row.addresseeId);
  };

  return {
    getUserProfile: async (userId) => {
      await world.delay();
      const user = Number.isInteger(userId) && userId > 0 ? byId(userId) : undefined;
      if (!user || user.role === "deleted" || user.role === "disabled") fail(404, "User not found");
      if (user.banned) return { id: user.id, name: nameOf(user), suspended: true };
      const viewer = world.viewer();
      const own = viewer?.id === user.id;
      const ranked = world.users().filter((u) => shown(u) && u.pixelsPainted > 0).sort((a, b) => b.pixelsPainted - a.pixelsPainted || a.id - b.id);
      const rank = ranked.findIndex((u) => u.id === user.id);
      const alliance = user.allianceId == null ? null : world.allianceName(user.allianceId);
      const streak = mockStreak(world, user);
      const lastPixel = user.showLastPixel ? lastPixelOf(world, user.id) : undefined;
      const profile: PublicProfile = {
        ...card(user),
        level: Math.floor(levelForPixels(user.pixelsPainted)),
        pixelsPainted: Math.max(0, user.pixelsPainted),
        rank: rank >= 0 ? rank + 1 : null,
        ...world.badges(user),
        alliance: alliance && user.allianceId != null ? { id: user.allianceId, name: alliance } : null,
        memberSince: user.createdAt.slice(0, 7),
        streak: { current: streak.current, best: streak.best },
        achievements: achievementsOf(world, user, own),
        showcase: [...(world.state().showcase[user.id] ?? [])].sort((a, b) => a.slot - b.slot),
        ...(lastPixel ? { lastPixel } : {}),
        acceptsFriendRequests: mockSocialSettings(world, user.id).allowFriendRequests,
        kudos: kudosOf(world, user, viewer),
        ...(own ? { own: true as const } : {}),
        ...(viewer && !own ? { friend: friendState(world, viewer.id, user.id) } : {}),
      };
      return profile;
    },

    showcaseImageUrl: (userId, slot) => {
      const entry = world.state().showcase[userId]?.find((e) => e.slot === slot);
      // Worst case: the third picture is not an image.
      if (MOCK_DATASET === "worst" && slot === 2 && entry) return "data:image/png;base64,AAAA";
      return entry ? showcasePicture(world, entry) : "";
    },

    setShowcase: async (slot, req) => {
      await world.delay();
      const user = world.me();
      if (suspended(user)) fail(403, "Suspended accounts cannot change their profile");
      if (!Number.isInteger(slot) || slot < 0 || slot >= SHOWCASE_SLOTS) fail(400, `The slot must be 0 to ${SHOWCASE_SLOTS - 1}`);
      const title = typeof req.title === "string" ? req.title.trim() : "";
      if (title.length < 1 || title.length > SHOWCASE_TITLE_MAX) fail(400, `The title must have 1 to ${SHOWCASE_TITLE_MAX} characters`);
      const { x, y, w, h } = req;
      if (![x, y, w, h].every((n) => Number.isInteger(n))) fail(400, "x, y, w and h must be whole numbers");
      if (w < SHOWCASE_MIN_SIDE || h < SHOWCASE_MIN_SIDE || w > SHOWCASE_MAX_SIDE || h > SHOWCASE_MAX_SIDE) {
        fail(400, `Each side must be ${SHOWCASE_MIN_SIDE} to ${SHOWCASE_MAX_SIDE} pixels`);
      }
      if (x < 0 || y < 0 || x >= WORLD_PIXELS || y + h > WORLD_PIXELS) fail(400, "The area is outside the canvas");
      const centre = globalPixelToLngLat(x + w / 2, y + h / 2);
      const entry: ShowcaseEntry = { slot, title, x, y, w, h, latitude: centre.lat, longitude: centre.lng, version: Date.now() };
      const state = world.state();
      state.showcase[user.id] = [...(state.showcase[user.id] ?? []).filter((e) => e.slot !== slot), entry];
      world.save();
      return { success: true, entry };
    },

    removeShowcase: async (slot) => {
      await world.delay();
      const user = world.me();
      const state = world.state();
      state.showcase[user.id] = (state.showcase[user.id] ?? []).filter((e) => e.slot !== slot);
      world.save();
      return { success: true };
    },

    getFriends: async () => {
      await world.delay();
      const me = world.me();
      const state = world.state();
      const mine = state.friendships.filter((row) => row.requesterId === me.id || row.addresseeId === me.id);
      const other = (row: MockFriendship) => byId(row.requesterId === me.id ? row.addresseeId : row.requesterId);
      const friends = mine
        .filter((row) => row.status === "accepted" && shown(other(row)))
        .map((row) => {
          const user = other(row)!;
          const lastPixel = user.showLastPixel ? lastPixelOf(world, user.id) : undefined;
          return {
            ...card(user),
            online: state.online.includes(user.id) && mockSocialSettings(world, user.id).showOnline,
            since: row.acceptedAt ?? row.createdAt,
            ...(lastPixel ? { lastPixel } : {}),
          };
        })
        .sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name) || a.id - b.id);
      const pending = (incoming: boolean) =>
        mine
          .filter((row) => row.status === "pending" && (row.addresseeId === me.id) === incoming && shown(other(row)))
          .map((row) => ({ ...card(other(row)!), createdAt: row.createdAt }));
      return { friends, incoming: pending(true), outgoing: pending(false), limits: { friends: MOCK_MAX_FRIENDS, outgoing: MOCK_MAX_OUTGOING } };
    },

    giveKudos: async (userId) => {
      await world.delay();
      const me = world.me();
      const to = byId(userId);
      if (!to || to.role === "deleted" || to.role === "disabled") fail(404, "Player not found");
      const { blocked, left } = kudosBlock(world, me, to);
      if (blocked === "weekly-limit") fail(429, "You can give 3 kudos a week");
      if (blocked === "recently") fail(429, "You can thank the same player once every 30 days");
      if (blocked === "same-alliance") fail(403, "Kudos are for players outside your alliance");
      if (blocked) fail(403, "You cannot give kudos to this player");
      const state = world.state();
      state.kudos = [...(state.kudos ?? []), { fromId: me.id, toId: to.id, at: new Date().toISOString() }];
      world.notify(to.id, "friend", "You got kudos", `${nameOf(me)} thanked you for your help.`, me.id);
      world.save();
      return { success: true as const, count: state.kudos.filter((k) => k.toId === to.id).length, left: left - 1 };
    },

    requestFriend: async (raw) => {
      await world.delay();
      const me = world.me();
      if (suspended(me)) fail(403, "Suspended accounts cannot send friend requests");
      const otherId = targetId(raw);
      if (otherId === me.id) fail(400, "You cannot add yourself");
      const other = byId(otherId);
      if (!other || other.role === "deleted" || other.role === "disabled") fail(404, "User not found");
      if (other.banned) fail(403, "This player cannot be added");
      const row = linkOf(world, me.id, otherId);
      if (row?.status === "accepted") fail(409, "You are friends already");
      if (row && row.requesterId === me.id) fail(409, "Request already sent");
      if (row) {
        makeFriends(row, me, other);
        return done("friends");
      }
      if (!mockSocialSettings(world, otherId).allowFriendRequests) fail(403, "This player does not take friend requests");
      if (friendCount(world, me.id) >= MOCK_MAX_FRIENDS) fail(409, `Your friends list is full (${MOCK_MAX_FRIENDS})`);
      const state = world.state();
      if (state.friendships.filter((r) => r.status === "pending" && r.requesterId === me.id).length >= MOCK_MAX_OUTGOING) {
        fail(409, `You have ${MOCK_MAX_OUTGOING} open requests. Cancel one first.`);
      }
      state.friendships.push({ requesterId: me.id, addresseeId: otherId, status: "pending", createdAt: new Date().toISOString() });
      world.notify(otherId, "friend", "Friend request", `${nameOf(me)} wants to be your friend.`, me.id);
      return done("outgoing");
    },

    acceptFriend: async (raw) => {
      await world.delay();
      const me = world.me();
      if (suspended(me)) fail(403, "Suspended accounts cannot accept friend requests");
      const otherId = targetId(raw);
      const row = linkOf(world, me.id, otherId);
      const other = byId(otherId);
      if (!row || row.status !== "pending" || row.addresseeId !== me.id) fail(404, "No request from this player");
      if (!shown(other)) fail(403, "This player cannot be added");
      makeFriends(row, me, other);
      return done("friends");
    },

    declineFriend: async (raw) => {
      await world.delay();
      const me = world.me();
      const otherId = targetId(raw);
      const state = world.state();
      const row = linkOf(world, me.id, otherId);
      if (!row || row.status !== "pending" || row.addresseeId !== me.id) fail(404, "No request from this player");
      state.friendships = state.friendships.filter((r) => r !== row);
      return done("none");
    },

    removeFriend: async (raw) => {
      await world.delay();
      const me = world.me();
      const otherId = targetId(raw);
      const state = world.state();
      const row = linkOf(world, me.id, otherId);
      if (!row || (row.status === "pending" && row.requesterId !== me.id)) fail(404, "Not in your friends list");
      state.friendships = state.friendships.filter((r) => r !== row);
      return done("none");
    },

    setSocialSettings: async (patch) => {
      await world.delay();
      const me = world.me();
      const next: Partial<SocialSettings> = {};
      for (const field of ["showOnline", "allowFriendRequests"] as const) {
        const value: unknown = patch?.[field];
        if (value === undefined) continue;
        if (typeof value !== "boolean") fail(400, `${field} must be true or false`);
        next[field] = value;
      }
      if (Object.keys(next).length === 0) fail(400, "Nothing to change");
      const social = { ...mockSocialSettings(world, me.id), ...next };
      world.state().settings[me.id] = social;
      world.save();
      return { success: true, social };
    },

    claimStreak: async () => {
      await world.delay();
      const me = world.me();
      if (suspended(me)) fail(403, "Suspended accounts cannot claim rewards");
      const before = mockStreak(world, me);
      if (!before.paintedToday) fail(400, "Paint a pixel today to claim");
      if (before.claimedToday) fail(409, "Already claimed today");
      const reward = before.nextReward;
      const state = world.state();
      (state.claims[me.id] ??= []).push(dayKey(Date.now()));
      state.claimed[me.id] = (state.claimed[me.id] ?? 0) + reward;
      me.droplets += reward;
      world.save();
      return { success: true, reward, droplets: me.droplets, streak: mockStreak(world, me) };
    },

    getWrapped: async (year) => {
      await world.delay();
      const me = world.me();
      if (!maySeeWrapped(me.role)) fail(404, "Not Found");
      const current = latestWrappedYear();
      const picked = year ?? current;
      if (!Number.isInteger(picked) || picked < WRAPPED_FIRST_YEAR || picked > current) fail(400, "Bad Request");
      return wrapped(world, me, picked);
    },

    getMyReports: async (page = 1) => {
      await world.delay();
      const me = world.me();
      if (!Number.isInteger(page) || page < 1) fail(400, "Bad Request");
      const mine = [...world.tickets(), ...stressReports(me)]
        .filter((ticket) => ticket.reporterId === me.id)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
      const status = (resolution: string | null): MyReportStatus => (resolution === null ? "review" : resolution === "ignore" ? "none" : "action");
      return {
        reports: mine.slice((page - 1) * MY_REPORTS_PAGE, page * MY_REPORTS_PAGE).map((ticket) => {
          const reported = byId(ticket.reportedUserId);
          return {
            id: ticket.id,
            createdAt: ticket.createdAt,
            reportedUserId: ticket.reportedUserId,
            reportedName: reported ? nameOf(reported) : `#${ticket.reportedUserId}`,
            reason: ticket.reason,
            status: status(ticket.resolution),
            messages: playerMessages(ticket.messages),
            canAnswer: ticket.resolution === null && playerMessages(ticket.messages).slice(-3).filter((m) => m.from === "you").length < 3,
          };
        }),
        page,
        pageSize: MY_REPORTS_PAGE,
        total: mine.length,
      };
    },
  };
}
