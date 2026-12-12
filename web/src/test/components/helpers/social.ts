/** Fixtures of the Group D tests (profiles, friends, streak, wrap-up). */
import type { FriendsResponse, PublicProfile, StreakView, WrappedYear } from "@/api/types";

export function makeProfile(overrides: Partial<PublicProfile> = {}): PublicProfile {
  return {
    id: 7,
    name: "Art Fan",
    equippedFlag: 0,
    level: 12,
    pixelsPainted: 9000,
    rank: 5,
    milestone: 1000,
    alliance: { id: 2, name: "Foxes" },
    memberSince: "2026-03",
    streak: { current: 4, best: 9 },
    achievements: [
      { code: "pixels", tiers: [1000, 10_000, 100_000], tier: 1, unlockedAt: "2026-04-01T00:00:00.000Z" },
      { code: "friends", tiers: [1, 5, 15, 50], tier: 0, unlockedAt: null },
    ],
    showcase: [{ slot: 0, title: "Red fox", x: 100, y: 200, w: 32, h: 48, latitude: 10.5, longitude: 20.25, version: 3 }],
    acceptsFriendRequests: true,
    ...overrides,
  };
}

export function makeStreak(overrides: Partial<StreakView> = {}): StreakView {
  return {
    current: 3,
    best: 6,
    paintedToday: true,
    claimedToday: false,
    nextReward: 150,
    rewards: [50, 100, 150, 200, 250, 300, 350],
    resetsAt: "2026-12-10T00:00:00.000Z",
    ...overrides,
  };
}

export function makeFriends(overrides: Partial<FriendsResponse> = {}): FriendsResponse {
  return {
    friends: [
      { id: 6, name: "Pixel Pro", equippedFlag: 0, online: true, since: "2026-01-01T00:00:00.000Z", lastPixel: { latitude: 35.5, longitude: 139.25 } },
      { id: 7, name: "Art Fan", equippedFlag: 0, online: false, since: "2026-02-01T00:00:00.000Z" },
    ],
    incoming: [{ id: 10, name: "Newbie", equippedFlag: 0, createdAt: "2026-03-01T00:00:00.000Z" }],
    outgoing: [{ id: 3, name: "Moderator", equippedFlag: 0, createdAt: "2026-03-02T00:00:00.000Z" }],
    limits: { friends: 200, outgoing: 50 },
    ...overrides,
  };
}

export function makeWrapped(overrides: Partial<WrappedYear> = {}): WrappedYear {
  return {
    year: 2026,
    name: "Site Owner",
    pixels: 7000,
    activeDays: 58,
    days: [
      { date: "2026-06-12", pixels: 120 },
      { date: "2026-06-13", pixels: 300 },
      { date: "2026-06-14", pixels: 410 },
      { date: "2026-06-20", pixels: 260 },
      { date: "2026-10-03", pixels: 90 },
    ],
    bestDay: { date: "2026-06-14", pixels: 410 },
    longestStreak: 9,
    busiestMonth: { month: 6, pixels: 1090 },
    months: [270, 180, 360, 540, 810, 1090, 720, 450, 630, 1000, 540, 410],
    topRegions: [{ cityId: 1, name: "Berlin", countryCode: "DE", latitude: 52.52, longitude: 13.405, pixels: 3500 }],
    topCountries: [{ countryId: 82, name: "Germany", code: "DE", pixels: 3500 }],
    countries: 3,
    rank: 6,
    rankedPlayers: 240,
    events: { joined: 2, droplets: 900 },
    alliance: null,
    donated: 0,
    streakDroplets: 150,
    friendsMade: 1,
    ...overrides,
  };
}
