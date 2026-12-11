/**
 * ShapeTools: the rectangle and ellipse tools of the paint toolbar and their
 * shared "filled" choice. Desktop shows three buttons (R, O and F); a phone
 * has no room for them, so one button opens the three as a small panel.
 * Below the unlock level the buttons sit dimmed with a lock, like the line
 * tool, and say the level when pressed.
 */
import { useState, type ReactNode } from "react";
import { Circle, Lock, Shapes, Square } from "lucide-react";
import { toast } from "sonner";
import { toggleShapeTool, usePaintQueue } from "@/map";
import type { ShapeKind } from "@/map/shapes";
import { SHAPE_TOOL_LEVEL } from "@/game/tool-unlocks";
import { useMapUi } from "@/components/map/map-ui-store";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { useT, type TranslationKey } from "@/i18n";

const SHAPES: ReadonlyArray<{ kind: ShapeKind; label: TranslationKey; on: TranslationKey; name: TranslationKey; icon: typeof Square }> = [
  { kind: "rect", label: "paint.rect", on: "paint.rect.on", name: "paint.rect.name", icon: Square },
  { kind: "ellipse", label: "paint.ellipse", on: "paint.ellipse.on", name: "paint.ellipse.name", icon: Circle },
];

const LOCK = (
  <Lock className="absolute -bottom-0.5 -right-0.5 size-3 rounded-full bg-surface-raised p-px text-text-muted" aria-hidden />
);

/** The "filled" option while on. */
const FILL_ON = "border-primary text-primary hover:text-primary dark:border-primary";

/** A square that is an outline or solid: the "filled" choice. */
function FillGlyph({ filled }: { filled: boolean }) {
  return (
    <svg viewBox="0 0 16 16" className="size-4" aria-hidden>
      <rect x={2.5} y={2.5} width={11} height={11} rx={1.5} fill={filled ? "currentColor" : "none"} stroke="currentColor" strokeWidth={1.5} />
      {filled ? null : <path d="M5 11 11 5M5 7.5 7.5 5M8.5 11 11 8.5" stroke="currentColor" strokeWidth={1} opacity={0.5} />}
    </svg>
  );
}

interface ShapeToolsProps {
  /** The player's displayed level. */
  level: number;
  /** One button that opens the choices (a phone). */
  compact: boolean;
}

export function ShapeTools({ level, compact }: ShapeToolsProps) {
  const t = useT();
  const paintMode = useMapUi((s) => s.paintMode);
  const shapeTool = usePaintQueue((s) => s.shapeTool);
  const filled = usePaintQueue((s) => s.shapeFilled);
  const setFilled = usePaintQueue((s) => s.setShapeFilled);
  const [open, setOpen] = useState(false);
  const unlocked = level >= SHAPE_TOOL_LEVEL;
  const active = paintMode ? shapeTool : null;
  const lockedText = t("paint.shape.locked", { level: SHAPE_TOOL_LEVEL });

  const pick = (kind: ShapeKind) => {
    if (!unlocked) {
      toast.info(lockedText, { id: "shape-locked" });
      return;
    }
    toggleShapeTool(kind);
  };
  const toggleFilled = () => {
    if (!unlocked) {
      toast.info(lockedText, { id: "shape-locked" });
      return;
    }
    setFilled(!filled);
  };

  if (!compact) {
    return (
      <>
        {SHAPES.map((shape) => {
          const Icon = shape.icon;
          const on = active === shape.kind;
          return (
            <Button
              key={shape.kind}
              variant={on ? "default" : "outline"}
              size="icon"
              data-hotkey={shape.kind}
              className={cn("relative", !unlocked && "opacity-50")}
              onClick={() => pick(shape.kind)}
              aria-pressed={on}
              aria-disabled={!unlocked}
              aria-label={unlocked ? t(shape.label) : lockedText}
              title={!unlocked ? lockedText : t(on ? shape.on : shape.label)}
            >
              <Icon className="size-4" fill={on && filled ? "currentColor" : "none"} aria-hidden />
              {unlocked ? null : LOCK}
            </Button>
          );
        })}
        {/* An option of the shapes, not a tool: on, it is outlined in the
            accent colour, so it never looks like the picked shape beside it. */}
        <Button
          variant="outline"
          size="icon"
          data-hotkey="fill"
          className={cn("relative", !unlocked && "opacity-50", filled && unlocked && FILL_ON)}
          onClick={toggleFilled}
          aria-pressed={filled && unlocked}
          aria-disabled={!unlocked}
          aria-label={unlocked ? t("paint.shape.filled") : lockedText}
          title={!unlocked ? lockedText : t(filled ? "paint.shape.filled.on" : "paint.shape.filled")}
        >
          <FillGlyph filled={filled && unlocked} />
          {unlocked ? null : LOCK}
        </Button>
      </>
    );
  }

  const ActiveIcon = SHAPES.find((shape) => shape.kind === active)?.icon ?? Shapes;
  const choice = (key: string, pressed: boolean, label: string, icon: ReactNode, onClick: () => void, option = false) => (
    <button
      key={key}
      type="button"
      aria-pressed={pressed}
      onClick={onClick}
      className={cn(
        "flex min-h-14 min-w-20 max-w-28 touch-manipulation select-none flex-col items-center justify-center gap-1 rounded-lg border px-2 py-1.5 text-center text-xs leading-tight transition-[color,background-color,border-color,transform] duration-150 ease-out active:scale-[0.97]",
        pressed
          ? option
            ? "border-primary bg-surface-raised text-primary"
            : "border-primary bg-primary text-primary-foreground"
          :"border-border bg-surface-raised [@media(hover:hover)]:hover:bg-surface-sunken",
      )}
    >
      {icon}
      <span className="font-semibold">{label}</span>
    </button>
  );

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next && !unlocked) {
          toast.info(lockedText, { id: "shape-locked" });
          return;
        }
        setOpen(next);
      }}
    >
      <PopoverTrigger asChild>
        <Button
          variant={active ? "default" : "outline"}
          size="icon"
          className={cn("relative", !unlocked && "opacity-50")}
          aria-pressed={active !== null}
          aria-disabled={!unlocked}
          aria-label={unlocked ? t("paint.shapes") : lockedText}
          title={unlocked ? t("paint.shapes") : lockedText}
        >
          <ActiveIcon className="size-4" fill={active && filled ? "currentColor" : "none"} aria-hidden />
          {unlocked ? null : LOCK}
        </Button>
      </PopoverTrigger>
      <PopoverContent side="top" align="start" collisionPadding={8} className="w-auto max-w-[calc(100vw-1rem)] p-1.5" data-map-panel="" aria-label={t("paint.shapes")}>
        <div role="group" aria-label={t("paint.shapes")} className="flex gap-1.5">
          {SHAPES.map((shape) => {
            const Icon = shape.icon;
            return choice(shape.kind, active === shape.kind, t(shape.name), <Icon className="size-4" aria-hidden />, () => {
              pick(shape.kind);
              setOpen(false);
            });
          })}
          {choice("fill", filled, t("paint.shape.filled.name"), <FillGlyph filled={filled} />, toggleFilled, true)}
        </div>
      </PopoverContent>
    </Popover>
  );
}
