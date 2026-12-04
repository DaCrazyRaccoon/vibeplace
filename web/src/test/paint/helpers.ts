/**
 * Shared fixtures for the paint-pipeline tests (area TF3).
 *
 * Every test file that imports this module MUST vi.mock("@/api") first —
 * the paint queue imports the api adapter, and the real module boots the
 * mock database at import time.
 */
import type { MeProfile, RegionInfo } from "@/api/types";
import { usePaintQueue } from "@/map/paint-queue";
import { useMapUi } from "@/components/map/map-ui-store";
import { useAuthStore } from "@/stores/auth";
import { makeMeProfile } from "../helpers/user";

/** A signed-in player profile; override what the test cares about. */
export function makeUser(overrides: Partial<MeProfile> = {}): MeProfile {
  return makeMeProfile({
    id: 1,
    name: "tester",
    country: "US",
    charges: { cooldownMs: 30_000, count: 10, max: 10, boost: null },
    showLastPixel: false,
    ...overrides,
  });
}

/** A region whose flag id is `flagId` (flagId === countryId server-side). */
export function region(flagId: number): RegionInfo {
  return { id: 1, cityId: 1, name: "Testville", number: 1, countryId: flagId, flagId };
}

/**
 * Reset the three module-singleton stores the pipeline touches. Setting the
 * auth user to null also clears the shared charge clock in use-charges.ts
 * (its store subscription nulls the snapshot when charges disappear).
 */
export function resetPaintStores(): void {
  usePaintQueue.setState(usePaintQueue.getInitialState(), true);
  useMapUi.setState(useMapUi.getInitialState(), true);
  useAuthStore.setState(useAuthStore.getInitialState(), true);
}

/** A promise whose settlement the test controls. */
export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
