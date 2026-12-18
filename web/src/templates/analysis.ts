/**
 * The working data of each template: its palette grid (what every pixel
 * wants) and, once measured against the canvas, which pixels are already
 * right. Feeds the list's progress, Easy paint and the eyedropper.
 *
 * The grid is computed once per image and size; measuring reads the canvas
 * tiles under the template. One job runs at a time.
 */
import { paletteVersion } from "@/game/palette";
import { WORLD_PIXELS } from "@/game/coords";
import type { Template } from "./model";
import { computeProgress, withoutColors, stepMissing } from "./progress";
import { quantizeTemplate, readCanvasRegion } from "./raster";
import { useTemplates } from "./store";

interface Grid {
  image: string;
  w: number;
  h: number;
  /** Palette index per pixel, every colour of the image. */
  indices: Int16Array;
  /** The palette it was matched against (game/palette.ts paletteVersion). */
  palette: number;
}

interface Measured {
  gx: number;
  gy: number;
  w: number;
  h: number;
  disabledKey: string;
  correctMask: Uint8Array;
}

interface Runtime {
  grid?: Grid;
  gridPromise?: Promise<Grid>;
  /** `grid.indices` without the left-out colours. */
  target?: { key: string; indices: Int16Array; of: Int16Array };
  measured?: Measured;
  /** The missing pixel visited last, per colour. */
  cursor?: { color: number; p: number };
}

const runtimes = new Map<string, Runtime>();
const runtime = (id: string): Runtime => {
  let entry = runtimes.get(id);
  if (!entry) runtimes.set(id, (entry = {}));
  return entry;
};

const gridFits = (grid: Grid | undefined, t: Template): grid is Grid => !!grid && grid.image === t.image && grid.w === t.w && grid.h === t.h && grid.palette === paletteVersion();

/** The palette grid of a template at its placed size. */
export function templateGrid(t: Template): Promise<Grid> {
  const entry = runtime(t.id);
  if (gridFits(entry.grid, t)) return Promise.resolve(entry.grid);
  const image = t.image;
  const w = t.w;
  const h = t.h;
  const palette = paletteVersion();
  const promise = quantizeTemplate(t).then((indices) => {
    const grid = { image, w, h, indices, palette };
    if (runtimes.get(t.id) === entry && entry.gridPromise === promise) {
      entry.grid = grid;
      entry.gridPromise = undefined;
      entry.target = undefined;
    }
    return grid;
  });
  entry.gridPromise = promise;
  return promise;
}

/** The wanted colour per pixel: the grid without the left-out colours. */
export function targetOf(t: Template, grid: Grid): Int16Array {
  const entry = runtime(t.id);
  const key = t.disabled.join(",");
  if (entry.target && entry.target.of === grid.indices && entry.target.key === key) return entry.target.indices;
  const indices = withoutColors(grid.indices, t.disabled);
  entry.target = { key, indices, of: grid.indices };
  return indices;
}

/** Forget a template that left the list. */
export function dropRuntime(id: string) {
  runtimes.delete(id);
}

let chain: Promise<unknown> = Promise.resolve();

/**
 * Measure a template against the canvas and publish its progress. Resolves
 * when done; a template that moved or changed meanwhile is left for the next
 * run.
 */
export function measureTemplate(id: string): Promise<void> {
  const job = chain.then(async () => {
    const t = useTemplates.getState().templates.find((entry) => entry.id === id);
    if (!t) return;
    const grid = await templateGrid(t);
    const target = targetOf(t, grid);
    const canvas = await readCanvasRegion(t.gx, t.gy, t.w, t.h);
    const now = useTemplates.getState().templates.find((entry) => entry.id === id);
    if (!now || now.gx !== t.gx || now.gy !== t.gy || now.w !== t.w || now.h !== t.h || now.image !== t.image || now.disabled.join(",") !== t.disabled.join(",")) return;
    const { correctMask, ...summary } = computeProgress(target, canvas);
    runtime(id).measured = { gx: t.gx, gy: t.gy, w: t.w, h: t.h, disabledKey: t.disabled.join(","), correctMask };
    // The colours left out are counted too: the list shows them in their place.
    const everyColor = target === grid.indices ? undefined : computeProgress(grid.indices, canvas).colors;
    useTemplates.getState().setProgress(id, { ...summary, ...(everyColor ? { everyColor } : {}), at: Date.now() });
  });
  chain = job.catch(() => {});
  return job;
}

