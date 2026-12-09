/**
 * Palette panel — all 64 canonical game colours (src/game/palette is game
 * data, exact IDs). Free colours 1–31, paid 32–63 gated by the user's
 * extraColorsBitmap; a locked colour shows a lock and its price, and a click
 * opens the store on that colour. Includes the transparent/eraser swatch (index 0).
 */
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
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
  colorPrice,
  getColor,
  isColorUnlocked,
} from "@/game/palette";
import { cn } from "@/lib/utils";
import { useT } from "@/i18n";
import { useStableNavigate } from "@/lib/use-stable-navigate";
import { usePaletteVersion } from "@/game/use-palette";

/** Checkerboard swatch background for the transparent/eraser colour. */
const CHECKERBOARD =
  "repeating-conic-gradient(hsl(var(--text-muted)) 0% 25%, hsl(var(--surface-raised)) 0% 50%) 0 0 / 8px 8px";

/** Picks a colour (a store action; stable, no subscription needed). */
const selectColor = (index: number) => usePaintQueue.getState().setSelectedColor(index);

/**
 * The small name tip of a swatch ("Dark Teal · 15"), shown on mouse hover and
 * on keyboard focus. A touch has no hover, so the panel also names the
 * selected colour (SelectedColor).
 *
 * One tip for the whole panel, drawn over the page: the swatches sit in a
 * scrolling area (the owner can add 192 colours), which would cut a tip of
 * their own, and a long name has to stay inside the window. The tip keeps its
 * own state, so showing it re-renders no swatch.
 */
function SwatchTips({ panel }: { panel: RefObject<HTMLDivElement | null> }) {
  const [tip, setTip] = useState<{ text: string; x: number; top: number; bottom: number } | null>(null);
  const box = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const root = panel.current;
    if (!root) return;
    const show = (target: EventTarget | null) => {
      const swatch = target instanceof Element ? target.closest<HTMLElement>("[data-tip]") : null;
      if (!swatch) {
        setTip(null);
        return;
      }
      const rect = swatch.getBoundingClientRect();
      setTip({ text: swatch.dataset.tip ?? "", x: rect.left + rect.width / 2, top: rect.top, bottom: rect.bottom });
    };
    const hide = () => setTip(null);
    const onOver = (event: PointerEvent) => {
      if (event.pointerType === "mouse") show(event.target);
    };
    const onFocus = (event: FocusEvent) => {
      if (event.target instanceof Element && event.target.matches(":focus-visible")) show(event.target);
    };
    root.addEventListener("pointerover", onOver);
    root.addEventListener("pointerleave", hide);
    root.addEventListener("pointerdown", hide);
    root.addEventListener("focusin", onFocus);
    root.addEventListener("focusout", hide);
    // The swatch moves away under a tip that stays: a scroll puts the tip away.
    root.addEventListener("scroll", hide, true);
    return () => {
      root.removeEventListener("pointerover", onOver);
      root.removeEventListener("pointerleave", hide);
      root.removeEventListener("pointerdown", hide);
      root.removeEventListener("focusin", onFocus);
      root.removeEventListener("focusout", hide);
      root.removeEventListener("scroll", hide, true);
    };
  }, [panel]);

  // Over the swatch, centred on it; pushed back inside the window at its
  // edges, and under the swatch when there is no room over it.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || !tip) return;
    const margin = 8;
    const { width, height } = el.getBoundingClientRect();
    const left = Math.max(margin, Math.min(tip.x - width / 2, window.innerWidth - width - margin));
    const over = tip.top - height - 6;
    el.style.left = `${left}px`;
    el.style.top = `${over >= margin ? over : tip.bottom + 6}px`;
    el.style.visibility = "visible";
  }, [tip]);

  if (!tip || typeof document === "undefined") return null;
  return createPortal(
    <span
      ref={box}
      aria-hidden
      data-testid="swatch-tip"
      // No transition: the tip follows the pointer from swatch to swatch.
      className="pointer-events-none fixed left-0 top-0 z-[60] w-max max-w-[min(16rem,calc(100vw-1rem))] rounded-md bg-overlay px-2 py-1 text-center text-xs font-medium text-white shadow-panel [overflow-wrap:anywhere]"
      style={{ visibility: "hidden" }}
    >
      {tip.text}
    </span>,
    document.body,
  );
}

