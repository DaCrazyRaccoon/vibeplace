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

/**
 * One grid swatch. The panel reads the selected colour ONCE and passes
 * `selected` down; memo keeps a colour change to the two swatches whose
 * state flips (audit P-52h: every swatch used to subscribe to the store).
 */
const ColorSwatch = memo(function ColorSwatch({
  index,
  selected,
  locked,
  onLockedPick,
  onPicked,
}: {
  index: number;
  selected: boolean;
  locked: boolean;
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
      title={locked ? t("paint.color.locked", { name: color.name }) : color.name}
      className={cn(
        "relative flex h-9 w-full items-center justify-center rounded-md border transition-transform focus-visible:outline-none",
        selected
          ? "z-10 scale-110 border-focus ring-2 ring-focus ring-offset-2 ring-offset-surface-raised"
          : "border-text/20 hover:scale-105",
        locked && "cursor-not-allowed",
      )}
      style={{ backgroundColor: color.hex }}
    >
      {locked ? (
        <span className="flex size-5 items-center justify-center rounded-full bg-overlay/60">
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
    </button>
  );
});

/** The transparent/eraser colour as a grid swatch (fills the free grid's
 *  last slot — 31 free colours + this = a complete 8×4 grid). */
function TransparentSwatch({ selected, onPicked }: { selected: boolean; onPicked?: () => void }) {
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
      title={label}
      className={cn(
        "relative flex h-9 w-full items-center justify-center rounded-md border transition-transform focus-visible:outline-none",
        selected
          ? "z-10 scale-110 border-focus ring-2 ring-focus ring-offset-2 ring-offset-surface-raised"
          : "border-text/20 hover:scale-105",
      )}
      style={{ background: CHECKERBOARD }}
    >
      <Eraser className={cn("size-4 drop-shadow", selected ? "text-danger" : "text-text")} aria-hidden />
    </button>
  );
}

function SwatchGrid({
  title,
  indices,
  selectedColor,
  extraColorsBitmap,
  onLockedPick,
  onPicked,
  extra,
  teamColors,
}: {
  title: string;
  indices: readonly number[];
  selectedColor: number;
  extraColorsBitmap: number;
  onLockedPick: () => void;
  onPicked?: () => void;
  /** Rendered as the grid's final cell (the transparent swatch). */
  extra?: React.ReactNode;
  /** Colours of the player's clash team: usable in the clash area without owning them. */
  teamColors?: readonly number[];
}) {
  return (
    <section aria-label={title} className="space-y-1.5">
      <h4 className="text-xs font-semibold uppercase tracking-wide text-text-muted">{title}</h4>
      <div className="grid grid-cols-8 gap-1.5">
        {indices.map((index) => (
          <ColorSwatch
            key={index}
            index={index}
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

export function PalettePanel({ onPicked }: { onPicked?: () => void }) {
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
    <div className="space-y-3" role="group" aria-label={t("paint.palette")} data-openplace-palette>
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
        className="flex h-10 w-full items-center gap-2.5 rounded-lg border border-border bg-surface-sunken px-3 text-sm font-medium text-text transition-colors hover:bg-table-row-hover"
      >
        <Pipette className="size-4 text-primary" aria-hidden />
        <span>{t("paint.pick")}</span>
        <kbd className="ml-auto hidden rounded border md:inline border-border bg-surface-raised px-1.5 text-xs text-text-muted">
          I
        </kbd>
      </button>

      {teamColors && teamColors.length > 0 ? (
        <SwatchGrid
          title={t("paint.team")}
          indices={teamColors}
          selectedColor={selectedColor}
          extraColorsBitmap={extraColorsBitmap}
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
        onLockedPick={goToStore}
        onPicked={onPicked}
        teamColors={teamColors}
        extra={<TransparentSwatch selected={selectedColor === TRANSPARENT_INDEX} onPicked={onPicked} />}
      />
      <SwatchGrid
        title={t("paint.paid")}
        indices={PAID_INDICES}
        selectedColor={selectedColor}
        extraColorsBitmap={extraColorsBitmap}
        onLockedPick={goToStore}
        onPicked={onPicked}
        teamColors={teamColors}
      />
    </div>
  );
}
