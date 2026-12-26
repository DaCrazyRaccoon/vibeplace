/**
 * The image editor: any picture becomes game colours, at the size the player
 * wants, and then a template. A picture comes in by the button, a drop or a
 * paste; the player picks which colours it may use, a dither, the size, and
 * can turn or mirror it. Before and after are compared with a divider or side
 * by side. The result is added as a new template, replaces the image of the
 * template the editor was opened on, or is downloaded.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import { Download, FlipHorizontal2, FlipVertical2, ImageUp, Loader2, Lock, RotateCcw, RotateCw, Undo2, ZoomIn, ZoomOut } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { useMapUi } from "@/components/map/map-ui-store";
import { lngLatToGlobalPixel } from "@/game/coords";
import { PALETTE, isColorUnlocked } from "@/game/palette";
import { useT } from "@/i18n";
import { cn } from "@/lib/utils";
import { useMap } from "@/map";
import { useAuthStore } from "@/stores/auth";
import { TEMPLATE_FILE_ACCEPT, isTemplateFile } from "./add-file";
import { ALL_COLORS, CLEAN_MAX, COLOR_SETS, DITHERS, cleanRgba, colorSet, ditherHasStrength, ditherRgba, editedSize, matchColorSet, type ColorSet, type Dither, type Turn } from "./editor";
import { TEMPLATE_LIMITS, fitSize } from "./model";
import { ImageFileError, editorSourceFromFile, editorSourceFromImage, paintRgba, sampledRgba, scaledRgba, templatePng, turnedCanvas } from "./raster";
import { useTemplates } from "./store";

type Editing = NonNullable<ReturnType<typeof useTemplates.getState>["editing"]>;

interface Source {
  canvas: HTMLCanvasElement;
  name: string;
  /** Changes with every new or turned picture. */
  version: number;
}

interface View {
  zoom: number;
  x: number;
  y: number;
}

const ZOOM_MIN = 0.02;
const ZOOM_MAX = 64;
/** The divider stays whole inside the picture's frame. */
const SPLIT_MIN = 3;
const SPLIT_MAX = 97;
/** Typing or dragging settles before the picture is converted again. */
const CONVERT_DELAY_MS = 120;

let sourceVersion = 0;

// 16 px on phones: a smaller field makes iOS zoom the page.
const FIELD =
  "h-9 min-w-0 rounded-md border border-border bg-surface-raised px-2 text-sm outline-none focus-visible:border-primary disabled:opacity-50 max-sm:h-11 max-sm:text-base";
const ICON_BUTTON =
  "flex size-9 shrink-0 items-center justify-center rounded-md border border-border bg-surface-raised text-text outline-none transition-[border-color,transform] duration-150 ease-out focus-visible:ring-[3px] focus-visible:ring-ring/50 active:scale-[0.96] disabled:pointer-events-none disabled:opacity-40 max-sm:size-11 [@media(hover:hover)_and_(pointer:fine)]:hover:border-primary/60";
const SECTION_LABEL = "text-xs font-medium text-text-muted";
/** A light checker: transparent parts of a picture read as empty, not as white. */
const CHECKER =
  "bg-surface-sunken [background-image:repeating-conic-gradient(rgb(128_128_128/0.14)_0_25%,transparent_0_50%)] [background-size:16px_16px]";
const CANVAS = "pointer-events-none absolute left-0 top-0 origin-top-left [image-rendering:pixelated]";
const PANE_LABEL = "pointer-events-none absolute top-2 z-10 rounded-md bg-surface-raised/90 px-1.5 py-0.5 text-xs font-medium shadow-sm";

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** The view that shows the whole picture, centred, with a little air. */
function fitView(pane: { w: number; h: number }, size: { w: number; h: number }): View {
  if (!pane.w || !pane.h || !size.w || !size.h) return { zoom: 1, x: 0, y: 0 };
  const zoom = clamp(Math.min(pane.w / size.w, pane.h / size.h) * 0.92, ZOOM_MIN, ZOOM_MAX);
  return { zoom, x: (pane.w - size.w * zoom) / 2, y: (pane.h - size.h * zoom) / 2 };
}

