/**
 * The maintenance banner's state (backend routes/maintenance.ts, GET
 * /maintenance): read once when the app opens, again every two minutes while
 * the tab is in view, when the tab comes back into view, and on the live
 * "maintenance" signal. A failed read keeps the last known state, so a short
 * outage neither hides nor shows the banner.
 */
import { useSyncExternalStore } from "react";
import { api } from "@/api";
import type { MaintenanceState } from "@/api/types";
import { onLive } from "@/lib/live";

export const MAINTENANCE_POLL_MS = 2 * 60_000;
/** A tab that comes back into view asks again when its answer is older than this. */
export const MAINTENANCE_STALE_MS = 30_000;
/** How far down phone toasts start so they miss the banner (unset while it is hidden). */
export const MAINTENANCE_CLEAR_VAR = "--maintenance-clear";
const DISMISSED_KEY = "openplace:maintenance:dismissed";

const OFF: MaintenanceState = { on: false, message: null, endsAt: null, updatedAt: null };

let state: MaintenanceState = OFF;
/** `state.endsAt` while it is still ahead, else null. Kept here so rendering reads no clock. */
let endsAhead: string | null = null;
let endTimer: ReturnType<typeof setTimeout> | null = null;
let fetchedAt = 0;
const listeners = new Set<() => void>();

function publish(next: MaintenanceState): void {
  const same =
    next.on === state.on && next.message === state.message && next.endsAt === state.endsAt && next.updatedAt === state.updatedAt;
  if (same) return;
  state = next;
  watchEnd();
  for (const listener of listeners) listener();
}

/** Drops the expected end from the banner once it has passed. */
function watchEnd(): void {
  if (endTimer !== null) clearTimeout(endTimer);
  endTimer = null;
  const left = state.on && state.endsAt ? Date.parse(state.endsAt) - Date.now() : Number.NaN;
  endsAhead = left > 0 ? state.endsAt : null;
  if (endsAhead === null) return;
  // setTimeout takes at most 2^31 - 1 ms; the server allows 30 days.
  endTimer = setTimeout(() => {
    watchEnd();
    for (const listener of listeners) listener();
  }, Math.min(left + 500, 2_000_000_000));
}

/** The state an admin just saved: shown at once, without waiting for the next read. */
export function setMaintenanceState(next: MaintenanceState): void {
  fetchedAt = Date.now();
  publish(next);
}

export async function refreshMaintenance(): Promise<void> {
  try {
    const next = await api.getMaintenance();
    fetchedAt = Date.now();
    publish(next);
  } catch {
    /* keep what is shown */
  }
}

/** Starts the reads; returns the stop function. */
export function startMaintenancePolling(): () => void {
  void refreshMaintenance();
  const timer = window.setInterval(() => {
    if (document.visibilityState !== "hidden") void refreshMaintenance();
  }, MAINTENANCE_POLL_MS);
  const onVisible = () => {
    if (document.visibilityState === "visible" && Date.now() - fetchedAt > MAINTENANCE_STALE_MS) void refreshMaintenance();
  };
  document.addEventListener("visibilitychange", onVisible);
  const offLive = onLive("maintenance", () => void refreshMaintenance());
  return () => {
    window.clearInterval(timer);
    document.removeEventListener("visibilitychange", onVisible);
    offLive();
  };
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useMaintenance(): MaintenanceState {
  return useSyncExternalStore(subscribe, () => state);
}

/** The expected end while it is still ahead, ISO; null without one or once it has passed. */
export function useMaintenanceEnd(): string | null {
  return useSyncExternalStore(subscribe, () => endsAhead);
}

/** The `updatedAt` of the banner the player closed, or null. A changed banner has another one and shows again. */
export function dismissedMaintenance(): string | null {
  try {
    return window.localStorage.getItem(DISMISSED_KEY);
  } catch {
    return null;
  }
}

export function dismissMaintenance(updatedAt: string): void {
  try {
    window.localStorage.setItem(DISMISSED_KEY, updatedAt);
  } catch {
    /* private mode: closed for this page load only */
  }
}

/** Test hook: back to "off", nothing read yet. */
export function resetMaintenanceForTests(): void {
  state = OFF;
  watchEnd();
  fetchedAt = 0;
  listeners.clear();
}
