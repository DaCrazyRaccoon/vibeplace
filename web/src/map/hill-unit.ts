/** King of the hill: whether its lists show points or the pixels standing on the tile (kept per browser). */
import { create } from "zustand";

export type HillUnit = "points" | "pixels";
const KEY = "openplace.hill.unit";

function stored(): HillUnit {
  try {
    return localStorage.getItem(KEY) === "pixels" ? "pixels" : "points";
  } catch {
    return "points";
  }
}

export const useHillUnit = create<{ unit: HillUnit; setUnit: (unit: HillUnit) => void }>((set) => ({
  unit: stored(),
  setUnit: (unit) => {
    try {
      localStorage.setItem(KEY, unit);
    } catch {
      /* private mode: the choice lasts until reload */
    }
    set({ unit });
  },
}));
