/**
 * Palette panel — all 64 canonical game colours (src/game/palette is game
 * data, exact IDs). Free colours 1–31, paid 32–63 gated by the user's
 * extraColorsBitmap; locked colours show a lock affordance that routes to
 * the store. Includes the transparent/eraser swatch (index 0).
 */
import { memo, useCallback } from "react";
import { Check, Eraser, Lock, Pipette } from "lucide-react";
import { usePaintQueue } from "@/map";
import { useAuthStore } from "@/stores/auth";
import { useMapUi } from "@/components/map/map-ui-store";
import { useClashTeam } from "@/stores/clash-team";
import {
  FREE_INDICES,
  PAID_INDICES,
  PALETTE,
  TRANSPARENT_INDEX,
  getColor,
  isColorUnlocked,
} from "@/game/palette";
import { cn } from "@/lib/utils";
import { useT } from "@/i18n";
import { useStableNavigate } from "@/lib/use-stable-navigate";

/** Checkerboard swatch background for the transparent/eraser colour. */
const CHECKERBOARD =
  "repeating-conic-gradient(hsl(var(--text-muted)) 0% 25%, hsl(var(--surface-raised)) 0% 50%) 0 0 / 8px 8px";

/** Picks a colour (a store action; stable, no subscription needed). */
const selectColor = (index: number) => usePaintQueue.getState().setSelectedColor(index);

/** Where the name tip sits over its swatch: the tips of the edge columns stay inside the panel. */
type TipAlign = "start" | "center" | "end";
const tipAlign = (column: number): TipAlign => (column < 2 ? "start" : column > 5 ? "end" : "center");

/**
 * The small name tip of a swatch ("Dark Teal · 15"). CSS only: it shows on
 * mouse hover and on keyboard focus. A touch has no hover, so the panel also
 * names the selected colour (SelectedColor).
 */
function SwatchTip({ text, align }: { text: string; align: TipAlign }) {
  return (
    <span
      aria-hidden
      className={cn(
        "pointer-events-none absolute bottom-full z-30 mb-1.5 whitespace-nowrap rounded-md bg-overlay px-2 py-1 text-xs font-medium text-white opacity-0 shadow-panel transition-opacity duration-100 group-focus-visible:opacity-100 [@media(hover:hover)_and_(pointer:fine)]:group-hover:opacity-100",
        align === "start" ? "left-0" : align === "end" ? "right-0" : "left-1/2 -translate-x-1/2",
      )}
    >
      {text}
    </span>
  );
}

const SWATCH =
  "group relative flex w-full items-center justify-center rounded-md border transition-transform hover:z-20 focus-visible:z-20 focus-visible:outline-none";
/** Swatch height: the desktop pop-up is compact so it covers little of the map; the phone sheet keeps finger-sized swatches. */
const swatchSize = (compact: boolean) => (compact ? "h-6" : "h-9");

/**
 * One grid swatch. The panel reads the selected colour ONCE and passes
 * `selected` down; memo keeps a colour change to the two swatches whose
 * state flips (audit P-52h: every swatch used to subscribe to the store).
 */
const ColorSwatch = memo(function ColorSwatch({
  index,
  selected,
  locked,
  align,
  compact,
  onLockedPick,
  onPicked,
}: {
  index: number;
  selected: boolean;
  locked: boolean;
  align: TipAlign;
  compact: boolean;
  onLockedPick: () => void;
  onPicked?: () => void;
}) {
  const t = useT();
  const color = getColor(index)!;

  return (
    <button
      type="button"
      onClick={() => {
        if (locked) {
          onLockedPick();
          return;
        }
        selectColor(index);
        onPicked?.();
      }}
      aria-pressed={selected}
      aria-label={locked ? t("paint.color.locked", { name: color.name }) : color.name}
      aria-description={t("paint.color.id", { id: index })}
      className={cn(
        SWATCH,
        swatchSize(compact),
        selected
          ? "z-10 scale-110 border-focus ring-2 ring-focus ring-offset-2 ring-offset-surface-raised"
          : "border-text/20 hover:scale-105",
        locked && "cursor-not-allowed",
      )}
      style={{ backgroundColor: color.hex }}
    >
      {locked ? (
        <span className={cn("flex items-center justify-center rounded-full bg-overlay/60", compact ? "size-4" : "size-5")}>
          <Lock className="size-3 text-white" aria-hidden />
        </span>
      ) : selected ? (
        <Check
          className={cn(
            "size-4 drop-shadow",
            // Dark swatches get a light check, light swatches a dark one.
            color.rgba[0] + color.rgba[1] + color.rgba[2] > 380 ? "text-black" : "text-white",
          )}
          aria-hidden
        />
      ) : null}
      <SwatchTip
        text={t(locked ? "paint.color.tipLocked" : "paint.color.tip", { name: color.name, id: index })}
        align={align}
      />
    </button>
  );
});

/** The transparent/eraser colour as a grid swatch (fills the free grid's
 *  last slot — 31 free colours + this = a complete 8×4 grid). */
function TransparentSwatch({ selected, compact, onPicked }: { selected: boolean; compact: boolean; onPicked?: () => void }) {
  const t = useT();
  const label = `${PALETTE[TRANSPARENT_INDEX].name} (E)`;

  return (
    <button
      type="button"
      onClick={() => {
        selectColor(TRANSPARENT_INDEX);
        onPicked?.();
      }}
      aria-pressed={selected}
      aria-label={label}
      aria-description={t("paint.color.id", { id: TRANSPARENT_INDEX })}
      className={cn(
        SWATCH,
        swatchSize(compact),
        selected
          ? "z-10 scale-110 border-focus ring-2 ring-focus ring-offset-2 ring-offset-surface-raised"
          : "border-text/20 hover:scale-105",
      )}
      style={{ background: CHECKERBOARD }}
    >
      <Eraser className={cn("size-4 drop-shadow", selected ? "text-danger" : "text-text")} aria-hidden />
      {/* Always the last cell of the 8-column free grid. */}
      <SwatchTip
        text={t("paint.color.tip", { name: PALETTE[TRANSPARENT_INDEX].name, id: TRANSPARENT_INDEX })}
        align="end"
      />
    </button>
  );
}

