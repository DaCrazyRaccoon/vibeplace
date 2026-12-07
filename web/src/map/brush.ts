/**
 * Brush size: how many pixels one stroke point selects.
 *
 * 1×1 is always there, 3×3 unlocks at level 150 and 5×5 at level 250 (the
 * displayed level; both above the line tool's level 100, because a wide brush
 * changes a lot of canvas fast). A larger brush only SELECTS more
 * pixels: each one still costs one charge and goes through the queue's
 * charge cap, and the server judges every pixel as before. There is nothing
 * for the server to unlock, so the gate lives here, like the line tool's.
 *
 * The brush applies to every tool: brush, eraser, right-button remove and
 * the line tool.
 */
import { create } from "zustand";
import { WORLD_PIXELS, wrapGlobalX } from "@/game/coords";
import { levelProgress } from "@/game/levels";

export type BrushSize = 1 | 3 | 5;

/** Sizes in order, each with the level that unlocks it. */
export const BRUSH_SIZES: ReadonlyArray<{ size: BrushSize; level: number }> = [
  { size: 1, level: 1 },
  { size: 3, level: 150 },
  { size: 5, level: 250 },
];

export const BRUSH_SIZE_STORAGE_KEY = "openplace:paint:brush";

/** The largest brush a player with this many painted pixels may use. */
export function maxBrushSize(pixelsPainted: number): BrushSize {
  const level = levelProgress(pixelsPainted).currentLevel;
  let size: BrushSize = 1;
  for (const brush of BRUSH_SIZES) if (level >= brush.level) size = brush.size;
  return size;
}

function isBrushSize(value: unknown): value is BrushSize {
  return value === 1 || value === 3 || value === 5;
}

/** The size saved by an earlier visit (1 when none is usable). */
export function readStoredBrushSize(): BrushSize {
  try {
    const value = Number(window.localStorage.getItem(BRUSH_SIZE_STORAGE_KEY));
    return isBrushSize(value) ? value : 1;
  } catch {
    return 1;
  }
}

interface BrushState {
  /** The size the player picked. Use effectiveBrushSize() to paint. */
  size: BrushSize;
  setSize: (size: BrushSize) => void;
}

export const useBrush = create<BrushState>((set) => ({
  size: readStoredBrushSize(),
  setSize: (size) => {
    try {
      window.localStorage.setItem(BRUSH_SIZE_STORAGE_KEY, String(size));
    } catch {
      // Private mode: the choice lasts until the page closes.
    }
    set({ size });
  },
}));

/** The picked size, held to what the player's level allows (another account, a saved size). */
export function effectiveBrushSize(picked: BrushSize, pixelsPainted: number): BrushSize {
  return Math.min(picked, maxBrushSize(pixelsPainted)) as BrushSize;
}

/** A world pixel. */
export interface BrushPoint {
  gx: number;
  gy: number;
}

/**
 * The pixels a brush of `size` covers for a run of stroke points, each once,
 * in stroke order, with the point in the centre. X wraps around the world; pixels above or below the world are left out.
 */
export function brushPoints(points: BrushPoint[], size: BrushSize): BrushPoint[] {
  if (size === 1) return points;
  const reach = (size - 1) / 2;
  const seen = new Set<number>();
  const out: BrushPoint[] = [];
  for (const p of points) {
    for (let dy = -reach; dy <= reach; dy++) {
      const gy = p.gy + dy;
      if (gy < 0 || gy >= WORLD_PIXELS) continue;
      for (let dx = -reach; dx <= reach; dx++) {
        const gx = wrapGlobalX(p.gx + dx);
        const key = gx * WORLD_PIXELS + gy;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ gx, gy });
      }
    }
  }
  return out;
}
