/**
 * PaintInputLayer — the map input for painting.
 *
 * Active only in paint mode (ui store). While active it:
 * - disables drag-pan + double-click-zoom and shows a crosshair cursor;
 * - left-click / one-finger tap queues the pixel under the cursor (a touch
 *   waits for a move or a lift, so the first finger of a pinch paints
 *   nothing, audit B-56);
 * - dragging paints a Bresenham-interpolated stroke (deduped by the queue);
 *   a stroke ends on release, when the window loses focus, and when a move
 *   reports the button is no longer held (a lost mouseup, audit B-43);
 * - right-click removes the queued pixel there; HOLDING right-click and
 *   dragging removes continuously (legacy-frontend parity);
 * - refuses input below native zoom 11 with a throttled hint toast;
 * - MOVES the map without leaving paint mode: a drag with the middle mouse
 *   button, or a drag with two fingers (the pinch that zooms also moves).
 *
 * LINE TOOL (level-100 unlock, gated in the toolbar): while it's active a
 * left drag previews a straight pixel line from the press point to the
 * cursor — the queue live-updates as the endpoint moves, so the charge cap
 * applies exactly like normal painting. Holding SHIFT snaps the line to
 * the nearest 45°; lines are hard-capped at 500 pixels.
 *
 * RECTANGLE AND ELLIPSE (same unlock as the line tool): a left drag (or one
 * finger) previews the shape from the press point to the cursor the same
 * way. Outlines by default, filled with the toolbar toggle; SHIFT makes a
 * square or a circle; a side is capped like a line, a filled shape also by
 * its area. The brush widens outlines as it widens lines.
 *
 * PAINT BUCKET: while it's active, HOLDING a left press (or a finger) fills
 * the connected area of the colour under it, nearest pixels first, slowly
 * then faster, until release, the end of the area or the charge cap
 * (map/bucket-fill.ts). Moving the pointer does not move the fill.
 *
 * Space, E and Escape are wired in PaintLayer (Escape leaves paint mode and
 * keeps the queue).
 */
import { useEffect, useRef } from "react";
import type * as maplibregl from "maplibre-gl";
import { toast } from "sonner";
import { useMap, usePaintQueue } from "@/map";
import { isMapUsable } from "@/map/map-utils";
import {
  NATIVE_ZOOM,
  WORLD_PIXELS,
  clampGlobalY,
  lngLatToPixelIndex,
  wrapGlobalX,
} from "@/game/coords";
import { TRANSPARENT_INDEX } from "@/game/palette";
import { useMapUi } from "@/components/map/map-ui-store";
import { easyPaintPixels } from "@/components/map/easy-paint";
import { brushPoints, effectiveBrushSize, useBrush } from "@/map/brush";
import { BucketFill, nextSelected, readBucketRegion } from "@/map/bucket-fill";
import { constrainShape, shapePixels, type ShapeKind } from "@/map/shapes";
import { useAuthStore } from "@/stores/auth";
import { translate } from "@/i18n";

export interface Point {
  gx: number;
  gy: number;
}

// eslint-disable-next-line react-refresh/only-export-components -- exported for unit tests (audit T-5)
export function toPoint(lngLat: { lng: number; lat: number }): Point {
  const { globalX, globalY } = lngLatToPixelIndex(lngLat.lng, lngLat.lat);
  return { gx: globalX, gy: globalY };
}

/** Pixel key for sets and maps (same key as the paint queue). */
const pointKey = (p: Point) => p.gx * WORLD_PIXELS + p.gy;

/**
 * Every pixel on the Bresenham line a→b (endpoints included). Across the
 * antimeridian the line takes the shorter way round the world and wraps at
 * the edge (it used to keep only its two end points, audit B-61).
 */
// eslint-disable-next-line react-refresh/only-export-components -- exported for unit tests (audit T-5)
export function lineBetween(a: Point, b: Point): Point[] {
  let bx = b.gx;
  if (bx - a.gx > WORLD_PIXELS / 2) bx -= WORLD_PIXELS;
  else if (a.gx - bx > WORLD_PIXELS / 2) bx += WORLD_PIXELS;
  const points: Point[] = [];
  const dx = Math.abs(bx - a.gx);
  const dy = -Math.abs(b.gy - a.gy);
  const sx = a.gx < bx ? 1 : -1;
  const sy = a.gy < b.gy ? 1 : -1;
  let err = dx + dy;
  let x = a.gx;
  let y = a.gy;
  for (;;) {
    points.push({ gx: wrapGlobalX(x), gy: clampGlobalY(y) });
    if (x === bx && y === b.gy) break;
    const e2 = 2 * err;
    if (e2 >= dy) {
      err += dy;
      x += sx;
    }
    if (e2 <= dx) {
      err += dx;
      y += sy;
    }
  }
  return points;
}

