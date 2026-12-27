/**
 * Mock server rules for the alliance treasury, goals, images and the
 * headquarters perks. Pure functions over the rows the mock world keeps
 * (mock.ts owns the world, sign-in and persistence, and calls these).
 */
import { ApiError } from "./types";
import type {
  AllianceAchievement,
  AllianceCosts,
  AllianceHqBonus,
  AllianceHqMarker,
  AllianceImageKind,
  AllianceMission,
  AllianceProgress,
  AllianceTreasury,
  AllianceTreasuryEntry,
  AllianceTreasuryKind,
} from "./types";
import { TILE_SIZE, lngLatToTilePixel } from "@/game/coords";
import { allianceLevel, discountedCost, levelDiscount } from "@/game/alliance";

export const ALLIANCE_COSTS: AllianceCosts = { avatar: 5000, banner: 10000, hqShow: 10000, hqMove: 5000 };
export const ALLIANCE_HQ_BONUS: AllianceHqBonus = { radius: 500, pixelsPerDroplet: 20 };

const IMAGE_MAX_BYTES = 300 * 1024;
const IMAGE_MAX_SIZE: Record<AllianceImageKind, { w: number; h: number }> = {
  avatar: { w: 256, h: 256 },
  banner: { w: 960, h: 320 },
};
const DAY_MS = 86_400_000;
const TREASURY_ENTRIES = 50;

const ACHIEVEMENTS: Array<Pick<AllianceAchievement, "key" | "kind" | "goal" | "reward">> = [
  { key: "pixels-100k", kind: "pixels", goal: 100_000, reward: 1000 },
  { key: "pixels-1m", kind: "pixels", goal: 1_000_000, reward: 4000 },
  { key: "pixels-10m", kind: "pixels", goal: 10_000_000, reward: 20_000 },
  { key: "members-10", kind: "members", goal: 10, reward: 400 },
  { key: "members-25", kind: "members", goal: 25, reward: 1000 },
  { key: "members-50", kind: "members", goal: 50, reward: 2000 },
  { key: "active-5", kind: "active", goal: 5, reward: 400 },
  { key: "active-15", kind: "active", goal: 15, reward: 1200 },
  { key: "active-30", kind: "active", goal: 30, reward: 3000 },
];

const MISSIONS: Array<Pick<AllianceMission, "key" | "period" | "goal" | "reward" | "minPixels">> = [
  { key: "daily-2k", period: "daily", goal: 2000, reward: 500, minPixels: 50 },
  { key: "weekly-20k", period: "weekly", goal: 20_000, reward: 3000, minPixels: 300 },
];

export interface MockAllianceImage {
  hash: string;
  /** The data URL as uploaded. */
  image: string;
}

/** The alliance columns these rules read and write (all absent in older persisted worlds). */
export interface PerksAlliance {
  id: number;
  name: string;
  hqLatitude: number | null;
  hqLongitude: number | null;
  pixelsPainted: number;
  treasury?: number;
  treasuryLog?: AllianceTreasuryEntry[];
  hqPublic?: boolean;
  /** It was public before a leader hid it. */
  hqShown?: boolean;
  avatar?: MockAllianceImage | null;
  banner?: MockAllianceImage | null;
}

export interface PerksUser {
  id: number;
  username: string;
  nickname: string | null;
  droplets: number;
  allianceId: number | null;
  allianceRole: "admin" | "member";
  allianceJoinedAt?: string | null;
  /** Pixels painted per UTC day ("2026-12-09"). */
  paintDays?: Record<string, number>;
  /** Pixels near the headquarters that have not paid a droplet yet. */
  hqBonusRemainder?: number;
}

/** One paid reward. `period` is "" for an achievement, the period start for a mission. */
export interface AllianceClaim {
  userId: number;
  key: string;
  period: string;
}

function fail(status: number, error: string): never {
  throw new ApiError(status, error, { error, status });
}

function requireLeader(user: PerksUser) {
  if (user.allianceRole !== "admin") fail(403, "Forbidden");
}

