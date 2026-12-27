/**
 * Live paint-charge state: the charge count, the time until the next
 * recharge and the time until all charges are back, for the persistent paint
 * control.
 *
 * The server is authoritative: it returns a lazily-recalculated FLOAT charge
 * count in /me. A module-level snapshot anchors that value AT FETCH TIME (a
 * store subscription fires the moment /me lands) and everything — the HUD
 * hook and the paint-queue cap — derives the live value from that single
 * clock. Anchoring lazily at first use was a real bug: the minutes between
 * the /me fetch and the first pixel click were lost, so the queue cap lagged
 * the HUD and freshly recharged charges "didn't count" until the next poll.
 */
import { useEffect, useState } from "react";
import { onLive } from "@/lib/live";
import { useAuthStore } from "@/stores/auth";

const POLL_MS = 60_000;

export interface ChargesState {
  /** Whole charges available to spend right now (client-derived). */
  available: number;
  max: number;
  cooldownMs: number;
  /** Seconds until the next single charge; 0 when full. */
  secondsToNext: number;
  /** Seconds until every charge is back; 0 when full. */
  secondsToFull: number;
  full: boolean;
}

interface Snapshot {
  count: number;
  max: number;
  cooldownMs: number;
  at: number;
}

/** One recharge clock for the whole app, anchored when /me was fetched. */
let snap: Snapshot | null = null;

function anchor(charges: { count: number; max: number; cooldownMs: number }): void {
  snap = { count: charges.count, max: charges.max, cooldownMs: charges.cooldownMs, at: Date.now() };
}

// Re-anchor the instant a fresh server value lands (login, /me poll, commit
// refresh, SSE-triggered refresh) — every consumer sees the same clock.
useAuthStore.subscribe((state, prev) => {
  const charges = state.user?.charges;
  if (!charges) {
    snap = null;
    return;
  }
  if (charges !== prev.user?.charges) anchor(charges);
});

// The server changed everyone's recharge interval (quiet-server boost):
// read /me again so the clock above runs on the new one.
onLive("cooldown", () => {
  void useAuthStore.getState().refresh();
});

/** A tab that was away at least this long reads /me again when it comes back. */
const AWAY_MS = 5_000;

// Back on a tab that slept, or a page the browser kept: charges may have been
// spent or won elsewhere meanwhile, so the number is read again at once.
function onReturn(): void {
  if (document.visibilityState !== "visible" || !snap || Date.now() - snap.at < AWAY_MS) return;
  void useAuthStore.getState().refresh();
}
document.addEventListener("visibilitychange", onReturn);
window.addEventListener("pageshow", (event) => {
  if (event.persisted) onReturn();
});

/** Live fractional charge value, or null when signed out. */
function currentValue(): { value: number; snap: Snapshot } | null {
  const charges = useAuthStore.getState().user?.charges;
  if (!charges) return null;
  // Fallback for a value that predates this module's subscription.
  if (!snap) anchor(charges);
  const s = snap!;
  const value = Math.min(s.max, s.count + Math.max(0, Date.now() - s.at) / s.cooldownMs);
  return { value, snap: s };
}

function deriveState(): ChargesState | null {
  const current = currentValue();
  if (!current) return null;
  const { value, snap: s } = current;
  const full = value >= s.max - 1e-9;
  return {
    available: full ? s.max : Math.floor(value),
    max: s.max,
    cooldownMs: s.cooldownMs,
    secondsToNext: full ? 0 : Math.max(1, Math.ceil(((1 - (value % 1)) * s.cooldownMs) / 1000)),
    secondsToFull: full ? 0 : Math.max(1, Math.ceil(((s.max - value) * s.cooldownMs) / 1000)),
    full,
  };
}

function sameCharges(a: ChargesState | null, b: ChargesState | null): boolean {
  if (a === null || b === null) return a === b;
  return (
    a.available === b.available &&
    a.max === b.max &&
    a.cooldownMs === b.cooldownMs &&
    a.secondsToNext === b.secondsToNext &&
    a.secondsToFull === b.secondsToFull &&
    a.full === b.full
  );
}

export function useCharges(): ChargesState | null {
  const user = useAuthStore((s) => s.user);
  const refresh = useAuthStore((s) => s.refresh);
  // The first render already has the value (no "…" that the numbers then push aside).
  const [derived, setDerived] = useState<ChargesState | null>(deriveState);

  // 1s ticker off the shared clock. All setState happens in async callbacks.
  // An unchanged value keeps the same object, so a full bar does not
  // re-render the paint controls every second (audit P-52a).
  useEffect(() => {
    const tick = () => setDerived((previous) => {
      const next = deriveState();
      return sameCharges(previous, next) ? previous : next;
    });
    const kick = window.setTimeout(tick, 0);
    const id = window.setInterval(tick, 1000);
    return () => {
      window.clearTimeout(kick);
      window.clearInterval(id);
    };
  }, []);

  // Sparse re-poll to stay reconciled with the server clock.
  useEffect(() => {
    if (!user) return;
    const id = window.setInterval(() => {
      if (document.visibilityState === "visible") void refresh();
    }, POLL_MS);
    return () => window.clearInterval(id);
  }, [user, refresh]);

  // A profile that arrived after the last tick: derive now, not at the next tick.
  return user ? (derived ?? deriveState()) : null;
}

/**
 * Whole charges available RIGHT NOW, derived outside React (used by the paint
 * queue to cap how many pixels can be queued). Shares the HUD's clock, so the
 * cap and the displayed count always agree. null = signed out / unknown.
 */
export function getAvailableCharges(): number | null {
  const current = currentValue();
  return current ? Math.max(0, Math.floor(current.value)) : null;
}

/**
 * Spend charges locally the moment a commit lands (audit B-62): the shared
 * clock re-anchors at value − spent, so the queue cap and the HUD are right
 * until the /me refresh brings the server value (which anchors again).
 */
export function spendCharges(spent: number): void {
  if (!(spent > 0)) return;
  const current = currentValue();
  if (!current) return;
  snap = { ...current.snap, count: Math.max(0, current.value - spent), at: Date.now() };
}

/**
 * A wait in plain words, at most two units: "45 s", "4 min", "2 h 5 min",
 * "1 d 3 h". Minutes round up, so the time shown is never too short.
 */
export function formatWait(totalSeconds: number): string {
  const s = Math.max(0, Math.ceil(totalSeconds));
  if (s < 60) return `${s} s`;
  const minutes = Math.ceil(s / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return minutes % 60 ? `${hours} h ${minutes % 60} min` : `${hours} h`;
  const days = Math.floor(hours / 24);
  return hours % 24 ? `${days} d ${hours % 24} h` : `${days} d`;
}

/** "0:42" / "2:03:15" countdown formatting. */
export function formatCountdown(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(s / 3600);
  const minutes = Math.floor((s % 3600) / 60);
  const seconds = s % 60;
  const mm = String(minutes).padStart(hours > 0 ? 2 : 1, "0");
  const ss = String(seconds).padStart(2, "0");
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}