export interface MissingSpot {
  gx: number;
  gy: number;
  at: number;
  count: number;
}

/**
 * The next (or previous) missing pixel of one colour, as of the last
 * measurement. Null when there is none, too many, or no measurement that
 * fits the template as it is now.
 */
export function stepMissingPixel(t: Template, colorIndex: number, back = false): MissingSpot | null {
  const entry = runtime(t.id);
  const m = entry.measured;
  const target = entry.target?.key === t.disabled.join(",") ? entry.target.indices : undefined;
  if (!m || !target || m.gx !== t.gx || m.gy !== t.gy || m.w !== t.w || m.h !== t.h || m.disabledKey !== t.disabled.join(",")) return null;
  if (target.length !== m.correctMask.length) return null;
  const cursor = entry.cursor?.color === colorIndex ? entry.cursor.p : null;
  const step = stepMissing(target, m.correctMask, colorIndex, cursor, back);
  if (!step) return null;
  entry.cursor = { color: colorIndex, p: step.p };
  return { gx: (t.gx + (step.p % t.w)) % WORLD_PIXELS, gy: t.gy + Math.floor(step.p / t.w), at: step.at, count: step.count };
}

/** The last measurement's "already right" mask, when it fits the template as it is now; else null. */
export function correctMaskFor(t: Template): Uint8Array | null {
  const m = runtime(t.id).measured;
  if (!m || m.gx !== t.gx || m.gy !== t.gy || m.w !== t.w || m.h !== t.h || m.disabledKey !== t.disabled.join(",")) return null;
  return m.correctMask.length === t.w * t.h ? m.correctMask : null;
}

/** Index of world pixel (gx, gy) inside the template, or -1 when outside. X wraps around the world. */
function indexIn(t: Pick<Template, "gx" | "gy" | "w" | "h">, gx: number, gy: number): number {
  const dx = (((gx - t.gx) % WORLD_PIXELS) + WORLD_PIXELS) % WORLD_PIXELS;
  const dy = gy - t.gy;
  if (dx >= t.w || dy < 0 || dy >= t.h) return -1;
  return dy * t.w + dx;
}

export interface TemplateTarget {
  /** The palette colour a template wants here; -1: none. */
  target: number;
  /** The canvas already has it (as of the last measurement). */
  correct: boolean;
}

/**
 * What the shown templates want at a world pixel. Templates higher in the
 * list are drawn on top, and the top one with a pixel there decides: a
 * template underneath is never painted through it. `easyOnly` is Easy
 * paint's question: nothing when the template on top has Easy paint off.
 * A template whose grid is not ready yet is asked to make it and skipped.
 */
export function templateTargetAt(gx: number, gy: number, easyOnly = false): TemplateTarget {
  const { templates, placing } = useTemplates.getState();
  for (const t of templates) {
    if (!t.visible || placing?.id === t.id) continue;
    const at = indexIn(t, gx, gy);
    if (at < 0) continue;
    const entry = runtime(t.id);
    if (!gridFits(entry.grid, t)) {
      if (!entry.gridPromise) void templateGrid(t).catch(() => {});
      continue;
    }
    const target = targetOf(t, entry.grid)[at]!;
    if (target < 0) continue;
    if (easyOnly && !t.easyPaint) break;
    const m = entry.measured;
    const measured = !!m && m.gx === t.gx && m.gy === t.gy && m.w === t.w && m.h === t.h && m.disabledKey === t.disabled.join(",");
    return { target, correct: measured && m.correctMask[at] === 1 };
  }
  return { target: -1, correct: false };
}

/** The eyedropper's question: the palette colour a shown template draws at this pixel, or null. */
export async function templateColorAt(gx: number, gy: number): Promise<number | null> {
  const { templates, placing } = useTemplates.getState();
  for (const t of templates) {
    if (!t.visible || placing?.id === t.id || indexIn(t, gx, gy) < 0) continue;
    try {
      const grid = await templateGrid(t);
      const target = targetOf(t, grid)[indexIn(t, gx, gy)]!;
      if (target >= 0) return target;
    } catch {
      /* an image that cannot be read has no colour to give */
    }
  }
  return null;
}

/** Test hook. */
export function resetAnalysisForTests() {
  runtimes.clear();
  chain = Promise.resolve();
}
