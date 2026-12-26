/**
 * Draws the shown templates on the map and keeps their progress measured.
 *
 * Each template is cut along the game's 1000 px tiles; every piece is one
 * canvas source with a raster layer, placed below the paint preview and the
 * pixel selection. Zoomed out, a piece is drawn at screen size (never larger
 * than the screen needs). Zoomed in with "dots" on, each template pixel is a
 * small dot in the middle of its cell, so the canvas under it stays
 * readable. A template being placed is drawn by TemplatePlacement instead.
 */
import { useEffect } from "react";
import type * as maplibregl from "maplibre-gl";
import { TILE_COUNT, TILE_SIZE, WORLD_PIXELS, edgeLat, edgeLng, lngLatToGlobalPixel } from "@/game/coords";
import { onPaintEvent, useMap, usePaintQueue } from "@/map";
import { isMapUsable } from "@/map/map-utils";
import { watchStyleLayers } from "@/map/style-layers";
import { useAuthStore } from "@/stores/auth";
import { setPlacedDimmed } from "@/map/paint-preview-layer";
import type { QueuedPixel } from "@/map/paint-queue";
import { correctMaskFor, drawnOf, dropRuntime, indexIn, measureTemplate, notePainted, targetOf, templateGrid } from "./analysis";
import { GROW_BELOW, MIN_HIGHLIGHT_ZOOM, changedPixels, highlightKinds, highlightRgba, kindOf, type HighlightInput } from "./highlight";
import type { Template } from "./model";
import { gridCanvas } from "./raster";
import type { OutlineMode } from "./model";
import { initTemplates, setTemplatesUser, useTemplates } from "./store";

/** Below this zoom templates are not drawn (a template pixel is far smaller than a screen pixel). */
export const MIN_TEMPLATE_ZOOM = 8;
/** From this zoom on, "dots" mode applies. */
export const DOT_ZOOM = 13;

/**
 * "Missing pixels only" marks each missing pixel with a half see-through
 * square around it while one game pixel is too small to see: radius 3 far
 * out, 1 nearer, none once pixels are a few screen pixels wide.
 */
export function markerRadius(zoom: number): number {
  if (zoom >= 13) return 0;
  return zoom >= 11 ? 1 : 3;
}
/** A dot sits in the centre cell of a 3 × 3 block. */
const DOT_SCALE = 3;
const REMEASURE_MS = 15_000;
const STALE_MS = 60_000;
const RETRY_MS = 300;

/** The app's layers a template must stay under; the lowest one present wins. */
const ANCHOR_LAYERS = ["openplace-paint-queue-canvas-fill", "openplace-pixel-selection-fill", "openplace-pixel-selection-line"];

interface Piece {
  canvas: HTMLCanvasElement;
  sourceId: string;
  layerId: string;
  sig: string;
}

/** What "Highlight missing pixels" needs of the paint queue. */
export interface HighlightRequest {
  color: number;
  queue: readonly Pick<QueuedPixel, "globalX" | "globalY" | "colorIndex">[];
}

/** A template drawn as highlight (highlight.ts). */
interface Highlighted {
  input: HighlightInput;
  kinds: Uint8Array;
  /** The template pixels placed in their colour, waiting in the paint queue. */
  placed: Set<number>;
  /** Changes with everything but the queue. */
  rev: number;
}

let highlightRev = 0;

interface Drawn {
  pieces: Map<string, Piece>;
  grid?: { sig: string; canvas: HTMLCanvasElement };
  highlight?: Highlighted;
  /** Bumped per render request: an older pass stops when it sees a newer one. */
  version: number;
}

type Coordinates = [[number, number], [number, number], [number, number], [number, number]];

function pieceCoordinates(x0: number, x1: number, y0: number, y1: number): Coordinates {
  const west = edgeLng(x0);
  const east = edgeLng(x1);
  const north = edgeLat(y0);
  const south = edgeLat(y1);
  return [
    [west, north],
    [east, north],
    [east, south],
    [west, south],
  ];
}

const isPowerOfTwo = (n: number) => n >= 1 && (n & (n - 1)) === 0;

function wrappedDistance(value: number): number {
  return Math.abs(((((value + WORLD_PIXELS / 2) % WORLD_PIXELS) + WORLD_PIXELS) % WORLD_PIXELS) - WORLD_PIXELS / 2);
}

export class TemplateRenderer {
  private drawn = new Map<string, Drawn>();

  /** Template ids in list order: the first is drawn on top. */
  private order: string[] = [];

  private readonly map: maplibregl.Map;

