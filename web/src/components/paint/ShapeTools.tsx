/**
 * ShapeTools: one toolbar button for the drag-a-shape tools. It opens Line,
 * Rectangle, Circle and their "filled" choice as a small panel, and shows the
 * icon of the tool that is on. A tool below its unlock level sits dimmed with
 * a lock and says the level when pressed; when none is unlocked the button
 * itself does that and opens nothing.
 */
import { useState } from "react";
import { Circle, Lock, Shapes, Slash, Square } from "lucide-react";
import { toast } from "sonner";
import { toggleLineTool, toggleShapeTool, usePaintQueue } from "@/map";
import type { ShapeKind } from "@/map/shapes";
import { LINE_TOOL_LEVEL, SHAPE_TOOL_LEVEL } from "@/game/tool-unlocks";
import { useMapUi } from "@/components/map/map-ui-store";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { useT, type TranslationKey } from "@/i18n";

type Tool = "line" | ShapeKind;

/** `label` carries the key, `on` is the tip while the tool is on, `name` is the word in the panel. */
const TOOLS: ReadonlyArray<{ tool: Tool; label: TranslationKey; on: TranslationKey; name: TranslationKey; icon: typeof Square }> = [
  { tool: "line", label: "paint.line", on: "paint.line.on", name: "paint.line.name", icon: Slash },
  { tool: "rect", label: "paint.rect", on: "paint.rect.on", name: "paint.rect.name", icon: Square },
  { tool: "ellipse", label: "paint.ellipse", on: "paint.ellipse.on", name: "paint.ellipse.name", icon: Circle },
];

const LOCK = (
  <Lock className="absolute -bottom-0.5 -right-0.5 size-3 rounded-full bg-surface-raised p-px text-text-muted" aria-hidden />
);

/** A square that is an outline or solid: the "filled" choice. */
function FillGlyph({ filled }: { filled: boolean }) {
  return (
    <svg viewBox="0 0 16 16" className="size-4" aria-hidden>
      <rect x={2.5} y={2.5} width={11} height={11} rx={1.5} fill={filled ? "currentColor" : "none"} stroke="currentColor" strokeWidth={1.5} />
      {filled ? null : <path d="M5 11 11 5M5 7.5 7.5 5M8.5 11 11 8.5" stroke="currentColor" strokeWidth={1} opacity={0.5} />}
    </svg>
  );
}

const CHOICE =
  "relative flex min-h-14 w-[4.5rem] min-w-0 shrink touch-manipulation select-none flex-col items-center justify-center gap-1 rounded-lg border px-1 py-1.5 text-center text-xs leading-tight transition-[color,background-color,border-color,transform] duration-150 ease-out active:scale-[0.97]";
const CHOICE_OFF = "border-border bg-surface-raised [@media(hover:hover)]:hover:bg-surface-sunken";

interface ShapeToolsProps {
  /** The player's displayed level. */
  level: number;
}

