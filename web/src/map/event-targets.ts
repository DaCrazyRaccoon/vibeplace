/**
 * What the templates of running events want, pixel by pixel, for Easy paint.
 *
 * The map layer registers the template image of every tile an event has open.
 * A tile's image is read into palette colours and compared with the canvas the
 * first time a stroke asks about it, and again when that comparison is older
 * than REMEASURE_MS. Until a tile is compared, it answers "nothing here": a
 * stroke never spends charges on a pixel that may already be right.
 */
import { create } from "zustand";
import { TILE_SIZE, WORLD_PIXELS } from "@/game/coords";
import { computeProgress } from "@/templates/progress";
import { quantizeTemplate, readCanvasRegion } from "@/templates/raster";
import { eventGhostShown, useEventGhost } from "./event-ghost";

export interface EventTile {
  eventId: number;
  tileX: number;
  tileY: number;
  /** The template image of this tile, one image pixel per canvas pixel. */
  url: string;
}

export const REMEASURE_MS = 20_000;

export const useEventTargets = create<{
  tiles: EventTile[];
  /** Easy paint follows the shown event templates (the wand button; lasts until the page closes). */
  easy: boolean;
  setTiles: (tiles: EventTile[]) => void;
  setEasy: (easy: boolean) => void;
}>((set) => ({
  tiles: [],
  easy: false,
  setTiles: (tiles) => set({ tiles }),
  setEasy: (easy) => set({ easy }),
}));

/** True when at least one running event shows a template on the map. */
export function eventTemplateShown(tiles: readonly EventTile[], hidden: number[]): boolean {
  return tiles.some((tile) => eventGhostShown(hidden, tile.eventId));
}

interface Loaded {
  target?: Int16Array;
  correct?: Uint8Array;
  measuredAt: number;
  busy: boolean;
}
const loaded = new Map<string, Loaded>();

async function measure(tile: EventTile, entry: Loaded): Promise<void> {
  if (entry.busy) return;
  entry.busy = true;
  try {
    entry.target ??= await quantizeTemplate({ image: tile.url, w: TILE_SIZE, h: TILE_SIZE });
    const canvas = await readCanvasRegion(tile.tileX * TILE_SIZE, tile.tileY * TILE_SIZE, TILE_SIZE, TILE_SIZE);
    entry.correct = computeProgress(entry.target, canvas).correctMask;
    entry.measuredAt = Date.now();
  } catch {
    // An image or tile that cannot be read: asked again at the next stroke.
  } finally {
    entry.busy = false;
  }
}

/** Reads and compares every shown event tile now, so the first stroke already has answers. */
export function prepareEventTargets(): void {
  const hidden = useEventGhost.getState().hidden;
  for (const tile of useEventTargets.getState().tiles) {
    if (!eventGhostShown(hidden, tile.eventId)) continue;
    const entry = loaded.get(tile.url) ?? { measuredAt: 0, busy: false };
    loaded.set(tile.url, entry);
    if (!entry.correct) void measure(tile, entry);
  }
}

/** What a shown event template wants at a world pixel (target -1: nothing, or not known yet). */
export function eventTargetAt(gx: number, gy: number): { target: number; correct: boolean } {
  const none = { target: -1, correct: false };
  if (gy < 0 || gy >= WORLD_PIXELS) return none;
  const x = ((gx % WORLD_PIXELS) + WORLD_PIXELS) % WORLD_PIXELS;
  const tileX = Math.floor(x / TILE_SIZE);
  const tileY = Math.floor(gy / TILE_SIZE);
  const hidden = useEventGhost.getState().hidden;
  for (const tile of useEventTargets.getState().tiles) {
    if (tile.tileX !== tileX || tile.tileY !== tileY || !eventGhostShown(hidden, tile.eventId)) continue;
    const entry = loaded.get(tile.url) ?? { measuredAt: 0, busy: false };
    loaded.set(tile.url, entry);
    if (!entry.correct || Date.now() - entry.measuredAt > REMEASURE_MS) void measure(tile, entry);
    if (!entry.target || !entry.correct) continue;
    const at = (gy - tileY * TILE_SIZE) * TILE_SIZE + (x - tileX * TILE_SIZE);
    const target = entry.target[at]!;
    if (target < 0) continue;
    return { target, correct: entry.correct[at] === 1 };
  }
  return none;
}

/** Test hook. */
export function resetEventTargetsForTests() {
  loaded.clear();
  useEventTargets.setState({ tiles: [], easy: false });
}
