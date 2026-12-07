/**
 * BrushSizePicker: one button that shows the brush size in use and opens the
 * three sizes. A size the player's level does not allow yet shows its level
 * and cannot be picked (map/brush.ts holds the rule).
 */
import { useState, type KeyboardEvent } from "react";
import { Lock } from "lucide-react";
import { BRUSH_SIZES, effectiveBrushSize, maxBrushSize, useBrush, type BrushSize } from "@/map/brush";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { useT } from "@/i18n";

/** A faint 5×5 grid in a 16 px box with one solid square in its centre: the size×size block. */
function BrushGlyph({ size }: { size: BrushSize }) {
  const reach = (size - 1) / 2;
  const cells = [];
  for (let y = 0; y < 5; y++) {
    for (let x = 0; x < 5; x++) {
      if (Math.abs(x - 2) <= reach && Math.abs(y - 2) <= reach) continue;
      cells.push(<rect key={`${x}-${y}`} x={1 + x * 3} y={1 + y * 3} width={2} height={2} opacity={0.35} />);
    }
  }
  const from = 1 + (2 - reach) * 3;
  cells.push(<rect key="block" x={from} y={from} width={size * 3 - 1} height={size * 3 - 1} />);
  return (
    <svg viewBox="0 0 16 16" className="size-4 fill-current" aria-hidden>
      {cells}
    </svg>
  );
}

interface BrushSizePickerProps {
  pixelsPainted: number;
  className?: string;
}

export function BrushSizePicker({ pixelsPainted, className }: BrushSizePickerProps) {
  const t = useT();
  const picked = useBrush((s) => s.size);
  const setSize = useBrush((s) => s.setSize);
  const [open, setOpen] = useState(false);
  const size = effectiveBrushSize(picked, pixelsPainted);
  const max = maxBrushSize(pixelsPainted);
  const label = t("paint.brush", { size });
  const unlocked = BRUSH_SIZES.filter((brush) => brush.size <= max);

  /** Arrow keys move the pick among the unlocked sizes, as in any radio group. */
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const at = unlocked.findIndex((brush) => brush.size === size);
    const to =
      event.key === "ArrowRight" || event.key === "ArrowDown"
        ? (at + 1) % unlocked.length
        : event.key === "ArrowLeft" || event.key === "ArrowUp"
          ? (at - 1 + unlocked.length) % unlocked.length
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? unlocked.length - 1
              : -1;
    if (to < 0) return;
    event.preventDefault();
    const next = unlocked[to]!.size;
    setSize(next);
    event.currentTarget.querySelector<HTMLElement>(`[data-size="${next}"]`)?.focus();
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          size="icon"
          className={className}
          aria-label={label}
          title={label}
        >
          <BrushGlyph size={size} />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="start"
        className="w-auto p-1.5"
        data-map-panel=""
        aria-label={t("paint.brush.group")}
        // Focus starts on the size in use, not on the first one.
        onOpenAutoFocus={(event) => {
          const current = (event.currentTarget as HTMLElement).querySelector<HTMLElement>('[aria-checked="true"]');
          if (!current) return;
          event.preventDefault();
          current.focus();
        }}
      >
        <div role="radiogroup" aria-label={t("paint.brush.group")} className="flex gap-1.5" onKeyDown={onKeyDown}>
          {BRUSH_SIZES.map((brush) => {
            const locked = brush.size > max;
            const active = brush.size === size;
            return (
              <button
                key={brush.size}
                type="button"
                role="radio"
                aria-checked={active}
                data-size={brush.size}
                // One Tab stop for the group: the size in use.
                tabIndex={active ? 0 : -1}
                disabled={locked}
                onClick={() => {
                  setSize(brush.size);
                  setOpen(false);
                }}
                className={cn(
                  "flex min-h-14 w-[4.5rem] touch-manipulation select-none flex-col items-center justify-center gap-1 rounded-lg border px-2 py-1.5 text-xs transition-[color,background-color,border-color,box-shadow,transform,filter] duration-150 ease-out active:scale-[0.97]",
                  active
                    ? "border-primary bg-primary text-primary-foreground"
                    : "border-border bg-surface-raised [@media(hover:hover)]:enabled:hover:bg-surface-sunken",
                  locked && "cursor-not-allowed",
                )}
              >
                <span className={cn(locked && "opacity-50")}>
                  <BrushGlyph size={brush.size} />
                </span>
                <span className={cn("font-semibold tabular-nums", locked && "opacity-50")}>{t("paint.brush.size", { size: brush.size })}</span>
                {locked ? (
                  <span className="flex items-center gap-0.5 whitespace-nowrap">
                    <Lock className="size-3" aria-hidden />
                    {t("paint.brush.level", { level: brush.level })}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
      </PopoverContent>
    </Popover>
  );
}
