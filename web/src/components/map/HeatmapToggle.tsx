/**
 * Activity heatmap toggle: icon-only map-control button with the other map
 * toggles. The panel it opens is HeatmapPanel.
 */
import { Flame } from "lucide-react";
import { useHeatmap } from "@/map/heatmap";
import { cn } from "@/lib/utils";
import { useT } from "@/i18n";

export function HeatmapToggle({ className }: { className?: string }) {
  const t = useT();
  const on = useHeatmap((s) => s.on);
  const setOn = useHeatmap((s) => s.setOn);
  return (
    <button
      type="button"
      onClick={() => setOn(!on)}
      aria-pressed={on}
      aria-label={t("heatmap.title")}
      title={t("heatmap.title")}
      className={cn(
        "flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border shadow-panel transition-colors",
        on
          ? "border-primary bg-map-control-bg text-primary hover:bg-surface-sunken"
          : "border-border bg-map-control-bg text-map-control-text hover:bg-surface-sunken",
        className,
      )}
    >
      <Flame className="size-5" aria-hidden />
    </button>
  );
}
