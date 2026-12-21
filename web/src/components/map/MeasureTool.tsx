/**
 * Area measure tool: pick two map corners → tile/pixel dimensions
 * and approximate metric + imperial area. Draws the measured rectangle on
 * the map. Staff (moderator+) additionally get "Delete pixels in area" wired
 * to POST /moderator/pixels/clear-area — deletions land in the moderation
 * recycle bin and stay restorable for the appeal window.
 */
import { useEffect, useId, useMemo, useRef, useState } from "react";
import type * as maplibregl from "maplibre-gl";
import { ChevronDown, ChevronUp, Download, History, ImagePlus, LayoutTemplate, Loader2, Trash2, X, Code2 } from "lucide-react";
import { toast } from "sonner";
import { api, MAX_RESTORE_REQUEST_AREA, SEASON, type AreaPainter } from "@/api";
import { useMap } from "@/map";
import { enableMiddleButtonPan } from "@/map/middle-pan";
import { removeStyleLayers, useStyleLayers } from "@/map/style-layers";
import { useAuthStore } from "@/stores/auth";
import { roleSatisfies } from "@/lib/roles";
import { fitsShowcase } from "@/lib/showcase";
import {
  TILE_SIZE,
  WORLD_PIXELS,
  globalPixelToLngLat,
  lngLatToPixelIndex,
  pixelRectPolygon,
} from "@/game/coords";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { AreaOutline } from "./AreaOutline";
import { AreaRollback } from "./AreaRollback";
import { RestoreRequestDialog } from "./RestoreRequestDialog";
import { ShowcaseFromArea } from "./ShowcaseFromArea";
import { useT } from "@/i18n";
import { useMapUi } from "./map-ui-store";
import { AreaTemplateError, areaFitsTemplate, downloadAreaPng, makeAreaTemplate } from "@/templates/area-template";
import { TEMPLATE_LIMITS } from "@/templates/model";
import { useTemplates } from "@/templates/store";

const SOURCE_ID = "openplace-measure";
const FILL_LAYER_ID = "openplace-measure-fill";
const LINE_LAYER_ID = "openplace-measure-line";

/** Web-Mercator metres per global pixel at the equator (world = 2,048,000 px). */
const EQUATOR_METRES_PER_PIXEL = 40075016.68557849 / 2048000;

type Corner = { globalX: number; globalY: number };

/**
 * The measured rectangle between two corners, in pixels. X takes the shorter
 * way round the world: corners on both sides of the antimeridian give a
 * narrow rectangle across it, not a band around the whole world (audit
 * B-61). x0 is the west edge; x0 + width may pass WORLD_PIXELS.
 */
function measureRect(a: Corner, b: Corner) {
  const dx = Math.abs(b.globalX - a.globalX);
  const wraps = dx > WORLD_PIXELS / 2;
  return {
    x0: wraps ? Math.max(a.globalX, b.globalX) : Math.min(a.globalX, b.globalX),
    width: wraps ? WORLD_PIXELS - dx + 1 : dx + 1,
    y0: Math.min(a.globalY, b.globalY),
    height: Math.abs(b.globalY - a.globalY) + 1,
  };
}

/** Inclusive server boxes [x0, y0, x1, y1] — two when the rectangle crosses the antimeridian. */
function serverBoxes(a: Corner, b: Corner): Array<[number, number, number, number]> {
  const { x0, width, y0, height } = measureRect(a, b);
  const x1 = x0 + width - 1;
  const y1 = y0 + height - 1;
  if (x1 < WORLD_PIXELS) return [[x0, y0, x1, y1]];
  return [
    [x0, y0, WORLD_PIXELS - 1, y1],
    [0, y0, x1 - WORLD_PIXELS, y1],
  ];
}

/** The server's limits for one box of the staff area tools (validateClearArea). */
const MAX_STAFF_AREA = 1_000_000;
const MAX_STAFF_TILE_SPAN = 4;

