/**
 * PaintControls — the persistent bottom-left paint cluster:
 * charges count/max + time until the charges are full, droplets, paint-mode toggle, palette
 * (popover on desktop, bottom sheet on mobile), eraser, queued-pixel count,
 * Easy paint (a button on desktop, a switch in the palette sheet on a phone),
 * brush size, undo, discard and submit. Brush size and undo sit in the action
 * row on desktop; on a phone that row is full, so they sit beside the counters. Submit maps API failures to actionable toasts and the
 * 451 suspension state to a dedicated dialog; the queue is never lost on
 * failure (paint-queue rollback semantics).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { Check, Droplets, Eraser, Eye, Lock, PaintBucket, Paintbrush, Palette, Undo2, WandSparkles, X, Zap } from "lucide-react";
import { toast } from "sonner";
import { toggleBrushTool, toggleBucketTool, toggleEraserTool, usePaintQueue } from "@/map";
import { ApiError, BAN_REASON_MESSAGES, type PaintSuspension } from "@/api";
import { useAuthStore } from "@/stores/auth";
import { getColor } from "@/game/palette";
import { levelProgress } from "@/game/levels";
import { BUCKET_TOOL_LEVEL } from "@/game/tool-unlocks";
import { NATIVE_ZOOM } from "@/game/coords";
import { useIsMobile } from "@/hooks/use-mobile";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { useT } from "@/i18n";
import { useMapUi } from "@/components/map/map-ui-store";
import { PalettePanel } from "./PalettePanel";
import { BrushSizePicker } from "./BrushSizePicker";
import { ShapeTools } from "./ShapeTools";
import { setEasyPaint, useEasyPaint } from "@/components/map/easy-paint";
import { RechargeBoost } from "./RechargeBoost";
import { formatCountdown, formatWait, useCharges } from "./use-charges";
import { HumanCheckDialog } from "./HumanCheckDialog";
import { useToolHotkeys } from "./use-tool-hotkeys";
import { getAntibotConfig } from "@/lib/antibot";
import { LinkRequiredNotice } from "./LinkRequired";
import { paintNeedsLink, showLinkRequired } from "./link-required";

const CONTROL_BG =
  "rounded-xl border border-border bg-map-control-bg text-map-control-text shadow-panel";

const compactNumber = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });

/** Droplets for the narrow status row: the full number up to 99,999, then "123K". */
function formatDroplets(droplets: number): string {
  return droplets < 100_000 ? droplets.toLocaleString() : compactNumber.format(droplets);
}

