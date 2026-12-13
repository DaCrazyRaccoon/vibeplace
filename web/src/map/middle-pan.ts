import type * as maplibregl from "maplibre-gl";

/**
 * Moves the map with a middle-button drag, also while a tool owns the left
 * button (the same move paint mode has). Returns the function that removes it.
 */
export function enableMiddleButtonPan(map: maplibregl.Map, restingCursor?: string): () => void {
  const canvas = map.getCanvas();
  let last: { x: number; y: number } | null = null;
  /** The cursor to give back: the tool's own, or what was there at the press. */
  let resting = restingCursor ?? "";
  const end = () => {
    if (!last) return;
    last = null;
    canvas.style.cursor = resting;
    window.removeEventListener("mousemove", onMove);
    window.removeEventListener("mouseup", end);
    window.removeEventListener("blur", end);
  };
  const onMove = (event: MouseEvent) => {
    // Bit 4 is the middle button: a lost mouseup ends the move.
    if (!last || (event.buttons & 4) === 0) {
      end();
      return;
    }
    const dx = last.x - event.clientX;
    const dy = last.y - event.clientY;
    if (dx === 0 && dy === 0) return;
    last = { x: event.clientX, y: event.clientY };
    map.panBy([dx, dy], { animate: false });
  };
  const onDown = (event: MouseEvent) => {
    if (event.button !== 1) return;
    // No browser auto-scroll from the middle button.
    event.preventDefault();
    last = { x: event.clientX, y: event.clientY };
    resting = restingCursor ?? canvas.style.cursor;
    canvas.style.cursor = "grabbing";
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", end);
    window.addEventListener("blur", end);
  };
  canvas.addEventListener("mousedown", onDown);
  return () => {
    end();
    canvas.removeEventListener("mousedown", onDown);
  };
}