const SWATCH =
  "relative flex w-full items-center justify-center rounded-md border transition-transform duration-150 ease-out hover:z-20 focus-visible:z-20 focus-visible:outline-none";
/** Swatch height: the desktop pop-up is compact so it covers little of the map; the phone sheet has finger-sized swatches (44 px). */
const swatchSize = (compact: boolean) => (compact ? "h-6" : "h-11");
/** Not selected: a little larger under the mouse, a little smaller while pressed. */
const SWATCH_IDLE = "border-text/20 hover:scale-105 active:scale-95";
const SWATCH_SELECTED = "z-10 scale-110 border-focus ring-2 ring-focus ring-offset-2 ring-offset-surface-raised";

/**
 * One grid swatch. The panel reads the selected colour ONCE and passes
 * `selected` down; memo keeps a colour change to the two swatches whose
 * state flips (audit P-52h: every swatch used to subscribe to the store).
 */
const ColorSwatch = memo(function ColorSwatch({
  index,
  selected,
  locked,
  compact,
  onLockedPick,
  onPicked,
}: {
  index: number;
  selected: boolean;
  locked: boolean;
  compact: boolean;
  onLockedPick: (index: number) => void;
  onPicked?: () => void;
}) {
  const t = useT();
  // Re-reads the colour when the owner edits it: the memo props stay the same.
  usePaletteVersion();
  const color = getColor(index)!;
  const cost = locked ? colorPrice(index) : 0;
  const price = cost.toLocaleString();
  const one = cost === 1;

  return (
    <button
      type="button"
      onClick={() => {
        if (locked) {
          onLockedPick(index);
          return;
        }
        selectColor(index);
        onPicked?.();
      }}
      aria-pressed={selected}
      aria-label={locked ? t(one ? "paint.color.locked.one" : "paint.color.locked", { name: color.name, price }) : color.name}
      aria-description={t("paint.color.id", { id: index })}
      data-tip={
        locked
          ? t(one ? "paint.color.tipLocked.one" : "paint.color.tipLocked", { name: color.name, price })
          : t("paint.color.tip", { name: color.name, id: index })
      }
      className={cn(SWATCH, swatchSize(compact), selected ? SWATCH_SELECTED : SWATCH_IDLE)}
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
    </button>
  );
});