const dayKey = (time: number) => new Date(time).toISOString().slice(0, 10);

function dayStart(now: number): number {
  return Math.floor(now / DAY_MS) * DAY_MS;
}

/** Monday 00:00 UTC of the ISO week `now` is in. */
function weekStart(now: number): number {
  const start = dayStart(now);
  const weekday = (new Date(start).getUTCDay() + 6) % 7;
  return start - weekday * DAY_MS;
}

function pixelsSince(user: PerksUser, from: number): number {
  const first = dayKey(from);
  return Object.entries(user.paintDays ?? {}).reduce((sum, [day, count]) => (day >= first ? sum + count : sum), 0);
}

function spend(alliance: PerksAlliance, user: PerksUser, kind: AllianceTreasuryKind, cost: number, error: string) {
  if ((alliance.treasury ?? 0) < cost) fail(403, error);
  alliance.treasury = (alliance.treasury ?? 0) - cost;
  log(alliance, user, kind, -cost);
}

function log(alliance: PerksAlliance, user: PerksUser, kind: AllianceTreasuryKind, amount: number) {
  const entries = (alliance.treasuryLog ??= []);
  entries.unshift({
    id: Math.max(0, ...entries.map((entry) => entry.id)) + 1,
    userId: user.id,
    name: user.nickname || user.username,
    kind,
    amount,
    createdAt: new Date().toISOString(),
  });
}

/** What GET /alliance adds for these features. */
/** What this alliance pays: the base price less the discount of its level. */
export function allianceCost(alliance: PerksAlliance, kind: keyof AllianceCosts): number {
  return discountedCost(ALLIANCE_COSTS[kind], allianceLevel(alliance.pixelsPainted));
}

export function allianceExtras(alliance: PerksAlliance) {
  return {
    treasury: alliance.treasury ?? 0,
    hqPublic: alliance.hqPublic === true,
    hqPaid: headquartersPaid(alliance),
    avatarHash: alliance.avatar?.hash ?? null,
    bannerHash: alliance.banner?.hash ?? null,
    costs: {
      avatar: allianceCost(alliance, "avatar"),
      banner: allianceCost(alliance, "banner"),
      hqShow: allianceCost(alliance, "hqShow"),
      hqMove: allianceCost(alliance, "hqMove"),
    },
    baseCosts: { ...ALLIANCE_COSTS },
    discountPercent: levelDiscount(allianceLevel(alliance.pixelsPainted)),
    hqBonus: { ...ALLIANCE_HQ_BONUS },
  };
}

export function donateToTreasury(user: PerksUser, alliance: PerksAlliance, amount: number) {
  if (!Number.isInteger(amount) || amount < 1) fail(400, "Give a whole number of droplets, 1 or more");
  if (amount > user.droplets) fail(403, "You do not have that many droplets");
  user.droplets -= amount;
  alliance.treasury = (alliance.treasury ?? 0) + amount;
  log(alliance, user, "donate", amount);
  return { success: true as const, treasury: alliance.treasury, droplets: user.droplets };
}

export function treasuryView(alliance: PerksAlliance): AllianceTreasury {
  return {
    treasury: alliance.treasury ?? 0,
    entries: (alliance.treasuryLog ?? []).slice(0, TREASURY_ENTRIES).map((entry) => ({ ...entry })),
  };
}

export function progressView(
  users: PerksUser[],
  alliance: PerksAlliance,
  user: PerksUser,
  claims: AllianceClaim[],
  now = Date.now(),
): AllianceProgress {
  const members = users.filter((u) => u.allianceId === alliance.id);
  const activeFrom = dayStart(now) - 6 * DAY_MS;
  const values = {
    pixels: alliance.pixelsPainted,
    members: members.length,
    active: members.filter((member) => pixelsSince(member, activeFrom) > 0).length,
  };
  const claimed = (key: string, period: string) =>
    claims.some((claim) => claim.userId === user.id && claim.key === key && claim.period === period);

  return {
    achievements: ACHIEVEMENTS.map((goal) => ({
      ...goal,
      progress: Math.min(goal.goal, values[goal.kind]),
      done: values[goal.kind] >= goal.goal,
      claimed: claimed(goal.key, ""),
    })),
    missions: MISSIONS.map((mission) => {
      const start = mission.period === "daily" ? dayStart(now) : weekStart(now);
      const total = members.reduce((sum, member) => sum + pixelsSince(member, start), 0);
      return {
        ...mission,
        progress: Math.min(mission.goal, total),
        myPixels: pixelsSince(user, start),
        done: total >= mission.goal,
        claimed: claimed(mission.key, new Date(start).toISOString()),
        endsAt: new Date(start + (mission.period === "daily" ? 1 : 7) * DAY_MS).toISOString(),
      };
    }),
  };
}

