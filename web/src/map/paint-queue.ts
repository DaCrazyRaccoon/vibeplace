/**
 * Paint queue — the paint pipeline.
 *
 * Flow: PaintInputLayer turns clicks and strokes into global pixel coordinates →
 * they are ENQUEUED here (optimistic preview by PaintLayer) → commit() groups
 * the queue per tile and posts PaintRequest batches through the api adapter →
 * on success the queue clears, tiles refresh and /me re-syncs (charges,
 * droplets, level are server-authoritative) → on failure the queue is KEPT
 * (rollback) and the ApiError propagates to the caller for display.
 *
 * Keyboard (wired by PaintLayer): Space = brush, "E" = eraser, "Escape" =
 * leave paint mode (the queue stays; Cancel clears it).
 */
import { create } from "zustand";
import { api, ApiError, SEASON, type PaintResponse } from "@/api";
import { useAuthStore } from "@/stores/auth";
import { isAdminRole } from "@/lib/roles";
import { getAvailableCharges, spendCharges } from "@/components/paint/use-charges";
import { useMapUi } from "@/components/map/map-ui-store";
import { TILE_SIZE, WORLD_PIXELS } from "@/game/coords";
import { TRANSPARENT_INDEX } from "@/game/palette";
import { isFlagOwned } from "@/game/flags";
import { newCommitId, paintTicket } from "@/lib/antibot";

export interface QueuedPixel {
  /** Integer global pixel indices (0..2,047,999), see game/coords.ts. */
  globalX: number;
  globalY: number;
  /** Canonical palette index 0..63; 0 = eraser. */
  colorIndex: number;
  /**
   * Charge cost, locked in at enqueue time: 0.9 when the player owns the flag
   * of the region being painted (server rule), else 1. The server recomputes
   * authoritatively per pixel at commit.
   */
  cost: number;
}

/**
 * Tool toggles — brush, eraser and the line tool are mutually exclusive:
 * activating one enables paint input and deactivates the others;
 * re-activating the current tool exits paint input entirely (back to
 * inspect mode).
 */
export function toggleBrushTool(): void {
  const ui = useMapUi.getState();
  const queue = usePaintQueue.getState();
  const brushActive = ui.paintMode && !queue.eraser && !queue.lineTool;
  if (brushActive) {
    ui.setPaintMode(false);
  } else {
    if (queue.eraser) queue.toggleEraser();
    if (queue.lineTool) queue.setLineTool(false);
    ui.setPaintMode(true);
  }
}

export function toggleEraserTool(): void {
  const ui = useMapUi.getState();
  const queue = usePaintQueue.getState();
  const eraserActive = ui.paintMode && queue.eraser;
  if (eraserActive) {
    ui.setPaintMode(false);
  } else {
    if (!queue.eraser) queue.toggleEraser();
    if (queue.lineTool) queue.setLineTool(false);
    ui.setPaintMode(true);
  }
}

/** Line tool (level-100 unlock — the gate lives in the toolbar button). */
export function toggleLineTool(): void {
  const ui = useMapUi.getState();
  const queue = usePaintQueue.getState();
  const lineActive = ui.paintMode && queue.lineTool;
  if (lineActive) {
    ui.setPaintMode(false);
    queue.setLineTool(false);
  } else {
    if (queue.eraser) queue.toggleEraser();
    queue.setLineTool(true);
    ui.setPaintMode(true);
  }
}

/**
 * Cost of ONE new pixel right now — 10% off in regions whose flag the player
 * owns, mirroring the server's flag bonus. The map-centre region is a close
 * stand-in for the pixel's region (painting is local; regions are city-sized).
 */
export function currentPixelCost(): number {
  const flagId = useMapUi.getState().centerRegion?.flagId;
  const bitmap = useAuthStore.getState().user?.flagsBitmap;
  return flagId && bitmap && isFlagOwned(bitmap, flagId) ? 0.9 : 1;
}

type PaintEvent = "committed" | "rolledback";

export interface PaintEventDetail {
  /** Tiles the server accepted — a "rolledback" commit can still have landed some (audit B-55). */
  committedTiles: number;
  /** Those tiles: the map refreshes only them (audit P-6). */
  tiles: Array<{ tileX: number; tileY: number }>;
}