export function ShapeTools({ level }: ShapeToolsProps) {
  const t = useT();
  const paintMode = useMapUi((s) => s.paintMode);
  const lineTool = usePaintQueue((s) => s.lineTool);
  const shapeTool = usePaintQueue((s) => s.shapeTool);
  const filled = usePaintQueue((s) => s.shapeFilled);
  const setFilled = usePaintQueue((s) => s.setShapeFilled);
  const [open, setOpen] = useState(false);
  const lineUnlocked = level >= LINE_TOOL_LEVEL;
  const shapesUnlocked = level >= SHAPE_TOOL_LEVEL;
  const anyUnlocked = lineUnlocked || shapesUnlocked;
  const active: Tool | null = !paintMode ? null : lineTool ? "line" : shapeTool;
  const shapesLocked = t("paint.shape.locked", { level: SHAPE_TOOL_LEVEL });
  const lineLocked = t("paint.line.locked");

  const sayShapesLocked = () => toast.info(shapesLocked, { id: "shape-locked" });
  const pick = (tool: Tool) => {
    if (tool === "line") {
      if (lineUnlocked) toggleLineTool();
      else toast.info(lineLocked);
    } else if (shapesUnlocked) toggleShapeTool(tool);
    else sayShapesLocked();
  };
  const toggleFilled = () => {
    if (shapesUnlocked) setFilled(!filled);
    else sayShapesLocked();
  };

  const current = TOOLS.find((entry) => entry.tool === active);
  const TriggerIcon = current?.icon ?? Shapes;

  return (
    <>
      <Popover
        open={open}
        onOpenChange={(next) => {
          if (next && !anyUnlocked) {
            sayShapesLocked();
            return;
          }
          setOpen(next);
        }}
      >
        <PopoverTrigger asChild>
          <Button
            variant={current ? "default" : "outline"}
            size="icon"
            className={cn("relative", !anyUnlocked && "opacity-50")}
            aria-pressed={current != null}
            aria-disabled={!anyUnlocked}
            aria-label={anyUnlocked ? t("paint.shapes") : shapesLocked}
            title={!anyUnlocked ? shapesLocked : t(current ? current.on : "paint.shapes")}
          >
            <TriggerIcon className="size-4" fill={current && current.tool !== "line" && filled ? "currentColor" : "none"} aria-hidden />
            {anyUnlocked ? null : LOCK}
          </Button>
        </PopoverTrigger>
        <PopoverContent
          side="top"
          align="start"
          collisionPadding={8}
          className="w-auto max-w-[calc(100vw-1rem)] p-1.5"
          data-map-panel=""
          aria-label={t("paint.shapes")}
          // Escape closes the panel and only that: the tool stays in hand.
          onEscapeKeyDown={(event) => event.stopPropagation()}
        >
          <div role="group" aria-label={t("paint.shapes")} className="flex gap-1.5">
            {TOOLS.map((entry) => {
              const Icon = entry.icon;
              const on = active === entry.tool;
              const unlocked = entry.tool === "line" ? lineUnlocked : shapesUnlocked;
              const lockedText = entry.tool === "line" ? lineLocked : shapesLocked;
              return (
                <button
                  key={entry.tool}
                  type="button"
                  aria-pressed={on}
                  aria-disabled={!unlocked}
                  aria-label={unlocked ? t(entry.name) : lockedText}
                  title={unlocked ? t(entry.label) : lockedText}
                  onClick={() => {
                    pick(entry.tool);
                    if (unlocked) setOpen(false);
                  }}
                  className={cn(CHOICE, on ? "border-primary bg-primary text-primary-foreground" : CHOICE_OFF)}
                >
                  <span className={cn("flex flex-col items-center gap-1", !unlocked && "opacity-50")}>
                    <Icon className="size-4" aria-hidden />
                    <span className="font-semibold">{t(entry.name)}</span>
                  </span>
                  {unlocked ? null : LOCK}
                </button>
              );
            })}
            {/* An option of the shapes, not a tool: on, it is outlined in the
                accent colour, so it never looks like the picked tool beside it. */}
            <button
              type="button"
              role="switch"
              aria-checked={filled && shapesUnlocked}
              aria-disabled={!shapesUnlocked}
              aria-label={shapesUnlocked ? t("paint.shape.filled.name") : shapesLocked}
              title={shapesUnlocked ? t("paint.shape.filled") : shapesLocked}
              onClick={toggleFilled}
              className={cn(CHOICE, "ml-1.5", filled && shapesUnlocked ? "border-primary bg-surface-raised text-primary" : CHOICE_OFF)}
            >
              <span className={cn("flex flex-col items-center gap-1", !shapesUnlocked && "opacity-50")}>
                <FillGlyph filled={filled && shapesUnlocked} />
                <span className="font-semibold">{t("paint.shape.filled.name")}</span>
              </span>
              {shapesUnlocked ? null : LOCK}
            </button>
          </div>
        </PopoverContent>
      </Popover>
      {/* The keys L, R, O and F press these (use-tool-hotkeys.ts): the choices
          above only exist while the panel is open. */}
      <span hidden>
        {TOOLS.map((entry) => (
          <button key={entry.tool} type="button" tabIndex={-1} data-hotkey={entry.tool} onClick={() => pick(entry.tool)} />
        ))}
        <button type="button" tabIndex={-1} data-hotkey="fill" onClick={toggleFilled} />
      </span>
    </>
  );
}