/** Zooms about a point of the pane, so what is under it stays under it. */
function zoomAbout(view: View, zoom: number, cx: number, cy: number): View {
  const next = clamp(zoom, ZOOM_MIN, ZOOM_MAX);
  const k = next / view.zoom;
  return { zoom: next, x: cx - (cx - view.x) * k, y: cy - (cy - view.y) * k };
}

export function TemplateEditor() {
  const t = useT();
  const editing = useTemplates((s) => s.editing);
  const close = useTemplates((s) => s.closeEditor);
  // The last opening stays drawn while the dialog fades out.
  const [last, setLast] = useState(editing);
  if (editing && editing !== last) setLast(editing);

  return (
    <Dialog open={editing != null} onOpenChange={(next) => !next && close()}>
      <DialogContent
        className="flex h-[min(46rem,calc(100dvh-2rem))] flex-col gap-0 overflow-hidden p-0 sm:max-w-6xl sm:p-0 max-sm:h-dvh max-sm:max-h-dvh max-sm:w-screen max-sm:max-w-none max-sm:rounded-none max-sm:border-0"
        // A drag that ends outside (the divider, a pan) must not close the editor.
        onPointerDownOutside={(event) => event.preventDefault()}
      >
        <div className="shrink-0 border-b border-border px-4 py-3 pr-12">
          <DialogTitle className="text-base">{t("tpl.editor")}</DialogTitle>
          <DialogDescription className="sr-only">{t("tpl.editor.body")}</DialogDescription>
        </div>
        {last ? <EditorBody key={last.session} editing={last} /> : null}
      </DialogContent>
    </Dialog>
  );
}

/**
 * A pane's picture shown smaller than it is: averaged down in halves first, so
 * a dither blends into the colours it stands for instead of turning to grain.
 */
function Shrunk({ of, size, at, halvings, version }: { of: RefObject<HTMLCanvasElement | null>; size: { w: number; h: number }; at: View; halvings: number; version: string }) {
  const small = useRef<HTMLCanvasElement>(null);
  const w = Math.max(1, Math.ceil(size.w / 2 ** halvings));
  const h = Math.max(1, Math.ceil(size.h / 2 ** halvings));
  // Before the browser paints: the new scale and the redrawn picture must show in the same frame.
  useLayoutEffect(() => {
    const full = of.current;
    if (small.current && full?.width && full.height) paintRgba(small.current, scaledRgba(full, full.width, full.height, w, h), w, h);
  }, [of, w, h, version]);
  return (
    <canvas
      ref={small}
      aria-hidden
      className="pointer-events-none absolute left-0 top-0 origin-top-left"
      style={{ transform: `translate(${at.x}px, ${at.y}px) scale(${(at.zoom * size.w) / w}, ${(at.zoom * size.h) / h})` }}
    />
  );
}