/** The transparent/eraser colour as a grid swatch (the last cell of the free
 *  grid: 31 free colours + this = a complete 8×4 grid in the pop-up). */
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
      data-tip={t("paint.color.tip", { name: PALETTE[TRANSPARENT_INDEX].name, id: TRANSPARENT_INDEX })}
      className={cn(SWATCH, swatchSize(compact), selected ? SWATCH_SELECTED : SWATCH_IDLE)}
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
  onLockedPick: (index: number) => void;
  onPicked?: () => void;
  /** Rendered as the grid's final cell (the transparent swatch). */
  extra?: React.ReactNode;
  /** Colours of the player's clash team: usable in the clash area without owning them. */
  teamColors?: readonly number[];
}) {
  return (
    <section aria-label={title} className={compact ? "space-y-1" : "space-y-1.5"}>
      <h4 className="text-xs font-semibold uppercase tracking-wide text-text-muted">{title}</h4>
      {/* Pop-up: eight columns. Phone sheet: as many 44 px columns as fit (six at 320 px, seven at 390 px). */}
      <div className={cn("grid gap-1", compact ? "grid-cols-8" : "grid-cols-[repeat(auto-fill,minmax(2.75rem,1fr))]")}>
        {indices.map((index) => (
          <ColorSwatch
            key={index}
            index={index}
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
function SelectedColor({ index, compact }: { index: number; compact: boolean }) {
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
      <span className="shrink-0 text-text-muted">{t("paint.selected")}</span>
      {/* Pop-up: one line whatever the name (a second line would move the
          swatches under the pointer; the tip has the whole name). Phone
          sheet: the whole name, on two lines if it needs them. */}
      <span
        dir="auto"
        className={cn("min-w-0 text-left font-medium tabular-nums", compact ? "truncate" : "[overflow-wrap:anywhere]")}
        title={compact ? t("paint.color.tip", { name: color.name, id: index }) : undefined}
      >
        {t("paint.color.tip", { name: color.name, id: index })}
      </span>
    </p>
  );
}

export function PalettePanel({ onPicked, compact = false }: { onPicked?: () => void; compact?: boolean }) {
  const t = useT();
  // Stable: a camera move (URL write) does not re-render the palette (audit P-30).
  const [navigate, navigateBridge] = useStableNavigate();
  // The bitmap, not the profile: every /me answer is a new user object.
  const extraColorsBitmap = useAuthStore((s) => s.user?.extraColorsBitmap ?? 0);
  // Colours bought outside the bitmap: a purchase unlocks its swatch at once.
  useAuthStore((s) => (s.user?.ownedColors ?? []).join(","));
  // The lists change in place when the owner edits the palette.
  const paletteVersion = usePaletteVersion();
  /* eslint-disable react-hooks/exhaustive-deps -- the version keys both lists */
  const freeIndices = useMemo(() => [...FREE_INDICES], [paletteVersion]);
  const paidIndices = useMemo(() => [...PAID_INDICES], [paletteVersion]);
  /* eslint-enable react-hooks/exhaustive-deps */
  const selectedColor = usePaintQueue((s) => s.selectedColor);
  const setColorPickerActive = useMapUi((s) => s.setColorPickerActive);
  const setPaletteOpen = useMapUi((s) => s.setPaletteOpen);

  // While the player is in a colour clash team its colours come first.
  const teamColors = useClashTeam((s) => s.team?.colors);

  // The store opens on the colour that was clicked.
  const goToStore = useCallback((index: number) => navigate(`/store?tab=colours&colour=${index}`), [navigate]);

  const panel = useRef<HTMLDivElement>(null);

  return (
    // data-openplace-palette: open-state hook for community userscripts.
    // The eyedropper and the selected colour stay put; the swatches scroll
    // under them when the palette is taller than its pop-up.
    <div
      ref={panel}
      className={cn("flex min-h-0 flex-col", compact ? "gap-2" : "gap-3")}
      role="group"
      aria-label={t("paint.palette")}
      data-openplace-palette
    >
      {navigateBridge}
      <SwatchTips panel={panel} />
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
          "flex w-full shrink-0 items-center gap-2.5 rounded-lg border border-border bg-surface-sunken text-sm font-medium text-text transition-[background-color,transform] duration-150 ease-out hover:bg-table-row-hover active:scale-[0.97]",
          compact ? "h-8 gap-2 px-2.5" : "h-11 px-3",
        )}
      >
        <Pipette className="size-4 text-primary" aria-hidden />
        <span className="min-w-0 truncate">{t("paint.pick")}</span>
        <kbd className="ml-auto hidden rounded border md:inline border-border bg-surface-raised px-1.5 text-xs text-text-muted">
          I
        </kbd>
      </button>

      <SelectedColor index={selectedColor} compact={compact} />

      {/* The padding gives the ring of the selected swatch room inside the scroll area. */}
      <div
        data-testid="palette-swatches"
        className={cn(
          "-m-1.5 min-h-0 flex-1 overflow-y-auto overscroll-contain p-1.5",
          compact ? "space-y-2" : "space-y-3",
        )}
      >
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
          indices={freeIndices}
          selectedColor={selectedColor}
          extraColorsBitmap={extraColorsBitmap}
          compact={compact}
          onLockedPick={goToStore}
          onPicked={onPicked}
          teamColors={teamColors}
          extra={<TransparentSwatch selected={selectedColor === TRANSPARENT_INDEX} compact={compact} onPicked={onPicked} />}
        />
        {paidIndices.length > 0 ? (
          <SwatchGrid
            title={t("paint.paid")}
            indices={paidIndices}
            selectedColor={selectedColor}
            extraColorsBitmap={extraColorsBitmap}
            compact={compact}
            onLockedPick={goToStore}
            onPicked={onPicked}
            teamColors={teamColors}
          />
        ) : null}
      </div>
    </div>
  );
}