/** Throttled "out of charges" hint — strokes fire dozens of events/second. */
let lastCapToastAt = 0;
function hintCapReached() {
  const now = Date.now();
  if (now - lastCapToastAt < 4000) return;
  lastCapToastAt = now;
  toast.warning(translate("paint.capReached"));
}

/** Hard cap on line-tool length (pixels) — no continent-sized lines. */
export const LINE_MAX_PIXELS = 500;

let lastLineMaxToastAt = 0;
function hintLineMax() {
  const now = Date.now();
  if (now - lastLineMaxToastAt < 4000) return;
  lastLineMaxToastAt = now;
  toast.info(translate("paint.line.max", { max: LINE_MAX_PIXELS }));
}

/**
 * Line-tool endpoint: optionally snapped to the nearest 45° from the
 * anchor (SHIFT), then truncated so the line is at most LINE_MAX_PIXELS
 * pixels long (Chebyshev length — matches Bresenham's pixel count).
 */
// eslint-disable-next-line react-refresh/only-export-components -- exported for unit tests (audit T-5)
export function lineEndpoint(start: Point, cursor: Point, snap45: boolean): Point {
  let dx = cursor.gx - start.gx;
  let dy = cursor.gy - start.gy;
  // Across the antimeridian wrap, take the short way round.
  if (Math.abs(dx) > WORLD_PIXELS / 2) dx = dx > 0 ? dx - WORLD_PIXELS : dx + WORLD_PIXELS;
  if (snap45 && (dx !== 0 || dy !== 0)) {
    const angle = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
    const length = Math.hypot(dx, dy);
    dx = Math.round(length * Math.cos(angle));
    dy = Math.round(length * Math.sin(angle));
  }
  const chebyshev = Math.max(Math.abs(dx), Math.abs(dy));
  if (chebyshev + 1 > LINE_MAX_PIXELS) {
    const scale = (LINE_MAX_PIXELS - 1) / chebyshev;
    dx = Math.round(dx * scale);
    dy = Math.round(dy * scale);
    hintLineMax();
  }
  return { gx: wrapGlobalX(start.gx + dx), gy: clampGlobalY(start.gy + dy) };
}

/** A side of a rectangle or ellipse is capped like a line. */
export const SHAPE_MAX_SIDE = LINE_MAX_PIXELS;
/** A filled shape holds at most this many pixels (200×200). */
export const SHAPE_FILL_MAX_PIXELS = 40_000;

let lastShapeMaxToastAt = 0;
/** `area`: the filled-shape pixel limit cut the drag, not the side limit. */
function hintShapeMax(area: boolean) {
  const now = Date.now();
  if (now - lastShapeMaxToastAt < 4000) return;
  lastShapeMaxToastAt = now;
  toast.info(
    area
      ? translate("paint.shape.max.filled", { max: SHAPE_FILL_MAX_PIXELS.toLocaleString() })
      : translate("paint.shape.max", { max: SHAPE_MAX_SIDE }),
    { id: "shape-max" },
  );
}

/**
 * The size of the shape a drag from `start` to `cursor` draws, after the
 * limits, and its moving corner (x not wrapped, so it stays on the world
 * copy of the drag). For the readout by the cursor.
 */
// eslint-disable-next-line react-refresh/only-export-components -- exported for unit tests
export function shapeExtent(start: Point, cursor: Point, square: boolean, filled: boolean) {
  let dx = cursor.gx - start.gx;
  if (Math.abs(dx) > WORLD_PIXELS / 2) dx = dx > 0 ? dx - WORLD_PIXELS : dx + WORLD_PIXELS;
  const box = constrainShape(dx, cursor.gy - start.gy, {
    square,
    maxSide: SHAPE_MAX_SIDE,
    ...(filled ? { maxArea: SHAPE_FILL_MAX_PIXELS } : {}),
  });
  const gy = clampGlobalY(start.gy + box.dy);
  return { w: Math.abs(box.dx) + 1, h: Math.abs(gy - start.gy) + 1, gx: start.gx + box.dx, gy };
}