  /** Asked for when a pass had to stop because the style was busy. */
  private readonly retry: () => void;
  private waiting = false;

  constructor(map: maplibregl.Map, retry: () => void = () => {}) {
    this.map = map;
    this.retry = retry;
  }

  /** Screen pixels per world pixel at the current zoom. */
  private scale(): number {
    return (512 * 2 ** this.map.getZoom()) / WORLD_PIXELS;
  }

  /** Is the world rectangle near the viewport (one tile of margin)? */
  private near(gx: number, gy: number, w: number, h: number): boolean {
    const canvas = this.map.getCanvas();
    const scale = this.scale();
    const center = this.map.getCenter();
    const c = lngLatToGlobalPixel(center.lng, center.lat);
    const halfW = canvas.clientWidth / (2 * scale) + TILE_SIZE + w / 2;
    const halfH = canvas.clientHeight / (2 * scale) + TILE_SIZE + h / 2;
    return wrappedDistance(gx + w / 2 - c.globalX) <= halfW && Math.abs(gy + h / 2 - c.globalY) <= halfH;
  }

  inView(t: Template, minZoom = MIN_TEMPLATE_ZOOM): boolean {
    return this.map.getZoom() >= minZoom && this.near(t.gx, t.gy, t.w, t.h);
  }

  private beforeId(): string | undefined {
    const present = ANCHOR_LAYERS.filter((id) => this.map.getLayer(id));
    if (present.length < 2) return present[0];
    const order = this.map.getLayersOrder();
    return present.reduce((low, id) => (order.indexOf(id) < order.indexOf(low) ? id : low));
  }

  /** Stack the layers like the list: the first template on top, so what shows is what Easy paint paints. */
  private restack() {
    const before = this.beforeId();
    for (let i = this.order.length - 1; i >= 0; i--) {
      for (const piece of this.drawn.get(this.order[i]!)?.pieces.values() ?? []) {
        if (this.map.getLayer(piece.layerId)) this.map.moveLayer(piece.layerId, before);
      }
    }
  }

  private removePiece(piece: Piece) {
    if (this.map.getLayer(piece.layerId)) this.map.removeLayer(piece.layerId);
    if (this.map.getSource(piece.sourceId)) this.map.removeSource(piece.sourceId);
    piece.canvas.width = 0;
  }

  private clear(id: string) {
    const entry = this.drawn.get(id);
    if (!entry) return;
    for (const piece of entry.pieces.values()) this.removePiece(piece);
    entry.pieces.clear();
  }

  /** After a style swap every source is gone: forget the pieces so the next sync adds them again. */
  styleReset() {
    for (const entry of this.drawn.values()) {
      for (const piece of entry.pieces.values()) {
        if (!this.map.getSource(piece.sourceId)) entry.pieces.clear();
        break;
      }
    }
  }

  dispose() {
    if (isMapUsable(this.map)) for (const id of this.drawn.keys()) this.clear(id);
    this.drawn.clear();
  }

  /** Bring the map in step with the list. */
  sync(templates: readonly Template[], hiddenId: string | null, dots: boolean, onlyColor: number | null, outline: OutlineMode = "off", missingOnly = false, highlight: HighlightRequest | null = null) {
    const ids = new Set(templates.map((t) => t.id));
    const reordered = this.order.length !== templates.length || templates.some((t, i) => this.order[i] !== t.id);
    this.order = templates.map((t) => t.id);
    for (const id of [...this.drawn.keys()]) {
      if (ids.has(id)) continue;
      this.clear(id);
      this.drawn.delete(id);
      dropRuntime(id);
    }
    for (const t of templates) {
      let entry = this.drawn.get(t.id);
      if (!entry) this.drawn.set(t.id, (entry = { pieces: new Map(), version: 0 }));
      entry.version++;
      if (!t.visible || t.id === hiddenId || !this.inView(t, highlight ? MIN_HIGHLIGHT_ZOOM : undefined)) {
        this.clear(t.id);
        continue;
      }
      if (highlight) {
        void this.renderHighlight(t, entry, entry.version, outline, highlight).catch(() => {});
        continue;
      }
      entry.highlight = undefined;
      const grow = missingOnly ? markerRadius(this.map.getZoom()) : 0;
      void this.render(t, entry, entry.version, dots && this.map.getZoom() >= DOT_ZOOM, onlyColor, outline, missingOnly, grow).catch(() => {});
    }
    if (reordered) {
      try {
        this.restack();
      } catch {
        this.retrySoon();
      }
    }
  }

