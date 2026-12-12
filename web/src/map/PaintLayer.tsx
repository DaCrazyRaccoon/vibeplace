/**
 * PaintLayer — optimistic preview of queued edits.
 *
 * The preview is one custom layer (paint-preview-layer.ts): it reads the queue
 * in the frame that draws it and paints each queued pixel and its border in
 * the same pass, so the border cannot trail or miss a pixel.
 *
 * Also wires the keyboard (Space brush, "E" eraser, Ctrl+Z undo, "Escape" leaves paint
 * mode and keeps the queue) and refreshes
 * pixel tiles when the queue commits. Commit/rollback logic stays in
 * src/map/paint-queue.ts.
 */
import { useAuthStore } from "@/stores/auth";
import { useEffect } from "react";
import { useMap } from "./MapProvider";
import { isMapUsable } from "./map-utils";
import { isKeyboardBusy, isTextField, shouldHandleShortcut, FOCUS_KEYS, isFocusByPointer, setFocusByPointer } from "./hotkeys";
import { removeStyleLayers, watchStyleLayers } from "./style-layers";
import { onPaintEvent, toggleBrushTool, toggleEraserTool, usePaintQueue } from "./paint-queue";
import { isSuspended, useMapUi } from "@/components/map/map-ui-store";
import { PAINT_PREVIEW_LAYER_ID, PaintPreviewLayer } from "./paint-preview-layer";

/** The preview layer. TemplateLayer keeps templates under this id. */
const LAYER_ID = PAINT_PREVIEW_LAYER_ID;

export function PaintLayer() {
  const { map, refreshPixelTiles } = useMap();

  // Tile refresh on commit — also after a partial commit, whose landed
  // tiles would otherwise vanish until the next 15 s refresh (audit B-55).
  // Only the tiles that landed are re-requested (audit P-6).
  useEffect(() => onPaintEvent((event, { committedTiles, tiles }) => {
    if (event === "committed" || committedTiles > 0) refreshPixelTiles(tiles);
  }), [refreshPixelTiles]);

  // Keyboard contract: Space = brush tool, E = eraser tool (mutually
  // exclusive — see paint-queue tool toggles), Escape = unequip the
  // current tool (the eyedropper handles its own Escape in capture).
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      // Ctrl+Z / Cmd+Z takes back the last stroke, unless a text field, a
      // dialog or a menu has the keyboard (their own undo must work).
      if (
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        !event.shiftKey &&
        (event.key === "z" || event.key === "Z") &&
        !isKeyboardBusy(event.target instanceof Element ? event.target : null)
      ) {
        if (usePaintQueue.getState().undo()) event.preventDefault();
        return;
      }
      // No modifiers, no auto-repeat, not while typing or inside a dialog or
      // menu (audit B-60).
      if (!shouldHandleShortcut(event)) return;
      if (event.key === "Escape") {
        // Unequip, don't discard: the queue stays (Cancel clears it).
        const ui = useMapUi.getState();
        if (ui.paintMode) {
          ui.setPaintMode(false);
          usePaintQueue.getState().setLineTool(false);
          usePaintQueue.getState().setBucketTool(false);
        }
        return;
      }
      const brushKey = event.key === " ";
      if (!brushKey && event.key !== "e" && event.key !== "E") return;
      // Space activates a control the KEYBOARD moved to. A control that only
      // holds the focus because it was clicked (a tool button, a swatch)
      // gives Space to the brush: it used to press that button again.
      const target = event.target instanceof Element ? event.target : null;
      const control = brushKey
        ? target?.closest<HTMLElement>("button, a, select, [role='button'], [role='menuitem'], [role='option']")
        : null;
      if (control && !isFocusByPointer()) return;
      // Tools are for signed-in players only (audit BUG-50a): a visitor could
      // queue pixels it can never submit.
      const { status, user } = useAuthStore.getState();
      if (status !== "authenticated") return;
      // preventDefault so the page/map doesn't scroll.
      if (brushKey) {
        event.preventDefault();
        // Without the focus, the key-up cannot click the control either.
        control?.blur();
      }
      // Suspended players get the appeal prompt, like the click gate (audit B-58).
      if (isSuspended(user)) {
        useMapUi.getState().setSuspendedPrompt(true);
        return;
      }
      if (brushKey) toggleBrushTool();
      else toggleEraserTool();
    };
    // Capture: a control that stops its own pointer events is still seen.
    const onPointerDown = (event: PointerEvent) => {
      setFocusByPointer(true);
      // The map keeps a text field focused when it is pressed (it cancels the
      // press): the field would go on swallowing every map key.
      const target = event.target instanceof Element ? event.target : null;
      const active = document.activeElement;
      if (target?.closest("canvas, .maplibregl-map") && isTextField(active)) (active as HTMLElement).blur();
    };
    // A clicked menu button (the account menu) opens on Space from its own
    // handler, ahead of the listener above: take the key before it gets there.
    const onSpaceCapture = (event: KeyboardEvent) => {
      if (event.key !== " " || !isFocusByPointer() || !shouldHandleShortcut(event)) return;
      const target = event.target instanceof Element ? event.target : null;
      if (!target?.closest("button, a, select, [role='button']")) return;
      if (useAuthStore.getState().status !== "authenticated") return;
      event.stopPropagation();
      onKeyDown(event);
    };
    const onFocusKey = (event: KeyboardEvent) => {
      if (FOCUS_KEYS.has(event.key)) setFocusByPointer(false);
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keydown", onFocusKey, true);
    window.addEventListener("keydown", onSpaceCapture, true);
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keydown", onFocusKey, true);
      window.removeEventListener("keydown", onSpaceCapture, true);
      window.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, []);

  // The preview layer, kept above the pixel tiles and across style swaps.
  useEffect(() => {
    if (!map) return;
    const layer = new PaintPreviewLayer(LAYER_ID, () => usePaintQueue.getState().queue);

    const ensure = () => {
      if (!map.getLayer(LAYER_ID)) map.addLayer(layer);
      // Move only when the order is wrong (audit P1): an unconditional
      // moveLayer marks the style dirty, fires styledata again next frame
      // and the map never goes idle. getLayersOrder() reads the ids only
      // (audit R-70).
      if (map.getLayersOrder().at(-1) !== LAYER_ID) map.moveLayer(LAYER_ID);
    };
    // The layer reads the queue when it draws: a change only asks for a frame.
    const repaint = () => {
      if (isMapUsable(map)) map.triggerRepaint();
    };

    // The layer now and after every style swap (audit S-20).
    const unwatchStyle = watchStyleLayers(map, ensure, repaint);
    const unsubscribe = usePaintQueue.subscribe((state, previous) => {
      if (state.queue !== previous.queue) repaint();
    });

    return () => {
      unsubscribe();
      unwatchStyle();
      // Skipped when MapView already destroyed the map (page navigation).
      removeStyleLayers(map, [LAYER_ID], []);
    };
  }, [map]);

  return null;
}
