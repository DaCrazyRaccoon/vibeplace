/**
 * PaintLayer — optimistic preview of queued edits.
 *
 * Two-tier rendering keeps the preview grid-perfect at any queue size:
 * - FILL: every queued pixel is drawn on an offscreen canvas (one canvas px
 *   per world px, see paint-canvas.ts) shown through a MapLibre canvas source
 *   + raster layer with nearest-neighbour resampling. Updates cost O(changed
 *   pixels), so 10k+ pixel strokes stay smooth.
 * - DETAIL: for small queues (≤ DETAIL_LIMIT) a GeoJSON source adds the white
 *   outline at close zoom and the dashed eraser marks. Above the limit the
 *   detail layers go empty — the canvas fill carries the preview alone.
 * If the queue's bounding box exceeds the canvas cap (selection spread over
 * more than two tiles), the GeoJSON fill layer takes over entirely and draws
 * the same colours, eraser marks included (rare fallback).
 *
 * Also wires the keyboard (Space brush, "E" eraser, Ctrl+Z undo, "Escape" leaves paint
 * mode and keeps the queue) and refreshes
 * pixel tiles when the queue commits. Commit/rollback logic stays in
 * src/map/paint-queue.ts.
 */
import { useAuthStore } from "@/stores/auth";
import { useEffect } from "react";
import type * as maplibregl from "maplibre-gl";
import { useMap } from "./MapProvider";
import { isMapUsable } from "./map-utils";
import { isKeyboardBusy, isTextField, shouldHandleShortcut, FOCUS_KEYS, isFocusByPointer, setFocusByPointer } from "./hotkeys";
import { removeStyleLayers, watchStyleLayers } from "./style-layers";
import { onPaintEvent, toggleBrushTool, toggleEraserTool, usePaintQueue, type QueuedPixel } from "./paint-queue";
import { isSuspended, useMapUi } from "@/components/map/map-ui-store";
import { ERASER_FILL, PaintQueueCanvas } from "./paint-canvas";
import { PAINT_PREVIEW_SOURCE } from "./paint-preview-source";
import { PALETTE } from "@/game/palette";
import { lngLatToGlobalPixel, pixelRectPolygon } from "@/game/coords";
import { queueContour } from "./queue-contour";

const CANVAS_SOURCE_ID = "openplace-paint-queue-canvas";
const CANVAS_LAYER_ID = "openplace-paint-queue-canvas-fill";
const SOURCE_ID = "openplace-paint-queue";
const FILL_LAYER_ID = "openplace-paint-queue-fill";
const OUTLINE_LAYER_ID = "openplace-paint-queue-outline";
const ERASER_LAYER_ID = "openplace-paint-queue-eraser";
/** Every preview layer, bottom to top. */
const LAYER_IDS = [CANVAS_LAYER_ID, FILL_LAYER_ID, OUTLINE_LAYER_ID, ERASER_LAYER_ID];

/** Below this queue size ALL pixels get outline/eraser detail features. */
const DETAIL_LIMIT = 1500;
/** Max detail features when scoped to the viewport (large queues). */
const VISIBLE_DETAIL_LIMIT = 4000;
// Above it the view gets the contour of the queued area (queue-contour.ts).
/** How long the canvas source keeps re-uploading after the last change. */
const PAUSE_AFTER_MS = 150;
/**
 * Above this zoom the GeoJSON fill replaces the canvas raster. The canvas
 * source is one big overzoomed quad — beyond ~z16 float32 precision makes
 * the raster drift visibly (a few px) against the vector outlines. GeoJSON
 * polygons tessellate per tile and stay exact at any zoom; a viewport at
 * z16+ holds at most a few thousand game pixels, so the fill stays cheap.
 */
const VECTOR_FILL_ZOOM = 16;
/** Fill-layer filter outside the canvas stand-in role: eraser marks stay outlines. */
const NO_ERASERS: maplibregl.FilterSpecification = ["!", ["get", "eraser"]];

/** Exact geographic footprint of one game pixel. */
function pixelFeature(pixel: QueuedPixel): GeoJSON.Feature {
  const color = PALETTE[pixel.colorIndex]?.hex ?? "#000000";
  return {
    type: "Feature",
    properties: { color, eraser: pixel.colorIndex === 0 },
    geometry: pixelRectPolygon(pixel.globalX, pixel.globalY, pixel.globalX + 1, pixel.globalY + 1),
  };
}

const EMPTY: GeoJSON.FeatureCollection = { type: "FeatureCollection", features: [] };

