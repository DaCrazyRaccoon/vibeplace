/**
 * Panel of the activity heatmap (the layer is map/HeatmapLayer): the time
 * window, what the colours mean and how many pixels were painted. Small and
 * not modal, so painting goes on with it open.
 */
import { useEffect } from "react";
import { X } from "lucide-react";
import type { HeatmapRange } from "@/api/types";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useIsMobile } from "@/hooks/use-mobile";
import { useT, type TranslationKey } from "@/i18n";
import { cn } from "@/lib/utils";
import { roleSatisfies } from "@/lib/roles";
import { HEATMAP_COLORS, HEATMAP_RANGES, STAFF_HEATMAP_RANGES, useHeatmap } from "@/map/heatmap";
import { useAuthStore } from "@/stores/auth";
import { useTemplates } from "@/templates/store";
import { useMapUi } from "./map-ui-store";

const RANGE_LABEL: Record<HeatmapRange, TranslationKey> = {
  "1h": "heatmap.range.1h",
  "24h": "heatmap.range.24h",
  "7d": "heatmap.range.7d",
  grief: "heatmap.range.grief",
};

/**
 * On a phone: above the paint bar and left of the tool rail, like the measure
 * panel, with thumb-sized buttons. Wider screens: top right, under the Map
 * view toggles that open it.
 */
const PANEL =
  "pointer-events-auto absolute bottom-40 left-2 right-14 z-20 rounded-xl border border-border bg-surface-raised p-3 shadow-panel " +
  "sm:left-auto sm:w-64 [@media(pointer:coarse)]:[&_button]:min-h-11";
// Left of the tool rail's column: More opens upwards there.
const TOP_RIGHT = "sm:bottom-auto sm:right-16 sm:top-28";
/** The templates panel has the top right corner: beside it when there is room, else by the tool rail. */
const BESIDE_TEMPLATES = "sm:bottom-3 sm:right-16 lg:bottom-auto lg:right-[27rem] lg:top-28";

const LEGEND = `linear-gradient(to right, ${HEATMAP_COLORS[0]}66, ${HEATMAP_COLORS[1]}cc, ${HEATMAP_COLORS[2]})`;

export function HeatmapPanel() {
  const t = useT();
  const on = useHeatmap((s) => s.on);
  const range = useHeatmap((s) => s.range);
  const data = useHeatmap((s) => s.data);
  const status = useHeatmap((s) => s.status);
  const setOn = useHeatmap((s) => s.setOn);
  const setRange = useHeatmap((s) => s.setRange);
  const retry = useHeatmap((s) => s.retry);
  const isMobile = useIsMobile();
  // The measure panel (phones) and the template placement bar use the same spot.
  const measuring = useMapUi((s) => s.measureActive);
  const placing = useTemplates((s) => s.placing != null);
  const templatesOpen = useTemplates((s) => s.panelOpen);
  const isStaff = useAuthStore((s) => !!s.user && roleSatisfies(s.user.role, "moderator"));
  const ranges = isStaff ? STAFF_HEATMAP_RANGES : HEATMAP_RANGES;
  // A player who is no longer staff (or another account on this browser) falls back to painting.
  useEffect(() => {
    if (!isStaff && range === "grief") setRange("24h");
  }, [isStaff, range, setRange]);

  if (!on || placing || (isMobile && measuring)) return null;

  // The answer of another window may still be on the map; its numbers are not shown as this one's.
  const current = data?.window === range ? data : null;

  return (
    <div
      id="heatmap-panel"
      role="dialog"
      // Non-modal panel: map shortcuts keep working inside it (hotkeys.ts).
      data-map-panel=""
      aria-label={t("heatmap.title")}
      // Four choices for staff: a little wider, so none wraps.
      className={cn(PANEL, isStaff && "sm:w-72", templatesOpen ? BESIDE_TEMPLATES : TOP_RIGHT)}
    >
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">{t("heatmap.title")}</h2>
        <button
          type="button"
          onClick={() => setOn(false)}
          aria-label={t("common.close")}
          className="flex size-7 shrink-0 items-center justify-center rounded-md text-text-muted hover:bg-surface-sunken hover:text-text [@media(pointer:coarse)]:size-11"
        >
          <X className="size-4" aria-hidden />
        </button>
      </div>

      <div role="group" aria-label={t("heatmap.range")} className="mt-2 flex rounded-lg bg-surface-sunken p-0.5">
        {ranges.map((option) => (
          <button
            key={option}
            type="button"
            aria-pressed={option === range}
            onClick={() => setRange(option)}
            className={cn(
              "h-8 min-w-0 flex-1 whitespace-nowrap rounded-md px-1 text-xs font-medium outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50",
              option === range ? "bg-surface-raised text-text shadow-sm" : "text-text-muted hover:text-text",
            )}
          >
            {t(RANGE_LABEL[option])}
          </button>
        ))}
      </div>

      {/* One fixed height for every state: the panel never jumps. */}
      <div className="mt-3 flex min-h-[3.25rem] flex-col justify-center gap-2 [@media(pointer:coarse)]:min-h-[4rem]" aria-live="polite">
        {status === "error" ? (
          <div className="flex items-center justify-between gap-2">
            <p className="text-sm text-danger">{t("heatmap.error")}</p>
            <Button variant="outline" size="sm" onClick={retry}>
              {t("common.retry")}
            </Button>
          </div>
        ) : current && current.cells.length === 0 ? (
          <p className="text-sm text-text-muted">{t(range === "grief" ? "heatmap.grief.empty" : "heatmap.empty")}</p>
        ) : (
          <>
            <div className="flex items-center gap-2 text-xs text-text-muted">
              <span>{t("heatmap.less")}</span>
              <span className="h-2 flex-1 rounded-full" style={{ background: LEGEND }} aria-hidden />
              <span>{t("heatmap.more")}</span>
            </div>
            <div className="flex items-center justify-between gap-2 text-sm">
              <span className="text-text-muted">{t(range === "grief" ? "heatmap.grief.total" : "heatmap.total")}</span>
              {current ? (
                <span className="font-semibold tabular-nums">{current.total.toLocaleString()}</span>
              ) : (
                <Skeleton className="h-4 w-16" />
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
