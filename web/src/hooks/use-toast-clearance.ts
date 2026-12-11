/**
 * Desktop toasts sit bottom centre. On the map the paint buttons (bottom
 * left) grow toward the middle as the queue fills, and a toast then covered
 * "Cancel" and "Paint N px". This publishes the height the toasts must rise
 * by, as a CSS variable the app's toaster reads; 0 while the buttons are
 * clear of the toast column.
 */
import { useEffect, type RefObject } from "react";

export const TOAST_CLEAR_VAR = "--toast-clear";
/** Sonner's toast width, plus a little air. */
const TOAST_COLUMN = 356 + 16;

/** How far up the toasts must start so they miss `rect` (0: no overlap). */
export function toastClearance(rect: { right: number; top: number }, viewport: { width: number; height: number }) {
  const columnLeft = (viewport.width - TOAST_COLUMN) / 2;
  if (rect.right <= columnLeft) return 0;
  return Math.max(0, Math.round(viewport.height - rect.top));
}

export function useToastClearance(ref: RefObject<HTMLElement | null>, enabled: boolean) {
  useEffect(() => {
    const element = ref.current;
    const root = document.documentElement;
    if (!element || !enabled || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      const clear = toastClearance(element.getBoundingClientRect(), {
        width: window.innerWidth,
        height: window.innerHeight,
      });
      root.style.setProperty(TOAST_CLEAR_VAR, `${clear}px`);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    window.addEventListener("resize", measure);
    measure();
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
      root.style.removeProperty(TOAST_CLEAR_VAR);
    };
  }, [ref, enabled]);
}
