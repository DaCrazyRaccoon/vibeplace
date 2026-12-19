/** Which running events the player took out of the event bar on the map (kept per browser). */
import { create } from "zustand";

const KEY = "openplace.eventChip.hidden";

function stored(): number[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(value) ? value.filter((id): id is number => Number.isInteger(id)) : [];
  } catch {
    return [];
  }
}

export const useEventChipHidden = create<{
  /** Ids of the events left out of the bar; every other running event shows its chip. */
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