export function PaintControls() {
  const t = useT();
  const isMobile = useIsMobile();
  const user = useAuthStore((s) => s.user);
  const charges = useCharges();
  // Select the LENGTH, not the array — avoids re-rendering per stroke batch.
  const queueLength = usePaintQueue((s) => s.queue.length);
  const queueCost = usePaintQueue((s) => s.queueCost);
  const committing = usePaintQueue((s) => s.committing);
  const commit = usePaintQueue((s) => s.commit);
  const clear = usePaintQueue((s) => s.clear);
  const undo = usePaintQueue((s) => s.undo);
  const canUndo = usePaintQueue((s) => s.undoStack.length > 0);
  const eraser = usePaintQueue((s) => s.eraser);
  const lineTool = usePaintQueue((s) => s.lineTool);
  const bucketTool = usePaintQueue((s) => s.bucketTool);
  const shapeTool = usePaintQueue((s) => s.shapeTool);
  const easyPaint = useEasyPaint();
  const selectedColor = usePaintQueue((s) => s.selectedColor);
  const paintMode = useMapUi((s) => s.paintMode);
  const paletteOpen = useMapUi((s) => s.paletteOpen);
  const setPaletteOpen = useMapUi((s) => s.setPaletteOpen);
  const belowPaintZoom = useMapUi((s) => s.belowPaintZoom);
  const [suspension, setSuspension] = useState<PaintSuspension | null>(null);
  // Anti-bot step-up: the site key of the human check the server asked for.
  const [humanCheck, setHumanCheck] = useState<string | null>(null);
  // Stable, so the once-a-second countdown render keeps the palette swatches
  // (memoised, audit P-52h) as they are.
  const closePalette = useCallback(() => setPaletteOpen(false), [setPaletteOpen]);
  const toolbar = useRef<HTMLDivElement>(null);
  // The palette opens above the whole cluster, so it never covers the counters.
  const cluster = useRef<HTMLDivElement>(null);
  useToolHotkeys(toolbar);

  // Desktop: the palette opens with paint mode and stays beside the map until
  // paint mode ends. A phone's palette is a sheet over the map, so it keeps
  // closing on a pick.
  const wasPainting = useRef(paintMode);
  useEffect(() => {
    if (wasPainting.current === paintMode) return;
    wasPainting.current = paintMode;
    if (!isMobile) setPaletteOpen(paintMode);
  }, [paintMode, isMobile, setPaletteOpen]);

  // Warn before leaving with an unsubmitted queue. Keyed on "has a queue",
  // not the length: a stroke used to re-register the listener on every
  // segment (audit P-52n).
  const hasQueue = queueLength > 0;
  useEffect(() => {
    if (!hasQueue) return;
    const handler = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [hasQueue]);

  const onCommit = () => {
    commit()
      .then(({ painted }) => {
        if (painted > 0) toast.success(t("paint.committed", { count: painted }));
      })
      .catch((error: unknown) => {
        if (error instanceof ApiError) {
          if (error.isSuspension) {
            setSuspension(error.suspension ?? { err: "other", suspension: "ban" });
            return;
          }
          if (error.needsHumanCheck) {
            const fromServer = error.body?.siteKey;
            if (fromServer) setHumanCheck(fromServer);
            else void getAntibotConfig().then((config) => setHumanCheck(config.turnstileSiteKey));
            return;
          }
          // A VPN address is not a suspension: a reminder, and the queue stays.
          if (error.vpnBlocked) {
            toast.error(t("paint.vpn.title"), { id: "paint-vpn", description: t("paint.vpn.body") });
            return;
          }
          // Group F: the server lets only linked accounts paint.
          if (error.needsLink) {
            showLinkRequired();
            return;
          }
          const key = error.isUnauthorized
            ? "paint.failed.401"
            : error.isForbidden
              ? "paint.failed.403"
              : error.isRateLimited
                ? "paint.failed.429"
                : "paint.failed.other";
          toast.error(t("paint.failed.title"), {
            description: t(key),
            action: { label: t("common.retry"), onClick: () => onCommit() },
          });
        } else {
          toast.error(t("paint.failed.title"), { description: t("paint.failed.other") });
        }
      });
  };

  /* Signed-out: compact sign-in CTA only. */
  if (!user) {
    return (
      <div className={cn("pointer-events-auto flex items-center gap-2 p-2", CONTROL_BG)}>
        <Paintbrush className="size-4" aria-hidden />
        <span className="text-sm">{t("paint.needsAuth")}</span>
        <Button asChild size="sm">
          <Link to="/login">{t("common.signIn")}</Link>
        </Button>
      </div>
    );
  }

  /* Group F: only linked accounts paint here, and this one is not linked. */
  if (paintNeedsLink(user)) {
    return <LinkRequiredNotice className={cn("pointer-events-auto", CONTROL_BG)} />;
  }

  /** Easy paint on or off: the desktop button, the phone switch and the T key. */
  const toggleEasyPaint = () => {
    if (!setEasyPaint(!easyPaint)) {
      toast.info(t("paint.easy.noTemplate"), { id: "easy-paint" });
      return;
    }
    // The control shows the state.
    toast.dismiss("easy-paint");
  };
  // A phone has the Easy paint switch inside the palette sheet: the palette button carries its mark.
  const easyMark = isMobile && easyPaint;

  const selected = getColor(selectedColor);
  const brushActive = paintMode && !eraser && !lineTool && !bucketTool && !shapeTool;
  const bucketActive = paintMode && bucketTool;
  const eraserActive = paintMode && eraser;
  // Tools unlock at DISPLAYED levels (pixels-derived, like the ring).
  const level = levelProgress(user.pixelsPainted).currentLevel;
  // Paint bucket unlocks at displayed level 500.
  const bucketUnlocked = level >= BUCKET_TOOL_LEVEL;
  // Gate on charge COST, not count — the owned-flag bonus makes pixels 0.9.
  const tooExpensive = charges != null && queueCost > charges.available + 1e-9;
  const canSubmit = queueLength > 0 && !committing && !tooExpensive;
  // The widest count the paint button is likely to show: as many digits as the
  // charge maximum (at least three), all eights.
  const widestCount = Number("8".repeat(Math.max(3, String(Math.max(queueLength, charges?.max ?? 0)).length)));
  /** Whole charges the queue will spend; shown when the flag bonus applies. */
  const costDisplay = Math.ceil(queueCost - 1e-9);
  const flagBonusActive = queueLength > 0 && costDisplay < queueLength;

  const dropletsLabel =
    user.droplets === 1 ? t("store.balance.one") : t("store.balance", { droplets: user.droplets.toLocaleString() });

  const paletteButton = (
    <button
      type="button"
      data-hotkey="palette"
      aria-label={t("paint.palette")}
      aria-description={easyMark ? t("paint.easy.title.on") : undefined}
      title={t("paint.palette.key")}
      className={cn(
        "relative flex h-10 shrink-0 items-center rounded-lg border border-border bg-surface-raised text-sm transition-colors hover:bg-surface-sunken",
        // A phone has its tools on one line beside the map buttons: a tighter swatch button.
        isMobile ? "gap-1 px-1.5" : "gap-2 px-2.5",
      )}
    >
      <span
        aria-hidden
        className="size-5 rounded border border-text/20"
        style={
          eraser
            ? {
                background:
                  "repeating-conic-gradient(hsl(var(--text-muted)) 0% 25%, hsl(var(--surface-raised)) 0% 50%) 0 0 / 8px 8px",
              }
            : { backgroundColor: selected?.hex ?? "#000" }
        }
      />
      <Palette className="size-4" aria-hidden />
      <span className="sr-only">{selected?.name}</span>
      {easyMark ? (
        <WandSparkles
          data-testid="easy-mark"
          className="absolute -right-1 -top-1 size-3.5 rounded-full bg-primary p-0.5 text-primary-foreground"
          aria-hidden
        />
      ) : null}
    </button>
  );

  const chargesLabel = charges ? t("paint.charges.aria", { count: charges.available, max: charges.max }) : undefined;
  // Plain numerals: the pixel font renders 5/S nearly identically, so counters stay in the UI font.
  const chargesCount = (
    <span
      className="flex items-center gap-1.5 tabular-nums"
      aria-label={chargesLabel}
      title={chargesLabel}
      // Machine-readable hook for community userscripts (template overlay).
      data-openplace-charges={charges ? charges.available : undefined}
      data-openplace-charges-max={charges ? charges.max : undefined}
    >
      <Zap className="size-4 text-warning" aria-hidden />
      <span className="font-semibold">{charges ? `${charges.available}/${charges.max}` : "…"}</span>
    </span>
  );

  // The time until all charges are back; the next single charge is in the tip.
  const fullTime =
    charges && !charges.full ? (
      <span
        className="whitespace-nowrap text-xs tabular-nums text-text-muted"
        title={t("paint.charges.next", { time: formatCountdown(charges.secondsToNext) })}
      >
        {t("paint.charges.full", { time: formatWait(charges.secondsToFull) })}
      </span>
    ) : null;

  const dropletsCount = (
    <span
      className="flex items-center gap-1.5 tabular-nums max-md:gap-1"
      aria-label={dropletsLabel}
      title={dropletsLabel}
      // Machine-readable hook for community userscripts, like the charges.
      data-openplace-droplets={user.droplets}
    >
      <Droplets className="size-4 text-primary max-md:size-3" aria-hidden />
      <span className="font-semibold">{formatDroplets(user.droplets)}</span>
    </span>
  );

  const queueCount = (
    <span
      className={cn("flex items-center gap-1.5 tabular-nums", tooExpensive && "text-danger")}
      aria-live="polite"
      aria-label={t("paint.queued", { count: queueLength })}
      title={t("paint.queued", { count: queueLength })}
    >
      <Paintbrush className="size-4" aria-hidden />
      <span className="font-semibold">{queueLength}</span>
      {flagBonusActive ? (
        <span className="text-xs font-medium text-success" title={t("paint.flagBonus.title")}>
          {t("paint.flagBonus", { cost: costDisplay })}
        </span>
      ) : null}
    </span>
  );

  const undoButton = (
    <Button
      variant="outline"
      size="icon"
      // On a phone it stands alone beside the counters: a full 40 px target.
      className={cn(isMobile && "size-10 rounded-xl bg-map-control-bg text-map-control-text shadow-panel")}
      disabled={!canUndo || committing}
      onClick={undo}
      aria-label={t("paint.undo")}
      title={t("paint.undo")}
    >
      <Undo2 className="size-4" aria-hidden />
    </Button>
  );

  return (
    <div ref={cluster} className="pointer-events-auto flex min-w-0 max-w-full flex-col items-start gap-2" aria-label={t("paint.controls")}>
      {/* Status hints ABOVE the counters — text, not colour-only */}
      {belowPaintZoom ? (
        <p className={cn("px-3 py-1.5 text-xs", CONTROL_BG)} role="status">
          {t("mapx.zoomToPaint", { zoom: NATIVE_ZOOM })}
        </p>
      ) : null}
      {tooExpensive ? (
        <p className={cn("px-3 py-1.5 text-xs text-danger", CONTROL_BG)} role="alert">
          {t("paint.submit.disabled.charges", { need: costDisplay })}
        </p>
      ) : null}

      {/* Charges, droplets and queue summary. */}
      {/* Undo first: it keeps its place when the countdown comes and goes. */}
      <div className="flex items-center gap-2">
        {isMobile ? undoButton : null}
        {isMobile ? (
          <BrushSizePicker
            pixelsPainted={user.pixelsPainted}
            className="size-10 rounded-xl bg-map-control-bg text-map-control-text shadow-panel"
          />
        ) : null}
        {isMobile ? (
          // A phone has no room for all four on one line: two lines in the same 40 px.
          <div className={cn("flex h-10 flex-col justify-center px-2.5 text-sm leading-tight", CONTROL_BG)}>
            <div className="flex items-center gap-3">
              {chargesCount}
              <RechargeBoost />
              {queueCount}
            </div>
            <div className="flex items-center gap-2 text-xs leading-tight text-text-muted">
              {dropletsCount}
              {fullTime}
            </div>
          </div>
        ) : (
          <div className={cn("flex items-center gap-3 px-3 py-2 text-sm", CONTROL_BG)}>
            {chargesCount}
            <RechargeBoost />
            {dropletsCount}
            {queueCount}
            {/* Last: it comes and goes, and nothing after it moves. */}
            {fullTime}
          </div>
        )}
      </div>

      {/* Action row — brush and eraser are mutually exclusive tools. */}
      <div
        className={cn(
          "flex max-w-full items-center",
          // Phone: the row never pushes the map buttons off the screen; on a
          // narrow one the tool buttons give up a little width instead.
          isMobile ? "gap-1 p-1 [&>button]:min-w-0 [&>button]:shrink" : "gap-1.5 p-1.5",
          CONTROL_BG,
        )}
        ref={toolbar}
        role="group"
        aria-label={t("paint.controls")}
      >
        <Button
          variant={brushActive ? "default" : "outline"}
          size="icon"
          data-hotkey="brush"
          onClick={toggleBrushTool}
          aria-pressed={brushActive}
          aria-label={t("paint.mode.toggle")}
          title={brushActive ? t("paint.mode.on") : t("paint.mode.off")}
        >
          {brushActive ? <Paintbrush className="size-4" aria-hidden /> : <Eye className="size-4" aria-hidden />}
        </Button>

        {isMobile ? (
          <>
            <span className="flex shrink-0" onClick={() => setPaletteOpen(true)}>{paletteButton}</span>
            <Sheet open={paletteOpen} onOpenChange={setPaletteOpen}>
              {/* The sheet keeps its height; the swatches scroll inside it (PalettePanel). */}
              <SheetContent side="bottom" className="flex max-h-[75dvh] flex-col overflow-hidden">
                <SheetHeader>
                  <SheetTitle>{t("paint.palette")}</SheetTitle>
                  <SheetDescription className="sr-only">{t("paint.palette")}</SheetDescription>
                </SheetHeader>
                <div className="flex min-h-0 flex-1 flex-col gap-3 px-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
                  {/* Easy paint: strokes select only template pixels of the selected colour. */}
                  <label
                    htmlFor="easy-paint-switch"
                    className="flex h-11 shrink-0 cursor-pointer items-center gap-2.5 rounded-lg border border-border bg-surface-sunken px-3 text-sm font-medium text-text"
                  >
                    <WandSparkles className="size-4 text-primary" aria-hidden />
                    <span className="min-w-0 flex-1 truncate">{t("paint.easy.name")}</span>
                    <Switch id="easy-paint-switch" checked={easyPaint} onCheckedChange={toggleEasyPaint} />
                  </label>
                  <PalettePanel onPicked={closePalette} />
                </div>
              </SheetContent>
            </Sheet>
          </>
        ) : (
          // Controlled by the ui store so the eyedropper (and Escape
          // precedence) can close it — an uncontrolled popover ignored both.
          <Popover open={paletteOpen} onOpenChange={setPaletteOpen}>
            <PopoverTrigger asChild>{paletteButton}</PopoverTrigger>
            <PopoverAnchor virtualRef={cluster as React.RefObject<HTMLDivElement>} />
            {/* Non-modal popover: map shortcuts keep working inside it (hotkeys.ts). */}
            <PopoverContent
              side="top"
              align="start"
              // Never taller than the room over the toolbar: 192 custom colours scroll inside it.
              className="flex max-h-[var(--radix-popover-content-available-height)] w-[17rem] flex-col p-3"
              collisionPadding={8}
              data-map-panel=""
              // Painting on the map is not a reason to close it.
              onInteractOutside={(event) => {
                if (paintMode) event.preventDefault();
              }}
              // Opening with paint mode leaves the focus where it was.
              onOpenAutoFocus={(event) => {
                if (paintMode) event.preventDefault();
              }}
            >
              <PalettePanel compact />
            </PopoverContent>
          </Popover>
        )}

        <Button
          variant={eraserActive ? "destructive" : "outline"}
          size="icon"
          onClick={toggleEraserTool}
          aria-pressed={eraserActive}
          aria-label={t("paint.eraser")}
          title={eraserActive ? t("paint.eraser.on") : t("paint.eraser")}
        >
          <Eraser className="size-4" aria-hidden />
        </Button>

        {isMobile ? null : <BrushSizePicker pixelsPainted={user.pixelsPainted} />}

        {/* Line, rectangle, ellipse and "filled": one button that opens them. */}
        <ShapeTools level={level} />

        {/* Paint bucket: holding the press fills the connected area of one colour; level-500 unlock. */}
        <Button
          variant={bucketActive ? "default" : "outline"}
          size="icon"
          data-hotkey="bucket"
          className={cn("relative", !bucketUnlocked && "opacity-50")}
          onClick={() => {
            if (!bucketUnlocked) {
              toast.info(t("paint.bucket.locked"));
              return;
            }
            toggleBucketTool();
          }}
          aria-pressed={bucketActive}
          aria-disabled={!bucketUnlocked}
          aria-label={bucketUnlocked ? t("paint.bucket") : t("paint.bucket.locked")}
          title={t(!bucketUnlocked ? "paint.bucket.locked" : bucketActive ? "paint.bucket.on" : "paint.bucket")}
        >
          <PaintBucket className="size-4" aria-hidden />
          {!bucketUnlocked ? (
            <Lock
              className="absolute -bottom-0.5 -right-0.5 size-3 rounded-full bg-surface-raised p-px text-text-muted"
              aria-hidden
            />
          ) : null}
        </Button>

        {isMobile ? (
          // The switch is in the palette sheet, which exists only while open: the T key presses this.
          <span hidden>
            <button type="button" tabIndex={-1} data-hotkey="easy" onClick={toggleEasyPaint} />
          </span>
        ) : (
          // Easy paint: strokes select only template pixels of the selected colour.
          <Button
            variant={easyPaint ? "default" : "outline"}
            size="icon"
            onClick={toggleEasyPaint}
            data-hotkey="easy"
            aria-pressed={easyPaint}
            aria-label={t("paint.easy")}
            title={t(easyPaint ? "paint.easy.title.on" : "paint.easy")}
          >
            <WandSparkles className="size-4" aria-hidden />
          </Button>
        )}

        {isMobile ? null : undoButton}

        <Button
          variant="outline"
          size={isMobile ? "icon" : "sm"}
          disabled={queueLength === 0 || committing}
          data-hotkey="discard"
          onClick={clear}
          aria-label={t("paint.discard")}
          title={t("paint.discard")}
        >
          <X className="size-4" aria-hidden />
          {!isMobile ? <span className="ml-1">{t("common.cancel")}</span> : null}
        </Button>

        <Button
          size={isMobile ? "icon" : "sm"}
          data-hotkey="submit"
          disabled={!canSubmit}
          onClick={onCommit}
          aria-label={t("paint.submit", { count: queueLength })}
          title={
            tooExpensive
              ? t("paint.submit.disabled.charges", { need: costDisplay })
              : t("paint.submit.title", { count: queueLength })
          }
        >
          <Check className="size-4" aria-hidden />
          {!isMobile ? (
            // The label keeps one width while the count climbs: a growing button
            // widened the tool row, and the quick palette above re-wrapped its colours.
            <span className="ml-1 grid tabular-nums">
              <span className="invisible col-start-1 row-start-1" aria-hidden>
                {t("paint.submit", { count: widestCount })}
              </span>
              <span className="col-start-1 row-start-1">
                {committing ? t("paint.submit.working") : t("paint.submit", { count: queueLength })}
              </span>
            </span>
          ) : null}
        </Button>
      </div>


      {/* 428 anti-bot step-up: a passed check sends the queue again */}
      <HumanCheckDialog
        siteKey={humanCheck}
        onClose={() => setHumanCheck(null)}
        onVerified={() => {
          setHumanCheck(null);
          onCommit();
        }}
      />

      {/* 451 suspension state */}
      <AlertDialog open={suspension != null} onOpenChange={(open) => !open && setSuspension(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("paint.suspended.title")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("paint.suspended.body", {
                reason:
                  BAN_REASON_MESSAGES[suspension?.err as keyof typeof BAN_REASON_MESSAGES] ??
                  suspension?.err ??
                  "other",
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.close")}</AlertDialogCancel>
            <AlertDialogAction asChild>
              <Link to="/appeal">{t("paint.suspended.appeal")}</Link>
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