function EditorBody({ editing }: { editing: Editing }) {
  const t = useT();
  const { map } = useMap();
  const bitmap = useAuthStore((s) => s.user?.extraColorsBitmap ?? 0);
  const template = useTemplates((s) => (editing.id ? s.templates.find((entry) => entry.id === editing.id) : undefined));

  const [source, setSource] = useState<Source | null>(null);
  // An opening that brings its picture starts out reading it.
  const [reading, setReading] = useState(editing.file != null || editing.id != null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [typed, setTyped] = useState<{ side: "w" | "h"; text: string } | null>(null);
  const [keepShape, setKeepShape] = useState(true);
  const [colors, setColors] = useState<ReadonlySet<number>>(() => new Set(ALL_COLORS));
  const [dither, setDither] = useState<Dither>("none");
  const [strength, setStrength] = useState(100);
  const [clean, setClean] = useState(0);
  const [smooth, setSmooth] = useState(true);
  const [view, setView] = useState<"split" | "side">("split");
  const [split, setSplit] = useState(50);
  const [pane, setPane] = useState({ w: 0, h: 0 });
  const [at, setAt] = useState<View>({ zoom: 1, x: 0, y: 0 });
  const [fitted, setFitted] = useState("");
  const [converted, setConverted] = useState("");
  const [confirming, setConfirming] = useState(false);

  const fileInput = useRef<HTMLInputElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const firstPane = useRef<HTMLDivElement>(null);
  const before = useRef<HTMLCanvasElement>(null);
  const after = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ kind: "pan" | "split"; px: number; py: number; x: number; y: number } | null>(null);

  const read = useCallback(
    async (make: () => Promise<HTMLCanvasElement>, name: string) => {
      try {
        const canvas = await make();
        setSource({ canvas, name, version: ++sourceVersion });
        setSize({ w: canvas.width, h: canvas.height });
        setTyped(null);
      } catch (error) {
        toast.error(t(error instanceof ImageFileError && error.reason === "tooLarge" ? "tpl.add.tooLarge" : "tpl.add.unreadable"));
      } finally {
        setReading(false);
      }
    },
    [t],
  );
  const readFile = useCallback((file: File) => read(() => editorSourceFromFile(file), file.name.replace(/\.[^.]+$/, "") || t("tpl.title")), [read, t]);
  const loadFile = (file: File) => {
    setReading(true);
    void readFile(file);
  };

  // The picture the editor was opened with: a dropped file, else the template's image.
  const opened = useRef<File | string | null>(null);
  useEffect(() => {
    if (editing.file) {
      if (opened.current === editing.file) return;
      opened.current = editing.file;
      void readFile(editing.file);
    } else if (editing.id && opened.current == null) {
      const of = useTemplates.getState().templates.find((entry) => entry.id === editing.id);
      opened.current = editing.id;
      // A template that is gone leaves the editor empty, ready for another picture.
      void read(() => (of ? editorSourceFromImage(of.image) : Promise.reject(new ImageFileError("unreadable"))), of?.name ?? "");
    }
  }, [editing.file, editing.id, read, readFile]);

  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      const items = Array.from(event.clipboardData?.items ?? []);
      const file = items.find((item) => /^image\//.test(item.type))?.getAsFile() ?? Array.from(event.clipboardData?.files ?? []).find(isTemplateFile);
      if (!file) return;
      event.preventDefault();
      setReading(true);
      void readFile(file);
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [readFile]);

  // The pane's size decides the fit; both panes are always the same size.
  useEffect(() => {
    const el = firstPane.current;
    if (!el) return;
    const measure = () => setPane((now) => (now.w === el.clientWidth && now.h === el.clientHeight ? now : { w: el.clientWidth, h: el.clientHeight }));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // A new picture, size or layout shows whole again.
  const fitKey = source ? `${source.version}|${size.w}x${size.h}|${view}|${pane.w}x${pane.h}` : "";
  if (fitKey !== fitted && pane.w > 0) {
    setFitted(fitKey);
    setAt(fitView(pane, size));
  }

  const colorList = useMemo(() => [...colors].sort((a, b) => a - b), [colors]);
  const wanted = source ? `${source.version}|${size.w}x${size.h}|${colorList.join(",")}|${dither}|${ditherHasStrength(dither) ? strength : clean}|${smooth}` : "";
  const working = source != null && converted !== wanted;

  useEffect(() => {
    if (!source || !size.w || !size.h) return;
    const timer = setTimeout(() => {
      try {
        const rgba = sampledRgba(source.canvas, size.w, size.h, smooth);
        if (before.current) paintRgba(before.current, rgba, size.w, size.h);
        ditherRgba(rgba, size.w, size.h, colorList, dither, strength / 100);
        if (!ditherHasStrength(dither)) cleanRgba(rgba, size.w, size.h, clean);
        if (after.current) paintRgba(after.current, colorList.length ? rgba : new Uint8ClampedArray(rgba.length), size.w, size.h);
      } finally {
        setConverted(wanted);
      }
    }, CONVERT_DELAY_MS);
    return () => clearTimeout(timer);
    // `wanted` names everything the result depends on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted]);

  // The wheel zooms about the pointer; React's own wheel listener is passive and cannot stop the page scrolling.
  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = ((event.target as Element | null)?.closest?.("[data-pane]") ?? firstPane.current)?.getBoundingClientRect();
      if (!rect) return;
      setAt((now) => zoomAbout(now, now.zoom * (event.deltaY < 0 ? 1.15 : 1 / 1.15), event.clientX - rect.left, event.clientY - rect.top));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  const splitFrom = (clientX: number) => {
    const rect = stage.current?.getBoundingClientRect();
    if (rect?.width) setSplit(clamp(((clientX - rect.left) / rect.width) * 100, SPLIT_MIN, SPLIT_MAX));
  };
  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!source || event.button !== 0) return;
    const onHandle = (event.target as Element).closest("[data-split-handle]") != null;
    drag.current = { kind: onHandle ? "split" : "pan", px: event.clientX, py: event.clientY, x: at.x, y: at.y };
    event.currentTarget.setPointerCapture?.(event.pointerId);
    if (onHandle) splitFrom(event.clientX);
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const now = drag.current;
    if (!now) return;
    if (now.kind === "split") splitFrom(event.clientX);
    else setAt((was) => ({ ...was, x: now.x + event.clientX - now.px, y: now.y + event.clientY - now.py }));
  };
  const endDrag = () => {
    drag.current = null;
  };

  const zoomBy = (factor: number) => setAt((now) => zoomAbout(now, now.zoom * factor, pane.w / 2, pane.h / 2));

  const turn = (how: Turn) => {
    if (!source) return;
    const canvas = turnedCanvas(source.canvas, how);
    setSource({ canvas, name: source.name, version: ++sourceVersion });
    if (how === "left" || how === "right") setSize(fitSize(size.h, size.w));
    setTyped(null);
  };

  const commitSize = () => {
    if (!typed || !source) return;
    const value = Number.parseInt(typed.text, 10);
    if (Number.isFinite(value) && value > 0) setSize(editedSize({ w: source.canvas.width, h: source.canvas.height }, size, typed.side, value, keepShape));
    setTyped(null);
  };
  const sizeField = (side: "w" | "h") => (
    <input
      type="text"
      inputMode="numeric"
      disabled={!source}
      aria-label={t(side === "w" ? "tpl.place.width" : "tpl.place.height")}
      value={typed?.side === side ? typed.text : source ? String(size[side]) : "-"}
      onChange={(event) => setTyped({ side, text: event.target.value.replace(/\D/g, "").slice(0, 4) })}
      onBlur={commitSize}
      onKeyDown={(event) => {
        if (event.key === "Enter") event.currentTarget.blur();
      }}
      className={cn(FIELD, "w-0 flex-1 text-center tabular-nums")}
    />
  );

  const activeSet = matchColorSet(colors, bitmap);
  const toggleColor = (index: number) => {
    const next = new Set(colors);
    if (!next.delete(index)) next.add(index);
    setColors(next);
  };

  const ready = source != null && !working && colorList.length > 0;
  const result = () => {
    const image = after.current ? templatePng(after.current) : null;
    if (!image) toast.error(t("tpl.editor.tooLarge"));
    return image;
  };
  const closeEditor = () => useTemplates.getState().closeEditor();

  const addNew = () => {
    if (!source) return;
    if (!map) {
      toast.error(t("tpl.add.noMap"));
      return;
    }
    const image = result();
    if (!image) return;
    const center = map.getCenter();
    const pixel = lngLatToGlobalPixel(center.lng, center.lat);
    const state = useTemplates.getState();
    const added = state.add({
      name: source.name.slice(0, TEMPLATE_LIMITS.nameMax),
      image,
      naturalW: size.w,
      naturalH: size.h,
      w: size.w,
      h: size.h,
      gx: Math.round(pixel.globalX - size.w / 2),
      gy: Math.round(pixel.globalY - size.h / 2),
    });
    closeEditor();
    useMapUi.getState().setPaintMode(false);
    state.startPlacing(added.id, true);
    state.setPanelOpen(false);
  };

  const replace = () => {
    setConfirming(false);
    if (!template) {
      toast.error(t("tpl.editor.gone"));
      return;
    }
    const image = result();
    if (!image) return;
    useTemplates.getState().update(template.id, { image, naturalW: size.w, naturalH: size.h, w: size.w, h: size.h });
    toast.success(t("tpl.editor.replaced"));
    closeEditor();
  };

  const download = () => {
    if (!source || !after.current) return;
    const link = document.createElement("a");
    link.href = after.current.toDataURL("image/png");
    link.download = `${source.name || "template"}_${size.w}x${size.h}.png`;
    link.click();
  };

  const canvasStyle = { transform: `translate(${at.x}px, ${at.y}px) scale(${at.zoom})` };
  const halvings = at.zoom < 1 ? Math.floor(Math.log2(1 / at.zoom)) : 0;

  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
        {/* The pictures. */}
        <div className="flex min-h-0 min-w-0 flex-col gap-2 p-3 max-sm:h-[42dvh] max-sm:shrink-0 sm:flex-1">
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <div role="group" aria-label={t("tpl.editor.view")} className="flex rounded-md border border-border bg-surface-sunken p-0.5">
              {(["split", "side"] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  aria-pressed={view === mode}
                  onClick={() => setView(mode)}
                  className={cn(
                    "h-8 whitespace-nowrap rounded-[5px] px-2.5 text-xs font-medium outline-none transition-colors duration-150 ease-out focus-visible:ring-[3px] focus-visible:ring-ring/50 max-sm:h-11",
                    view === mode ? "bg-surface-raised text-text shadow-sm" : "text-text-muted",
                  )}
                >
                  {t(`tpl.editor.view.${mode}`)}
                </button>
              ))}
            </div>
            <div className="ml-auto flex items-center gap-1">
              <button type="button" className={ICON_BUTTON} disabled={!source} onClick={() => zoomBy(1 / 1.25)} aria-label={t("tpl.editor.zoomOut")} title={t("tpl.editor.zoomOut")}>
                <ZoomOut className="size-4" aria-hidden />
              </button>
              <span className="w-12 text-center text-xs tabular-nums text-text-muted max-sm:hidden">{source ? `${Math.round(at.zoom * 100)}%` : "-"}</span>
              <button type="button" className={ICON_BUTTON} disabled={!source} onClick={() => zoomBy(1.25)} aria-label={t("tpl.editor.zoomIn")} title={t("tpl.editor.zoomIn")}>
                <ZoomIn className="size-4" aria-hidden />
              </button>
              <button type="button" className={cn(ICON_BUTTON, "w-auto px-2.5 text-xs font-medium max-sm:w-auto")} disabled={!source} onClick={() => setAt(fitView(pane, size))} aria-label={t("tpl.editor.fit.title")} title={t("tpl.editor.fit.title")}>
                {t("tpl.editor.fit")}
              </button>
              <button
                type="button"
                className={cn(ICON_BUTTON, "w-auto px-2.5 text-xs font-medium tabular-nums max-sm:w-auto")}
                disabled={!source}
                onClick={() => setAt((now) => zoomAbout(now, 1, pane.w / 2, pane.h / 2))}
                aria-label={t("tpl.editor.actual.title")}
                title={t("tpl.editor.actual.title")}
              >
                {t("tpl.editor.actual")}
              </button>
            </div>
          </div>

          <div
            ref={stage}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            className={cn(
              "relative min-h-0 flex-1 touch-none select-none overflow-hidden rounded-lg border border-border",
              source && "cursor-grab active:cursor-grabbing",
              view === "side" && "grid grid-cols-2 gap-px bg-border",
            )}
          >
            <div ref={firstPane} data-pane="" className={cn("overflow-hidden", CHECKER, view === "split" ? "absolute inset-0" : "relative")}>
              <canvas ref={before} className={cn(CANVAS, at.zoom < 1 && "invisible")} style={canvasStyle} />
              {source && at.zoom < 1 ? <Shrunk of={before} size={size} at={at} halvings={halvings} version={converted} /> : null}
              {source ? <span className={cn(PANE_LABEL, "left-2")}>{t("tpl.editor.before")}</span> : null}
            </div>
            <div
              data-pane=""
              className={cn("overflow-hidden", CHECKER, view === "split" ? "absolute inset-0" : "relative")}
              style={view === "split" ? { clipPath: `inset(0 0 0 ${split}%)` } : undefined}
            >
              <canvas ref={after} data-testid="template-editor-after" className={cn(CANVAS, at.zoom < 1 && "invisible")} style={canvasStyle} />
              {source && at.zoom < 1 ? <Shrunk of={after} size={size} at={at} halvings={halvings} version={converted} /> : null}
              {source ? <span className={cn(PANE_LABEL, "right-2")}>{t("tpl.editor.after")}</span> : null}
            </div>

            {source && view === "split" ? (
              <div
                data-split-handle=""
                role="slider"
                tabIndex={0}
                aria-label={t("tpl.editor.split")}
                aria-orientation="horizontal"
                aria-valuemin={SPLIT_MIN}
                aria-valuemax={SPLIT_MAX}
                aria-valuenow={Math.round(split)}
                aria-valuetext={`${Math.round(split)}%`}
                onKeyDown={(event) => {
                  const to = { ArrowLeft: split - 2, ArrowRight: split + 2, Home: SPLIT_MIN, End: SPLIT_MAX }[event.key];
                  if (to === undefined) return;
                  event.preventDefault();
                  setSplit(clamp(to, SPLIT_MIN, SPLIT_MAX));
                }}
                className="group absolute inset-y-0 z-10 -ml-4 flex w-8 cursor-ew-resize justify-center outline-none max-sm:-ml-[22px] max-sm:w-11"
                style={{ left: `${split}%` }}
              >
                <span className="h-full w-0.5 bg-primary shadow-[0_0_0_1px_rgb(255_255_255/0.6)]" />
                <span className="absolute top-1/2 flex h-10 w-5 -translate-y-1/2 items-center justify-center gap-0.5 rounded-full border border-white/70 bg-primary shadow-panel group-focus-visible:ring-[3px] group-focus-visible:ring-ring/50">
                  <span className="h-4 w-px bg-white/80" />
                  <span className="h-4 w-px bg-white/80" />
                </span>
              </div>
            ) : null}

            {!source ? (
              <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-1.5 bg-surface-sunken p-6 text-center" role="status">
                {reading ? <Loader2 className="size-7 animate-spin text-text-muted" aria-hidden /> : <ImageUp className="size-7 text-text-muted" aria-hidden />}
                <span className="text-sm font-semibold">{t(reading ? "tpl.editor.reading" : "tpl.editor.empty")}</span>
                {reading ? null : <span className="text-xs text-text-muted">{t("tpl.editor.empty.hint")}</span>}
              </div>
            ) : null}

            {source && (working || reading) ? (
              <p role="status" className="pointer-events-none absolute bottom-2 left-1/2 z-10 flex -translate-x-1/2 items-center gap-1.5 rounded-md bg-surface-raised px-2 py-1 text-xs font-medium shadow-panel">
                <Loader2 className="size-3.5 animate-spin" aria-hidden />
                {t(reading ? "tpl.editor.reading" : "tpl.editor.working")}
              </p>
            ) : null}
          </div>
        </div>

        {/* The settings. */}
        <div className="min-h-0 space-y-4 overflow-y-auto overscroll-contain border-border p-3 max-sm:flex-1 max-sm:border-t sm:w-72 sm:shrink-0 sm:border-l">
          <Button variant="outline" className="w-full max-sm:h-11" disabled={reading} onClick={() => fileInput.current?.click()}>
            <ImageUp className="size-4" aria-hidden />
            {t("tpl.editor.choose")}
          </Button>
          <input
            ref={fileInput}
            type="file"
            accept={TEMPLATE_FILE_ACCEPT}
            className="sr-only"
            tabIndex={-1}
            aria-hidden
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) loadFile(file);
            }}
          />

          <fieldset disabled={!source} className="min-w-0 space-y-4">
            <div className="space-y-1.5">
              <p className={SECTION_LABEL}>{t("tpl.editor.size")}</p>
              <div className="flex items-center gap-1.5">
                {sizeField("w")}
                <span aria-hidden className="text-xs text-text-muted">
                  ×
                </span>
                {sizeField("h")}
                <button
                  type="button"
                  className={ICON_BUTTON}
                  disabled={!source || (size.w === source.canvas.width && size.h === source.canvas.height)}
                  onClick={() => {
                    if (source) setSize({ w: source.canvas.width, h: source.canvas.height });
                    setTyped(null);
                  }}
                  aria-label={t("tpl.editor.size.reset")}
                  title={t("tpl.editor.size.reset")}
                >
                  <Undo2 className="size-4" aria-hidden />
                </button>
              </div>
              <label htmlFor="template-editor-shape" className="flex min-h-9 cursor-pointer items-center justify-between gap-3 text-sm max-sm:min-h-11">
                {t("tpl.place.keepShape")}
                <Switch id="template-editor-shape" checked={keepShape} onCheckedChange={setKeepShape} disabled={!source} />
              </label>
            </div>

            <div className="space-y-1.5">
              <p className={SECTION_LABEL}>{t("tpl.editor.turn")}</p>
              <div className="flex gap-1.5">
                {(
                  [
                    ["left", RotateCcw],
                    ["right", RotateCw],
                    ["flipX", FlipHorizontal2],
                    ["flipY", FlipVertical2],
                  ] as const
                ).map(([how, Icon]) => (
                  <button
                    key={how}
                    type="button"
                    className={cn(ICON_BUTTON, "w-auto flex-1 max-sm:w-auto")}
                    disabled={!source}
                    onClick={() => turn(how)}
                    aria-label={t(`tpl.editor.turn.${how}`)}
                    title={t(`tpl.editor.turn.${how}`)}
                  >
                    <Icon className="size-4" aria-hidden />
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="block space-y-1.5">
                <span className={SECTION_LABEL}>{t("tpl.editor.dither")}</span>
                <select value={dither} onChange={(event) => setDither(event.target.value as Dither)} className={cn(FIELD, "block w-full")}>
                  {DITHERS.map((value) => (
                    <option key={value} value={value}>
                      {t(`tpl.editor.dither.${value}`)}
                    </option>
                  ))}
                </select>
              </label>
              {/* Cleaning would melt a dither back into flat areas, so it is for undithered pictures. */}
              {ditherHasStrength(dither) ? (
                <label className={"flex items-center gap-2 text-sm"}>
                  <span className="shrink-0">{t("tpl.editor.strength")}</span>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={5}
                    value={strength}
                    onChange={(event) => setStrength(Number(event.target.value))}
                    className="h-9 min-w-0 flex-1 accent-primary max-sm:h-11"
                  />
                  <span className="w-9 shrink-0 text-right text-xs tabular-nums text-text-muted">{strength}%</span>
                </label>
              ) : (
                <label className="flex items-center gap-2 text-sm" title={t("tpl.editor.clean.title")}>
                  <span className="shrink-0">{t("tpl.editor.clean")}</span>
                  <input
                    type="range"
                    min={0}
                    max={CLEAN_MAX}
                    value={clean}
                    aria-valuetext={clean ? t("tpl.editor.clean.value", { count: clean }) : t("tpl.editor.clean.off")}
                    onChange={(event) => setClean(Number(event.target.value))}
                    className="h-9 min-w-0 flex-1 accent-primary max-sm:h-11"
                  />
                  <span className="w-9 shrink-0 text-right text-xs tabular-nums text-text-muted">{clean ? t("tpl.editor.clean.value", { count: clean }) : t("tpl.editor.clean.off")}</span>
                </label>
              )}
            </div>

            <label className="block space-y-1.5">
              <span className={SECTION_LABEL}>{t("tpl.editor.scaling")}</span>
              <select value={smooth ? "smooth" : "crisp"} onChange={(event) => setSmooth(event.target.value === "smooth")} className={cn(FIELD, "block w-full")}>
                <option value="smooth">{t("tpl.editor.scaling.smooth")}</option>
                <option value="crisp">{t("tpl.editor.scaling.crisp")}</option>
              </select>
            </label>
            <div className="space-y-1.5">
              <p className={cn(SECTION_LABEL, "flex items-baseline justify-between gap-2")}>
                {t("tpl.editor.colors")}
                <span className="font-normal tabular-nums">{t("tpl.editor.colors.count", { count: colors.size, total: ALL_COLORS.length })}</span>
              </p>
              <select
                value={activeSet ?? "custom"}
                onChange={(event) => {
                  if (event.target.value !== "custom") setColors(new Set(colorSet(event.target.value as ColorSet, bitmap)));
                }}
                aria-label={t("tpl.editor.set")}
                className={cn(FIELD, "w-full")}
              >
                {COLOR_SETS.map((set) => (
                  <option key={set} value={set}>
                    {t(`tpl.editor.set.${set}`)}
                  </option>
                ))}
                {activeSet == null ? <option value="custom">{t("tpl.editor.set.custom")}</option> : null}
              </select>
              <ul className="grid grid-cols-8 gap-1 max-sm:grid-cols-7" aria-label={t("tpl.editor.colors")}>
                {ALL_COLORS.map((index) => {
                  const color = PALETTE[index]!;
                  const on = colors.has(index);
                  return (
                    <li key={index}>
                      <button
                        type="button"
                        role="checkbox"
                        aria-checked={on}
                        aria-label={t("tpl.editor.colors.use", { name: color.name })}
                        title={color.name}
                        onClick={() => toggleColor(index)}
                        className="relative block aspect-square w-full rounded-md outline-none transition-transform duration-150 ease-out focus-visible:ring-[3px] focus-visible:ring-ring/50 active:scale-[0.92]"
                      >
                        {/* A colour left out shrinks to a dot: still its own colour, so it can be found again. */}
                        <span
                          aria-hidden
                          className={cn(
                            "absolute shadow-[inset_0_0_0_1px_rgb(128_128_128/0.5)] transition-[inset,border-radius] duration-150 ease-out",
                            on ? "inset-0 rounded-md" : "inset-[32%] rounded-full sm:inset-[26%]",
                          )}
                          style={{ backgroundColor: color.hex }}
                        />
                        {isColorUnlocked(index, bitmap) ? null : <Lock className="absolute -bottom-0.5 -right-0.5 size-3.5 rounded-full bg-surface-raised p-px text-text-muted" aria-hidden />}
                      </button>
                    </li>
                  );
                })}
              </ul>
              {/* The line's room is kept, so what is under it never jumps. */}
              <p className="min-h-4 text-xs text-destructive" role="status">
                {colors.size === 0 ? t("tpl.editor.colors.none") : null}
              </p>
            </div>
          </fieldset>
        </div>
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-border px-3 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        <Button variant="outline" className="max-sm:h-11" disabled={!ready} onClick={download}>
          <Download className="size-4" aria-hidden />
          {t("tpl.editor.download")}
        </Button>
        <span className="flex-1" />
        {template ? (
          <>
            <Button variant="outline" className="max-sm:h-11" disabled={!ready} onClick={addNew}>
              {t("tpl.editor.addNew")}
            </Button>
            <Button className="max-sm:h-11" disabled={!ready} onClick={() => setConfirming(true)}>
              {t("tpl.editor.replace")}
            </Button>
          </>
        ) : (
          <Button className="max-sm:h-11" disabled={!ready} onClick={addNew}>
            {t("tpl.editor.add")}
          </Button>
        )}
      </div>

      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={t("tpl.editor.replace.title")}
        description={t("tpl.editor.replace.body", { name: template?.name ?? "", w: size.w.toLocaleString(), h: size.h.toLocaleString() })}
        confirmLabel={t("tpl.editor.replace")}
        onConfirm={replace}
      />
    </>
  );
}