/** The server refuses this selection: it is asked nothing. */
function overStaffLimit(boxes: Array<[number, number, number, number]>): boolean {
  return boxes.some(([x0, y0, x1, y1]) =>
    (x1 - x0 + 1) * (y1 - y0 + 1) > MAX_STAFF_AREA
    || Math.floor(x1 / TILE_SIZE) - Math.floor(x0 / TILE_SIZE) + 1 > MAX_STAFF_TILE_SPAN
    || Math.floor(y1 / TILE_SIZE) - Math.floor(y0 / TILE_SIZE) + 1 > MAX_STAFF_TILE_SPAN);
}

/** Painter lists of several boxes as one list: a painter in both boxes is listed once, counts added. */
function mergePainters(lists: AreaPainter[][]): AreaPainter[] {
  if (lists.length === 1) return lists[0]!;
  const byUser = new Map<number, AreaPainter>();
  for (const painter of lists.flat()) {
    const seen = byUser.get(painter.userId);
    byUser.set(painter.userId, seen ? { ...seen, count: seen.count + painter.count } : painter);
  }
  return [...byUser.values()];
}

function rectangleFeature(a: Corner, b: Corner): GeoJSON.Feature {
  // Edges are not wrapped: the east edge of the last column is +180°, and
  // a rectangle across the antimeridian continues east of it.
  const { x0, width, y0, height } = measureRect(a, b);
  return {
    type: "Feature",
    properties: {},
    geometry: pixelRectPolygon(x0, y0, x0 + width, y0 + height),
  };
}

const EMPTY_RECTANGLE: GeoJSON.FeatureCollection = { type: "FeatureCollection", features: [] };
const EMPTY_SELECTION: ReadonlySet<number> = new Set<number>();
const EMPTY_PAINTERS: AreaPainter[] = [];

/**
 * The panel sits above the paint bar. On a phone it also stays left of the
 * tool rail and its controls are thumb-sized (44 px) on a touch screen.
 */
const HEADER_BUTTON =
  "flex size-7 shrink-0 items-center justify-center rounded-md text-text-muted hover:bg-surface-sunken hover:text-text [@media(pointer:coarse)]:size-11";

const PANEL =
  "pointer-events-auto absolute bottom-40 left-2 right-14 z-20 max-h-[calc(100dvh-17.5rem)] " +
  "sm:bottom-28 sm:left-1/2 sm:right-auto sm:max-h-[calc(100dvh-12rem)] sm:w-[26rem] sm:-translate-x-1/2 " +
  // The switch keeps its own size: its hit area is already 44 px.
  "[@media(pointer:coarse)]:[&_button:not([role=switch])]:min-h-11 [@media(pointer:coarse)]:[&_select]:min-h-11 " +
  "[@media(pointer:coarse)]:[&_input:not([type=checkbox])]:min-h-11 [@media(pointer:coarse)]:[&_li>label]:min-h-11";

/** A row of the "Use area" menu: thumb-sized on a phone and on any touch screen. */
const MENU_ROW = "max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11";

