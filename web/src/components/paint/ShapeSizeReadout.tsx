/**
 * ShapeSizeReadout — while a rectangle or circle is dragged, its size in
 * pixels ("120 × 80") beside the moving corner. A plain element above the
 * map canvas, placed on each size change and each camera move.
 */
import { useEffect } from "react";
import { useMap } from "@/map";
import { isMapUsable } from "@/map/map-utils";
import { WORLD_PIXELS } from "@/game/coords";
import { usePaintQueue } from "@/map/paint-queue";

/** Gap between the corner and the label, and the label's distance from the map edge. */
const GAP = 14;
const EDGE = 8;

/** The label text: thousands separators, a real multiplication sign. */
// eslint-disable-next-line react-refresh/only-export-components -- exported for unit tests
export function shapeSizeText(w: number, h: number) {
  return `${w.toLocaleString()} × ${h.toLocaleString()}`;
}

const centerLng = (gx: number) => ((gx + 0.5) / WORLD_PIXELS) * 360 - 180;
const centerLat = (gy: number) =>
  (Math.atan(Math.sinh(Math.PI * (1 - (2 * (gy + 0.5)) / WORLD_PIXELS))) * 180) / Math.PI;

export function ShapeSizeReadout() {
  const { map } = useMap();

  useEffect(() => {
    if (!map) return;
    const host = map.getCanvas().parentElement ?? document.body;
    const label = document.createElement("div");
    label.setAttribute("aria-hidden", "true");
    label.dataset.openplaceShapeSize = "";
    label.className =
      "pointer-events-none absolute left-0 top-0 z-10 hidden select-none whitespace-nowrap rounded-md border border-border bg-surface-raised px-2 py-1 text-xs font-medium tabular-nums text-text shadow-md";
    host.appendChild(label);

    const place = () => {
      const { shapeSize, lineDragging } = usePaintQueue.getState();
      if (!shapeSize || !lineDragging || !isMapUsable(map)) {
        label.classList.add("hidden");
        return;
      }
      label.textContent = shapeSizeText(shapeSize.w, shapeSize.h);
      label.classList.remove("hidden");
      // The world copy nearest the camera (the corner's x is not wrapped).
      let lng = centerLng(shapeSize.gx);
      lng += Math.round((map.getCenter().lng - lng) / 360) * 360;
      const point = map.project([lng, centerLat(shapeSize.gy)]);
      const canvas = map.getCanvas();
      const box = { width: canvas.clientWidth, height: canvas.clientHeight };
      const width = label.offsetWidth;
      const height = label.offsetHeight;
      // Below and right of the corner; flipped where the map edge is in the way.
      let x = point.x + GAP;
      if (x + width > box.width - EDGE) x = point.x - GAP - width;
      let y = point.y + GAP;
      if (y + height > box.height - EDGE) y = point.y - GAP - height;
      x = Math.max(EDGE, Math.min(x, box.width - EDGE - width));
      y = Math.max(EDGE, Math.min(y, box.height - EDGE - height));
      label.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
    };

    const unsubscribe = usePaintQueue.subscribe((state, before) => {
      if (state.shapeSize !== before.shapeSize || state.lineDragging !== before.lineDragging) place();
    });
    map.on("move", place);
    place();
    return () => {
      unsubscribe();
      map.off("move", place);
      label.remove();
    };
  }, [map]);

  return null;
}