function SwatchGrid({
  title,
  indices,
  selectedColor,
  extraColorsBitmap,
  compact,
  onLockedPick,
  onPicked,
  extra,
  teamColors,
}: {
  title: string;
  indices: readonly number[];
  selectedColor: number;
  extraColorsBitmap: number;
  compact: boolean;
  onLockedPick: () => void;
  onPicked?: () => void;
  /** Rendered as the grid's final cell (the transparent swatch). */
  extra?: React.ReactNode;
  /** Colours of the player's clash team: usable in the clash area without owning them. */
  teamColors?: readonly number[];
}) {
  return (
    <section aria-label={title} className={compact ? "space-y-1" : "space-y-1.5"}>
      <h4 className="text-xs font-semibold uppercase tracking-wide text-text-muted">{title}</h4>
      <div className={cn("grid grid-cols-8", compact ? "gap-1" : "gap-1.5")}>
        {indices.map((index, i) => (
          <ColorSwatch
            key={index}
            index={index}
            align={tipAlign(i % 8)}
            compact={compact}
            selected={selectedColor === index}
            locked={!isColorUnlocked(index, extraColorsBitmap) && !teamColors?.includes(index)}
            onLockedPick={onLockedPick}
            onPicked={onPicked}
          />
        ))}
        {extra}
      </div>
    </section>
  );
}

/** Names the selected colour: the one place a touch player reads name and id. */
function SelectedColor({ index }: { index: number }) {
  const t = useT();
  // PALETTE, not getColor: the swatch render test counts getColor calls.
  const color = PALETTE[index];
  if (!color) return null;
  return (
    <p className="flex items-center gap-2 text-sm leading-5" data-testid="selected-colour">
      <span
        aria-hidden
        className="size-4 shrink-0 rounded border border-text/20"
        style={index === TRANSPARENT_INDEX ? { background: CHECKERBOARD } : { backgroundColor: color.hex }}
      />
      <span className="text-text-muted">{t("paint.selected")}</span>
      <span className="min-w-0 font-medium tabular-nums">{t("paint.color.tip", { name: color.name, id: index })}</span>
    </p>
  );
}

export function PalettePanel({ onPicked, compact = false }: { onPicked?: () => void; compact?: boolean }) {
  const t = useT();
  // Stable: a camera move (URL write) does not re-render the palette (audit P-30).
  const [navigate, navigateBridge] = useStableNavigate();
  // The bitmap, not the profile: every /me answer is a new user object.
  const extraColorsBitmap = useAuthStore((s) => s.user?.extraColorsBitmap ?? 0);
  const selectedColor = usePaintQueue((s) => s.selectedColor);
  const setColorPickerActive = useMapUi((s) => s.setColorPickerActive);
  const setPaletteOpen = useMapUi((s) => s.setPaletteOpen);

  // While the player is in a colour clash team its colours come first.
  const teamColors = useClashTeam((s) => s.team?.colors);

  const goToStore = useCallback(() => navigate("/store?tab=colours"), [navigate]);

  return (
    // data-openplace-palette: open-state hook for community userscripts.
    <div className={compact ? "space-y-2" : "space-y-3"} role="group" aria-label={t("paint.palette")} data-openplace-palette>
      {navigateBridge}
      {/* Eyedropper: arm the picker; the next map click grabs that pixel's
          colour. (The transparent swatch lives in the free grid below.) */}
      <button
        type="button"
        onClick={() => {
          setColorPickerActive(true);
          // The panel must clear the map so the pick click can land.
          setPaletteOpen(false);
          onPicked?.();
        }}
        className={cn(
          "flex w-full items-center gap-2.5 rounded-lg border border-border bg-surface-sunken text-sm font-medium text-text transition-colors hover:bg-table-row-hover",
          compact ? "h-8 gap-2 px-2.5" : "h-10 px-3",
        )}
      >
        <Pipette className="size-4 text-primary" aria-hidden />
        <span className="min-w-0 truncate">{t("paint.pick")}</span>
        <kbd className="ml-auto hidden rounded border md:inline border-border bg-surface-raised px-1.5 text-xs text-text-muted">
          I
        </kbd>
      </button>

      <SelectedColor index={selectedColor} />

      {teamColors && teamColors.length > 0 ? (
        <SwatchGrid
          title={t("paint.team")}
          indices={teamColors}
          selectedColor={selectedColor}
          extraColorsBitmap={extraColorsBitmap}
          compact={compact}
          onLockedPick={goToStore}
          onPicked={onPicked}
          teamColors={teamColors}
        />
      ) : null}
      <SwatchGrid
        title={t("paint.free")}
        indices={FREE_INDICES}
        selectedColor={selectedColor}
        extraColorsBitmap={extraColorsBitmap}
        compact={compact}
        onLockedPick={goToStore}
        onPicked={onPicked}
        teamColors={teamColors}
        extra={<TransparentSwatch selected={selectedColor === TRANSPARENT_INDEX} compact={compact} onPicked={onPicked} />}
      />
      <SwatchGrid
        title={t("paint.paid")}
        indices={PAID_INDICES}
        selectedColor={selectedColor}
        extraColorsBitmap={extraColorsBitmap}
        compact={compact}
        onLockedPick={goToStore}
        onPicked={onPicked}
        teamColors={teamColors}
      />
    </div>
  );
}
