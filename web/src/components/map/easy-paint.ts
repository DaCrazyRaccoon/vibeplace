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
 *
 * The template of a running event counts too, while it is shown on the map:
 * the wand button turns Easy paint on for it, with nothing to add to the
 * player's own templates. A player's template lying over it decides first.
 */
import { pixelKey, usePaintQueue, type QueuedPixel } from "@/map/paint-queue";
import { templateTargetAt } from "@/templates/analysis";
import { useTemplates } from "@/templates/store";
import { useEventGhost } from "@/map/event-ghost";
import { eventTargetAt, eventTemplateShown, prepareEventTargets, useEventTargets } from "@/map/event-targets";
import { ALLIANCE_TEMPLATE_ID } from "@/templates/alliance-sync";

/** True while at least one shown template has Easy paint on. */
export const easyPaintOn = (templates: ReadonlyArray<{ easyPaint: boolean; visible: boolean }>) =>
  templates.some((t) => t.easyPaint && t.visible);

/** The toolbar button's state. */
export function useEasyPaint(): boolean {
  const own = useTemplates((s) => easyPaintOn(s.templates));
  const hidden = useEventGhost((s) => s.hidden);
  const events = useEventTargets((s) => s.easy && eventTemplateShown(s.tiles, hidden));
  return own || events;
}

/** True while Easy paint follows a shown event template. */
function eventEasyOn(): boolean {
  const { easy, tiles } = useEventTargets.getState();
  return easy && eventTemplateShown(tiles, useEventGhost.getState().hidden);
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
 * Turn Easy paint on for every shown template (the player's and those of
 * running events), or off everywhere. False when it was asked on and there
 * is no shown template to turn it on for.
 */
export function setEasyPaint(enabled: boolean): boolean {
  const { templates, setEasyPaintAll } = useTemplates.getState();
  const events = eventTemplateShown(useEventTargets.getState().tiles, useEventGhost.getState().hidden);
  if (enabled && !templates.some((t) => t.visible) && !events) return false;
  setEasyPaintAll(enabled);
  // The alliance template is not one of the player's saved templates:
  // setEasyPaintAll does not reach it, the store's update does.
  const alliance = templates.find((t) => t.id === ALLIANCE_TEMPLATE_ID);
  if (alliance && alliance.visible && alliance.easyPaint !== enabled) useTemplates.getState().update(ALLIANCE_TEMPLATE_ID, { easyPaint: enabled });
  useEventTargets.getState().setEasy(enabled);
  if (enabled && events) prepareEventTargets();
  return true;
}

/**
 * The wand is one switch for every shown template. A template that is added,
 * or shown again, while it is on gets Easy paint too: without this a fresh
 * template on top would answer "no template pixels of this colour" for every
 * stroke while the wand still showed on.
 */
useTemplates.subscribe((state, before) => {
  if (state.templates === before.templates) return;
  const wasOn = easyPaintOn(before.templates) || eventEasyOn();
  if (!wasOn) return;
  const old = new Map(before.templates.map((t) => [t.id, t]));
  const arrived = state.templates.some((t) => {
    if (!t.visible || t.easyPaint) return false;
    const prior = old.get(t.id);
    return !prior || !prior.visible;
  });
  if (arrived) setEasyPaint(true);
});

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
  const own = easyPaintOn(useTemplates.getState().templates);
  const events = eventEasyOn();
  if (!own && !events) return null;
  const out: EasyPaintPixel[] = [];
  const now = Date.now();
  for (const p of points) {
    let { target, correct } = own ? templateTargetAt(p.gx, p.gy, true) : { target: -1, correct: false };
    if (target < 0 && events) ({ target, correct } = eventTargetAt(p.gx, p.gy));
    if (target !== colorIndex || correct) continue;
    const fresh = justPainted.get(pixelKey(p.gx, p.gy));
    if (fresh && fresh.colorIndex === target && now - fresh.at <= JUST_PAINTED_MS) continue;
    out.push({ globalX: p.gx, globalY: p.gy, colorIndex });
  }
  return out;
}
