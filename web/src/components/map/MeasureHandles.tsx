/**
 * The eight handles of a measured area: drag a corner or a side to change
 * its size without starting again. The area lives in the map-ui store, so
 * the rectangle, the numbers of the panel and the handles move together.
 */
import { useEffect, useRef } from "react";
import * as maplibregl from "maplibre-gl";
import { globalPixelToLngLat, lngLatToPixelIndex, wrapGlobalX } from "@/game/coords";
import { useMap } from "@/map";
import { HANDLE_CURSOR, RESIZE_HANDLES, boxOf, handleSpot, resizeBox, type PixelBox, type ResizeHandle } from "@/map/measure-resize";
import { useT } from "@/i18n";
import { useMapUi } from "./map-ui-store";

/** The part that takes the pointer: larger than the square it shows, larger again for a finger. */
const HIT = "flex size-7 touch-none select-none items-center justify-center [@media(pointer:coarse)]:size-11";
const SQUARE = "pointer-events-none block size-2.5 rounded-[2px] border-2 border-[#4169E1] bg-white shadow-sm";

export function MeasureHandles() {
  const t = useT();
  const { map } = useMap();
  const active = useMapUi((s) => s.measureActive);
  const cornerA = useMapUi((s) => s.measureA);
  const cornerB = useMapUi((s) => s.measureB);
  const box = active && cornerA && cornerB ? boxOf(cornerA, cornerB) : null;
  const shown = box !== null;
  const boxRef = useRef<PixelBox | null>(box);
  const markers = useRef<Map<ResizeHandle, maplibregl.Marker>>(new Map());
  const label = t("measure.resize");

  useEffect(() => {
    boxRef.current = box;
    if (!box) return;
    for (const [handle, marker] of markers.current) {
      const spot = handleSpot(box, handle);
      marker.setLngLat(globalPixelToLngLat(spot.gx, spot.gy));
    }
  });

  useEffect(() => {
    if (!map || !shown) return;
    const made = markers.current;
    const cleanups: Array<() => void> = [];
    for (const handle of RESIZE_HANDLES) {
      const element = document.createElement("div");
      element.className = HIT;
      element.style.cursor = HANDLE_CURSOR[handle];
      element.dataset.testid = `measure-handle-${handle}`;
      // A pointer-only shortcut: without it, two clicks on the map still set a new area.
      element.setAttribute("aria-hidden", "true");
      element.title = label;
      const square = document.createElement("span");
      square.className = SQUARE;
      element.append(square);

      let start: PixelBox | null = null;
      const pixelAt = (event: PointerEvent) => {
        const rect = map.getCanvas().getBoundingClientRect();
        const lngLat = map.unproject([event.clientX - rect.left, event.clientY - rect.top]);
        return lngLatToPixelIndex(lngLat.lng, lngLat.lat);
      };
      const onDown = (event: PointerEvent) => {
        if (event.button !== 0 || !boxRef.current) return;
        event.preventDefault();
        event.stopPropagation();
        start = boxRef.current;
        element.setPointerCapture(event.pointerId);
        useMapUi.getState().setMeasureResizing(true);
      };
      const onMove = (event: PointerEvent) => {
        if (!start) return;
        const next = resizeBox(start, handle, pixelAt(event));
        const now = boxRef.current;
        if (now && now.west === next.west && now.east === next.east && now.north === next.north && now.south === next.south) return;
        useMapUi.getState().setMeasureCorners({ globalX: next.west, globalY: next.north }, { globalX: wrapGlobalX(next.east), globalY: next.south });
      };
      const onUp = () => {
        if (!start) return;
        start = null;
        useMapUi.getState().setMeasureResizing(false);
      };
      // The handle sits inside the map's own container: without this the map
      // would pan with the drag and take the release as a click for a new corner.
      const swallow = (event: Event) => event.stopPropagation();
      element.addEventListener("pointerdown", onDown);
      element.addEventListener("pointermove", onMove);
      element.addEventListener("pointerup", onUp);
      element.addEventListener("pointercancel", onUp);
      for (const type of ["mousedown", "mouseup", "click", "dblclick", "touchstart", "contextmenu"]) element.addEventListener(type, swallow);

      const spot = handleSpot(boxRef.current!, handle);
      const marker = new maplibregl.Marker({ element, anchor: "center" }).setLngLat(globalPixelToLngLat(spot.gx, spot.gy)).addTo(map);
      made.set(handle, marker);
      cleanups.push(() => {
        if (start) useMapUi.getState().setMeasureResizing(false);
        marker.remove();
      });
    }
    return () => {
      cleanups.forEach((cleanup) => cleanup());
      made.clear();
    };
  }, [map, shown, label]);

  return null;
}
