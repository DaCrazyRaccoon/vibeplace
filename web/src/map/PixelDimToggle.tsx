/**
 * Art-opacity toggle — icon-only map-control button next to the region
 * borders toggle. Dims the painted-pixel layer to 20% (legacy frontend's
 * "Toggle art opacity") so the basemap underneath stays readable.
 */
import { Blend } from "lucide-react";
import { useMapUi } from "@/components/map/map-ui-store";
import { cn } from "@/lib/utils";
import { useT } from "@/i18n";

export function PixelDimToggle({ className }: { className?: string }) {
  const t = useT();
  const on = useMapUi((s) => s.pixelsDimmed);
  const toggle = useMapUi((s) => s.togglePixelsDimmed);
  return (
    <button
      type="button"
      onClick={toggle}
      aria-pressed={on}
      aria-label={t("map.dim.toggle")}
      title={on ? t("map.dim.off") : t("map.dim.on")}
      className={cn(
        "flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border shadow-panel transition-colors",
        on
          ? "border-primary bg-map-control-bg text-primary hover:bg-surface-sunken"
          : "border-border bg-map-control-bg text-map-control-text hover:bg-surface-sunken",
        className,
      )}
    >
      <Blend className="size-5" aria-hidden />
    </button>
  );
}
