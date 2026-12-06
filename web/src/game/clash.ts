/**
 * Colour clash teams. A team has a palette of up to three colours: a pixel
 * in any of them scores for the team. The presets mirror the server
 * (services/game-event-types.ts CLASH_PRESETS); indexes are game/palette.ts.
 */
import { getColor } from "./palette";

/** A team as the server stores and sends it. Before palettes a team had `colorId` only. */
export interface ClashTeam {
  /** The team's main colour (what a badge shows). */
  colorId: number;
  /** Every colour that scores for the team. */
  colors?: number[];
  name?: string | null;
}

export interface ClashPreset {
  key: string;
  name: string;
  colorId: number;
  colors: readonly [number, number, number];
}

export const CLASH_PRESETS: readonly ClashPreset[] = [
  { key: "red", name: "Red", colorId: 7, colors: [6, 7, 33] },
  { key: "yellow", name: "Yellow", colorId: 10, colors: [9, 10, 11] },
  { key: "green", name: "Green", colorId: 13, colors: [12, 13, 14] },
  { key: "teal", name: "Teal", colorId: 16, colors: [15, 16, 17] },
  { key: "blue", name: "Blue", colorId: 19, colors: [18, 19, 20] },
  { key: "indigo", name: "Indigo", colorId: 21, colors: [21, 22, 46] },
  { key: "purple", name: "Purple", colorId: 24, colors: [23, 24, 25] },
  { key: "pink", name: "Pink", colorId: 27, colors: [26, 27, 28] },
  { key: "brown", name: "Brown", colorId: 30, colors: [29, 30, 31] },
  { key: "gray", name: "Gray", colorId: 3, colors: [2, 3, 4] },
];

export const MAX_CLASH_TEAM_COLORS = 3;

/** Every colour of a team (a team stored with one colour has a one-colour palette). */
export function clashTeamColors(team: ClashTeam | undefined | null): number[] {
  if (!team) return [];
  return Array.isArray(team.colors) && team.colors.length > 0 ? team.colors : [team.colorId];
}

/** The server's name of a team: "Red" for a preset, "Team 2" without a name. */
export function clashTeamName(team: ClashTeam | undefined | null, index: number): string {
  return team?.name || `Team ${index + 1}`;
}

/**
 * What a player reads: the team's name, or for a one-colour team without a
 * name the name of its colour (as before palettes).
 */
export function clashTeamLabel(team: ClashTeam, index: number): string {
  if (team.name) return team.name;
  const colors = clashTeamColors(team);
  return colors.length === 1 ? (getColor(colors[0])?.name ?? `#${colors[0]}`) : `Team ${index + 1}`;
}
