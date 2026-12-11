/** Whether the wrap-up may move: false with "reduce motion" and in tests (no matchMedia match). */
import { useSyncExternalStore } from "react";

const QUERY = "(prefers-reduced-motion: no-preference)";

function subscribe(onChange: () => void) {
  const media = window.matchMedia(QUERY);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

export function useMotionOk(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(QUERY).matches,
    () => false,
  );
}

/** A small repeatable random source: the same slide always gets the same backdrop. */
export function seeded(seed: number): () => number {
  let a = (seed * 2654435761) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface WrappedTheme {
  bg: string;
  ink: string;
  a1: string;
  a2: string;
}

/** Flat, loud pairs: every ink passes 4.5:1 on its background. */
export const WRAPPED_THEMES: readonly WrappedTheme[] = [
  { bg: "#1e1b4b", ink: "#ffffff", a1: "#f472b6", a2: "#fde047" },
  { bg: "#052e2b", ink: "#ecfdf5", a1: "#a3e635", a2: "#2dd4bf" },
  { bg: "#fde047", ink: "#1c1917", a1: "#dc2626", a2: "#1d4ed8" },
  { bg: "#be123c", ink: "#ffffff", a1: "#fda4af", a2: "#fde047" },
  { bg: "#f9a8d4", ink: "#1e1b4b", a1: "#1e1b4b", a2: "#be123c" },
  { bg: "#0c4a6e", ink: "#f0f9ff", a1: "#38bdf8", a2: "#fb923c" },
];
