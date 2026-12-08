/**
 * The map's button rail (components/map/NavControls.tsx): which buttons stay in
 * view and which wait behind More. The choice is kept on the account (backend
 * User.railButtons, POST /me/rail-buttons), so every device has it. Guests get
 * the default set.
 */
import { toast } from "sonner";
import { api } from "@/api";
import { translate } from "@/i18n";
import { useAuthStore } from "@/stores/auth";

/** Every button of the rail, in the order it is drawn. */
export const RAIL_BUTTONS = ["leaderboard", "alliance", "archive", "help", "locate", "measure", "templates", "editor"] as const;
export type RailButton = (typeof RAIL_BUTTONS)[number];

export const DEFAULT_RAIL_PINNED: readonly RailButton[] = ["locate", "measure", "templates", "editor"];

/** The buttons in view, in rail order; ids this build does not know are dropped. */
export function pinnedFrom(saved: readonly string[] | null | undefined): RailButton[] {
  const chosen: readonly string[] = saved ?? DEFAULT_RAIL_PINNED;
  return RAIL_BUTTONS.filter((id) => chosen.includes(id));
}

/** The signed-in player's buttons in view. */
export function useRailPinned(): RailButton[] {
  const saved = useAuthStore((s) => s.user?.railButtons);
  return pinnedFrom(saved);
}

/** Saves the choice on the account; the rail follows at once and goes back if the save fails. */
export function saveRailPinned(pinned: RailButton[] | null): void {
  const { user, patchUser } = useAuthStore.getState();
  if (!user) return;
  const userId = user.id;
  const previous = user.railButtons ?? null;
  patchUser({ railButtons: pinned });
  api.setRailButtons(pinned).catch(() => {
    const now = useAuthStore.getState().user;
    // A newer choice is on its way: leave it.
    if (now?.id !== userId || now.railButtons !== pinned) return;
    patchUser({ railButtons: previous });
    toast.error(translate("mapx.rail.error"));
  });
}