/**
 * The pixels of a shape dragged from `start` to `cursor`: `square` (SHIFT)
 * makes a square or circle, the size limits apply, X takes the short way
 * round the world and wraps, and the shape stops at the top and bottom edge.
 */
// eslint-disable-next-line react-refresh/only-export-components -- exported for unit tests
export function shapeBetween(kind: ShapeKind, start: Point, cursor: Point, square: boolean, filled: boolean): Point[] {
  let dx = cursor.gx - start.gx;
  if (Math.abs(dx) > WORLD_PIXELS / 2) dx = dx > 0 ? dx - WORLD_PIXELS : dx + WORLD_PIXELS;
  const box = constrainShape(dx, cursor.gy - start.gy, {
    square,
    maxSide: SHAPE_MAX_SIDE,
    ...(filled ? { maxArea: SHAPE_FILL_MAX_PIXELS } : {}),
  });
  if (box.capped) {
    const side = (d: number) => Math.min(Math.abs(d) + 1, SHAPE_MAX_SIDE);
    const longest = Math.max(side(dx), side(cursor.gy - start.gy));
    const area = square ? longest * longest : side(dx) * side(cursor.gy - start.gy);
    hintShapeMax(filled && area > SHAPE_FILL_MAX_PIXELS);
  }
  const end = { gx: start.gx + box.dx, gy: clampGlobalY(start.gy + box.dy) };
  return shapePixels(kind, start, end, filled).map((p) => ({ gx: wrapGlobalX(p.gx), gy: p.gy }));
}

/** Paint bucket pace: one step every BUCKET_TICK_MS, from 1 pixel a step up to BUCKET_MAX_RATE (about 400 pixels a second after two seconds). */
const BUCKET_TICK_MS = 50;
const BUCKET_RATE_STEP = 0.5;
const BUCKET_MAX_RATE = 20;
/** A finger must rest this long before it fills: a pinch starts with one finger too. */
const BUCKET_TOUCH_HOLD_MS = 200;

/**
 * Pixels the eraser stroke in flight already acted on (took out of the queue
 * or queued as transparent): it leaves them alone when it passes over them
 * again (each segment starts on the last pixel of the one before). Emptied
 * on release.
 */
const strokeErased = new Set<number>();

/**
 * Easy paint, for the stroke in flight: "seen" when a segment went through
 * the template filter, "hit" when it selected a pixel. A stroke that selects
 * nothing says so on release (the player would think that paint is broken).
 */
const easyStroke = { seen: false, hit: false };

/** Pixels for a stroke segment in the selected colour: with Easy paint on, only where the template wants that colour. */
function strokePixels(points: Point[], colorIndex: number, whole = false) {
  const easy = easyPaintPixels(points, colorIndex);
  if (!easy) return points.map((p) => ({ globalX: p.gx, globalY: p.gy, colorIndex }));
  easyStroke.seen = true;
  // A line preview is the whole stroke each time: only the last one counts.
  if (whole) easyStroke.hit = easy.length > 0;
  else if (easy.length > 0) easyStroke.hit = true;
  return easy;
}

/** The pixels the player's brush covers for a stroke segment (map/brush.ts). */
function brushed(points: Point[]): Point[] {
  const size = effectiveBrushSize(useBrush.getState().size, useAuthStore.getState().user?.pixelsPainted ?? 0);
  return brushPoints(points, size);
}

/** Left-button stroke segment: ONE batched store update per input event. */
function paintPoints(segment: Point[]) {
  const points = brushed(segment);
  const { selectedColor, enqueueMany, eraseMany } = usePaintQueue.getState();
  // Eraser: a pixel that is still queued leaves the queue; only a pixel
  // that is not queued gets a transparent pixel (paint-queue eraseMany).
  const { rejected } =
    selectedColor === TRANSPARENT_INDEX
      ? eraseMany(points.map((p) => ({ globalX: p.gx, globalY: p.gy })), strokeErased)
      : enqueueMany(strokePixels(points, selectedColor));
  if (rejected > 0) hintCapReached();
}

/** Right-button stroke segment: batched dequeue of traversed pixels. */
function unqueuePoints(segment: Point[]) {
  usePaintQueue.getState().removeMany(brushed(segment).map((p) => ({ globalX: p.gx, globalY: p.gy })));
}

