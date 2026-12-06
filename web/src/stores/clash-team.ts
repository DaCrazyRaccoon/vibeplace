/**
 * The player's colour clash team, for the colour palette: while a clash runs
 * and the player has a team, the palette shows the team's colours first and
 * lets the player pick them (the server lets a member paint them inside the
 * area, owned or not). EventChips keeps this in step with GET /event/mine.
 */
import { create } from "zustand";

export interface ClashTeamState {
  /** Null when the player is in no running clash team. */
  team: { eventId: number; name: string; colors: number[] } | null;
  setTeam: (team: ClashTeamState["team"]) => void;
}

const same = (a: ClashTeamState["team"], b: ClashTeamState["team"]) =>
  a === b ||
  (!!a &&
    !!b &&
    a.eventId === b.eventId &&
    a.name === b.name &&
    a.colors.length === b.colors.length &&
    a.colors.every((c, i) => c === b.colors[i]));

export const useClashTeam = create<ClashTeamState>((set) => ({
  team: null,
  // The same team again keeps the same object: the palette does not re-render.
  setTeam: (team) => set((state) => (same(state.team, team) ? state : { team })),
}));
