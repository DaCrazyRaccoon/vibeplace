/**
 * Region borders toggle — icon-only map-control button next to the satellite
 * toggle. Overlays the Voronoi region boundaries (RegionLinesLayer) on top of
 * whichever basemap is active; lines appear from zoom ~5.5 up.
 */
import { LandPlot, Loader2 } from "lucide-react";
import { useMapUi } from "@/components/map/map-ui-store";
import { cn } from "@/lib/utils";
import { useT } from "@/i18n";

export function RegionModeToggle({ className }: { className?: string }) {
  const t = useT();
  const on = useMapUi((s) => s.regionLines);
  const busy = useMapUi((s) => s.regionLinesBusy);
  const toggle = useMapUi((s) => s.toggleRegionLines);
  return (
    <button
      type="button"
      onClick={toggle}
      aria-pressed={on}
      aria-busy={busy}
      aria-label={t("map.regions.toggle")}
      title={on ? t("map.regions.off") : t("map.regions.on")}
      className={cn(
        "flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border shadow-panel transition-colors",
        on
          ? "border-primary bg-map-control-bg text-primary hover:bg-surface-sunken"
          : "border-border bg-map-control-bg text-map-control-text hover:bg-surface-sunken",
        className,
      )}
    >
      {busy ? <Loader2 className="size-5 animate-spin" aria-hidden /> : <LandPlot className="size-5" aria-hidden />}
    </button>
  );
}