export function MeasureTool() {
  const t = useT();
  const { map, refreshPixelTiles } = useMap();
  const user = useAuthStore((s) => s.user);
  const active = useMapUi((s) => s.measureActive);
  const cornerA = useMapUi((s) => s.measureA);
  const cornerB = useMapUi((s) => s.measureB);
  const placeMeasureCorner = useMapUi((s) => s.placeMeasureCorner);
  /** A handle is being dragged: nothing is asked of the server until it is let go. */
  const resizing = useMapUi((s) => s.measureResizing);
  const setMeasureActive = useMapUi((s) => s.setMeasureActive);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  /** "Make template" is reading the canvas. */
  const [making, setMaking] = useState(false);
  /** "Download PNG" is reading the canvas. */
  const [saving, setSaving] = useState(false);
  /** The "Add to profile" dialog, opened from the "Use area" menu. */
  const [showcaseOpen, setShowcaseOpen] = useState(false);
  /** Minimized: only the title line shows, so the map under the panel is free. The selection and the outline stay. */
  const [minimized, setMinimized] = useState(false);
  const bodyId = useId();
  const useAreaButton = useRef<HTMLButtonElement>(null);
  const isStaff = !!user && roleSatisfies(user.role, "moderator");
  const isAdmin = !!user && roleSatisfies(user.role, "admin");
  /** Staff: painters inside the rectangle + which of them to delete. The
   *  list is keyed by the rectangle it was fetched for, so a new rectangle
   *  shows the loading text without a synchronous reset. */
  const rectKey = active && cornerA && cornerB
    ? `${cornerA.globalX},${cornerA.globalY}|${cornerB.globalX},${cornerB.globalY}`
    : null;
  const [fetched, setFetched] = useState<{ key: string; painters: AreaPainter[]; failed?: boolean } | null>(null);
  const tooLarge = !!cornerA && !!cornerB && overStaffLimit(serverBoxes(cornerA, cornerB));
  const current = rectKey !== null && fetched?.key === rectKey ? fetched : null;
  const painters = tooLarge ? EMPTY_PAINTERS : current?.painters ?? null;
  const paintersFailed = !tooLarge && !!current?.failed;
  const [selectedRaw, setSelected] = useState<Set<number>>(new Set());
  /** Raised after a rollback: the painter list counts live pixels, so it is fetched again. */
  const [reload, setReload] = useState(0);
  const selected = painters === null ? EMPTY_SELECTION : selectedRaw;

  // Staff: fetch the painter list whenever the rectangle settles.
  useEffect(() => {
    if (!isStaff || !active || !cornerA || !cornerB || rectKey === null || tooLarge || resizing) return;
    let stale = false;
    Promise.all(
      serverBoxes(cornerA, cornerB).map(([x0, y0, x1, y1]) => api.getAreaPainters(SEASON, x0, y0, x1, y1)),
    )
      .then((answers) => {
        if (stale) return;
        const list = mergePainters(answers.map((answer) => answer.painters));
        setFetched({ key: rectKey, painters: list });
        setSelected(new Set(list.map((p) => p.userId)));
      })
      .catch(() => {
        if (!stale) setFetched({ key: rectKey, painters: [], failed: true });
      });
    return () => {
      stale = true;
    };
  }, [isStaff, active, cornerA, cornerB, rectKey, reload, tooLarge, resizing]);

  const stats = useMemo(() => {
    if (!cornerA || !cornerB) return null;
    const { x0, width, y0, height } = measureRect(cornerA, cornerB);
    const center = globalPixelToLngLat(x0 + (width - 1) / 2, y0 + (height - 1) / 2);
    const metresPerPixel = EQUATOR_METRES_PER_PIXEL * Math.cos((center.lat * Math.PI) / 180);
    const areaKm2 = (width * metresPerPixel * height * metresPerPixel) / 1e6;
    const tilesX = Math.floor((x0 + width - 1) / TILE_SIZE) - Math.floor(x0 / TILE_SIZE) + 1;
    const tilesY = Math.floor((y0 + height - 1) / TILE_SIZE) - Math.floor(y0 / TILE_SIZE) + 1;
    return { width, height, tilesX, tilesY, areaKm2, areaMi2: areaKm2 * 0.386102 };
  }, [cornerA, cornerB]);
  const area = useMemo(() => (cornerA && cornerB ? measureRect(cornerA, cornerB) : null), [cornerA, cornerB]);
  /** "Add to profile" is offered to a signed-in player when every side has 16 to 512 pixels. */
  const showcaseOffered = !!user && area !== null && fitsShowcase(area);
  /** "Ask staff to restore": a signed-in player, an area that does not cross the world's edge and fits a request. */
  const restoreOffered = !!user && area !== null && area.x0 + area.width <= WORLD_PIXELS && area.width * area.height <= MAX_RESTORE_REQUEST_AREA;
  const [restoreOpen, setRestoreOpen] = useState(false);

  // Click → place corners (crosshair cursor while active).
  useEffect(() => {
    if (!map || !active) return;
    const canvas = map.getCanvas();
    canvas.style.cursor = "crosshair";
    const onClick = (event: maplibregl.MapMouseEvent) => {
      placeMeasureCorner(lngLatToPixelIndex(event.lngLat.lng, event.lngLat.lat));
    };
    map.on("click", onClick);
    // The left button places corners: the middle one moves the map.
    const stopPan = enableMiddleButtonPan(map, "crosshair");
    return () => {
      map.off("click", onClick);
      stopPan();
      canvas.style.cursor = "";
    };
  }, [map, active, placeMeasureCorner]);

  // Escape is handled by MapChrome's capture-phase listener (audit F3-10):
  // it closes the tool before PaintLayer sees the key.

  // The rectangle the source should hold right now; read by the style
  // handler so a style switch re-pushes it (audit F3-9/BUG-46).
  const rectangleRef = useRef<GeoJSON.Feature | GeoJSON.FeatureCollection>(EMPTY_RECTANGLE);
  useEffect(() => {
    rectangleRef.current = active && cornerA && cornerB ? rectangleFeature(cornerA, cornerB) : EMPTY_RECTANGLE;
  }, [active, cornerA, cornerB]);

  // Rectangle source/layers, re-added after style switches (audit S-20).
  useStyleLayers(
    map,
    (m) => {
      if (!m.getSource(SOURCE_ID)) {
        m.addSource(SOURCE_ID, {
          type: "geojson",
          data: { type: "FeatureCollection", features: [] },
        });
      }
      if (!m.getLayer(FILL_LAYER_ID)) {
        m.addLayer({
          id: FILL_LAYER_ID,
          type: "fill",
          source: SOURCE_ID,
          paint: { "fill-color": "#4169E1", "fill-opacity": 0.12 },
        });
      }
      if (!m.getLayer(LINE_LAYER_ID)) {
        m.addLayer({
          id: LINE_LAYER_ID,
          type: "line",
          source: SOURCE_ID,
          paint: { "line-color": "#4169E1", "line-width": 2, "line-dasharray": [2, 1.5] },
        });
      }
    },
    (m) => (m.getSource(SOURCE_ID) as maplibregl.GeoJSONSource | undefined)?.setData(rectangleRef.current),
  );
  useEffect(() => {
    if (!map) return;
    // Skipped when MapView already destroyed the map (page navigation).
    return () => removeStyleLayers(map, [FILL_LAYER_ID, LINE_LAYER_ID], [SOURCE_ID]);
  }, [map]);

  // Push the rectangle into the source whenever corners change.
  useEffect(() => {
    if (!map) return;
    const source = map.getSource(SOURCE_ID) as maplibregl.GeoJSONSource | undefined;
    if (!source) return;
    source.setData(active && cornerA && cornerB ? rectangleFeature(cornerA, cornerB) : EMPTY_RECTANGLE);
  }, [map, active, cornerA, cornerB]);

  if (!active) return null;

  /** The painted pixels of the rectangle become a template that sits on it. */
  const makeTemplate = () => {
    if (!cornerA || !cornerB) return;
    const rect = measureRect(cornerA, cornerB);
    const tooLarge = () => toast.error(t("measure.template.tooLarge", { max: TEMPLATE_LIMITS.maxSide.toLocaleString() }));
    if (!areaFitsTemplate(rect)) return tooLarge();
    setMaking(true);
    makeAreaTemplate(rect, (position) => t("measure.template.name", { position }))
      .then((template) => {
        toast.success(t("measure.template.done", { name: template.name }));
        setMeasureActive(false);
        const templates = useTemplates.getState();
        templates.setExpanded(template.id);
        templates.setPanelOpen(true);
      })
      .catch((error: unknown) => {
        if (error instanceof AreaTemplateError && error.reason === "tooLarge") tooLarge();
        else toast.error(t(error instanceof AreaTemplateError ? "measure.template.empty" : "measure.template.error"));
      })
      .finally(() => setMaking(false));
  };

  /** The rectangle as a PNG file: one image pixel per canvas pixel, unpainted pixels transparent. */
  const downloadPng = () => {
    if (!cornerA || !cornerB) return;
    const rect = measureRect(cornerA, cornerB);
    const tooLarge = () => toast.error(t("measure.download.tooLarge", { max: TEMPLATE_LIMITS.maxSide.toLocaleString() }));
    if (!areaFitsTemplate(rect)) return tooLarge();
    setSaving(true);
    downloadAreaPng(rect)
      .then((name) => toast.success(t("measure.download.done", { name })))
      .catch((error: unknown) => {
        if (error instanceof AreaTemplateError && error.reason === "tooLarge") tooLarge();
        else toast.error(t(error instanceof AreaTemplateError ? "measure.template.empty" : "measure.template.error"));
      })
      .finally(() => setSaving(false));
  };

  /** "Make template" or "Download PNG" is reading the canvas: the menu button shows it. */
  const working = making || saving;

  const allSelected = painters !== null && selected.size === painters.length;
  /** Live pixels the current selection would delete. */
  const selectedCount = painters?.reduce((sum, p) => sum + (selected.has(p.userId) ? p.count : 0), 0) ?? 0;

  const clearArea = () => {
    if (!cornerA || !cornerB) return;
    setBusy(true);
    // Omit the filter when everyone is selected — plain full-area clear.
    const userIds = allSelected || painters === null ? undefined : [...selected];
    let clearedSome = false;
    // One request per box, in turn (two across the antimeridian).
    serverBoxes(cornerA, cornerB)
      .reduce<Promise<number>>(
        (total, [x0, y0, x1, y1]) =>
          total.then(async (sum) => {
            const { cleared } = await api.clearPixelArea(SEASON, x0, y0, x1, y1, userIds);
            clearedSome = true;
            return sum + cleared;
          }),
        Promise.resolve(0),
      )
      .then((cleared) => {
        toast.success(t("measure.admin.clear.success", { count: cleared }));
        refreshPixelTiles();
        setConfirmOpen(false);
        setFetched(null);
        setSelected(new Set());
        useMapUi.getState().clearMeasure();
      })
      .catch(() => {
        toast.error(t("measure.admin.clear.error"));
        // The first box may have landed before the second failed.
        if (clearedSome) refreshPixelTiles();
      })
      .finally(() => setBusy(false));
  };

  return (
    <div
      role="status"
      aria-live="polite"
      className={
        PANEL +
        " overflow-y-auto overscroll-contain rounded-xl border border-border bg-surface-raised p-3 shadow-panel" +
        (minimized ? " sm:w-auto sm:min-w-64" : "")
      }
    >
      <div className={"flex justify-between gap-2 " + (minimized ? "items-center" : "items-start")}>
        <h2 className="min-w-0 text-sm font-semibold">
          {t("measure.title")}
          {minimized && stats ? (
            <span className="ml-2 font-normal tabular-nums text-text-muted">
              {t("measure.dimensions", { width: stats.width, height: stats.height })}
            </span>
          ) : null}
        </h2>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => setMinimized((value) => !value)}
            aria-label={t(minimized ? "measure.expand" : "measure.minimize")}
            aria-expanded={!minimized}
            aria-controls={bodyId}
            className={HEADER_BUTTON}
          >
            {minimized ? <ChevronUp className="size-4" aria-hidden /> : <ChevronDown className="size-4" aria-hidden />}
          </button>
          <button type="button" onClick={() => setMeasureActive(false)} aria-label={t("common.close")} className={HEADER_BUTTON}>
            <X className="size-4" aria-hidden />
          </button>
        </div>
      </div>

      {/* Hidden, not removed: the painter choice, the outline and an open menu's state survive. */}
      <div id={bodyId} hidden={minimized}>
      {!cornerA ? (
        <p className="mt-1 text-sm text-text-muted">{t("measure.pickFirst")}</p>
      ) : !cornerB ? (
        <p className="mt-1 text-sm text-text-muted">{t("measure.pickSecond")}</p>
      ) : stats ? (
        <div className="mt-2 space-y-2">
          <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-sm">
            <span className="font-semibold tabular-nums">
              {t("measure.dimensions", { width: stats.width, height: stats.height })}
            </span>
            <span className="text-text-muted">
              {t("measure.tiles", { tilesX: stats.tilesX, tilesY: stats.tilesY })}
            </span>
            <span className="col-span-2">
              {t("measure.area.metric", { value: stats.areaKm2.toLocaleString(undefined, { maximumFractionDigits: 2 }) })}
              <span className="text-text-muted">
                {" · "}
                {t("measure.area.imperial", { value: stats.areaMi2.toLocaleString(undefined, { maximumFractionDigits: 2 }) })}
              </span>
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" className="max-sm:h-11" onClick={() => useMapUi.getState().clearMeasure()}>
              <span>
                {t("measure.clear")}{" "}
                {/* No Esc key on a touch screen. */}
                <span className="[@media(pointer:coarse)]:hidden">{t("measure.clear.key")}</span>
              </span>
            </Button>
            {/* One menu for what the area can become, on the line of Clear: the panel is a line shorter. */}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button ref={useAreaButton} variant="outline" size="sm" className="touch-manipulation select-none max-sm:h-11" aria-busy={working}>
                  {t("measure.use")}
                  {working ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <ChevronDown className="size-4" aria-hidden />}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent side="top" align="start" className="min-w-44">
                <DropdownMenuItem className={MENU_ROW} disabled={making} onSelect={makeTemplate}>
                  <LayoutTemplate aria-hidden />
                  {t("measure.template")}
                </DropdownMenuItem>
                <DropdownMenuItem className={MENU_ROW} disabled={saving} onSelect={downloadPng}>
                  <Download aria-hidden />
                  {t("measure.download")}
                </DropdownMenuItem>
                {area ? (
                  <DropdownMenuItem
                    className={MENU_ROW}
                    onSelect={() => {
                      void navigator.clipboard
                        .writeText(embedCode(area, t("embed.label")))
                        .then(() => toast.success(t("measure.embed.copied")))
                        .catch(() => toast.error(t("common.error.title")));
                    }}
                  >
                    <Code2 aria-hidden />
                    {t("measure.embed")}
                  </DropdownMenuItem>
                ) : null}
                {showcaseOffered ? (
                  <DropdownMenuItem className={MENU_ROW} onSelect={() => setShowcaseOpen(true)}>
                    <ImagePlus aria-hidden />
                    {t("showcase.add")}
                  </DropdownMenuItem>
                ) : null}
                {restoreOffered ? (
                  <DropdownMenuItem className={MENU_ROW} onSelect={() => setRestoreOpen(true)}>
                    <History aria-hidden />
                    {t("restoreRequest.open")}
                  </DropdownMenuItem>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
            {area && restoreOffered ? (
              <RestoreRequestDialog
                rect={area}
                open={restoreOpen}
                onOpenChange={setRestoreOpen}
                onCloseAutoFocus={(event) => {
                  event.preventDefault();
                  useAreaButton.current?.focus();
                }}
              />
            ) : null}
            {area ? (
              <ShowcaseFromArea
                rect={area}
                open={showcaseOpen}
                onOpenChange={setShowcaseOpen}
                onCloseAutoFocus={(event) => {
                  event.preventDefault();
                  useAreaButton.current?.focus();
                }}
              />
            ) : null}
          </div>

          {/* Staff: who painted here + selective deletion (recycle bin). */}
          {isStaff ? (
            <div className="space-y-2 border-t border-border pt-2">
              <AreaOutline
                title={t("measure.painters.title")}
                boxes={cornerA && cornerB && !resizing ? serverBoxes(cornerA, cornerB) : []}
                painters={painters}
                selected={selected}
              />
              {painters === null ? (
                <p className="text-xs text-text-muted">{t("measure.painters.loading")}</p>
              ) : tooLarge ? (
                <p className="text-xs text-text-muted" role="status">
                  {t("measure.painters.tooLarge", { max: MAX_STAFF_AREA.toLocaleString() })}
                </p>
              ) : paintersFailed ? (
                <div className="flex items-center justify-between gap-2" role="alert">
                  <p className="text-xs text-danger">{t("measure.painters.failed")}</p>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setFetched(null);
                      setReload((n) => n + 1);
                    }}
                  >
                    {t("common.retry")}
                  </Button>
                </div>
              ) : painters.length === 0 ? (
                <p className="text-xs text-text-muted">{t("measure.painters.none")}</p>
              ) : (
                <ul className="max-h-36 space-y-1 overflow-y-auto pr-1">
                  {painters.map((painter) => (
                    <li key={painter.userId}>
                      <label className="flex cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 text-sm hover:bg-surface-sunken">
                        <input
                          type="checkbox"
                          className="accent-primary"
                          checked={selected.has(painter.userId)}
                          onChange={(e) => {
                            setSelected((prev) => {
                              const next = new Set(prev);
                              if (e.target.checked) next.add(painter.userId);
                              else next.delete(painter.userId);
                              return next;
                            });
                          }}
                        />
                        <span className="min-w-0 flex-1 truncate">
                          {painter.name}
                          <span className="text-xs text-text-muted"> #{painter.userId}</span>
                          {painter.banned ? (
                            <span className="ml-1 text-xs text-danger">{t("measure.painters.banned")}</span>
                          ) : null}
                        </span>
                        <span className="tabular-nums text-xs text-text-muted">
                          {t("common.pixelCount", { count: painter.count.toLocaleString() })}
                        </span>
                      </label>
                    </li>
                  ))}
                </ul>
              )}
              <Button
                variant="destructive"
                size="sm"
                className="w-full"
                disabled={painters === null || painters.length === 0 || selected.size === 0 || busy}
                onClick={() => setConfirmOpen(true)}
                title={t("measure.admin.clear")}
              >
                <Trash2 className="size-4" aria-hidden />
                <span className="ml-1.5">
                  {allSelected
                    ? t("measure.admin.clear")
                    : t("measure.admin.clear.selected", { users: selected.size })}
                </span>
              </Button>
              {isAdmin && cornerA && cornerB ? (
                <AreaRollback
                  key={rectKey}
                  season={SEASON}
                  boxes={serverBoxes(cornerA, cornerB)}
                  painters={painters ?? []}
                  onDone={() => {
                    refreshPixelTiles();
                    setReload((n) => n + 1);
                  }}
                />
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
      </div>

      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        destructive
        busy={busy}
        title={t("measure.admin.clear.confirm.title", { count: selectedCount })}
        description={
          stats
            ? allSelected
              ? t("measure.admin.clear.confirm.body", { width: stats.width, height: stats.height })
              : t("measure.admin.clear.confirm.selectedBody", {
                  users: selected.size,
                  count: selectedCount,
                })
            : undefined
        }
        confirmLabel={t("measure.admin.clear")}
        cancelLabel={t("common.cancel")}
        onConfirm={clearArea}
      />
    </div>
  );
}

/** The iframe the embed code asks for. */
const EMBED_W = 600;
const EMBED_H = 400;

/** An iframe of /embed centred on the area, zoomed so the area fills most of it. */
// eslint-disable-next-line react-refresh/only-export-components -- exported for unit tests
export function embedCode(area: { x0: number; y0: number; width: number; height: number }, title: string): string {
  const center = globalPixelToLngLat(area.x0 + (area.width - 1) / 2, area.y0 + (area.height - 1) / 2);
  // At zoom z the world is 512 * 2^z CSS pixels wide.
  const fit = Math.min((EMBED_W * 0.8) / area.width, (EMBED_H * 0.8) / area.height);
  const zoom = Math.min(20, Math.max(4, Math.log2((fit * WORLD_PIXELS) / 512)));
  const src = `${window.location.origin}/embed?lat=${center.lat.toFixed(5)}&lng=${center.lng.toFixed(5)}&zoom=${zoom.toFixed(2)}`;
  const safeTitle = title.replace(/"/g, "&quot;");
  return `<iframe src="${src}" width="${EMBED_W}" height="${EMBED_H}" style="border:0" loading="lazy" title="${safeTitle}"></iframe>`;
}
