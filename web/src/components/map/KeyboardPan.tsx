/**
 * Global WASD / arrow-key map panning — core game movement, always on.
 * (Previously this only existed inside the template overlay; its copy is
 * disabled in embedded mode so keys aren't double-handled.)
 *
 * Capture-phase listeners + stopPropagation keep MapLibre's own focused-
 * canvas arrow handler from panning a second time. Keys are left alone while
 * the keyboard is busy elsewhere (audit B-41): typing in a field, or focus in
 * a menu, list, tab list, radio or toggle group, or dialog — those widgets
 * need the arrows, and the map must not pan behind an open dialog.
 */
import { useEffect } from "react";
import { useMap } from "@/map";
import { isKeyboardBusy, shouldHandleShortcut } from "@/map/hotkeys";

const PAN_CODES = new Set([
  "KeyW",
  "KeyA",
  "KeyS",
  "KeyD",
  "ArrowUp",
  "ArrowLeft",
  "ArrowDown",
  "ArrowRight",
]);
/** Screen px/s, capped per frame — same feel as the overlay's default. */
const PAN_SPEED = 2700;
const MAX_FRAME_STEP = 36;

export function KeyboardPan() {
  const { map } = useMap();

  useEffect(() => {
    if (!map) return;
    const held = new Set<string>();
    let frame = 0;
    let lastAt = 0;

    const busy = () => isKeyboardBusy(document.activeElement);

    const stop = () => {
      held.clear();
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      lastAt = 0;
    };

    const run = (now: number) => {
      if (!held.size || busy()) {
        stop();
        return;
      }
      const elapsed = Math.min(50, lastAt ? now - lastAt : 16.67);
      lastAt = now;
      const dx =
        (held.has("KeyD") || held.has("ArrowRight") ? 1 : 0) -
        (held.has("KeyA") || held.has("ArrowLeft") ? 1 : 0);
      const dy =
        (held.has("KeyS") || held.has("ArrowDown") ? 1 : 0) -
        (held.has("KeyW") || held.has("ArrowUp") ? 1 : 0);
      const length = Math.hypot(dx, dy);
      if (length) {
        const step = Math.min(MAX_FRAME_STEP, (PAN_SPEED * elapsed) / 1000);
        map.panBy([(dx / length) * step, (dy / length) * step], { duration: 0 });
      }
      frame = requestAnimationFrame(run);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      // Held keys auto-repeat: those events must still be swallowed here.
      if (!PAN_CODES.has(e.code) || !shouldHandleShortcut(e, { allowRepeat: true }) || busy()) return;
      e.preventDefault();
      e.stopPropagation();
      held.add(e.code);
      if (!frame) {
        lastAt = 0;
        frame = requestAnimationFrame(run);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (!PAN_CODES.has(e.code)) return;
      held.delete(e.code);
      if (!held.size) stop();
    };

    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("blur", stop);
    return () => {
      stop();
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("blur", stop);
    };
  }, [map]);

  return null;
}
