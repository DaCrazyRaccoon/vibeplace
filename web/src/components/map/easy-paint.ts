/**
 * Easy paint: a switch on each template, driven from its row in the
 * Templates panel or, for all shown templates at once, from the wand button
 * of the paint tools.
 *
 * While a template has it on, a stroke over that template queues only the
 * pixels where the template wants the SELECTED colour and the canvas does
 * not have it yet. Template pixels of other colours are left alone: the
 * player paints one colour at a time and never spends charges on a colour
 * they did not pick. The queue count, the charge cost and Undo see only
 * those pixels.
 */
import { pixelKey, usePaintQueue, type QueuedPixel } from "@/map/paint-queue";
import { templateTargetAt } from "@/templates/analysis";
import { useTemplates } from "@/templates/store";

/** True while at least one shown template has Easy paint on. */
export const easyPaintOn = (templates: ReadonlyArray<{ easyPaint: boolean; visible: boolean }>) =>
  templates.some((t) => t.easyPaint && t.visible);

/** The toolbar button's state. */
export function useEasyPaint(): boolean {
  return useTemplates((s) => easyPaintOn(s.templates));
}

/**
 * Pixels this player painted a moment ago. A template's progress is measured
 * from the canvas tiles, a few seconds late; until then a stroke would
 * select the fresh pixels again. An entry is trusted for a minute only:
 * after that the measurement decides (another player can have painted there).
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

/**
 * Turn Easy paint on for every shown template, or off everywhere. False
 * when it was asked on and there is no shown template to turn it on for.
 */
export function setEasyPaint(enabled: boolean): boolean {
  const { templates, setEasyPaintAll } = useTemplates.getState();
  if (enabled && !templates.some((t) => t.visible)) return false;
  setEasyPaintAll(enabled);
  return true;
}

export interface EasyPaintPixel {
  globalX: number;
  globalY: number;
  colorIndex: number;
}

/**
 * The pixels of a stroke that Easy paint selects for the selected colour, or
 * null when no template has it on (the stroke then paints as usual).
 */
export function easyPaintPixels(
  points: ReadonlyArray<{ gx: number; gy: number }>,
  colorIndex: number,
): EasyPaintPixel[] | null {
  if (!easyPaintOn(useTemplates.getState().templates)) return null;
  const out: EasyPaintPixel[] = [];
  const now = Date.now();
  for (const p of points) {
    const { target, correct } = templateTargetAt(p.gx, p.gy, true);
    if (target !== colorIndex || correct) continue;
    const fresh = justPainted.get(pixelKey(p.gx, p.gy));
    if (fresh && fresh.colorIndex === target && now - fresh.at <= JUST_PAINTED_MS) continue;
    out.push({ globalX: p.gx, globalY: p.gy, colorIndex });
  }
  return out;
}
