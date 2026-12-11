/**
 * Keys for the paint toolbar, after the usual image editors: B brush, C colours,
 * L line, R rectangle, O ellipse, F filled shapes, G bucket, T easy paint (it follows the template), [ and ] brush size,
 * Enter paints the queue, Delete discards it. Space, E, I, Ctrl+Z and Escape
 * live with their tools (PaintLayer, ColorPickerLayer).
 *
 * A key presses the toolbar button that carries it in `data-hotkey`, so a
 * locked or disabled tool answers the key as it answers a click.
 */
import { useEffect, type RefObject } from "react";
import { isFocusByPointer, shouldHandleShortcut } from "@/map/hotkeys";
import { BRUSH_SIZES, effectiveBrushSize, maxBrushSize, useBrush } from "@/map/brush";
import { useAuthStore } from "@/stores/auth";

const KEYS: Record<string, string> = {
  b: "brush",
  c: "palette",
  l: "line",
  g: "bucket",
  r: "rect",
  o: "ellipse",
  f: "fill",
  t: "easy",
  Enter: "submit",
  Delete: "discard",
};

/** One brush size down or up among the sizes the player's level allows. */
function stepBrushSize(by: -1 | 1): void {
  const pixelsPainted = useAuthStore.getState().user?.pixelsPainted ?? 0;
  const max = maxBrushSize(pixelsPainted);
  const sizes = BRUSH_SIZES.filter((brush) => brush.size <= max).map((brush) => brush.size);
  const { size, setSize } = useBrush.getState();
  const at = sizes.indexOf(effectiveBrushSize(size, pixelsPainted));
  const next = sizes[Math.min(sizes.length - 1, Math.max(0, at + by))];
  if (next != null) setSize(next);
}

export function useToolHotkeys(toolbar: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.shiftKey || !shouldHandleShortcut(event)) return;
      if (!toolbar.current) return;
      // By position: the two keys right of P on any keyboard layout.
      if (event.code === "BracketLeft" || event.code === "BracketRight") {
        stepBrushSize(event.code === "BracketLeft" ? -1 : 1);
        return;
      }
      const name = KEYS[event.key.length === 1 ? event.key.toLowerCase() : event.key];
      if (!name) return;
      if (event.key === "Enter") {
        // Enter on a control the keyboard moved to presses that control.
        const target = event.target instanceof Element ? event.target : null;
        const control = target?.closest<HTMLElement>("button, a, select, [role='button'], [role='menuitem'], [role='option']");
        if (control && !isFocusByPointer()) return;
        // One it was only clicked into gives Enter to the queue.
        event.preventDefault();
        control?.blur();
      }
      const button = toolbar.current.querySelector<HTMLButtonElement>(`[data-hotkey="${name}"]`);
      if (button && !button.disabled) button.click();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [toolbar]);
}
