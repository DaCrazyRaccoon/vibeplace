/**
 * Map style picker: one map-control button in the map options that opens the
 * base styles (map-style.ts). "Auto" follows the UI theme.
 */
import { SwatchBook } from "lucide-react";
import { MAP_STYLE_CHOICES, useMapStyle, type MapStyleChoice } from "./map-style";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { useT, type TranslationKey } from "@/i18n";

const LABELS: Record<MapStyleChoice, TranslationKey> = {
  auto: "mapx.style.auto",
  light: "mapx.style.light",
  dark: "mapx.style.dark",
  bright: "mapx.style.bright",
  positron: "mapx.style.positron",
  night: "mapx.style.night",
};

export function MapStylePicker({ className }: { className?: string }) {
  const t = useT();
  const choice = useMapStyle((s) => s.choice);
  const setChoice = useMapStyle((s) => s.setChoice);
  const pinned = choice !== "auto";
  const label = t("mapx.style.current", { style: t(LABELS[choice]) });
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={label}
          title={label}
          className={cn(
            "flex h-10 w-10 shrink-0 touch-manipulation select-none items-center justify-center rounded-xl border bg-map-control-bg shadow-panel transition-colors hover:bg-surface-sunken data-[state=open]:border-primary data-[state=open]:bg-surface-sunken",
            pinned ? "border-primary text-primary" : "border-border text-map-control-text",
            className,
          )}
        >
          <SwatchBook className="size-5" aria-hidden />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" collisionPadding={8} className="min-w-40 max-w-[min(18rem,calc(100vw-1rem))]">
        <DropdownMenuLabel>{t("mapx.style")}</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={choice} onValueChange={(value) => setChoice(value as MapStyleChoice)}>
          {MAP_STYLE_CHOICES.map((id) => (
            <DropdownMenuRadioItem key={id} value={id} className="max-sm:min-h-11">
              <span className="min-w-0 break-words">{t(LABELS[id])}</span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