export function PaintInputLayer() {
  const { map } = useMap();
  const paintMode = useMapUi((s) => s.paintMode);
  const lastHintRef = useRef(0);

  useEffect(() => {
    if (!map || !paintMode) return;
    const canvas = map.getCanvas();
    map.dragPan.disable();
    map.doubleClickZoom.disable();
    canvas.style.cursor = "crosshair";
    // Every touch on the map belongs to painting: no browser pan/zoom and no
    // pull-to-refresh on one-finger drags (audit B-56). MapLibre's pinch zoom
    // still works — it reads the touch events itself.
    canvas.style.touchAction = "none";
    canvas.style.overscrollBehavior = "none";

    let strokeLast: Point | null = null;
    /** paintPoints for left-button strokes, unqueuePoints for right-button. */
    let strokeApply: ((points: Point[]) => void) | null = null;
    /** MouseEvent.buttons bit of the button that drives the mouse stroke. */
    let strokeButtons = 0;
    /** A first touch that has not painted yet (see onTouchStart). */
    let pendingTouch: { lng: number; lat: number } | null = null;

    /* Line-tool drag state: anchor, the colours the queue held BEFORE the
       drag (those pixels are never retracted), and the preview line. */
    let lineStart: Point | null = null;
    let lineBase: Map<number, number> | null = null;
    let linePreview: Point[] = [];
    /** What the drag draws: a line, or a rectangle or ellipse (same preview rules). */
    let lineKind: "line" | ShapeKind = "line";

    const updateLinePreview = (cursor: Point, snap45: boolean) => {
      if (!lineStart || !lineBase) return;
      const base = lineBase;
      const queue = usePaintQueue.getState();
      // The brush widens a line or an outline like a freehand stroke; a
      // filled shape is its own pixels.
      const points =
        lineKind === "line"
          ? brushed(lineBetween(lineStart, lineEndpoint(lineStart, cursor, snap45)))
          : queue.shapeFilled
            ? shapeBetween(lineKind, lineStart, cursor, snap45, true)
            : brushed(shapeBetween(lineKind, lineStart, cursor, snap45, false));
      const onLine = new Set(points.map(pointKey));
      const dropped = linePreview.filter((p) => !onLine.has(pointKey(p)));
      // One store update per move (audit P-52f): preview pixels that fell
      // off the new line leave the queue, and pixels queued before the drag
      // get their own colour back (the preview used to recolour them for
      // good, audit B-63) — if they are still queued (a commit may have sent
      // them meanwhile).
      const { rejected } = queue.replaceLinePreview({
        remove: dropped.filter((p) => !base.has(pointKey(p))).map((p) => ({ globalX: p.gx, globalY: p.gy })),
        restore: dropped
          .filter((p) => base.has(pointKey(p)))
          .map((p) => ({ globalX: p.gx, globalY: p.gy, colorIndex: base.get(pointKey(p))! })),
        add: strokePixels(points, queue.selectedColor, true),
      });
      if (rejected > 0) hintCapReached();
      linePreview = points;
      if (lineKind !== "line") {
        const next = shapeExtent(lineStart, cursor, snap45, queue.shapeFilled);
        const shown = queue.shapeSize;
        if (!shown || shown.w !== next.w || shown.h !== next.h || shown.gx !== next.gx || shown.gy !== next.gy) {
          queue.setShapeSize(next);
        }
      }
    };

    const startLine = (anchor: Point, kind: "line" | ShapeKind) => {
      lineKind = kind;
      lineStart = anchor;
      lineBase = new Map(
        usePaintQueue.getState().queue.map((p) => [p.globalX * WORLD_PIXELS + p.globalY, p.colorIndex]),
      );
      linePreview = [];
      usePaintQueue.getState().setLineDragging(true);
      updateLinePreview(anchor, false);
    };

    /* Paint bucket hold: the fill in flight and its pace. */
    let bucket: { fill: BucketFill | null; rate: number; timer: number } | null = null;
    let bucketTouchTimer = 0;

    const stopBucket = () => {
      window.clearTimeout(bucketTouchTimer);
      bucketTouchTimer = 0;
      if (!bucket) return;
      window.clearInterval(bucket.timer);
      bucket = null;
    };

    const bucketStep = () => {
      const hold = bucket;
      if (!hold?.fill) return;
      hold.rate = Math.min(hold.rate + BUCKET_RATE_STEP, BUCKET_MAX_RATE);
      const want = Math.max(1, Math.round(hold.rate));
      const { selectedColor, enqueueMany, eraseMany } = usePaintQueue.getState();
      const erasing = selectedColor === TRANSPARENT_INDEX;
      // Easy paint keeps only the pixels the template wants in this colour:
      // the step reads past the others, so they do not slow the fill down.
      const { picked, scanned } = erasing
        ? { picked: [], scanned: 0 }
        : nextSelected(hold.fill, want, (points) => strokePixels(points, selectedColor));
      const erased = erasing ? hold.fill.next(want) : [];
      if (scanned + erased.length === 0) {
        // The whole area is selected: nothing more until release.
        window.clearInterval(hold.timer);
        return;
      }
      if (!erasing && picked.length === 0) return;
      const { rejected } = erasing
        ? eraseMany(erased.map((p) => ({ globalX: p.gx, globalY: p.gy })), strokeErased)
        : enqueueMany(picked);
      if (rejected > 0) {
        hintCapReached();
        window.clearInterval(hold.timer);
      }
    };

    const startBucket = (origin: Point) => {
      stopBucket();
      const hold: NonNullable<typeof bucket> = { fill: null, rate: 0, timer: 0 };
      bucket = hold;
      void readBucketRegion(origin)
        .then((region) => {
          // Released, or another press, while the canvas was read.
          if (bucket !== hold) return;
          const fill = new BucketFill(region, origin);
          const { selectedColor } = usePaintQueue.getState();
          if (fill.source === selectedColor || (fill.source < 0 && selectedColor === TRANSPARENT_INDEX)) {
            toast.info(translate("paint.bucket.same"), { id: "paint-bucket" });
            return;
          }
          hold.fill = fill;
          bucketStep();
          hold.timer = window.setInterval(bucketStep, BUCKET_TICK_MS);
        })
        .catch(() => {
          if (bucket === hold) toast.error(translate("paint.bucket.failed"), { id: "paint-bucket" });
        });
    };

    const canPaint = (): boolean => {
      if (map.getZoom() >= NATIVE_ZOOM) return true;
      const now = Date.now();
      if (now - lastHintRef.current > 4000) {
        lastHintRef.current = now;
        toast.info(translate("mapx.zoomToPaint", { zoom: NATIVE_ZOOM }));
      }
      return false;
    };

    /** The canvas box, read once per stroke instead of once per move (audit P-52e). */
    let strokeRect: DOMRect | null = null;
    const lngLatFromClient = (clientX: number, clientY: number) => {
      strokeRect ??= canvas.getBoundingClientRect();
      return map.unproject([clientX - strokeRect.left, clientY - strokeRect.top]);
    };
    // A resize or scroll mid-stroke moves the canvas: read the box again.
    const forgetRect = () => {
      strokeRect = null;
    };
    window.addEventListener("resize", forgetRect);
    window.addEventListener("scroll", forgetRect, true);

    const endStroke = () => {
      strokeRect = null;
      strokeLast = null;
      strokeApply = null;
      strokeButtons = 0;
      pendingTouch = null;
      stopBucket();
      if (lineStart) usePaintQueue.getState().setLineDragging(false);
      // The whole stroke is one undo step.
      usePaintQueue.getState().endStroke();
      strokeErased.clear();
      if (easyStroke.seen && !easyStroke.hit) {
        toast.info(translate("paint.easy.none"), { id: "easy-paint-none" });
      }
      easyStroke.seen = false;
      easyStroke.hit = false;
      lineStart = null;
      lineBase = null;
      linePreview = [];
      window.removeEventListener("mousemove", onWindowMouseMove);
      window.removeEventListener("mouseup", onWindowMouseUp);
      window.removeEventListener("touchmove", onWindowTouchMove);
      window.removeEventListener("touchend", onWindowTouchEnd);
      window.removeEventListener("touchcancel", onWindowTouchCancel);
      window.removeEventListener("blur", onWindowBlur);
    };

    const advanceTo = (lngLat: { lng: number; lat: number }) => {
      const apply = strokeApply ?? paintPoints;
      const next = toPoint(lngLat);
      if (strokeLast && strokeLast.gx === next.gx && strokeLast.gy === next.gy) return;
      apply(strokeLast ? lineBetween(strokeLast, next) : [next]);
      strokeLast = next;
    };

    /** The pending first touch paints (or anchors the line) now. */
    const beginTouch = () => {
      if (!pendingTouch) return;
      const start = pendingTouch;
      pendingTouch = null;
      usePaintQueue.getState().beginStroke();
      const tools = usePaintQueue.getState();
      if (tools.bucketTool) startBucket(toPoint(start));
      else if (tools.lineTool) startLine(toPoint(start), "line");
      else if (tools.shapeTool) startLine(toPoint(start), tools.shapeTool);
      else advanceTo(start);
    };

    const onWindowMouseMove = (event: MouseEvent) => {
      // The button is no longer held: the mouseup was lost (released outside
      // the window, a system dialog). End the stroke instead of drawing a
      // line from the old point (audit B-43).
      if ((event.buttons & strokeButtons) === 0) {
        endStroke();
        return;
      }
      // A bucket fill stays where it was pressed.
      if (bucket) return;
      if (lineStart) {
        updateLinePreview(toPoint(lngLatFromClient(event.clientX, event.clientY)), event.shiftKey);
        return;
      }
      if (!strokeLast) return;
      advanceTo(lngLatFromClient(event.clientX, event.clientY));
    };
    const onWindowMouseUp = () => endStroke();
    const onWindowTouchMove = (event: TouchEvent) => {
      // A second finger makes it a pinch: nothing more paints (audit B-56).
      if (event.touches.length !== 1) {
        endStroke();
        return;
      }
      const touch = event.touches[0];
      // A bucket fill waits for the finger to rest (its timer); moves change nothing.
      if (bucket || bucketTouchTimer) return;
      beginTouch();
      if (lineStart) {
        updateLinePreview(toPoint(lngLatFromClient(touch.clientX, touch.clientY)), false);
        return;
      }
      if (!strokeLast) return;
      advanceTo(lngLatFromClient(touch.clientX, touch.clientY));
    };
    // Lifting the finger without a move is a tap: it paints now.
    const onWindowTouchEnd = () => {
      // A tap with the bucket fills nothing: it needs a hold.
      if (!bucket && !bucketTouchTimer) beginTouch();
      endStroke();
    };
    const onWindowTouchCancel = () => endStroke();
    // A stroke must end when the browser takes the pointer away (an OS
    // gesture, a tab switch, a system dialog): without this the next move
    // would continue the old line (audit BUG-37, B-43).
    const onWindowBlur = () => endStroke();

    /* Move the map while painting. Mouse: a middle-button drag. Touch: a
       second finger gives the gesture to MapLibre's own pan (it moves with
       the midpoint of the fingers) until all fingers are up. */
    let panLast: { x: number; y: number } | null = null;
    const endPan = () => {
      if (!panLast) return;
      panLast = null;
      canvas.style.cursor = "crosshair";
      window.removeEventListener("mousemove", onPanMove);
      window.removeEventListener("mouseup", endPan);
      window.removeEventListener("blur", endPan);
    };
    const onPanMove = (event: MouseEvent) => {
      // Bit 4 is the middle button: a lost mouseup ends the move.
      if (!panLast || (event.buttons & 4) === 0) {
        endPan();
        return;
      }
      const dx = panLast.x - event.clientX;
      const dy = panLast.y - event.clientY;
      if (dx === 0 && dy === 0) return;
      panLast = { x: event.clientX, y: event.clientY };
      map.panBy([dx, dy], { animate: false });
    };
    const startPan = (event: MouseEvent) => {
      // No browser auto-scroll from the middle button.
      event.preventDefault();
      if (strokeButtons !== 0) return;
      panLast = { x: event.clientX, y: event.clientY };
      canvas.style.cursor = "grabbing";
      window.addEventListener("mousemove", onPanMove);
      window.addEventListener("mouseup", endPan);
      window.addEventListener("blur", endPan);
    };
    let touchPanning = false;
    const endTouchPan = () => {
      if (!touchPanning) return;
      touchPanning = false;
      if (isMapUsable(map)) map.dragPan.disable();
    };
    const onTouchEnd = (event: maplibregl.MapTouchEvent) => {
      if (event.originalEvent.touches.length === 0) endTouchPan();
    };

    const onMouseDown = (event: maplibregl.MapMouseEvent) => {
      const button = event.originalEvent.button;
      if (button === 1) {
        startPan(event.originalEvent);
        return;
      }
      // The map is moving under the middle button: no stroke starts now.
      if (panLast) return;
      if ((button !== 0 && button !== 2) || !canPaint()) return;
      event.preventDefault();
      // DOM-level too: without it the browser can begin a NATIVE drag or
      // text selection from this press — mousemove stops firing, the
      // cursor turns into the "prohibited" sign, and the whole stroke/line
      // only lands on release.
      event.originalEvent.preventDefault();
      strokeButtons = button === 2 ? 2 : 1;
      window.addEventListener("mousemove", onWindowMouseMove);
      window.addEventListener("mouseup", onWindowMouseUp);
      window.addEventListener("blur", onWindowBlur);
      usePaintQueue.getState().beginStroke();
      // Line tool: left press anchors a straight-line preview instead of a
      // freehand stroke (right button keeps its remove behaviour).
      if (button === 0 && usePaintQueue.getState().bucketTool) {
        startBucket(toPoint(event.lngLat));
        return;
      }
      if (button === 0 && usePaintQueue.getState().lineTool) {
        startLine(toPoint(event.lngLat), "line");
        return;
      }
      const shape = usePaintQueue.getState().shapeTool;
      if (button === 0 && shape) {
        startLine(toPoint(event.lngLat), shape);
        return;
      }
      strokeApply = button === 2 ? unqueuePoints : paintPoints;
      advanceTo(event.lngLat);
    };

    const onTouchStart = (event: maplibregl.MapTouchEvent) => {
      if (event.originalEvent.touches.length !== 1) {
        // A second finger: this is a pinch — the first touch never paints.
        endStroke();
        // The two fingers now move the map too (the listener runs before
        // MapLibre's pan handler reads this same event).
        if (!touchPanning) {
          touchPanning = true;
          map.dragPan.enable();
        }
        return;
      }
      // A new single touch: the two-finger move is over, also when its last
      // finger went up outside the map (on a control).
      endTouchPan();
      if (!canPaint()) return;
      // Wait for a move or a lift before painting: a pinch starts with one
      // finger too (audit B-56).
      pendingTouch = { lng: event.lngLat.lng, lat: event.lngLat.lat };
      window.addEventListener("touchmove", onWindowTouchMove, { passive: true });
      window.addEventListener("touchend", onWindowTouchEnd);
      window.addEventListener("touchcancel", onWindowTouchCancel);
      window.addEventListener("blur", onWindowBlur);
      if (usePaintQueue.getState().bucketTool) bucketTouchTimer = window.setTimeout(() => {
        bucketTouchTimer = 0;
        beginTouch();
      }, BUCKET_TOUCH_HOLD_MS);
    };

    // Removal happens on right-button mousedown/drag; just keep the browser
    // context menu suppressed while painting.
    const onContextMenu = (event: maplibregl.MapMouseEvent) => {
      event.preventDefault();
    };

    // Kill any native drag-and-drop that still starts while painting (e.g.
    // from a pre-existing text selection) — it would steal every mousemove.
    const onDragStart = (event: DragEvent) => event.preventDefault();
    window.addEventListener("dragstart", onDragStart);

    map.on("mousedown", onMouseDown);
    map.on("touchstart", onTouchStart);
    map.on("contextmenu", onContextMenu);
    map.on("touchend", onTouchEnd);
    map.on("touchcancel", onTouchEnd);

    return () => {
      window.removeEventListener("dragstart", onDragStart);
      window.removeEventListener("resize", forgetRect);
      window.removeEventListener("scroll", forgetRect, true);
      map.off("mousedown", onMouseDown);
      map.off("touchstart", onTouchStart);
      map.off("contextmenu", onContextMenu);
      map.off("touchend", onTouchEnd);
      map.off("touchcancel", onTouchEnd);
      endPan();
      touchPanning = false;
      endStroke();
      canvas.style.cursor = "";
      canvas.style.touchAction = "";
      canvas.style.overscrollBehavior = "";
      // MapView may have already destroyed the map (page navigation, audit B-63).
      if (!isMapUsable(map)) return;
      if (map.dragPan.isEnabled() === false) map.dragPan.enable();
      map.doubleClickZoom.enable();
    };
  }, [map, paintMode]);

  return null;
}