type PaintListener = (event: PaintEvent, detail: PaintEventDetail) => void;
const listeners = new Set<PaintListener>();

/** PaintLayer/MapView subscribe to refresh tiles after commit. */
export function onPaintEvent(listener: PaintListener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function emit(event: PaintEvent, detail: PaintEventDetail) {
  for (const listener of listeners) listener(event, detail);
}

/**
 * Charges one accepted tile batch costs, mirroring the server: the locked
 * per-pixel costs, except an admin's pure-eraser batch, which is free.
 */
function batchCost(pixels: QueuedPixel[]): number {
  const admin = isAdminRole(useAuthStore.getState().user?.role);
  if (admin && pixels.every((p) => p.colorIndex === TRANSPARENT_INDEX)) return 0;
  return pixels.reduce((sum, p) => sum + p.cost, 0);
}

export interface CommitResult {
  painted: number;
}

export interface EnqueueResult {
  /** Net-new pixels accepted into the queue. */
  added: number;
  /** Net-new pixels refused because the charge cap was reached. */
  rejected: number;
}

/** Enqueue input — cost is assigned by the store, not the caller. */
export type QueuedPixelInput = Omit<QueuedPixel, "cost">;

type Coord = { globalX: number; globalY: number };

const coordKey = (p: Coord) => p.globalX * WORLD_PIXELS + p.globalY;

/**
 * Coordinate → position of one queue array. Built once per array and handed
 * on to the array that enqueue makes from it (audit P-52d): a stroke used to
 * rebuild a Map of the whole queue on every pointer move.
 */
const queueIndexes = new WeakMap<QueuedPixel[], Map<number, number>>();

function queueIndex(queue: QueuedPixel[]): Map<number, number> {
  let index = queueIndexes.get(queue);
  if (!index) {
    index = new Map();
    for (let i = 0; i < queue.length; i++) index.set(coordKey(queue[i]), i);
    queueIndexes.set(queue, index);
  }
  return index;
}

interface QueueSlice {
  queue: QueuedPixel[];
  /** Always the in-order sum of the queue's costs (every writer keeps it so). */
  queueCost: number;
}

/**
 * Enqueue into a queue (pure; the store's enqueueMany rules). Returns the
 * same slice when nothing was added or recoloured, so the store does not
 * notify anyone.
 */
function enqueueInto(slice: QueueSlice, pixels: QueuedPixelInput[]): QueueSlice & EnqueueResult {
  const index = queueIndex(slice.queue);
  const user = useAuthStore.getState().user;
  const capExempt =
    isAdminRole(user?.role) &&
    pixels.every((p) => p.colorIndex === TRANSPARENT_INDEX) &&
    slice.queue.every((p) => p.colorIndex === TRANSPARENT_INDEX);
  const cap = capExempt ? Infinity : (getAvailableCharges() ?? Infinity);
  // One region lookup per stroke segment — all its pixels share the cost.
  const unitCost = currentPixelCost();
  let queue: QueuedPixel[] | null = null;
  let cost = slice.queueCost;
  let added = 0;
  let rejected = 0;
  for (const p of pixels) {
    const key = coordKey(p);
    const at = index.get(key);
    if (at !== undefined) {
      // Recolour — keeps the charge cost locked at first enqueue. The same
      // colour keeps the very same object: commit() drops the pixels it
      // sent by identity, so a copy would be painted (and charged) twice
      // (audit B-54).
      const existing = (queue ?? slice.queue)[at];
      if (existing.colorIndex === p.colorIndex) continue;
      queue ??= slice.queue.slice();
      queue[at] = { ...p, cost: existing.cost };
    } else if (cost + unitCost <= cap + 1e-9) {
      queue ??= slice.queue.slice();
      index.set(key, queue.length);
      queue.push({ ...p, cost: unitCost });
      cost += unitCost;
      added++;
    } else {
      rejected++;
    }
  }
  if (!queue) return { ...slice, added, rejected };
  // The index now describes the new array only.
  queueIndexes.delete(slice.queue);
  queueIndexes.set(queue, index);
  return { queue, queueCost: cost, added, rejected };
}

/** Remove coordinates from a queue (pure). Same slice when none was queued. */
function removeFrom(slice: QueueSlice, coords: Coord[]): QueueSlice {
  const index = queueIndex(slice.queue);
  const gone = new Set<number>();
  for (const c of coords) {
    const key = coordKey(c);
    if (index.has(key)) gone.add(key);
  }
  if (gone.size === 0) return slice;
  let cost = 0;
  const queue = slice.queue.filter((p) => {
    const keep = !gone.has(coordKey(p));
    if (keep) cost += p.cost;
    return keep;
  });
  return { queue, queueCost: cost };
}

interface PaintQueueState {
  queue: QueuedPixel[];
  /** Total charge cost of the queue (≤ length; flag bonus makes it smaller). */
  queueCost: number;
  /** Active palette index; 0 when eraser is on. */
  selectedColor: number;
  eraser: boolean;
  /** Straight-line drawing mode (drag start→end; unlocks at level 100). */
  lineTool: boolean;
  /** True while a line drag is in flight — the preview renderer skips the
   *  (worker-round-tripped) outline layer until release so it can't trail
   *  behind the moving line. */
  lineDragging: boolean;
  committing: boolean;
  setSelectedColor: (index: number) => void;
  toggleEraser: () => void;
  setLineTool: (on: boolean) => void;
  setLineDragging: (on: boolean) => void;
  /** Dedupes by coordinate (last write wins). */
  enqueue: (pixel: QueuedPixelInput) => EnqueueResult;
  /**
   * Batch enqueue — ONE store update for a whole stroke segment. Large drags
   * enqueue thousands of pixels; per-pixel updates are O(n²) and freeze the
   * UI, so input layers must always use this for multi-pixel operations.
   *
   * CHARGE CAP: net-new pixels are refused once the queue's charge COST
   * (0.9/px with the owned-flag bonus, else 1) reaches the player's available
   * charges (the server would reject the commit anyway). Recolouring an
   * already-queued pixel is always allowed. Admins running a pure-eraser
   * queue are exempt — the backend clears those rows without spending charges.
   */
  enqueueMany: (pixels: QueuedPixelInput[]) => EnqueueResult;
  removeAt: (globalX: number, globalY: number) => void;
  /** Batch removal — one store update for a whole erase-stroke segment. */
  removeMany: (coords: Array<{ globalX: number; globalY: number }>) => void;
  /**
   * One line-tool preview step as ONE store update (audit P-52f): remove
   * `remove`, give the `restore` pixels (queued before the drag) their own
   * colour back while they are still queued, then enqueue `add` with the
   * enqueueMany rules. Same result as removeMany + enqueueMany.
   */
  replaceLinePreview: (step: {
    remove: Array<{ globalX: number; globalY: number }>;
    restore: QueuedPixelInput[];
    add: QueuedPixelInput[];
  }) => EnqueueResult;
  clear: () => void;
  /**
   * Submit the queue as one operation per tile.
   * Resolves after all batches succeed; throws the first ApiError otherwise
   * (queue kept intact — rollback). Already-committed tiles are not retried.
   */
  commit: () => Promise<CommitResult>;
}

export const usePaintQueue = create<PaintQueueState>((set, get) => ({
  queue: [],
  queueCost: 0,
  selectedColor: 7, // palette Red — sensible default
  eraser: false,
  lineTool: false,
  lineDragging: false,
  committing: false,

  setSelectedColor: (index) => set({ selectedColor: index, eraser: index === TRANSPARENT_INDEX }),

  setLineTool: (on) => set({ lineTool: on, ...(on ? {} : { lineDragging: false }) }),

  setLineDragging: (on) => set({ lineDragging: on }),

  toggleEraser: () =>
    set((state) =>
      state.eraser
        ? { eraser: false, selectedColor: state.selectedColor === TRANSPARENT_INDEX ? 7 : state.selectedColor }
        : { eraser: true, selectedColor: TRANSPARENT_INDEX },
    ),

  enqueue: (pixel) => get().enqueueMany([pixel]),

  enqueueMany: (pixels) => {
    if (pixels.length === 0) return { added: 0, rejected: 0 };
    let added = 0;
    let rejected = 0;
    set((state) => {
      const next = enqueueInto(state, pixels);
      added = next.added;
      rejected = next.rejected;
      return next.queue === state.queue ? state : { queue: next.queue, queueCost: next.queueCost };
    });
    return { added, rejected };
  },

  removeAt: (globalX, globalY) => get().removeMany([{ globalX, globalY }]),

  removeMany: (coords) => {
    if (coords.length === 0) return;
    set((state) => {
      const next = removeFrom(state, coords);
      return next === state ? state : { queue: next.queue, queueCost: next.queueCost };
    });
  },

  replaceLinePreview: ({ remove, restore, add }) => {
    let added = 0;
    let rejected = 0;
    set((state) => {
      const trimmed = removeFrom(state, remove);
      const index = queueIndex(trimmed.queue);
      // Pixels queued before the drag get their own colour back only while
      // they are still queued (a commit may have sent them meanwhile).
      const kept = restore.filter((p) => index.has(coordKey(p)));
      const next = enqueueInto(trimmed, [...kept, ...add]);
      added = next.added;
      rejected = next.rejected;
      return next.queue === state.queue ? state : { queue: next.queue, queueCost: next.queueCost };
    });
    return { added, rejected };
  },

  clear: () => set({ queue: [], queueCost: 0 }),

  commit: async () => {
    const { queue, committing } = get();
    if (committing || queue.length === 0) return { painted: 0 };
    set({ committing: true });

    // Group pixels per tile; coords are tile-local (0..999).
    const byTile = new Map<string, QueuedPixel[]>();
    for (const pixel of queue) {
      const key = `${Math.floor(pixel.globalX / TILE_SIZE)},${Math.floor(pixel.globalY / TILE_SIZE)}`;
      const list = byTile.get(key) ?? [];
      list.push(pixel);
      byTile.set(key, list);
    }

    let painted = 0;
    // Anti-bot: one id for this press (the server groups its per-tile
    // requests) and the signed paint ticket when the server wants one.
    const commitId = newCommitId();
    let ticket: string | null = null;
    // Only the pixels this commit actually sent leave the queue; anything
    // enqueued while a request was in flight stays for the next commit
    // (audit BUG-36 — they used to be discarded silently).
    const sent = new Set<QueuedPixel>();
    const landed: PaintEventDetail["tiles"] = [];
    let spent = 0;
    try {
      for (const [key, pixels] of byTile) {
        const [tileX, tileY] = key.split(",").map(Number);
        const colors: number[] = [];
        const coords: number[] = [];
        for (const p of pixels) {
          colors.push(p.colorIndex);
          coords.push(p.globalX - tileX * TILE_SIZE, p.globalY - tileY * TILE_SIZE);
        }
        if (ticket === null) ticket = await paintTicket().catch(() => null);
        const send = () => api.paint(SEASON, tileX, tileY, { colors, coords }, { commitId, ...(ticket ? { ticket } : {}) });
        let response: PaintResponse;
        try {
          response = await send();
        } catch (error) {
          // An expired ticket: fetch a new one and send this tile once more.
          if (!(error instanceof ApiError) || !error.needsPaintTicket) throw error;
          ticket = await paintTicket(true);
          response = await send();
        }
        painted += response.painted;
        for (const p of pixels) sent.add(p);
        landed.push({ tileX, tileY });
        spent += batchCost(pixels);
      }
    } catch (error) {
      // ROLLBACK: drop only what was sent; keep the rest of the queue.
      const remaining = get().queue.filter((p) => !sent.has(p));
      const remainingCost = remaining.reduce((sum, p) => sum + p.cost, 0);
      set({ queue: remaining, queueCost: remainingCost, committing: false });
      // Charges drop at once; /me then brings the server value (audit B-62).
      spendCharges(spent);
      emit("rolledback", { committedTiles: landed.length, tiles: landed });
      // Some tiles did land: charges and the HUD must follow the server
      // (audit BUG-39).
      if (landed.length > 0) void useAuthStore.getState().refresh();
      throw error instanceof ApiError ? error : new ApiError(0, "Paint failed");
    }

    // COMMIT: drop the sent pixels, spend the charges locally at once (the
    // cap and the HUD are right before /me returns, audit B-62), then
    // re-sync the server-authoritative profile.
    const remaining = get().queue.filter((p) => !sent.has(p));
    const remainingCost = remaining.reduce((sum, p) => sum + p.cost, 0);
    set({ queue: remaining, queueCost: remainingCost, committing: false });
    spendCharges(spent);
    emit("committed", { committedTiles: landed.length, tiles: landed });
    void useAuthStore.getState().refresh();
    return { painted };
  },
}));
