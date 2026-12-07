/**
 * ColorPickerLayer — the eyedropper (palette panel button or "I" key).
 *
 * While armed, paint/measure pause (store-level exclusivity, like the
 * measure tool), the cursor is a pipette, and the next map click reads
 * the clicked world pixel's TRUE palette colour by sampling the native
 * pixel tile PNG (exact server colours — never a screen blend of overlays
 * or the basemap). Empty pixels select the eraser; locked paid colours
 * show a store hint instead of selecting. Escape or "I" cancels.
 */
import { useEffect, useRef } from "react";
import type * as maplibregl from "maplibre-gl";
import { toast } from "sonner";
import { useMap, usePaintQueue } from "@/map";
import { fetchNativeTile } from "@/map/native-tiles";
import { shouldHandleShortcut } from "@/map/hotkeys";
import { TILE_SIZE, lngLatToPixelIndex } from "@/game/coords";
import { PALETTE, TRANSPARENT_INDEX, getClosestColor, isColorUnlocked } from "@/game/palette";
import { useAuthStore } from "@/stores/auth";
import { useMapUi } from "@/components/map/map-ui-store";
import { translate } from "@/i18n";
import { templateColorAt } from "@/templates/analysis";

/** Nearest palette index for an opaque RGB, paid colours included (sources
 *  are palette-exact; nearest-match only guards encoder quirks — it never
 *  invents a colour). */
function nearestPaletteIndex(r: number, g: number, b: number): number {
  return getClosestColor({ r, g, b, a: 255 }, true).index;
}

/** Colour a shown template wants at the pixel, if any. */
async function readTemplateColor(globalX: number, globalY: number): Promise<number | null> {
  try {
    return await templateColorAt(globalX, globalY);
  } catch {
    return null;
  }
}

/**
 * Palette index of the world pixel, from the native tile PNG. The decoded
 * tile comes from the shared cache (audit P-53): picking several colours in
 * one tile downloads it once, and a pick never reads older pixels than the
 * map shows. The download is a CORS fetch, so a cross-origin API base cannot
 * taint the canvas (audit B-63).
 */
async function readPixelColor(globalX: number, globalY: number): Promise<number> {
  const tileX = Math.floor(globalX / TILE_SIZE);
  const tileY = Math.floor(globalY / TILE_SIZE);
  try {
    const tile = await fetchNativeTile(tileX, tileY);
    // Missing tile (404) = nothing painted there yet.
    if (!tile) return TRANSPARENT_INDEX;
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return TRANSPARENT_INDEX;
    ctx.drawImage(tile, globalX % TILE_SIZE, globalY % TILE_SIZE, 1, 1, 0, 0, 1, 1);
    const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
    if ((a ?? 0) < 128) return TRANSPARENT_INDEX;
    return nearestPaletteIndex(r ?? 0, g ?? 0, b ?? 0);
  } catch {
    // A canvas that cannot read the pixel counts as nothing painted.
    return TRANSPARENT_INDEX;
  }
}

/** A pipette whose tip is the hot spot: white under black, so it shows on any art. */
const PIPETTE_PATHS =
  '<path d="m2 22 1-1h3l9-9"/><path d="M3 21v-3l9-9"/><path d="m15 6 3.4-3.4a2.1 2.1 0 1 1 3 3L18 9l.4.4a2.1 2.1 0 1 1-3 3l-3.8-3.8a2.1 2.1 0 1 1 3-3l.4.4Z"/>';
const PIPETTE_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke-linecap="round" stroke-linejoin="round">' +
  `<g stroke="white" stroke-width="4.5">${PIPETTE_PATHS}</g><g stroke="black" stroke-width="2">${PIPETTE_PATHS}</g></svg>`;
export const PIPETTE_CURSOR = `url("data:image/svg+xml,${encodeURIComponent(PIPETTE_SVG)}") 2 22, crosshair`;

export function ColorPickerLayer() {
  const { map } = useMap();
  const active = useMapUi((s) => s.colorPickerActive);
  const setActive = useMapUi((s) => s.setColorPickerActive);
  const setSelectedColor = usePaintQueue((s) => s.setSelectedColor);
  const picking = useRef(false);

  // "I" arms/disarms the picker from anywhere on the map page.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      // Shared shortcut gate: no modifiers, no auto-repeat, not while typing
      // or inside a dialog or menu (audit B-60).
      if (event.key.toLowerCase() !== "i" || !shouldHandleShortcut(event)) return;
      useMapUi.getState().setColorPickerActive(!useMapUi.getState().colorPickerActive);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    if (!map || !active) return;
    const canvas = map.getCanvas();
    canvas.style.cursor = PIPETTE_CURSOR;
    // The template overlay's SVG sits above the map and captures clicks on
    // template bodies — let picks pass through while the picker is armed.
    document.body.classList.add("op-color-picking");

    const onClick = (event: maplibregl.MapMouseEvent) => {
      if (picking.current) return;
      picking.current = true;
      const { globalX: gx, globalY: gy } = lngLatToPixelIndex(event.lngLat.lng, event.lngLat.lat);
      // Templates draw on top of the canvas, so their colour wins — picking
      // over a template grabs the colour you'd need to paint there.
      void readTemplateColor(gx, gy)
        .then((templateColor) => templateColor ?? readPixelColor(gx, gy))
        .then((index) => {
          const bitmap = useAuthStore.getState().user?.extraColorsBitmap ?? 0;
          if (index !== TRANSPARENT_INDEX && !isColorUnlocked(index, bitmap)) {
            toast.info(translate("paint.pick.locked", { name: PALETTE[index]!.name }));
          } else {
            setSelectedColor(index);
            toast.success(translate("paint.pick.done", { name: PALETTE[index]!.name }));
          }
        })
        .finally(() => {
          picking.current = false;
          setActive(false);
        });
    };

    const onKeyDown = (event: KeyboardEvent) => {
      // Escape in a text field or a menu stays there (audit B-60).
      if (event.key !== "Escape" || !shouldHandleShortcut(event)) return;
      event.stopImmediatePropagation();
      setActive(false);
    };

    map.on("click", onClick);
    // Capture so the cancel wins over MapChrome/PaintLayer Escape handling.
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      map.off("click", onClick);
      window.removeEventListener("keydown", onKeyDown, true);
      canvas.style.cursor = "";
      document.body.classList.remove("op-color-picking");
    };
  }, [map, active, setActive, setSelectedColor]);

  return null;
}