  /**
   * Run the sync again shortly: the style was being swapped. A timer, not
   * only "idle": a map that never settles (a tile that keeps loading, a
   * source that never reports loaded) must not leave a template undrawn.
   */
  private retrySoon() {
    if (this.waiting) return;
    this.waiting = true;
    const again = () => {
      if (!this.waiting) return;
      this.waiting = false;
      window.clearTimeout(timer);
      this.map.off("idle", again);
      if (isMapUsable(this.map)) this.retry();
    };
    const timer = window.setTimeout(again, RETRY_MS);
    this.map.on("idle", again);
  }

  private async render(t: Template, entry: Drawn, version: number, dots: boolean, onlyColor: number | null, outline: OutlineMode, missingOnly: boolean, grow: number) {
    // Missing pixels only: the measurement decides what is left out, so a new
    // measurement draws again.
    const mask = missingOnly ? correctMaskFor(t) : null;
    const missingSig = missingOnly ? `missing:${useTemplates.getState().progress[t.id]?.at ?? "none"}:${grow}` : "";
    const gridSig = `${t.w}x${t.h}|${t.disabled.join(",")}|${onlyColor ?? "all"}|${outline}|${t.image.length}|${missingSig}`;
    if (entry.grid?.sig !== gridSig) {
      const grid = await templateGrid(t);
      if (entry.version !== version) return;
      if (entry.grid) entry.grid.canvas.width = 0;
      entry.grid = { sig: gridSig, canvas: gridCanvas(targetOf(t, grid), t.w, t.h, onlyColor, outline, mask, grow) };
    }
    this.tryPlace(t, entry, dots, gridSig);
  }

  private tryPlace(t: Template, entry: Drawn, dots: boolean, gridSig: string) {
    if (!isMapUsable(this.map)) return;
    // Drawn whether or not the map is still loading tiles: isStyleLoaded()
    // is false for as long as any source is busy, and waiting for that left
    // templates undrawn. Only a style that is being swapped refuses a layer
    // (it throws): that is tried again.
    try {
      this.place(t, entry, dots, gridSig);
    } catch {
      this.retrySoon();
    }
  }

  private async renderHighlight(t: Template, entry: Drawn, version: number, outline: OutlineMode, { color, queue }: HighlightRequest) {
    const grid = await templateGrid(t);
    if (entry.version !== version) return;
    const wanted = drawnOf(t, targetOf(t, grid), outline);
    const correct = correctMaskFor(t);
    const placed = new Set<number>();
    for (const pixel of queue) {
      const p = indexIn(t, pixel.globalX, pixel.globalY);
      if (p >= 0 && wanted[p] === pixel.colorIndex) placed.add(p);
    }
    const last = entry.highlight;
    if (last && last.input.image === grid.indices && last.input.wanted === wanted && last.input.correct === correct && last.input.color === color) {
      // Only the queue changed: draw the pieces with those pixels again.
      for (const p of changedPixels(last.placed, placed)) {
        last.kinds[p] = kindOf(last.input, p, placed.has(p));
        const piece = entry.pieces.get(`${Math.floor((t.gx + (p % t.w)) / TILE_SIZE)}-${Math.floor((t.gy + Math.floor(p / t.w)) / TILE_SIZE)}`);
        if (piece) piece.sig = "";
      }
      last.placed = placed;
    } else {
      const input = { image: grid.indices, wanted, correct, color };
      entry.highlight = { input, kinds: highlightKinds(input, placed), placed, rev: ++highlightRev };
    }
    this.tryPlace(t, entry, false, `highlight:${entry.highlight!.rev}`);
  }

