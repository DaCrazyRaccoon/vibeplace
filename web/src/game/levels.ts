/**
 * Level / XP math (server-enforced constants).
 * The server is authoritative; these helpers only mirror the formula for display.
 *
 *   level = (pixelsPainted / 30) ** 0.65 + 1   (float)
 *
 * Crossing an integer level grants +500 droplets and +2 maxCharges.
 */

export const LEVEL_BASE_PIXELS = 30;
export const LEVEL_EXPONENT = 0.65;
export const LEVEL_UP_DROPLETS = 500;
export const LEVEL_UP_MAX_CHARGES = 2;

/** Float level for a painted-pixel count (matches the server formula). */
export function levelForPixels(pixelsPainted: number): number {
  // A negative count (never sent by the server, but reachable through
  // optimistic patches) is level 1, not NaN.
  return (Math.max(0, pixelsPainted) / LEVEL_BASE_PIXELS) ** LEVEL_EXPONENT + 1;
}

/** Pixels required to reach a given (integer or float) level. Inverse of levelForPixels. */
export function pixelsForLevel(level: number): number {
  if (level <= 1) return 0;
  return LEVEL_BASE_PIXELS * (level - 1) ** (1 / LEVEL_EXPONENT);
}

export interface LevelProgress {
  /** Float level, as returned by GET /me. */
  level: number;
  /** Current integer level. */
  currentLevel: number;
  /** Pixels painted so far. */
  pixelsPainted: number;
  /** Pixels at which the current integer level was reached. */
  levelStartPixels: number;
  /** Pixels at which the next integer level is reached. */
  nextLevelPixels: number;
  /** Pixels painted within the current level. */
  pixelsIntoLevel: number;
  /** Pixels needed to span the current level (for progress bars). */
  pixelsForThisLevel: number;
  /** 0..1 progress toward the next integer level. */
  progress: number;
  /** Pixels still needed for the next integer level. */
  pixelsToNextLevel: number;
}

/** Progress breakdown toward the next integer level (avatar rings, XP bars). */
export function levelProgress(pixelsPaintedRaw: number): LevelProgress {
  const pixelsPainted = Math.max(0, pixelsPaintedRaw);
  const level = levelForPixels(pixelsPainted);
  const currentLevel = Math.floor(level);
  const levelStartPixels = Math.ceil(pixelsForLevel(currentLevel));
  const nextLevelPixels = Math.ceil(pixelsForLevel(currentLevel + 1));
  const pixelsIntoLevel = Math.max(0, pixelsPainted - levelStartPixels);
  const pixelsForThisLevel = Math.max(1, nextLevelPixels - levelStartPixels);
  const progress = Math.min(1, pixelsIntoLevel / pixelsForThisLevel);
  return {
    level,
    currentLevel,
    pixelsPainted,
    levelStartPixels,
    nextLevelPixels,
    pixelsIntoLevel,
    pixelsForThisLevel,
    progress,
    pixelsToNextLevel: Math.max(0, nextLevelPixels - pixelsPainted),
  };
}
