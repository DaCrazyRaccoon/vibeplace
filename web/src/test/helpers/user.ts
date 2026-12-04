/**
 * The one `MeProfile` fixture (audit T-17). Every other user builder in the
 * test tree calls this one and passes only the values its tests read, so a
 * new or renamed profile field is fixed in one place.
 */
import type { MeProfile } from "@/api/types";

/** A signed-in, unsuspended player with a full charge meter. */
export function makeMeProfile(overrides: Partial<MeProfile> = {}): MeProfile {
  return {
    maxFavoriteLocations: 10,
    experiments: {},
    id: 42,
    email: null,
    name: "player",
    discord: "",
    discordUserId: null,
    country: "BE",
    banned: false,
    verified: false,
    suspensionReason: null,
    timeoutUntil: null,
    charges: { cooldownMs: 30_000, count: 10, max: 20, boost: null },
    droplets: 0,
    equippedFlag: 0,
    extraColorsBitmap: 0,
    favoriteLocations: [],
    flagsBitmap: "",
    role: "user",
    isCustomer: false,
    level: 1,
    needsPhoneVerification: false,
    picture: "",
    pixelsPainted: 0,
    showLastPixel: true,
    allianceId: null,
    allianceRole: "member",
    ...overrides,
  };
}
