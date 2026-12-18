/**
 * Zustand store resets. Both stores are module singletons, so every test
 * starts from the initial snapshot and injects what it needs.
 */
import { vi } from "vitest";
import { useAuthStore } from "@/stores/auth";
import { useMapUi } from "@/components/map/map-ui-store";
import { useHeatmap } from "@/map/heatmap";
import { resetTopAlliances } from "@/components/map/top-alliances";
import type { MeProfile } from "@/api/types";

export function resetStores(): void {
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  useMapUi.setState(useMapUi.getInitialState(), true);
  useHeatmap.setState(useHeatmap.getInitialState(), true);
  resetTopAlliances();
}

/** Sign a user in and replace `refresh` with a spy that resolves to the user. */
export function signIn(user: MeProfile | null) {
  const refresh = vi.fn(async () => user);
  useAuthStore.setState({
    user,
    status: user ? "authenticated" : "unauthenticated",
    refresh,
  });
  return refresh;
}
