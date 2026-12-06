/**
 * Easy paint: the template tool's mode, driven from the paint tools.
 *
 * While it is on, a stroke queues only the pixels where a visible template
 * wants the SELECTED colour and the canvas does not have it yet. Template
 * pixels of other colours are left alone: the player paints one colour at a
 * time and never spends charges on a colour they did not pick. The queue
 * count, the charge cost and Undo see only those pixels. The overlay owns the setting (it is saved with the
 * tool's settings) and answers "what does the template want here?" through
 * window.__openplaceEasyPaint; this module mirrors the state for the UI.
 */
import { create } from "zustand";
import { pixelKey, usePaintQueue, type QueuedPixel } from "@/map/paint-queue";
import { ensureTemplatePanel } from "./template-tool";

interface EasyPaintBridge {
  enabled(): boolean;
  /** target: the palette colour the template wants (-1: none); correct: the canvas has it already. */
  targetAt(globalX: number, globalY: number): { inBounds: boolean; target: number; correct: boolean };
}

const bridge = (): EasyPaintBridge | undefined =>
  (window as unknown as { __openplaceEasyPaint?: EasyPaintBridge }).__openplaceEasyPaint;

export const useEasyPaint = create<{ enabled: boolean }>(() => ({ enabled: false }));

if (typeof window !== "undefined") {
  // The overlay announces the saved setting when it starts and every change.
  window.addEventListener("openplace:easy-paint", (event) => {
    useEasyPaint.setState({ enabled: (event as CustomEvent<{ enabled?: boolean }>).detail?.enabled === true });
  });
}

/**
 * Pixels this player painted a moment ago. The overlay compares the template
 * with the canvas tiles it loads, so it learns of a paint a few seconds
 * late; until then a stroke would select the fresh pixels again. An entry
 * is trusted for a minute only: after that the overlay's own comparison
 * decides (another player can have painted there).
 */
export const JUST_PAINTED_MS = 60_000;
const justPainted = new Map<number, { colorIndex: number; at: number }>();
let sending: QueuedPixel[] | null = null;

usePaintQueue.subscribe((state, before) => {
  if (state.committing && !before.committing) {
    sending = state.queue;
  } else if (!state.committing && before.committing && sending) {
    // commit() drops the pixels the server took and keeps the rest (same objects).
    const kept = new Set(state.queue);
    const now = Date.now();
    for (const [key, entry] of justPainted) if (now - entry.at > JUST_PAINTED_MS) justPainted.delete(key);
    for (const p of sending) {
      if (!kept.has(p)) justPainted.set(pixelKey(p.globalX, p.globalY), { colorIndex: p.colorIndex, at: now });
    }
    sending = null;
  }
});

/** Turn the mode on or off (loads the template tool on demand). */
export async function setEasyPaint(enabled: boolean): Promise<void> {
  await ensureTemplatePanel();
  if (!bridge()) throw new Error("template tool has no easy paint");
  window.dispatchEvent(new CustomEvent("openplace:easy-paint-set", { detail: { enabled } }));
}

export interface EasyPaintPixel {
  globalX: number;
  globalY: number;
  colorIndex: number;
}

/**
 * The pixels of a stroke that Easy paint selects for the selected colour, or
 * null when the mode is off (the stroke then paints as usual).
 */
export function easyPaintPixels(
  points: ReadonlyArray<{ gx: number; gy: number }>,
  colorIndex: number,
): EasyPaintPixel[] | null {
  if (!useEasyPaint.getState().enabled) return null;
  const tool = bridge();
  if (!tool) return null;
  const out: EasyPaintPixel[] = [];
  const now = Date.now();
  for (const p of points) {
    const { target, correct } = tool.targetAt(p.gx, p.gy);
    if (target !== colorIndex || correct) continue;
    const fresh = justPainted.get(pixelKey(p.gx, p.gy));
    if (fresh && fresh.colorIndex === target && now - fresh.at <= JUST_PAINTED_MS) continue;
    out.push({ globalX: p.gx, globalY: p.gy, colorIndex });
  }
  return out;
}
