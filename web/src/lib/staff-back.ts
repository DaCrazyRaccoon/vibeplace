/**
 * Where the back arrow of each `/moderation` page leads: the page staff came
 * from (the admin dashboard, the map, a profile), not a fixed parent.
 */
import { create } from "zustand";

const ROOT = "/moderation";
const STORAGE_KEY = "openplace:staff-back";

const isStaffPage = (path: string) => path === ROOT || path.startsWith(`${ROOT}/`);

interface StaffBackState {
  /** Per moderation page: the address it was opened from. */
  origins: Record<string, string>;
  /** The page before the current one, with its query. */
  last: { path: string; url: string } | null;
  visit: (path: string, search: string) => void;
}

function stored(): Record<string, string> {
  try {
    const value: unknown = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? "{}");
    return value !== null && typeof value === "object" ? (value as Record<string, string>) : {};
  } catch {
    return {};
  }
}

/** The new origin of `path`, or undefined to keep the one it has. */
function originFor(path: string, from: { path: string; url: string }, origins: Record<string, string>) {
  if (from.path.startsWith("/login")) return undefined;
  if (!isStaffPage(from.path)) return from.url;
  if (path === ROOT) {
    // Back up from a sub-page. One opened from elsewhere passes that place on.
    const origin = origins[from.path];
    return origin && !isStaffPage(origin.split("?")[0]) ? origin : undefined;
  }
  // Between two sub-pages the way out stays the same, so back never loops.
  return from.path === ROOT ? from.url : origins[from.path];
}

export const useStaffBack = create<StaffBackState>((set, get) => ({
  origins: stored(),
  last: null,
  visit: (path, search) => {
    const { last, origins } = get();
    const current = { path, url: path + search };
    const origin = last && last.path !== path && isStaffPage(path) ? originFor(path, last, origins) : undefined;
    if (origin === undefined) {
      set({ last: current });
      return;
    }
    const next = { ...origins, [path]: origin };
    try {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Storage is off: the arrow still works until a reload.
    }
    set({ last: current, origins: next });
  },
}));
