/**
 * Tile edges toggle: shows the borders of the 1000 x 1000 pixel tiles
 * (TileGridLayer), next to the art opacity toggle.
 */
import { Grid3x3 } from "lucide-react";
import { useMapUi } from "@/components/map/map-ui-store";
import { cn } from "@/lib/utils";
import { useT } from "@/i18n";

export function TileGridToggle({ className }: { className?: string }) {
  const t = useT();
  const on = useMapUi((s) => s.tileGrid);
  const toggle = useMapUi((s) => s.toggleTileGrid);
  return (
    <button
      type="button"
      onClick={toggle}
      aria-pressed={on}
      aria-label={t("map.tiles.toggle")}
      title={on ? t("map.tiles.off") : t("map.tiles.on")}
      className={cn(
        "flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border shadow-panel transition-colors",
        on
          ? "border-primary bg-map-control-bg text-primary hover:bg-surface-sunken"
          : "border-border bg-map-control-bg text-map-control-text hover:bg-surface-sunken",
        className,
      )}
    >
      <Grid3x3 className="size-5" aria-hidden />
    </button>
  );
}
