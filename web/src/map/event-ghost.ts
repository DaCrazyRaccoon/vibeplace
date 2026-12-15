/** Which running events have their template switched off on the map (kept per browser). */
import { create } from "zustand";

const KEY = "openplace.eventGhost.hidden";

function stored(): number[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(value) ? value.filter((id): id is number => Number.isInteger(id)) : [];
  } catch {
    return [];
  }
}

export const useEventGhost = create<{
  /** Ids of the events whose template is off; every other event shows its template. */
  hidden: number[];
  setShown: (eventId: number, shown: boolean) => void;
}>((set, get) => ({
  hidden: stored(),
  setShown: (eventId, shown) => {
    const others = get().hidden.filter((id) => id !== eventId);
    // The list stays short: ids of events long over are dropped as new ones come in.
    const hidden = (shown ? others : [...others, eventId]).slice(-50);
    try {
      localStorage.setItem(KEY, JSON.stringify(hidden));
    } catch {
      // Private mode: the choice lasts until the page closes.
    }
    set({ hidden });
  },
}));

export function eventGhostShown(hidden: number[], eventId: number): boolean {
  return !hidden.includes(eventId);
}