  private place(t: Template, entry: Drawn, dots: boolean, gridSig: string) {
    const highlight = entry.highlight;
    const source = entry.grid?.canvas;
    if (!highlight && !source) return;
    const opacity = highlight ? 1 : t.opacity;
    const scale = this.scale();
    const before = this.beforeId();
    const needed = new Set<string>();
    let added = false;
    const tx0 = Math.floor(t.gx / TILE_SIZE);
    const tx1 = Math.floor((t.gx + t.w - 1) / TILE_SIZE);
    const ty0 = Math.floor(t.gy / TILE_SIZE);
    const ty1 = Math.floor((t.gy + t.h - 1) / TILE_SIZE);
    for (let ty = ty0; ty <= ty1; ty++) {
      if (ty < 0 || ty >= TILE_COUNT) continue;
      for (let tx = tx0; tx <= tx1; tx++) {
        const x0 = Math.max(t.gx, tx * TILE_SIZE);
        const y0 = Math.max(t.gy, ty * TILE_SIZE);
        const x1 = Math.min(t.gx + t.w, (tx + 1) * TILE_SIZE);
        const y1 = Math.min(t.gy + t.h, (ty + 1) * TILE_SIZE);
        const ow = x1 - x0;
        const oh = y1 - y0;
        // Only pieces near the screen exist: a large template is mostly off screen.
        if (ow <= 0 || oh <= 0 || !this.near(x0, y0, ow, oh)) continue;
        const key = `${tx}-${ty}`;
        needed.add(key);
        let cw = dots ? ow * DOT_SCALE : scale < 1 ? Math.max(1, Math.floor(ow * scale)) : ow;
        const ch = dots ? oh * DOT_SCALE : scale < 1 ? Math.max(1, Math.floor(oh * scale)) : oh;
        // A power-of-two texture gets mipmaps and blurs: keep it off that size.
        if (isPowerOfTwo(cw) && isPowerOfTwo(ch)) cw *= 3;
        const sig = `${gridSig}|${highlight ? (scale < 1 ? "far" : scale < GROW_BELOW ? "mid" : "near") : dots ? "dots" : "fill"}|${x0},${y0},${ow},${oh}|${cw}x${ch}`;
        let piece = entry.pieces.get(key);
        const fresh = !piece;
        if (!piece) {
          piece = { canvas: document.createElement("canvas"), sourceId: `op-template-src-${t.id}-${key}`, layerId: `op-template-lyr-${t.id}-${key}`, sig: "" };
          entry.pieces.set(key, piece);
        }
        const redrawn = piece.sig !== sig;
        if (redrawn) {
          piece.canvas.width = cw;
          piece.canvas.height = ch;
          const ctx = piece.canvas.getContext("2d", { willReadFrequently: dots });
          if (!ctx) continue;
          ctx.imageSmoothingEnabled = false;
          if (highlight) {
            const image = ctx.createImageData(cw, ch);
            image.data.set(highlightRgba(highlight.kinds, highlight.input.wanted, t.w, { x: x0 - t.gx, y: y0 - t.gy, w: ow, h: oh, cw, ch, scale }));
            ctx.putImageData(image, 0, 0);
          } else if (!source) continue;
          else if (dots) drawDots(ctx, source, x0 - t.gx, y0 - t.gy, ow, oh);
          else ctx.drawImage(source, x0 - t.gx, y0 - t.gy, ow, oh, 0, 0, cw, ch);
          piece.sig = sig;
        }
        // A template across the world's edge: its pieces past tile 2047 sit
        // at the start of the world (tile 0), where the map draws them.
        const turn = tx >= TILE_COUNT ? WORLD_PIXELS : 0;
        const coordinates = pieceCoordinates(x0 - turn, x1 - turn, y0, y1);
        const existing = this.map.getSource(piece.sourceId) as maplibregl.CanvasSource | undefined;
        if (fresh || !existing) {
          if (this.map.getLayer(piece.layerId)) this.map.removeLayer(piece.layerId);
          if (existing) this.map.removeSource(piece.sourceId);
          this.map.addSource(piece.sourceId, { type: "canvas", canvas: piece.canvas, coordinates, animate: false });
          this.map.addLayer(
            {
              id: piece.layerId,
              type: "raster",
              source: piece.sourceId,
              paint: { "raster-opacity": opacity, "raster-resampling": "nearest", "raster-fade-duration": 0 },
            },
            before,
          );
          added = true;
        } else {
          existing.setCoordinates(coordinates);
          if (redrawn) {
            // A paused canvas source re-reads its canvas only while playing.
            existing.play();
            this.map.triggerRepaint();
            window.setTimeout(() => existing.pause(), 0);
          }
          this.map.setPaintProperty(piece.layerId, "raster-opacity", opacity);
        }
      }
    }
    for (const [key, piece] of [...entry.pieces]) {
      if (needed.has(key)) continue;
      this.removePiece(piece);
      entry.pieces.delete(key);
    }
    // A new layer lands on top of the others: put it back in its place.
    if (added && this.order.length > 1) this.restack();
  }
}

/** One centred dot per template pixel on a 3× canvas. */
function drawDots(ctx: CanvasRenderingContext2D, grid: HTMLCanvasElement, sx: number, sy: number, w: number, h: number) {
  const gridCtx = grid.getContext("2d", { willReadFrequently: true });
  if (!gridCtx) return;
  const from = gridCtx.getImageData(sx, sy, w, h).data;
  const out = ctx.createImageData(w * DOT_SCALE, h * DOT_SCALE);
  const to = out.data;
  const stride = w * DOT_SCALE;
  const c = Math.floor(DOT_SCALE / 2);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      if (from[i + 3]! <= 128) continue;
      const o = ((y * DOT_SCALE + c) * stride + (x * DOT_SCALE + c)) * 4;
      to[o] = from[i]!;
      to[o + 1] = from[i + 1]!;
      to[o + 2] = from[i + 2]!;
      to[o + 3] = 255;
    }
  }
  ctx.putImageData(out, 0, 0);
}