function queueToGeoJSON(queue: QueuedPixel[]): GeoJSON.FeatureCollection {
  return { type: "FeatureCollection", features: queue.map(pixelFeature) };
}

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

  // Sources + layers + queue→map sync. One effect: the renderer's canvas is
  // shared by ensure() (source creation) and the store subscription.
  useEffect(() => {
    if (!map) return;
    const renderer = new PaintQueueCanvas();

    const ensure = () => {
      if (!map.getSource(CANVAS_SOURCE_ID)) {
        map.addSource(CANVAS_SOURCE_ID, {
          type: "canvas",
          canvas: renderer.canvas,
          coordinates: renderer.coordinates(),
          animate: false,
        });
      }
      if (!map.getLayer(CANVAS_LAYER_ID)) {
        map.addLayer({
          id: CANVAS_LAYER_ID,
          type: "raster",
          source: CANVAS_SOURCE_ID,
          // The GeoJSON fill takes over above this zoom (raster drift).
          maxzoom: VECTOR_FILL_ZOOM,
          paint: {
            // Nearest keeps queued pixels as crisp as the tile raster.
            "raster-resampling": "nearest",
            "raster-opacity": 0.9,
            "raster-fade-duration": 0,
          },
        });
      }
      if (!map.getSource(SOURCE_ID)) {
        // tolerance 0: see paint-preview-source.ts (squares vanished at zoom 11).
        map.addSource(SOURCE_ID, PAINT_PREVIEW_SOURCE);
        // A new (empty) source: the next sync uploads again. Other style
        // events keep what the source holds (audit P-28).
        detailUploaded = null;
      }
      if (!map.getLayer(FILL_LAYER_ID)) {
        // Vector fill — visible when the canvas overflowed OR above
        // VECTOR_FILL_ZOOM (see sync). Eraser marks get the canvas' eraser
        // fill only while this layer stands in for the canvas (overflow
        // below VECTOR_FILL_ZOOM).
        map.addLayer({
          id: FILL_LAYER_ID,
          type: "fill",
          source: SOURCE_ID,
          filter: NO_ERASERS,
          layout: { visibility: "none" },
          paint: {
            "fill-color": ["case", ["get", "eraser"], ERASER_FILL, ["get", "color"]],
            "fill-opacity": 0.9,
            "fill-antialias": false,
          },
        });
        detailUploaded = null;
      }
      if (!map.getLayer(OUTLINE_LAYER_ID)) {
        map.addLayer({
          id: OUTLINE_LAYER_ID,
          type: "line",
          source: SOURCE_ID,
          filter: ["!", ["get", "eraser"]],
          // Outline only once a pixel is ≥ ~4 CSS px (zoom 13+), like the
          // legacy client — below that it would swallow the color.
          minzoom: 13,
          // Inset (line-offset, positive = inward for our clockwise rings):
          // a centered line half-covers the neighbour pixel and MapLibre's
          // line rasterization has a sub-pixel up-left bias — inset keeps the
          // outline entirely on its own pixel.
          paint: { "line-color": "rgba(255,255,255,0.9)", "line-width": 1, "line-offset": 0.5 },
        });
      }
      if (!map.getLayer(ERASER_LAYER_ID)) {
        map.addLayer({
          id: ERASER_LAYER_ID,
          type: "line",
          source: SOURCE_ID,
          filter: ["get", "eraser"],
          paint: { "line-color": "#C22730", "line-width": 1.5, "line-dasharray": [3, 2], "line-offset": 0.75 },
        });
      }
      // Keep the preview above the pixel tiles regardless of add order —
      // but move only when the order is wrong (audit P1): an unconditional
      // moveLayer marks the style dirty, fires styledata again next frame
      // and the map never goes idle. getLayersOrder() reads the ids only;
      // getStyle() serialized the whole style (audit R-70).
      const tail = map.getLayersOrder().slice(-LAYER_IDS.length);
      if (LAYER_IDS.some((id, index) => tail[index] !== id)) {
        for (const id of LAYER_IDS) map.moveLayer(id);
      }
    };

    let pauseTimer = 0;
    let raf = 0;
    // What the detail source and the fill layer currently show; zoom frames
    // that change none of these inputs skip the GeoJSON re-upload (audit
    // P21). null = a new source or fill layer, nothing uploaded yet.
    let detailUploaded: {
      queue: QueuedPixel[];
      vectorFill: boolean;
      erasersFilled: boolean;
      /** The features depend on the viewport (large queue, audit P-28). */
      viewportScoped: boolean;
      empty: boolean;
    } | null = null;
    let cameraMoved = false;

    const sync = () => {
      raf = 0;
      if (!isMapUsable(map)) return;
      const { queue } = usePaintQueue.getState();

      // FILL tier: incremental canvas update + short texture-upload window.
      const change = renderer.sync(queue);
      const canvasSource = map.getSource(CANVAS_SOURCE_ID) as maplibregl.CanvasSource | undefined;
      if (canvasSource && change !== "none") {
        if (change === "geometry") canvasSource.setCoordinates(renderer.coordinates());
        // play() re-reads the canvas each rendered frame; pause() does one
        // final upload. The debounce keeps uploads off idle frames.
        canvasSource.play?.();
        map.triggerRepaint();
        window.clearTimeout(pauseTimer);
        pauseTimer = window.setTimeout(() => canvasSource.pause?.(), PAUSE_AFTER_MS);
      }

      // DETAIL tier: outlines/eraser dashes. Small queues ship all features;
      // big queues ship only the pixels in the current viewport (recomputed
      // on moveend), so outlines survive "paint zoomed out, inspect zoomed
      // in". The overflow fallback ships everything + shows the fill layer.
      const detailSource = map.getSource(SOURCE_ID) as maplibregl.GeoJSONSource | undefined;
      if (detailSource) {
        const zoomedIn = map.getZoom() >= VECTOR_FILL_ZOOM - 0.05;
        const vectorFill = renderer.overflow || zoomedIn;
        // The fill layer stands in for the canvas: eraser marks get the
        // canvas' eraser fill too, so the preview looks the same (audit P-29).
        const erasersFilled = renderer.overflow && !zoomedIn;
        // A line drag keeps its outlines, like a freehand stroke: hiding them
        // until release took the outline off every queued pixel.
        // Only large queues ship viewport-scoped features; for the others a
        // camera move changes nothing (audit P-28).
        const viewportScoped = !renderer.overflow && queue.length > DETAIL_LIMIT;
        const unchanged =
          detailUploaded !== null &&
          detailUploaded.queue === queue &&
          detailUploaded.vectorFill === vectorFill &&
          detailUploaded.erasersFilled === erasersFilled &&
          !(cameraMoved && viewportScoped);
        if (!unchanged) {
          const features = detailFeatures(queue);
          const empty = features.features.length === 0;
          // An empty source stays empty: skip the worker round trip.
          if (!(empty && detailUploaded?.empty)) detailSource.setData(features);
          if (map.getLayer(FILL_LAYER_ID)) {
            map.setLayoutProperty(FILL_LAYER_ID, "visibility", vectorFill ? "visible" : "none");
            if (erasersFilled !== (detailUploaded?.erasersFilled ?? false)) {
              map.setFilter(FILL_LAYER_ID, erasersFilled ? null : NO_ERASERS);
            }
          }
          detailUploaded = { queue, vectorFill, erasersFilled, viewportScoped, empty };
          cameraMoved = false;
        }
      }
    };

    /** Detail features for the current queue + viewport (see sync). */
    const detailFeatures = (queue: QueuedPixel[]): GeoJSON.FeatureCollection => {
      if (renderer.overflow || queue.length <= DETAIL_LIMIT) return queueToGeoJSON(queue);
      // Outlines only render at zoom ≥ 13 — skip the scan when far out.
      if (map.getZoom() < 12.5) return EMPTY;
      const bounds = map.getBounds();
      const nw = lngLatToGlobalPixel(bounds.getWest(), bounds.getNorth());
      const se = lngLatToGlobalPixel(bounds.getEast(), bounds.getSouth());
      const minX = Math.floor(nw.globalX) - 1;
      const maxX = Math.floor(se.globalX) + 1;
      const minY = Math.floor(nw.globalY) - 1;
      const maxY = Math.floor(se.globalY) + 1;
      // View crossing the antimeridian wraps minX past maxX.
      const wraps = minX > maxX;
      // Above VECTOR_FILL_ZOOM these features ARE the fill (the canvas is
      // hidden), so completeness beats comfort: no cap there. A screen fully
      // covered in more than 16,000 queued pixels used to blank the preview
      // (audit B-63).
      const cap =
        map.getZoom() >= VECTOR_FILL_ZOOM - 0.05 ? Number.POSITIVE_INFINITY : VISIBLE_DETAIL_LIMIT;
      const visible: QueuedPixel[] = [];
      for (const p of queue) {
        if (p.globalY < minY || p.globalY > maxY) continue;
        const inX = wraps ? p.globalX >= minX || p.globalX <= maxX : p.globalX >= minX && p.globalX <= maxX;
        if (!inX) continue;
        visible.push(p);
      }
      // A crowded viewport at outline zoom exceeds what one outline a pixel
      // handles smoothly. It gets the contour of the queued area: dropping
      // the outlines made them come and go while the player selected more.
      return visible.length > cap ? queueContour(visible) : queueToGeoJSON(visible);
    };

    const schedule = () => {
      if (raf === 0) raf = requestAnimationFrame(sync);
    };

    const onMoveEnd = () => {
      cameraMoved = true;
      schedule();
    };

    // Sources and layers now and after every style swap (audit S-20).
    const unwatchStyle = watchStyleLayers(map, ensure, schedule);
    // Viewport-scoped detail must follow the camera, not just the queue.
    map.on("moveend", onMoveEnd);
    // The canvas→vector fill handoff must track the zoom live, or the
    // preview blinks out between crossing VECTOR_FILL_ZOOM and moveend.
    map.on("zoom", schedule);
    const unsubscribe = usePaintQueue.subscribe((state, previous) => {
      if (state.queue !== previous.queue) {
        schedule();
      }
    });
    schedule();

    return () => {
      unsubscribe();
      cancelAnimationFrame(raf);
      window.clearTimeout(pauseTimer);
      unwatchStyle();
      map.off("moveend", onMoveEnd);
      map.off("zoom", schedule);
      // Skipped when MapView already destroyed the map (page navigation).
      removeStyleLayers(map, LAYER_IDS, [CANVAS_SOURCE_ID, SOURCE_ID]);
    };
  }, [map]);

  return null;
}
