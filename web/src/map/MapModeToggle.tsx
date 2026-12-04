/**
 * Vector / satellite mode toggle — icon-only map-control button, placed next
 * to the random-pixel (dice) button in the search row.
 * Consumes the MapProvider contract.
 */
import { Map as MapIcon, Satellite } from "lucide-react";
import { useMap } from "./MapProvider";
import { cn } from "@/lib/utils";
import { useT } from "@/i18n";

export function MapModeToggle({ className }: { className?: string }) {
  const { mode, setMode } = useMap();
  const t = useT();
  const satellite = mode === "satellite";
  return (
    <button
      type="button"
      onClick={() => setMode(satellite ? "vector" : "satellite")}
      aria-pressed={satellite}
      aria-label={t("map.layers.toggle")}
      title={satellite ? t("map.mode.vector") : t("map.mode.satellite")}
      className={cn(
        "flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-border bg-map-control-bg text-map-control-text shadow-panel transition-colors hover:bg-surface-sunken",
        className,
      )}
    >
      {satellite ? <MapIcon className="size-5" aria-hidden /> : <Satellite className="size-5" aria-hidden />}
    </button>
  );
}
