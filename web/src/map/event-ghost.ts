/** Whether the map shows the template of running events (kept per browser). */
import { create } from "zustand";

const KEY = "openplace.eventGhost";

function stored(): boolean {
  try {
    return localStorage.getItem(KEY) !== "0";
  } catch {
    return true;
  }
}

export const useEventGhost = create<{ shown: boolean; setShown: (shown: boolean) => void }>((set) => ({
  shown: stored(),
  setShown: (shown) => {
    try {
      localStorage.setItem(KEY, shown ? "1" : "0");
    } catch {
      // Private mode: the choice lasts until the page closes.
    }
    set({ shown });
  },
}));