export function claimReward(
  users: PerksUser[],
  alliance: PerksAlliance,
  user: PerksUser,
  claims: AllianceClaim[],
  key: string,
  now = Date.now(),
) {
  const progress = progressView(users, alliance, user, claims, now);
  const mission = progress.missions.find((row) => row.key === key);
  const goal = mission ?? progress.achievements.find((row) => row.key === key);
  if (!goal) fail(400, "Unknown reward");
  if (goal.claimed) fail(409, "You already claimed this reward");
  if (!goal.done) fail(400, "This goal is not reached yet");
  if (user.allianceJoinedAt && now - new Date(user.allianceJoinedAt).getTime() < DAY_MS) {
    fail(403, "You can claim rewards after 24 hours in the alliance");
  }
  if (mission && mission.myPixels < mission.minPixels) {
    fail(403, `Paint ${mission.minPixels} pixels yourself to claim this mission`);
  }
  const start = mission ? (mission.period === "daily" ? dayStart(now) : weekStart(now)) : null;
  claims.push({ userId: user.id, key, period: start == null ? "" : new Date(start).toISOString() });
  user.droplets += goal.reward;
  return { success: true as const, reward: goal.reward, droplets: user.droplets };
}

/** Width and height from a PNG header; null for another format (the mock does not decode those). */
function pngSize(base64: string): { w: number; h: number } | null {
  let bytes: string;
  try {
    bytes = atob(base64.slice(0, 44));
  } catch {
    return fail(400, "The image could not be read");
  }
  if (bytes.length < 24 || bytes.slice(1, 4) !== "PNG") return null;
  const int = (at: number) =>
    ((bytes.charCodeAt(at) << 24) | (bytes.charCodeAt(at + 1) << 16) | (bytes.charCodeAt(at + 2) << 8) | bytes.charCodeAt(at + 3)) >>> 0;
  return { w: int(16), h: int(20) };
}

function hashOf(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `${h.toString(16).padStart(8, "0")}${text.length.toString(16)}`;
}

export function setAllianceImage(user: PerksUser, alliance: PerksAlliance, kind: AllianceImageKind, image: string) {
  requireLeader(user);
  const match = typeof image === "string" ? /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+=*)$/.exec(image) : null;
  if (!match) fail(400, "Use a PNG, JPEG or WebP image");
  if (Math.floor((match[2].length * 3) / 4) > IMAGE_MAX_BYTES) fail(400, "The image is larger than 300 KB");
  const max = IMAGE_MAX_SIZE[kind];
  const size = match[1] === "png" ? pngSize(match[2]) : null;
  if (size && (size.w < 1 || size.h < 1 || size.w > max.w || size.h > max.h)) {
    fail(400, `The image is larger than ${max.w} x ${max.h} pixels`);
  }
  const cost = allianceCost(alliance, kind);
  spend(alliance, user, kind, cost, `The treasury needs ${cost} droplets to change the ${kind}`);
  const hash = hashOf(image);
  alliance[kind] = { hash, image };
  return { success: true as const, hash, treasury: alliance.treasury ?? 0 };
}

export function removeAllianceImage(user: PerksUser, alliance: PerksAlliance, kind: AllianceImageKind) {
  requireLeader(user);
  alliance[kind] = null;
  return { success: true as const };
}

