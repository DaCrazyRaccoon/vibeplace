/**
 * BrushOutline — in paint mode, a frame around the pixels the brush selects
 * under the mouse cursor (1×1, 3×3 or 5×5).
 *
 * A white frame with a dark edge, outside the pixels: it reads on the dark
 * and on the light map and covers no selected pixel. It is a plain element
 * above the map canvas. It follows the pixel under the mouse on each mouse
 * move and each camera move (a keyboard pan moves the map under a still
 * mouse). A touch has no cursor, so a touch hides it, and the mouse events a
 * browser makes up after a touch do not bring it back.
 */
import { useEffect } from "react";
import type * as maplibregl from "maplibre-gl";
import { useMap } from "@/map";
import { isMapUsable } from "@/map/map-utils";
import { WORLD_PIXELS, lngLatToPixelIndex } from "@/game/coords";
import { useMapUi } from "@/components/map/map-ui-store";
import { effectiveBrushSize, useBrush, type BrushSize } from "@/map/brush";
import { useAuthStore } from "@/stores/auth";

/** Below this screen size of one pixel the frame would hide what it frames. */
export const BRUSH_OUTLINE_MIN_CELL = 4;

/** The world-pixel box (x1 and y1 exclusive) a brush covers around a pixel. */
// eslint-disable-next-line react-refresh/only-export-components -- exported for unit tests
export function brushBox(gx: number, gy: number, size: BrushSize) {
  const reach = (size - 1) / 2;
  return {
    x0: gx - reach,
    y0: Math.max(0, gy - reach),
    x1: gx + reach + 1,
    y1: Math.min(WORLD_PIXELS, gy + reach + 1),
  };
}

/** A browser sends made-up mouse events for this long after a touch. */
const TOUCH_MOUSE_MS = 800;

/* The edges of a world pixel, NOT wrapped and not clamped: the frame must
   stay on the world copy under the cursor, and the last column and the last
   row have an edge on the world's border. */
const edgeLng = (gx: number) => (gx / WORLD_PIXELS) * 360 - 180;
const edgeLat = (gy: number) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * gy) / WORLD_PIXELS))) * 180) / Math.PI;

/** The brush that paints now. */
function currentSize(): BrushSize {
  return effectiveBrushSize(useBrush.getState().size, useAuthStore.getState().user?.pixelsPainted ?? 0);
}

export function BrushOutline() {
  const { map } = useMap();
  const paintMode = useMapUi((s) => s.paintMode);

  useEffect(() => {
    if (!map || !paintMode) return;
    const canvas = map.getCanvas();
    const frame = document.createElement("div");
    frame.setAttribute("aria-hidden", "true");
    frame.dataset.openplaceBrushOutline = "";
    Object.assign(frame.style, {
      position: "absolute",
      left: "0",
      top: "0",
      display: "none",
      pointerEvents: "none",
      outline: "2px solid #fff",
      boxShadow: "0 0 0 3px rgba(0,0,0,0.8)",
    });
    (canvas.parentElement ?? document.body).appendChild(frame);

    /** The mouse on the map, in screen pixels; null while it is off the map. */
    let mouse: { x: number; y: number } | null = null;
    /** The pixel the frame is on now ("" while hidden): no DOM write for a move inside it. */
    let drawn = "";
    let lastTouchAt = -Infinity;

    const hideFrame = () => {
      drawn = "";
      frame.style.display = "none";
    };

    const draw = () => {
      if (!mouse || !isMapUsable(map)) return hideFrame();
      const lngLat = map.unproject([mouse.x, mouse.y]);
      const { globalX: gx, globalY: gy } = lngLatToPixelIndex(lngLat.lng, lngLat.lat);
      const size = currentSize();
      const center = map.getCenter();
      const key = `${gx},${gy},${size},${map.getZoom()},${center.lng},${center.lat}`;
      if (key === drawn) return;
      const box = brushBox(gx, gy, size);
      // The world copy under the mouse (the camera is not wrapped after a
      // pan across the date line).
      const copy = Math.round((lngLat.lng - edgeLng(gx + 0.5)) / 360) * 360;
      const origin = map.project([edgeLng(gx) + copy, edgeLat(box.y0)]);
      const next = map.project([edgeLng(gx + 1) + copy, edgeLat(box.y1)]);
      const cell = next.x - origin.x;
      if (!(cell >= BRUSH_OUTLINE_MIN_CELL - 0.01)) return hideFrame();
      drawn = key;
      frame.style.display = "block";
      frame.style.transform = `translate(${origin.x - (gx - box.x0) * cell}px, ${origin.y}px)`;
      frame.style.width = `${(box.x1 - box.x0) * cell}px`;
      frame.style.height = `${next.y - origin.y}px`;
    };
    /** A brush or level change: the same pixel, a new frame. */
    const redraw = () => {
      drawn = "";
      draw();
    };

    const onMouseMove = (event: maplibregl.MapMouseEvent) => {
      if (Date.now() - lastTouchAt < TOUCH_MOUSE_MS) return;
      mouse = { x: event.point.x, y: event.point.y };
      draw();
    };
    const hide = () => {
      mouse = null;
      hideFrame();
    };
    const onTouch = () => {
      lastTouchAt = Date.now();
      hide();
    };

    map.on("mousemove", onMouseMove);
    map.on("mouseout", hide);
    map.on("touchstart", onTouch);
    map.on("touchend", onTouch);
    map.on("move", draw);
    const unsubscribeBrush = useBrush.subscribe(redraw);
    // A new level can unlock a larger brush.
    const unsubscribeAuth = useAuthStore.subscribe((state, before) => {
      if (state.user?.pixelsPainted !== before.user?.pixelsPainted) redraw();
    });

    return () => {
      unsubscribeBrush();
      unsubscribeAuth();
      map.off("mousemove", onMouseMove);
      map.off("mouseout", hide);
      map.off("touchstart", onTouch);
      map.off("touchend", onTouch);
      map.off("move", draw);
      frame.remove();
    };
  }, [map, paintMode]);

  return null;
}
