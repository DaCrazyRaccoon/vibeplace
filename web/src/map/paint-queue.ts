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
 * leave paint mode (the queue stays; Cancel clears it), Ctrl+Z = undo.
 *
 * UNDO: the queue arrays are never changed in place, so the queue as it was
 * before a step is kept by reference. One step is one stroke (press to
 * release: a tap, a drag, a line, a right-button removal) or one change made
 * outside a stroke (Cancel). A commit that sent pixels empties the history:
 * an older queue would bring back pixels that are already painted.
 */
import { create } from "zustand";
import { api, ApiError, SEASON, type PaintResponse } from "@/api";
import { pixelsInArea, useSiteConfig } from "@/lib/site-config";
import { useAuthStore } from "@/stores/auth";
import { isAdminRole } from "@/lib/roles";
import { getAvailableCharges, spendCharges } from "@/components/paint/use-charges";
import { useMapUi } from "@/components/map/map-ui-store";
import { TILE_SIZE, WORLD_PIXELS } from "@/game/coords";
import { PALETTE, TRANSPARENT_INDEX, isColorUnlocked, isPickableColor, onPaletteChange } from "@/game/palette";
import { isFlagOwned } from "@/game/flags";
import { newCommitId, paintTicket } from "@/lib/antibot";
import type { ShapeKind } from "./shapes";

/** The server's cap on pixels in one paint request (its MAX_PIXELS_PER_REQUEST default). */
export const MAX_PIXELS_PER_REQUEST = 10_000;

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
 * re-activating the brush or the line tool exits paint input entirely (back
 * to inspect mode); re-activating the eraser goes back to the tool it replaced.
 */
/**
 * The tool the eraser replaced, so a second eraser toggle goes back to it
 * (brush, E, E is the brush again). null: the eraser came from inspect mode.
 */
let beforeEraser: "brush" | "line" | "bucket" | ShapeKind | null = null;

/** The tool that is on in paint mode besides the eraser (null: none of line, bucket, shape). */
const dragTool = (queue: { lineTool: boolean; bucketTool: boolean; shapeTool: ShapeKind | null }) =>
  queue.lineTool ? "line" : queue.bucketTool ? "bucket" : queue.shapeTool;

export function toggleBrushTool(): void {
  const ui = useMapUi.getState();
  const queue = usePaintQueue.getState();
  const brushActive = ui.paintMode && !queue.eraser && !queue.lineTool && !queue.bucketTool && !queue.shapeTool;
  if (brushActive) {
    ui.setPaintMode(false);
  } else {
    if (queue.eraser) queue.toggleEraser();
    if (queue.lineTool) queue.setLineTool(false);
    if (queue.bucketTool) queue.setBucketTool(false);
    if (queue.shapeTool) queue.setShapeTool(null);
    ui.setPaintMode(true);
  }
}

