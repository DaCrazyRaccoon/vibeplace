/**
 * Typed fixtures for the map chrome tests. Every builder returns a fresh
 * object so tests can mutate freely.
 */
import type {
  AreaPainter,
  LeaderboardEntry,
  MeProfile,
  NotificationItem,
  PixelInfo,
  PixelPainter,
  RegionInfo,
  StaffUserProfile,
  UserRole,
} from "@/api/types";
import type { PixelSelection } from "@/map/PixelSelectionLayer";
import { tilePixelToLngLat } from "@/game/coords";
import { makeMeProfile } from "../../helpers/user";

export function makeUser(overrides: Partial<MeProfile> = {}): MeProfile {
  return makeMeProfile({ name: "Alice", droplets: 1234, level: 3.2, pixelsPainted: 250, ...overrides });
}

export function makeUserWithRole(role: UserRole, overrides: Partial<MeProfile> = {}): MeProfile {
  return makeUser({ role, ...overrides });
}

let notificationSeq = 1;
export function makeNotification(overrides: Partial<NotificationItem> = {}): NotificationItem {
  const id = overrides.id ?? notificationSeq++;
  return {
    id,
    read: false,
    createdAt: new Date(Date.now() - 2 * 3600 * 1000).toISOString(),
    type: "user",
    icon: "info",
    title: `Notification ${id}`,
    message: `Message ${id}`,
    sendingUser: { id: 7, name: "Mod Bob" },
    isSystem: false,
    ...overrides,
  };
}

export function makeRegion(overrides: Partial<RegionInfo> = {}): RegionInfo {
  return {
    id: 100,
    cityId: 100,
    name: "Brussels",
    number: 1,
    countryId: 21,
    flagId: 21,
    ...overrides,
  };
}

export function makePainter(overrides: Partial<PixelPainter> = {}): PixelPainter {
  return {
    id: 9,
    name: "Painter Pat",
    allianceId: 3,
    allianceName: "Blue Crew",
    equippedFlag: 21,
    picture: null,
    verified: false,
    paintedAt: new Date(Date.now() - 3 * 3600 * 1000).toISOString(),
    ...overrides,
  };
}

export function makePixelInfo(overrides: Partial<PixelInfo> = {}): PixelInfo {
  return { region: makeRegion(), paintedBy: makePainter(), ...overrides };
}

export function makeSelection(tileX = 1024, tileY = 1024, x = 500, y = 500): PixelSelection {
  return {
    tileX,
    tileY,
    x,
    y,
    globalX: tileX * 1000 + x,
    globalY: tileY * 1000 + y,
    lngLat: tilePixelToLngLat(tileX, tileY, x, y),
  };
}

export function makeLeaderboardEntry(overrides: Partial<LeaderboardEntry> = {}): LeaderboardEntry {
  return { id: 1, name: "Top Player", pixelsPainted: 1500, ...overrides };
}

export function makeAreaPainter(overrides: Partial<AreaPainter> = {}): AreaPainter {
  return { userId: 11, name: "Area Ann", banned: false, count: 1234, ...overrides };
}

export function makeStaffProfile(overrides: Partial<StaffUserProfile> = {}): StaffUserProfile {
  return {
    userId: 77,
    loginName: "login77",
    nickname: "Nick",
    displayName: "Nick",
    picture: "data:image/png;base64,AAA",
    banned: false,
    timedOut: false,
    role: "user",
    pictures: [
      { id: 1, url: "data:image/png;base64,AAA", deleted: false },
      { id: 2, url: "data:image/png;base64,BBB", deleted: true },
    ],
    ...overrides,
  };
}
