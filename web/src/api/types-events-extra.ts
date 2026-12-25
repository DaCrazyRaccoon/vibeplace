/**
 * Events extra (server routes/event-extra.ts): past events with their final
 * picture and timelapse, the leaderboard of a running event, and the votes
 * on the next mosaic template.
 */
import type { GameEventType } from "./types";

/** One row of an ended event's leaderboard. Rows with the same score and droplets share a rank. */
export interface EventRankRow {
  rank: number;
  userId: number;
  /** The name the player goes by today. */
  name: string;
  pixels: number;
  /** Share of the event's pixels (King of the hill: points), one decimal. */
  percent: number;
  droplets: number;
  /** King of the hill only: the rank and the share go by these. */
  points?: number;
}

/** What an ended event came to, by type; null for a classic event. */
export type PastEventResult =
  | { kind: "clash"; teams: Array<{ name: string; colorId: number; score: number; members: number; winner: boolean }> }
  | { kind: "mosaic"; percent: number; correct: number; total: number }
  | { kind: "stops"; done: number; stops: number }
  | { kind: "treasure"; found: number; spots: number }
  | { kind: "hill"; leader: string | null; top: Array<{ name: string; points: number }> }
  | { kind: "blind"; painters: number; pixels: number }
  | null;

/** An ended event in the list of GET /event/history. */
export interface PastGameEvent {
  id: number;
  title: string;
  type: GameEventType;
  /** ISO dates. */
  startsAt: string;
  endedAt: string;
  rewardDroplets: number;
  /** Ended by the staff without the final rewards. */
  noRewards: boolean;
  totalPixels: number;
  /** How many players took part. */
  participants: number;
  /** The first three of the leaderboard. */
  winners: EventRankRow[];
  result: PastEventResult;
  hasImage: boolean;
  /** Ready for an `<img>`; null without a picture. */
  imageUrl: string | null;
  imageWidth: number | null;
  imageHeight: number | null;
  hasTimelapse: boolean;
  /** Ready for a `<video>`; null without a video. */
  timelapseUrl: string | null;
}

export interface PastGameEventPage {
  events: PastGameEvent[];
  /** `before` of the next page; null on the last one. */
  nextBefore: string | null;
}

/** GET /event/history/:id */
export interface PastGameEventDetail extends PastGameEvent {
  message: string | null;
  /** Where the event was; null for a treasure hunt. */
  location: { lat: number; lng: number; zoom: number } | null;
  /** The first 100 rows. */
  leaderboard: EventRankRow[];
  /** The signed-in player's row; null when they did not take part or nobody is signed in. */
  me: EventRankRow | null;
}

export interface EventLeaderboardRow {
  rank: number;
  userId: number;
  name: string;
  pixels: number;
  /** King of the hill: the player's pixels standing on the tile (pixels holds the points). */
  standing?: number;
}

/** GET /event/:id/leaderboard: a running event, rebuilt by the server every 30 s at most. */
export interface EventLeaderboard {
  id: number;
  type: GameEventType;
  /** ISO date of the numbers. */
  updatedAt: string;
  totalPixels: number;
  participants: number;
  /** What a pixel is in this event: any pixel, a correct template pixel, a pixel in the team's colours, a treasure found. */
  counts: "pixels" | "correct" | "team" | "finds" | "points";
  /** The first 50. */
  players: EventLeaderboardRow[];
  /** The signed-in player's row wherever it ranks; null without pixels. */
  me: EventLeaderboardRow | null;
}

export interface EventPollOption {
  id: number;
  title: string;
  /** Ready for an `<img>`. */
  imageUrl: string;
  width: number;
  height: number;
  /** Null until the reader may see the counts (they voted, or the poll closed). */
  votes: number | null;
  percent: number | null;
}

export interface EventPoll {
  id: number;
  title: string;
  /** ISO dates. */
  createdAt: string;
  closesAt: string;
  closedAt: string | null;
  open: boolean;
  /** Set once closed; null when nobody voted. */
  winnerOptionId: number | null;
  totalVotes: number | null;
  options: EventPollOption[];
  /** The option the signed-in player voted for (player list only). */
  myVote?: number | null;
}

/** Why an account cannot vote: younger than a day, too few pixels painted, or suspended. */
export type EventPollVoteBlock = "new" | "pixels" | "suspended";

/** GET /event/polls */
export interface EventPollList {
  polls: EventPoll[];
  voteBlock: EventPollVoteBlock | null;
  rules: { minAccountAgeHours: number; minPixels: number };
}

export interface CreateEventPollRequest {
  title: string;
  /** ISO date. */
  closesAt: string;
  /** 2 to 6; `imageId` from uploadEventPollImage. */
  options: Array<{ title: string; imageId: number }>;
}

export const EVENT_POLL_MIN_OPTIONS = 2;
export const EVENT_POLL_MAX_OPTIONS = 6;
export const EVENT_POLL_IMAGE_MAX_BYTES = 512 * 1024;