export function toggleEraserTool(): void {
  const ui = useMapUi.getState();
  const queue = usePaintQueue.getState();
  const eraserActive = ui.paintMode && queue.eraser;
  if (eraserActive) {
    const back = beforeEraser;
    beforeEraser = null;
    if (back === null) {
      ui.setPaintMode(false);
    } else {
      // Back to the tool the eraser replaced, with its colour.
      queue.toggleEraser();
      if (back === "line") queue.setLineTool(true);
      else if (back === "bucket") queue.setBucketTool(true);
      else if (back !== "brush") queue.setShapeTool(back);
    }
  } else {
    beforeEraser = !ui.paintMode ? null : (dragTool(queue) ?? (queue.eraser ? null : "brush"));
    if (!queue.eraser) queue.toggleEraser();
    if (queue.lineTool) queue.setLineTool(false);
    if (queue.bucketTool) queue.setBucketTool(false);
    if (queue.shapeTool) queue.setShapeTool(null);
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

/** Paint bucket: holding the press fills the connected area of one colour. */
export function toggleBucketTool(): void {
  const ui = useMapUi.getState();
  const queue = usePaintQueue.getState();
  if (ui.paintMode && queue.bucketTool) {
    ui.setPaintMode(false);
    queue.setBucketTool(false);
  } else {
    if (queue.eraser) queue.toggleEraser();
    queue.setBucketTool(true);
    ui.setPaintMode(true);
  }
}

/**
 * Rectangle and ellipse tools (same unlock as the line tool, gated in the
 * toolbar): a drag from corner to corner queues the shape.
 */
export function toggleShapeTool(kind: ShapeKind): void {
  const ui = useMapUi.getState();
  const queue = usePaintQueue.getState();
  if (ui.paintMode && queue.shapeTool === kind) {
    ui.setPaintMode(false);
    queue.setShapeTool(null);
  } else {
    if (queue.eraser) queue.toggleEraser();
    queue.setShapeTool(kind);
    ui.setPaintMode(true);
  }
}

/** Where the "filled shapes" choice is kept between visits. */
export const SHAPE_FILLED_STORAGE_KEY = "openplace:paint:shape-filled";

function readStoredShapeFilled(): boolean {
  try {
    return window.localStorage.getItem(SHAPE_FILLED_STORAGE_KEY) === "1";
  } catch {
    return false;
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

/** Where the chosen paint colour is kept between visits. */
export const PAINT_COLOR_STORAGE_KEY = "openplace:paint:color";
/** Palette Red: the colour of a first visit, and the fallback. */
export const DEFAULT_PAINT_COLOR = 7;

/** A real palette colour (1..63); the eraser (0) is a tool, not a colour. */
function isPaintColor(index: unknown): index is number {
  return (
    typeof index === "number" &&
    Number.isInteger(index) &&
    index !== TRANSPARENT_INDEX &&
    index > 0 &&
    index < PALETTE.length
  );
}

/** The colour saved by an earlier visit, or the default when none is usable. */
export function readStoredPaintColor(): number {
  try {
    const raw = window.localStorage.getItem(PAINT_COLOR_STORAGE_KEY);
    if (raw === null || !/^\d{1,3}$/.test(raw)) return DEFAULT_PAINT_COLOR;
    const index = Number(raw);
    return isPaintColor(index) ? index : DEFAULT_PAINT_COLOR;
  } catch {
    return DEFAULT_PAINT_COLOR;
  }
}

function storePaintColor(index: number): void {
  try {
    window.localStorage.setItem(PAINT_COLOR_STORAGE_KEY, String(index));
  } catch {
    // Private mode: the choice lasts until the page closes.
  }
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

/** The key of one pixel in an eraser stroke's memory (see eraseMany). */
export const pixelKey = (globalX: number, globalY: number) => coordKey({ globalX, globalY });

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

/** The pixels a player may paint: all of them, or those in the owner's paint area (admins are not bound). */
function insidePaintArea(pixels: QueuedPixelInput[], role: string | undefined): QueuedPixelInput[] {
  const area = useSiteConfig.getState().config.paintArea;
  if (!area || isAdminRole(role)) return pixels;
  const inside = pixelsInArea(area, pixels);
  if (inside.length < pixels.length) useSiteConfig.setState((state) => ({ outside: state.outside + 1 }));
  return inside;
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
  for (const p of insidePaintArea(pixels, user?.role)) {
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

/** Undo steps kept; the oldest is dropped beyond this. */
export const UNDO_LIMIT = 100;

const sameQueue = (a: QueuedPixel[], b: QueuedPixel[]) =>
  a === b || (a.length === b.length && a.every((p, i) => p === b[i]));

/** The undo history with `before` added (the queue as it was before a step). */
function withUndoStep(stack: QueueSlice[], before: QueueSlice): QueueSlice[] {
  const next = [...stack, { queue: before.queue, queueCost: before.queueCost }];
  if (next.length > UNDO_LIMIT) next.shift();
  return next;
}

/**
 * The store update for a changed queue. Outside a stroke the change is its
 * own undo step; inside one, endStroke records the whole stroke.
 */
function queueUpdate(state: PaintQueueState, next: QueueSlice): Partial<PaintQueueState> {
  return {
    queue: next.queue,
    queueCost: next.queueCost,
    ...(state.strokeBase ? {} : { undoStack: withUndoStep(state.undoStack, state) }),
  };
}

/**
 * After a commit that sent pixels the undo history is void: an older queue
 * holds pixels that are painted now. A stroke still in flight starts over
 * from what is left.
 */
function forgetSent(sent: Set<QueuedPixel>, queue: QueuedPixel[], queueCost: number): Partial<PaintQueueState> {
  if (sent.size === 0) return {};
  return { undoStack: [], ...(usePaintQueue.getState().strokeBase ? { strokeBase: { queue, queueCost } } : {}) };
}

interface PaintQueueState {
  queue: QueuedPixel[];
  /** Total charge cost of the queue (≤ length; flag bonus makes it smaller). */
  queueCost: number;
  /** Active palette index; 0 when eraser is on. */
  selectedColor: number;
  /** The last real colour: what the brush gets back when the eraser goes off. */
  brushColor: number;
  eraser: boolean;
  /** Straight-line drawing mode (drag start→end; unlocks at level 100). */
  lineTool: boolean;
  /** Paint bucket mode (hold to fill a connected area). Never on with the line tool. */
  bucketTool: boolean;
  /** Rectangle or ellipse mode (drag corner to corner). Never on with the line tool or the bucket. */
  shapeTool: ShapeKind | null;
  /** Shapes are filled instead of outlined (one choice for both shapes). */
  shapeFilled: boolean;
  /** True while a line or shape drag is in flight (the size readout shows then). */
  lineDragging: boolean;
  /** The shape being dragged: its size in pixels and its moving corner (unwrapped x). Null between drags. */
  shapeSize: { w: number; h: number; gx: number; gy: number } | null;
  committing: boolean;
  /** The queue before each undoable step, oldest first (see the module comment). */
  undoStack: QueueSlice[];
  /** The queue before the stroke in flight (null between strokes). */
  strokeBase: QueueSlice | null;
  setSelectedColor: (index: number) => void;
  toggleEraser: () => void;
  setLineTool: (on: boolean) => void;
  setBucketTool: (on: boolean) => void;
  setShapeTool: (kind: ShapeKind | null) => void;
  setShapeFilled: (filled: boolean) => void;
  setLineDragging: (on: boolean) => void;
  setShapeSize: (size: { w: number; h: number; gx: number; gy: number } | null) => void;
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
  /**
   * Eraser stroke segment as ONE store update. A pixel that waits in the
   * queue, coloured or transparent, is taken out of the queue (its charge
   * comes back); a pixel that is not queued gets a transparent pixel queued.
   * `erased` is the stroke's memory (pixel keys, see pixelKey): the stroke
   * acts on a pixel once, so one it took out is not queued as transparent,
   * and one it queued is not taken out, when it passes over it again.
   */
  eraseMany: (coords: Array<{ globalX: number; globalY: number }>, erased?: Set<number>) => EnqueueResult;
  /** Input layers call this when a press starts a stroke... */
  beginStroke: () => void;
  /** ...and this on release: the whole stroke becomes one undo step. */
  endStroke: () => void;
  /** Take back the last step. False when there is none (or a commit or stroke is in flight). */
  undo: () => boolean;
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
  // Restored from the last visit; a paid colour the player does not own is
  // swapped for the default once the profile is known (see the end of the file).
  selectedColor: readStoredPaintColor(),
  brushColor: readStoredPaintColor(),
  eraser: false,
  lineTool: false,
  bucketTool: false,
  shapeTool: null,
  shapeFilled: readStoredShapeFilled(),
  lineDragging: false,
  shapeSize: null,
  committing: false,
  undoStack: [],
  strokeBase: null,

  setSelectedColor: (index) => {
    if (isPaintColor(index)) storePaintColor(index);
    set({
      selectedColor: index,
      eraser: index === TRANSPARENT_INDEX,
      ...(isPaintColor(index) ? { brushColor: index } : {}),
    });
  },

  setLineTool: (on) => set({ lineTool: on, ...(on ? { bucketTool: false, shapeTool: null } : { lineDragging: false }) }),

  setBucketTool: (on) => set({ bucketTool: on, ...(on ? { lineTool: false, shapeTool: null, lineDragging: false } : {}) }),

  setShapeTool: (kind) =>
    set({ shapeTool: kind, ...(kind ? { lineTool: false, bucketTool: false } : { lineDragging: false }) }),

  setShapeFilled: (filled) => {
    try {
      window.localStorage.setItem(SHAPE_FILLED_STORAGE_KEY, filled ? "1" : "0");
    } catch {
      // Private mode: the choice lasts until the page closes.
    }
    set({ shapeFilled: filled });
  },

  setLineDragging: (on) => set(on ? { lineDragging: true } : { lineDragging: false, shapeSize: null }),
  setShapeSize: (size) => set({ shapeSize: size }),

  toggleEraser: () =>
    set((state) =>
      state.eraser
        ? {
            eraser: false,
            selectedColor: state.selectedColor === TRANSPARENT_INDEX ? state.brushColor : state.selectedColor,
          }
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
      return next.queue === state.queue ? state : queueUpdate(state, next);
    });
    return { added, rejected };
  },

  eraseMany: (coords, erased = new Set()) => {
    if (coords.length === 0) return { added: 0, rejected: 0 };
    let added = 0;
    let rejected = 0;
    set((state) => {
      const index = queueIndex(state.queue);
      const unqueue: Coord[] = [];
      const transparent: QueuedPixelInput[] = [];
      for (const c of coords) {
        const key = coordKey(c);
        if (erased.has(key)) continue;
        const at = index.get(key);
        if (at === undefined) {
          transparent.push({ globalX: c.globalX, globalY: c.globalY, colorIndex: TRANSPARENT_INDEX });
        } else {
          unqueue.push(c);
          erased.add(key);
        }
      }
      const trimmed = removeFrom(state, unqueue);
      const next = enqueueInto(trimmed, transparent);
      // Only the ones that got in: one the charge cap refused may be tried again.
      const queued = queueIndex(next.queue);
      for (const t of transparent) {
        const key = coordKey(t);
        if (queued.has(key)) erased.add(key);
      }
      added = next.added;
      rejected = next.rejected;
      return next.queue === state.queue ? state : queueUpdate(state, next);
    });
    return { added, rejected };
  },

  beginStroke: () => {
    const { queue, queueCost, strokeBase } = get();
    if (!strokeBase) set({ strokeBase: { queue, queueCost } });
  },

  endStroke: () => {
    const base = get().strokeBase;
    if (!base) return;
    set((state) => ({
      strokeBase: null,
      ...(sameQueue(state.queue, base.queue) ? {} : { undoStack: withUndoStep(state.undoStack, base) }),
    }));
  },

  undo: () => {
    const { undoStack, committing, strokeBase } = get();
    if (committing || strokeBase || undoStack.length === 0) return false;
    const before = undoStack[undoStack.length - 1];
    set({ queue: before.queue, queueCost: before.queueCost, undoStack: undoStack.slice(0, -1) });
    return true;
  },

  removeAt: (globalX, globalY) => get().removeMany([{ globalX, globalY }]),

  removeMany: (coords) => {
    if (coords.length === 0) return;
    set((state) => {
      const next = removeFrom(state, coords);
      return next === state ? state : queueUpdate(state, next);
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
      return next.queue === state.queue ? state : queueUpdate(state, next);
    });
    return { added, rejected };
  },

  clear: () =>
    set((state) => (state.queue.length === 0 ? state : queueUpdate(state, { queue: [], queueCost: 0 }))),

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
    // The server refuses a request above its per-request cap, so a tile
    // with more queued pixels goes out in several requests.
    const batches: { tileX: number; tileY: number; pixels: QueuedPixel[] }[] = [];
    for (const [key, list] of byTile) {
      const [tileX, tileY] = key.split(",").map(Number);
      for (let i = 0; i < list.length; i += MAX_PIXELS_PER_REQUEST) {
        batches.push({ tileX, tileY, pixels: list.slice(i, i + MAX_PIXELS_PER_REQUEST) });
      }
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
      for (const { tileX, tileY, pixels } of batches) {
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
        if (!landed.some((t) => t.tileX === tileX && t.tileY === tileY)) landed.push({ tileX, tileY });
        spent += batchCost(pixels);
      }
    } catch (error) {
      // ROLLBACK: drop only what was sent; keep the rest of the queue.
      const remaining = get().queue.filter((p) => !sent.has(p));
      const remainingCost = remaining.reduce((sum, p) => sum + p.cost, 0);
      set({ queue: remaining, queueCost: remainingCost, committing: false, ...forgetSent(sent, remaining, remainingCost) });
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
    set({ queue: remaining, queueCost: remainingCost, committing: false, ...forgetSent(sent, remaining, remainingCost) });
    spendCharges(spent);
    emit("committed", { committedTiles: landed.length, tiles: landed });
    void useAuthStore.getState().refresh();
    return { painted };
  },
}));

/**
 * A restored colour must be one the player may use: once the profile is
 * known, a paid colour that is not unlocked gives way to the default. The
 * saved value stays, so the owner of the colour gets it back on this device.
 */
function dropLockedColor(bitmap: number | undefined): void {
  if (bitmap === undefined) return;
  const { selectedColor, brushColor } = usePaintQueue.getState();
  const patch: Partial<PaintQueueState> = {};
  if (!isColorUnlocked(brushColor, bitmap)) patch.brushColor = DEFAULT_PAINT_COLOR;
  if (selectedColor !== TRANSPARENT_INDEX && !isColorUnlocked(selectedColor, bitmap)) {
    patch.selectedColor = DEFAULT_PAINT_COLOR;
  }
  if (Object.keys(patch).length > 0) usePaintQueue.setState(patch);
}

dropLockedColor(useAuthStore.getState().user?.extraColorsBitmap);
useAuthStore.subscribe((state, previous) => {
  const bitmap = state.user?.extraColorsBitmap;
  if (bitmap !== previous.user?.extraColorsBitmap || state.user?.ownedColors !== previous.user?.ownedColors) dropLockedColor(bitmap);
});
// A colour the owner retired or made premium is put down too.
onPaletteChange(() => {
  // A retired colour goes for everyone, signed in or not.
  const { selectedColor, brushColor } = usePaintQueue.getState();
  const patch: Partial<PaintQueueState> = {};
  if (!isPickableColor(brushColor)) patch.brushColor = DEFAULT_PAINT_COLOR;
  if (selectedColor !== TRANSPARENT_INDEX && !isPickableColor(selectedColor)) patch.selectedColor = DEFAULT_PAINT_COLOR;
  if (Object.keys(patch).length > 0) usePaintQueue.setState(patch);
  dropLockedColor(useAuthStore.getState().user?.extraColorsBitmap);
});

// The eraser can also come on through the palette's transparent swatch: the
// second eraser toggle then goes back to the tool that was on, too.
usePaintQueue.subscribe((state, prev) => {
  if (state.eraser && !prev.eraser) {
    beforeEraser = !useMapUi.getState().paintMode ? null : (dragTool(prev) ?? "brush");
  }
});
