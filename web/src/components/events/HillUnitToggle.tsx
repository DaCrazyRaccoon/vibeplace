/** Points or pixels for the King of the hill lists: one choice for the panel and its leaderboard. */
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useT } from "@/i18n";
import { useHillUnit, type HillUnit } from "@/map/hill-unit";

export function HillUnitToggle() {
  const t = useT();
  const unit = useHillUnit((state) => state.unit);
  const setUnit = useHillUnit((state) => state.setUnit);
  return (
    <ToggleGroup
      type="single"
      value={unit}
      onValueChange={(value) => value && setUnit(value as HillUnit)}
      aria-label={t("event.hill.unit")}
      variant="outline"
      size="sm"
      className="shrink-0"
    >
      <ToggleGroupItem value="points" className="h-7 px-2 text-xs max-sm:h-9">
        {t("event.hill.unit.points")}
      </ToggleGroupItem>
      <ToggleGroupItem value="pixels" className="h-7 px-2 text-xs max-sm:h-9">
        {t("event.hill.unit.pixels")}
      </ToggleGroupItem>
    </ToggleGroup>
  );
}
