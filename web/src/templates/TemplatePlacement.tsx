/**
 * Placing a template on the map: the image itself is dragged to its spot and
 * resized from its corners, right where it will sit. A small bar holds the
 * opacity, Done and Cancel; typing an exact position or size is one tap away
 * under "Exact position", which opens inside the bar.
 *
 * While a template is placed the map layer does not draw it: this box does
 * (one <img>, sharp pixels), so dragging costs nothing but a transform.
 */
import { useEffect, useRef, useState } from "react";
import { Check, Crosshair, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { WORLD_PIXELS, edgeLat, edgeLng } from "@/game/coords";
import { useT } from "@/i18n";
import { useMap } from "@/map";
import { parsePosition, positionText, resizeFromCorner, type Corner } from "./model";
import { useTemplates, type Placement } from "./store";

const CORNERS: Corner[] = ["nw", "ne", "sw", "se"];
const CORNER_CLASS: Record<Corner, string> = {
  nw: "left-0 top-0 -translate-x-1/2 -translate-y-1/2 cursor-nwse-resize",
  ne: "right-0 top-0 translate-x-1/2 -translate-y-1/2 cursor-nesw-resize",
  sw: "left-0 bottom-0 -translate-x-1/2 translate-y-1/2 cursor-nesw-resize",
  se: "right-0 bottom-0 translate-x-1/2 translate-y-1/2 cursor-nwse-resize",
};

function ExactFields({ placing }: { placing: Placement }) {
  const t = useT();
  const movePlacing = useTemplates((s) => s.movePlacing);
  const shown = positionText(placing.gx, placing.gy);
  const [position, setPosition] = useState<string | null>(null);
  const bad = position != null && parsePosition(position) == null;
  const field = "h-9 w-full rounded-md border border-border bg-surface-raised px-2 text-sm font-normal tabular-nums text-text outline-none focus-visible:border-primary max-sm:h-11 max-sm:text-base";

  const size = (key: "w" | "h", raw: string) => {
    const value = Math.round(Number(raw));
    if (!Number.isFinite(value) || value < 1) return;
    if (!placing.aspectLock) movePlacing({ [key]: value });
    else if (key === "w") movePlacing({ w: value, h: Math.max(1, Math.round((value * placing.h) / placing.w)) });
    else movePlacing({ h: value, w: Math.max(1, Math.round((value * placing.w) / placing.h)) });
  };

  return (
    <div className="space-y-3">
      <label className="block space-y-1 text-xs font-medium text-text-muted">
        {t("tpl.place.position")}
        <input
          type="text"
          inputMode="text"
          value={position ?? shown}
          aria-invalid={bad}
          onChange={(event) => {
            setPosition(event.target.value);
            const parsed = parsePosition(event.target.value);
            if (parsed) movePlacing(parsed);
          }}
          onBlur={() => setPosition(null)}
          className={field + (bad ? " border-danger" : "")}
        />
        <span className="block min-h-4 font-normal text-danger">{bad ? t("tpl.place.position.bad") : ""}</span>
      </label>
      <div className="flex gap-2">
        <label className="block min-w-0 flex-1 space-y-1 text-xs font-medium text-text-muted">
          {t("tpl.place.width")}
          <input type="number" inputMode="numeric" min={1} value={placing.w} onChange={(event) => size("w", event.target.value)} className={field} />
        </label>
        <label className="block min-w-0 flex-1 space-y-1 text-xs font-medium text-text-muted">
          {t("tpl.place.height")}
          <input type="number" inputMode="numeric" min={1} value={placing.h} onChange={(event) => size("h", event.target.value)} className={field} />
        </label>
      </div>
      <label htmlFor="template-keep-shape" className="flex min-h-9 cursor-pointer items-center justify-between gap-3 text-sm max-sm:min-h-11">
        {t("tpl.place.keepShape")}
        <Switch id="template-keep-shape" checked={placing.aspectLock} onCheckedChange={(aspectLock) => movePlacing({ aspectLock })} />
      </label>
    </div>
  );
}

export function TemplatePlacement() {
  const t = useT();
  const { map } = useMap();
  const placing = useTemplates((s) => s.placing);
  const image = useTemplates((s) => (s.placing ? s.templates.find((entry) => entry.id === s.placing!.id)?.image : undefined));
  const movePlacing = useTemplates((s) => s.movePlacing);
  const commitPlacing = useTemplates((s) => s.commitPlacing);
  const cancelPlacing = useTemplates((s) => s.cancelPlacing);
  const box = useRef<HTMLDivElement>(null);
  const [exact, setExact] = useState(false);
  const drag = useRef<{ pointer: number; corner: Corner | null; x: number; y: number; start: Placement } | null>(null);

  // The box follows the map: one transform per frame, no React render.
  useEffect(() => {
    if (!map || !placing) return;
    let frame = 0;
    const place = () => {
      frame = 0;
      const el = box.current;
      const now = useTemplates.getState().placing;
      if (!el || !now) return;
      // The copy of the world nearest the view centre (the map repeats east and west).
      const center = map.getCenter().lng;
      let west = edgeLng(now.gx);
      west += Math.round((center - west) / 360) * 360;
      const a = map.project([west, edgeLat(now.gy)]);
      const scale = (512 * 2 ** map.getZoom()) / WORLD_PIXELS;
      el.style.transform = `translate3d(${a.x}px, ${a.y}px, 0)`;
      el.style.width = `${now.w * scale}px`;
      el.style.height = `${now.h * scale}px`;
    };
    const request = () => {
      if (!frame) frame = window.requestAnimationFrame(place);
    };
    place();
    map.on("move", request);
    const unsubscribe = useTemplates.subscribe((state, before) => {
      if (state.placing !== before.placing) place();
    });
    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      map.off("move", request);
      unsubscribe();
    };
  }, [map, placing?.id]); // eslint-disable-line react-hooks/exhaustive-deps -- the effect reads the live placement from the store

  // The wheel keeps zooming the map while the pointer is over the image.
  useEffect(() => {
    const el = box.current;
    if (!map || !placing || !el) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      map.getCanvas().dispatchEvent(new WheelEvent("wheel", event));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [map, placing?.id, image]); // eslint-disable-line react-hooks/exhaustive-deps -- the box exists once the image does

  // Escape leaves placing (before the map's own Escape handling).
  useEffect(() => {
    if (!placing) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      const target = event.target as HTMLElement | null;
      // A dialog on top closes itself first.
      if (target?.closest("[role='dialog'][aria-modal='true']")) return;
      event.stopImmediatePropagation();
      cancelPlacing();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [placing?.id, cancelPlacing]); // eslint-disable-line react-hooks/exhaustive-deps -- one listener per placement

  if (!map || !placing || !image) return null;

  const onPointerDown = (event: React.PointerEvent<HTMLElement>) => {
    if (event.button !== 0 || drag.current) return;
    const corner = (event.currentTarget.dataset.corner as Corner | undefined) ?? null;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { pointer: event.pointerId, corner, x: event.clientX, y: event.clientY, start: placing };
  };
  const onPointerMove = (event: React.PointerEvent<HTMLElement>) => {
    const d = drag.current;
    if (!d || d.pointer !== event.pointerId) return;
    const scale = (512 * 2 ** map.getZoom()) / WORLD_PIXELS;
    const dx = (event.clientX - d.x) / scale;
    const dy = (event.clientY - d.y) / scale;
    if (d.corner) movePlacing(resizeFromCorner(d.start, d.corner, dx, dy, d.start.aspectLock && !event.shiftKey));
    else movePlacing({ gx: d.start.gx + Math.round(dx), gy: d.start.gy + Math.round(dy) });
  };
  const onPointerUp = (event: React.PointerEvent<HTMLElement>) => {
    if (drag.current?.pointer === event.pointerId) drag.current = null;
  };
  const handlers = { onPointerMove, onPointerUp, onPointerCancel: onPointerUp };

  return (
    <>
      <div className="pointer-events-none absolute inset-0 z-[15] overflow-hidden">
        <div
          ref={box}
          role="group"
          aria-label={t("tpl.place.box")}
          className="pointer-events-auto absolute left-0 top-0 cursor-move touch-none select-none outline outline-2 outline-primary [-webkit-touch-callout:none]"
          onPointerDown={onPointerDown}
          {...handlers}
        >
          <img
            src={image}
            alt=""
            draggable={false}
            className="pointer-events-none block size-full [image-rendering:pixelated]"
            style={{ opacity: placing.opacity }}
          />
          {CORNERS.map((corner) => (
            <button
              key={corner}
              type="button"
              // Pointer only: the exact fields are the keyboard way to resize.
              tabIndex={-1}
              aria-label={t("tpl.place.handle", { corner: t(`tpl.place.corner.${corner}`) })}
              // 44 px to grab, 14 px to see.
              className={`absolute flex size-11 touch-none items-center justify-center outline-none ${CORNER_CLASS[corner]} group`}
              data-corner={corner}
              onPointerDown={onPointerDown}
              {...handlers}
            >
              <span className="size-3.5 rounded-sm border-2 border-primary bg-white shadow-sm transition-transform duration-150 ease-out group-hover:scale-125 group-focus-visible:scale-125 group-active:scale-110" />
            </button>
          ))}
        </div>
      </div>

      <div
        role="group"
        aria-label={t("tpl.place.title")}
        data-map-panel=""
        className="pointer-events-auto absolute inset-x-3 z-30 mx-auto flex max-w-md flex-col gap-2 rounded-xl border border-border bg-background p-3 shadow-panel animate-in fade-in-0 slide-in-from-bottom-2 duration-200 ease-out motion-reduce:animate-none"
        style={{ bottom: "max(0.75rem, env(safe-area-inset-bottom))" }}
      >
        <div className="flex items-baseline justify-between gap-3">
          <p className="text-sm font-semibold">{t("tpl.place.title")}</p>
          <p className="text-xs tabular-nums text-text-muted">{t("tpl.size", { w: placing.w.toLocaleString(), h: placing.h.toLocaleString() })}</p>
        </div>
        <p className="text-xs text-text-muted">{t("tpl.place.hint")}</p>
        <label className="flex items-center gap-2 text-xs font-medium">
          <span className="shrink-0 text-text-muted">{t("tpl.opacity")}</span>
          <input
            type="range"
            min={10}
            max={100}
            step={5}
            value={Math.round(placing.opacity * 100)}
            onChange={(event) => movePlacing({ opacity: Number(event.target.value) / 100 })}
            className="h-9 min-w-0 flex-1 accent-primary max-sm:h-11"
          />
          <span className="w-9 shrink-0 text-right tabular-nums text-text-muted">{Math.round(placing.opacity * 100)}%</span>
        </label>
        {/* Inside the bar, so the fields never cover the image they move. */}
        {exact ? (
          <div id="template-exact-fields" className="border-t border-border pt-2">
            <ExactFields placing={placing} />
          </div>
        ) : null}
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            className="min-w-0 max-sm:h-11"
            aria-expanded={exact}
            aria-controls="template-exact-fields"
            onClick={() => setExact(!exact)}
          >
            <Crosshair className="size-4" aria-hidden />
            <span className="truncate">{t("tpl.place.exact")}</span>
          </Button>
          <span className="flex-1" />
          <Button variant="ghost" size="sm" className="max-sm:h-11" onClick={cancelPlacing}>
            <X className="size-4 max-sm:hidden" aria-hidden />
            {t("common.cancel")}
          </Button>
          <Button size="sm" className="max-sm:h-11" onClick={commitPlacing}>
            <Check className="size-4 max-sm:hidden" aria-hidden />
            {t("tpl.place.done")}
          </Button>
        </div>
      </div>
    </>
  );
}
