/**
 * Group D types: public profiles, friends, showcase, achievements, the daily
 * streak, the yearly wrap-up and the status of a player's own reports.
 * Re-exported by types.ts.
 */

/** The daily streak (GET /me `streak`). Days are UTC days. */
export interface StreakView {
  current: number;
  best: number;
  paintedToday: boolean;
  claimedToday: boolean;
  /** Droplets of the next claim: today's, or tomorrow's once claimed. */
  nextReward: number;
  /** Droplets of streak days 1 to 7. */
  rewards: readonly number[];
  /** ISO time the day ends. */
  resetsAt: string;
}

export interface StreakClaimResponse {
  success: true;
  reward: number;
  droplets: number;
  streak: StreakView;
}

/** Friends privacy switches (GET /me `social`). */
export interface SocialSettings {
  showOnline: boolean;
  allowFriendRequests: boolean;
  /** Other players see the linked Discord account. Missing from an older server. */
  showDiscord?: boolean;
}

/** One achievement kind with the tiers reached. */
export interface AchievementView {
  code: string;
  /** What each tier needs, ascending. */
  tiers: readonly number[];
  /** Tiers reached: 0 = locked. */
  tier: number;
  unlockedAt: string | null;
  /** The measured number; only on the player's own profile. */
  progress?: number;
}

export interface ShowcaseEntry {
  slot: number;
  title: string;
  /** Top-left corner and size, in canvas pixels. */
  x: number;
  y: number;
  w: number;
  h: number;
  /** Centre of the area. */
  latitude: number;
  longitude: number;
  /** Changes when the slot is set again (cache key of the picture). */
  version: number;
}

export type FriendState = "none" | "friends" | "outgoing" | "incoming";

/** Why the viewer cannot give a kudos now (server services/kudos.ts). */
export type KudosBlock = "self" | "new-account" | "weekly-limit" | "recently" | "same-alliance" | "related" | "suspended";

/** Kudos received; for a signed-in viewer, whether they may give one. */
export interface KudosView {
  count: number;
  canGive?: boolean;
  blocked?: KudosBlock | null;
  left?: number;
}

/** GET /users/:id of an account that can be shown. */
export interface PublicProfile {
  id: number;
  name: string;
  picture?: string;
  equippedFlag: number;
  level: number;
  pixelsPainted: number;
  /** Place on the all-time board; null without a pixel. */
  rank: number | null;
  milestone?: number;
  topPainter?: boolean;
  alliance: { id: number; name: string } | null;
  /** "YYYY-MM" */
  memberSince: string;
  streak: { current: number; best: number };
  achievements: AchievementView[];
  showcase: ShowcaseEntry[];
  /** Only when the player shows their last pixel. */
  lastPixel?: { latitude: number; longitude: number };
  acceptsFriendRequests: boolean;
  /** Older servers send none. */
  kudos?: KudosView;
  /** The viewer's own profile. */
  own?: true;
  /** The signed-in viewer's link to this player. */
  friend?: FriendState;
  suspended?: undefined;
}

/** GET /users/:id of a banned account: the name and nothing else. */
export interface SuspendedProfile {
  id: number;
  name: string;
  suspended: true;
}

export type UserProfileResponse = PublicProfile | SuspendedProfile;

export interface FriendCard {
  id: number;
  name: string;
  picture?: string;
  equippedFlag: number;
}

export interface FriendEntry extends FriendCard {
  online: boolean;
  /** ISO time the friendship started. */
  since: string;
  /** Only when the friend shows their last pixel. */
  lastPixel?: { latitude: number; longitude: number };
}

export interface FriendRequestEntry extends FriendCard {
  createdAt: string;
}

export interface FriendsResponse {
  friends: FriendEntry[];
  incoming: FriendRequestEntry[];
  outgoing: FriendRequestEntry[];
  limits: { friends: number; outgoing: number };
}

export interface FriendActionResponse {
  success: true;
  state: FriendState;
}

export interface ShowcaseRequest {
  title: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** GET /me/wrapped: one player's year. */
export interface WrappedYear {
  year: number;
  name: string;
  pixels: number;
  activeDays: number;
  /** Pixels per painted UTC day ("2026-06-14"), oldest first; days without a pixel are left out. */
  days: { date: string; pixels: number }[];
  bestDay: { date: string; pixels: number } | null;
  longestStreak: number;
  /** month: 1 to 12 */
  busiestMonth: { month: number; pixels: number } | null;
  /** Pixels per month, January first. */
  months: number[];
  /** latitude, longitude: the centre of the city, or null when the server does not know it. */
  topRegions: { cityId: number; name: string; countryCode: string | null; latitude: number | null; longitude: number | null; pixels: number }[];
  topCountries: { countryId: number; name: string; code: string | null; pixels: number }[];
  countries: number;
  rank: number | null;
  /** How many players painted that year (the size of the ranking). */
  rankedPlayers: number | null;
  events: { joined: number; droplets: number };
  alliance: { id: number; name: string } | null;
  donated: number;
  streakDroplets: number;
  friendsMade: number;
  /** The whole canvas's records of that year, the same for every player. */
  world?: WrappedWorld;
}

export interface WrappedWorld {
  pixels: number;
  painters: number;
  busiestDay: { date: string; pixels: number } | null;
  /** The day with the most different painters. */
  crowdedDay: { date: string; players: number } | null;
  topPainter: { name: string; pixels: number } | null;
}

/** review: waiting for a moderator; action: action was taken; none: no action. */
export type MyReportStatus = "review" | "action" | "none";

export interface MyReportMessage {
  id: number;
  from: "staff" | "you";
  body: string;
  createdAt: string;
}

export interface MyReport {
  id: string;
  createdAt: string;
  reportedUserId: number;
  reportedName: string;
  reason: string;
  status: MyReportStatus;
  /** Oldest first. */
  messages: MyReportMessage[];
  /** The report is open, and staff are not three messages behind. */
  canAnswer: boolean;
}

export interface MyReportsResponse {
  reports: MyReport[];
  page: number;
  pageSize: number;
  total: number;
}
