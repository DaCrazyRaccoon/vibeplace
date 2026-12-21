/**
 * Optional colour limit of a classic, treasure, King of the hill or blind
 * event: only the picked colours can be painted in its area (owned or not).
 * Empty means every colour, as before.
 */
import { Check, Shuffle, X } from "lucide-react";
import { MAX_EVENT_COLORS } from "@/api/types";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { PALETTE } from "@/game/palette";
import { useT } from "@/i18n";
import { cn } from "@/lib/utils";

/** How many colours "Pick at random" draws. */
const RANDOM_COUNT = 4;

/** Colours a player could paint (not the eraser, not a retired one). */
function pickable(): number[] {
  return PALETTE.filter((color) => color.index > 0 && color.enabled !== false).map((color) => color.index);
}

export function randomColors(count: number, random: () => number = Math.random): number[] {
  const pool = pickable();
  const picked: number[] = [];
  while (picked.length < count && pool.length > 0) {
    picked.push(pool.splice(Math.floor(random() * pool.length), 1)[0]!);
  }
  return picked.sort((a, b) => a - b);
}

export function EventColorsField({ value, onChange }: { value: number[]; onChange: (next: number[]) => void }) {
  const t = useT();
  const full = value.length >= MAX_EVENT_COLORS;
  const toggle = (index: number) => {
    if (value.includes(index)) onChange(value.filter((id) => id !== index));
    else if (!full) onChange([...value, index].sort((a, b) => a - b));
  };
  return (
    <fieldset className="flex flex-col gap-1.5">
      <legend className="contents">
        <Label asChild>
          <span>{t("admin.events.colors.title")}</span>
        </Label>
      </legend>
      <p className="text-xs text-text-muted">
        {value.length === 0 ? t("admin.events.colors.any") : t("admin.events.colors.some", { count: value.length, max: MAX_EVENT_COLORS })}
      </p>
      <div className="flex flex-wrap gap-1" role="group" aria-label={t("admin.events.colors.title")}>
        {pickable().map((index) => {
          const color = PALETTE[index]!;
          const on = value.includes(index);
          return (
            <button
              key={index}
              type="button"
              aria-pressed={on}
              aria-label={color.name}
              title={color.name}
              disabled={!on && full}
              onClick={() => toggle(index)}
              className={cn(
                "flex size-6 touch-manipulation items-center justify-center rounded border border-border transition-[box-shadow,opacity] disabled:opacity-30 max-sm:size-8",
                on && "ring-2 ring-primary ring-offset-1 ring-offset-surface",
                // Once some are picked, the rest step back so the pick reads at a glance.
                !on && value.length > 0 && "opacity-40 hover:opacity-100 focus-visible:opacity-100",
              )}
              style={{ backgroundColor: color.hex }}
            >
              {on ? <Check className="size-4 text-white [filter:drop-shadow(0_0_1px_#000)_drop-shadow(0_0_1px_#000)]" strokeWidth={3} aria-hidden /> : null}
            </button>
          );
        })}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" size="sm" className="touch-manipulation select-none max-sm:h-11" onClick={() => onChange(randomColors(RANDOM_COUNT))}>
          <Shuffle className="size-4" aria-hidden />
          <span className="ml-1.5">{t("admin.events.colors.random", { count: RANDOM_COUNT })}</span>
        </Button>
        {value.length > 0 ? (
          <Button type="button" variant="ghost" size="sm" className="touch-manipulation select-none max-sm:h-11" onClick={() => onChange([])}>
            <X className="size-4" aria-hidden />
            <span className="ml-1.5">{t("admin.events.colors.clear")}</span>
          </Button>
        ) : null}
      </div>
    </fieldset>
  );
}