/** The data URL of a stored avatar or banner; "" when no alliance has that hash. */
export function allianceImageByHash(alliances: PerksAlliance[], hash: string): string {
  for (const alliance of alliances) {
    if (alliance.avatar?.hash === hash) return alliance.avatar.image;
    if (alliance.banner?.hash === hash) return alliance.banner.image;
  }
  return "";
}

/** Before a leader sets the headquarters: the first one is free, a move is paid. */
export function payHeadquartersMove(user: PerksUser, alliance: PerksAlliance) {
  requireLeader(user);
  if (alliance.hqLatitude == null || alliance.hqLongitude == null) return;
  const cost = allianceCost(alliance, "hqMove");
  spend(alliance, user, "hq-move", cost, `The treasury needs ${cost} droplets to move the headquarters`);
}

/** Paid once: a demo headquarters that is public counts as paid. */
function headquartersPaid(alliance: PerksAlliance): boolean {
  return alliance.hqPublic === true || alliance.hqShown === true || (alliance.treasuryLog ?? []).some((entry) => entry.kind === "hq-show");
}

export function hideHeadquarters(user: PerksUser, alliance: PerksAlliance) {
  requireLeader(user);
  if (alliance.hqPublic) alliance.hqShown = true;
  alliance.hqPublic = false;
  return { success: true as const };
}

export function showHeadquarters(user: PerksUser, alliance: PerksAlliance) {
  requireLeader(user);
  if (alliance.hqLatitude == null || alliance.hqLongitude == null) fail(400, "Set a headquarters first");
  if (alliance.hqPublic) fail(409, "The headquarters is already on the map");
  if (!headquartersPaid(alliance)) {
    const cost = allianceCost(alliance, "hqShow");
    spend(alliance, user, "hq-show", cost, `The treasury needs ${cost} droplets to show the headquarters`);
  }
  alliance.hqPublic = true;
  return { success: true as const, treasury: alliance.treasury ?? 0 };
}

export function headquartersMarkers(alliances: PerksAlliance[]): AllianceHqMarker[] {
  return alliances
    .filter((alliance) => alliance.hqPublic && alliance.hqLatitude != null && alliance.hqLongitude != null)
    .map((alliance) => ({
      id: alliance.id,
      name: alliance.name,
      latitude: alliance.hqLatitude!,
      longitude: alliance.hqLongitude!,
      avatarHash: alliance.avatar?.hash ?? null,
    }));
}

/**
 * Count painted (not erased) pixels for the missions, and pay the
 * headquarters cashback: every `pixelsPerDroplet` pixels inside the square
 * around the headquarters pay one droplet, the remainder is kept.
 */
export function recordPaint(
  user: PerksUser,
  alliance: PerksAlliance | undefined,
  pixels: Array<{ globalX: number; globalY: number }>,
  now = Date.now(),
) {
  if (pixels.length === 0) return;
  const days = (user.paintDays ??= {});
  days[dayKey(now)] = (days[dayKey(now)] ?? 0) + pixels.length;
  if (!alliance || alliance.hqLatitude == null || alliance.hqLongitude == null) return;
  const hq = lngLatToTilePixel(alliance.hqLongitude, alliance.hqLatitude);
  const hqX = hq.tileX * TILE_SIZE + hq.x;
  const hqY = hq.tileY * TILE_SIZE + hq.y;
  const { radius, pixelsPerDroplet } = ALLIANCE_HQ_BONUS;
  const near = pixels.filter((p) => Math.abs(p.globalX - hqX) <= radius && Math.abs(p.globalY - hqY) <= radius).length;
  const total = (user.hqBonusRemainder ?? 0) + near;
  user.droplets += Math.floor(total / pixelsPerDroplet);
  user.hqBonusRemainder = total % pixelsPerDroplet;
}

/** Seed helper: `count` pixels painted `daysAgo` days before now. */
export function seedPaintDay(user: PerksUser, daysAgo: number, count: number, now = Date.now()) {
  (user.paintDays ??= {})[dayKey(now - daysAgo * DAY_MS)] = count;
}
