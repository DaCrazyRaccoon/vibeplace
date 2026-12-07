/**
 * Player badges. The server owns the ladder of milestones (backend
 * services/badges.ts) and sends each player's highest step as `milestone`;
 * nothing here lists the steps, so a new step on the server needs no change.
 * This module only turns a step into a short label and a look.
 */

/** The badge fields a player card can carry. */
export interface PlayerBadgeFields {
  /** Highest milestone of lifetime pixels reached; absent below the first. */
  milestone?: number;
  /** True for the head of the all-time player board. */
  topPainter?: boolean;
}

/** "1K", "500K", "2.5M", "1B": the step as a short label. */
export function milestoneLabel(milestone: number): string {
  const units: Array<[number, string]> = [
    [1_000_000_000, "B"],
    [1_000_000, "M"],
    [1_000, "K"],
  ];
  for (const [size, unit] of units) {
    if (milestone >= size) return `${Number((milestone / size).toFixed(1))}${unit}`;
  }
  return String(milestone);
}

/** How special a step looks: 0 below 100K, 1 below 1M, 2 below 10M, 3 from 10M. */
export type BadgeTier = 0 | 1 | 2 | 3;

export function badgeTier(milestone: number): BadgeTier {
  if (milestone >= 10_000_000) return 3;
  if (milestone >= 1_000_000) return 2;
  if (milestone >= 100_000) return 1;
  return 0;
}
