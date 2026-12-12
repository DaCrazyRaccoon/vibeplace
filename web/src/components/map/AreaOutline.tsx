/**
 * Staff part of the select area tool: the header of the painter list with the
 * "Outline their pixels" switch, and the map outline it controls
 * (src/map/area-outline-layer.ts). The outline marks the pixels of the ticked
 * painters inside the rectangle.
 *
 * One request covers every ticked painter. While the answer is complete,
 * ticking and unticking only filters it; an answer the server cut short is
 * asked again for the painters that are ticked now.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { api, AREA_PIXELS_CAP, AREA_PIXELS_MAX_USERS, SEASON, type AreaPainter } from "@/api";
import { useMap } from "@/map";
import { AreaOutlineLayer, tickedPixels, type OutlinePart } from "@/map/area-outline-layer";
import { isMapUsable } from "@/map/map-utils";
import { PAINT_PREVIEW_LAYER_ID } from "@/map/paint-preview-layer";
import { removeStyleLayers, watchStyleLayers } from "@/map/style-layers";
import { Switch } from "@/components/ui/switch";
import { useT } from "@/i18n";

export const AREA_OUTLINE_LAYER_ID = "openplace-area-outline";
/** Session memory of the switch: "0" when the staff member turned the outline off. */
export const AREA_OUTLINE_PREF_KEY = "openplace:measure:outline";

function readPref(): boolean {
  try {
    return window.sessionStorage.getItem(AREA_OUTLINE_PREF_KEY) !== "0";
  } catch {
    return true;
  }
}

interface Answer {
  /** The painter list and the ids the answer was asked for. */
  painters: AreaPainter[];
  idsKey: string;
  ids: ReadonlySet<number>;
  parts: OutlinePart[];
  count: number;
  truncated: boolean;
}

const NO_PIXELS = new Int32Array(0);

export function AreaOutline({
  title,
  boxes,
  painters,
  selected,
}: {
  /** The heading of the painter list; the switch sits on its line. */
  title: ReactNode;
  /** Inclusive server boxes [x0, y0, x1, y1] of the rectangle. */
  boxes: Array<[number, number, number, number]>;
  /** The painters of the rectangle; null while they load. A new array is a new fetch. */
  painters: AreaPainter[] | null;
  selected: ReadonlySet<number>;
}) {
  const t = useT();
  const { map } = useMap();
  const [on, setOn] = useState(readPref);
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [failed, setFailed] = useState<{ painters: AreaPainter[]; idsKey: string } | null>(null);
  const boxesRef = useRef(boxes);
  useEffect(() => {
    boxesRef.current = boxes;
  });

  /** Ticked painters, most pixels first; the server takes a bounded list. */
  const ticked = useMemo(
    () =>
      (painters ?? [])
        .filter((painter) => selected.has(painter.userId))
        .sort((a, b) => b.count - a.count),
    [painters, selected],
  );
  const idsKey = useMemo(
    () => ticked.slice(0, AREA_PIXELS_MAX_USERS).map((painter) => painter.userId).join(","),
    [ticked],
  );
  const current = answer !== null && answer.painters === painters ? answer : null;
  /** The answer in hand shows the ticked painters in full, or is the one asked for them. */
  const covered =
    current !== null &&
    (current.idsKey === idsKey || (!current.truncated && ticked.every((painter) => current.ids.has(painter.userId))));
  const failedNow = failed !== null && failed.painters === painters && failed.idsKey === idsKey;
  const wanted = on && painters !== null && idsKey !== "";
  const loading = wanted && !covered && !failedNow;

  useEffect(() => {
    if (!loading || painters === null) return;
    let stale = false;
    const ids = idsKey.split(",").map(Number);
    Promise.all(
      boxesRef.current.map(async ([x0, y0, x1, y1]) => ({
        x0,
        y0,
        pixels: await api.getAreaPixels(SEASON, x0, y0, x1, y1, ids),
      })),
    )
      .then((parts) => {
        if (stale) return;
        setAnswer({
          painters,
          idsKey,
          ids: new Set(ids),
          parts,
          count: parts.reduce((sum, part) => sum + part.pixels.count, 0),
          truncated: parts.some((part) => part.pixels.truncated),
        });
      })
      .catch(() => {
        if (!stale) setFailed({ painters, idsKey });
      });
    return () => {
      stale = true;
    };
  }, [loading, painters, idsKey]);

  const pixels = useMemo(
    () => (on && current ? tickedPixels(current.parts, selected) : NO_PIXELS),
    [on, current, selected],
  );

  // The layer, under the paint preview, kept across style swaps. Removing it
  // frees its GL objects (AreaOutlineLayer.onRemove).
  const layerRef = useRef<AreaOutlineLayer | null>(null);
  useEffect(() => {
    if (!map || !on) return;
    const layer = new AreaOutlineLayer(AREA_OUTLINE_LAYER_ID);
    layerRef.current = layer;
    const unwatch = watchStyleLayers(map, () => {
      if (map.getLayer(AREA_OUTLINE_LAYER_ID)) return;
      map.addLayer(layer, map.getLayer(PAINT_PREVIEW_LAYER_ID) ? PAINT_PREVIEW_LAYER_ID : undefined);
    });
    return () => {
      unwatch();
      layerRef.current = null;
      // Skipped when MapView already destroyed the map (page navigation).
      removeStyleLayers(map, [AREA_OUTLINE_LAYER_ID], []);
    };
  }, [map, on]);
  useEffect(() => {
    if (!map || !layerRef.current) return;
    layerRef.current.setPixels(pixels);
    if (isMapUsable(map)) map.triggerRepaint();
  }, [map, on, pixels]);

  const toggle = (next: boolean) => {
    setOn(next);
    setFailed(null);
    try {
      window.sessionStorage.setItem(AREA_OUTLINE_PREF_KEY, next ? "1" : "0");
    } catch {
      // Private mode: the switch still works for this visit.
    }
  };

  /** Known before the pixels arrive, so the line comes with the painter list. */
  const tickedCount = ticked.reduce((sum, painter) => sum + painter.count, 0);
  const cut =
    on &&
    (covered && current
      ? current.truncated
      : ticked.length > AREA_PIXELS_MAX_USERS || (boxes.length === 1 && tickedCount > AREA_PIXELS_CAP));
  const shown = covered && current ? current.count : AREA_PIXELS_CAP;

  return (
    <>
      <div className="flex items-center gap-2">
        <h3 className="min-w-0 flex-1 truncate text-xs font-semibold text-text-muted">{title}</h3>
        <Loader2
          className={"size-3.5 shrink-0 animate-spin text-text-muted" + (loading ? "" : " invisible")}
          aria-hidden
        />
        <label htmlFor="measure-outline-switch" className="cursor-pointer text-xs text-text-muted">
          {failedNow && on ? t("measure.outline.error") : t("measure.outline.label")}
        </label>
        <Switch
          id="measure-outline-switch"
          label={t("measure.outline.label")}
          checked={on}
          onCheckedChange={toggle}
        />
      </div>
      {cut ? (
        <p className="text-xs text-text-muted">
          {t("measure.outline.truncated", { count: shown.toLocaleString() })}
        </p>
      ) : null}
    </>
  );
}