export function TemplateLayer() {
  const { map } = useMap();
  const userId = useAuthStore((s) => s.user?.id ?? null);
  const authSettled = useAuthStore((s) => s.status !== "loading");

  // The list loads once; the account follows the session.
  useEffect(() => {
    void initTemplates();
  }, []);
  useEffect(() => {
    if (authSettled) setTemplatesUser(userId);
  }, [userId, authSettled]);

  useEffect(() => {
    if (!map) return;
    let frame = 0;
    const renderer = new TemplateRenderer(map, () => request());
    const sync = () => {
      frame = 0;
      if (!isMapUsable(map)) return;
      const { templates, placing, settings } = useTemplates.getState();
      const paint = usePaintQueue.getState();
      const highlight = settings.highlight ? { color: paint.selectedColor > 0 ? paint.selectedColor : paint.brushColor, queue: paint.queue } : null;
      if (setPlacedDimmed(highlight != null && templates.some((t) => t.visible))) map.triggerRepaint();
      const onlyColor = settings.onlySelectedColor && paint.selectedColor > 0 ? paint.selectedColor : null;
      try {
        renderer.sync(templates, placing?.id ?? null, settings.dots, onlyColor, settings.outline, settings.missingOnly, highlight);
      } catch {
        // The style is being swapped: "styledata" below runs this again.
      }
    };
    const request = () => {
      if (!frame) frame = window.requestAnimationFrame(sync);
    };

    /* Progress: measure what has none, then what is on screen, on a timer and after a paint. */
    let measureTimer = 0;
    const measure = (all: boolean) => {
      const { templates, progress, placing, panelOpen, settings } = useTemplates.getState();
      const now = Date.now();
      for (const t of templates) {
        if (placing?.id === t.id) continue;
        const at = progress[t.id]?.at;
        const due = at == null || (progress[t.id]?.outline ?? "off") !== settings.outline || (all && (t.visible ? renderer.inView(t) : false)) || (panelOpen && now - at > STALE_MS);
        if (due) void measureTemplate(t.id).catch(() => {});
      }
    };
    const measureSoon = (all: boolean, delay: number) => {
      window.clearTimeout(measureTimer);
      measureTimer = window.setTimeout(() => measure(all), delay);
    };
    const interval = window.setInterval(() => {
      if (document.visibilityState === "visible") measure(true);
    }, REMEASURE_MS);

    const unwatch = watchStyleLayers(map, () => {
      renderer.styleReset();
      request();
    });
    const unsubscribe = useTemplates.subscribe((state, before) => {
      if (state.templates !== before.templates || state.placing?.id !== before.placing?.id || state.settings !== before.settings) request();
      else if ((state.settings.missingOnly || state.settings.highlight) && state.progress !== before.progress) request();
      if (state.templates !== before.templates || state.panelOpen !== before.panelOpen || state.placing?.id !== before.placing?.id) measureSoon(false, 600);
      // The counts are about the pixels drawn: another outline mode counts again, at once.
      if (state.settings.outline !== before.settings.outline) measure(false);
    });
    const unsubscribeColor = usePaintQueue.subscribe((state, before) => {
      // A commit sent these: right on the canvas now, before it is read again.
      if (before.committing && !state.committing && state.queue !== before.queue) {
        const left = new Set(state.queue);
        notePainted(before.queue.filter((pixel) => !left.has(pixel)));
      }
      const { settings } = useTemplates.getState();
      if (state.selectedColor !== before.selectedColor && (settings.onlySelectedColor || settings.highlight)) request();
      else if (settings.highlight && state.queue !== before.queue) request();
    });
    // The tiles a commit changed are regenerated a moment later.
    const offPaint = onPaintEvent((_event, detail) => {
      if (detail.committedTiles > 0) measureSoon(true, 2000);
    });
    map.on("moveend", request);
    map.on("zoomend", request);
    request();
    measureSoon(false, 600);

    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      window.clearTimeout(measureTimer);
      window.clearInterval(interval);
      unwatch();
      unsubscribe();
      unsubscribeColor();
      offPaint();
      map.off("moveend", request);
      map.off("zoomend", request);
      setPlacedDimmed(false);
      renderer.dispose();
    };
  }, [map]);

  return null;
}
