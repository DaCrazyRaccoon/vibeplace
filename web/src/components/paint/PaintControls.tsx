/**
 * PaintControls — the persistent bottom-left paint cluster:
 * charges count/max + live recharge countdown, paint-mode toggle, palette
 * (popover on desktop, bottom sheet on mobile), eraser, queued-pixel count,
 * undo, discard and submit. Undo sits in the action row on desktop; on a
 * phone that row is full, so it sits beside the counters. Submit maps API failures to actionable toasts and the
 * 451 suspension state to a dedicated dialog; the queue is never lost on
 * failure (paint-queue rollback semantics).
 */
import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router";
import { Check, Eraser, Eye, Lock, Paintbrush, Palette, Slash, Undo2, WandSparkles, X, Zap } from "lucide-react";
import { toast } from "sonner";
import { toggleBrushTool, toggleEraserTool, toggleLineTool, usePaintQueue } from "@/map";
import { ApiError, BAN_REASON_MESSAGES, type PaintSuspension } from "@/api";
import { useAuthStore } from "@/stores/auth";
import { getColor } from "@/game/palette";
import { levelProgress } from "@/game/levels";
import { NATIVE_ZOOM } from "@/game/coords";
import { useIsMobile } from "@/hooks/use-mobile";
import { Button } from "@/components/ui/button";
import {
  Popover,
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
import { cn } from "@/lib/utils";
import { useT } from "@/i18n";
import { useMapUi } from "@/components/map/map-ui-store";
import { PalettePanel } from "./PalettePanel";
import { setEasyPaint, useEasyPaint } from "@/components/map/easy-paint";
import { formatCountdown, useCharges } from "./use-charges";
import { HumanCheckDialog } from "./HumanCheckDialog";
import { getAntibotConfig } from "@/lib/antibot";

const CONTROL_BG =
  "rounded-xl border border-border bg-map-control-bg text-map-control-text shadow-panel";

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
  const easyPaint = useEasyPaint((s) => s.enabled);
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

  const selected = getColor(selectedColor);
  const brushActive = paintMode && !eraser && !lineTool;
  const eraserActive = paintMode && eraser;
  const lineActive = paintMode && lineTool;
  // Line tool unlocks at DISPLAYED level 100 (pixels-derived, like the ring).
  const lineUnlocked = levelProgress(user.pixelsPainted).currentLevel >= 100;
  // Gate on charge COST, not count — the owned-flag bonus makes pixels 0.9.
  const tooExpensive = charges != null && queueCost > charges.available + 1e-9;
  const canSubmit = queueLength > 0 && !committing && !tooExpensive;
  /** Whole charges the queue will spend; shown when the flag bonus applies. */
  const costDisplay = Math.ceil(queueCost - 1e-9);
  const flagBonusActive = queueLength > 0 && costDisplay < queueLength;

  const paletteButton = (
    <button
      type="button"
      aria-label={t("paint.palette")}
      title={t("paint.palette")}
      className="flex h-10 items-center gap-2 rounded-lg border border-border bg-surface-raised px-2.5 text-sm transition-colors hover:bg-surface-sunken"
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
    </button>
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
    <div className="pointer-events-auto flex flex-col items-start gap-2" aria-label={t("paint.controls")}>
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

      {/* Charges + queue summary. Plain numerals — the pixel font renders
          5/S nearly identically, so counters stay in the UI font. */}
      {/* Undo first: it keeps its place when the countdown comes and goes. */}
      <div className="flex items-center gap-2">
        {isMobile ? undoButton : null}
        <div className={cn("flex items-center gap-3 px-3 py-2 text-sm", CONTROL_BG)}>
          <span
            className="flex items-center gap-1.5 tabular-nums"
            aria-label={
              charges ? t("paint.charges.aria", { count: charges.available, max: charges.max }) : undefined
            }
            title={charges ? t("paint.charges.aria", { count: charges.available, max: charges.max }) : undefined}
            // Machine-readable hook for community userscripts (template overlay).
            data-openplace-charges={charges ? charges.available : undefined}
            data-openplace-charges-max={charges ? charges.max : undefined}
          >
            <Zap className="size-4 text-warning" aria-hidden />
            <span className="font-semibold">
              {charges ? `${charges.available}/${charges.max}` : "…"}
            </span>
            {charges && !charges.full ? (
              <span className="text-xs text-text-muted">
                {t("paint.charges.next", { time: formatCountdown(charges.secondsToNext) })}
              </span>
            ) : null}
          </span>
          <span
            className={cn(
              "flex items-center gap-1.5 tabular-nums",
              tooExpensive && "text-danger",
            )}
            aria-live="polite"
            aria-label={t("paint.queued", { count: queueLength })}
            title={t("paint.queued", { count: queueLength })}
          >
            <Paintbrush className="size-4" aria-hidden />
            <span className="font-semibold">{queueLength}</span>
            {flagBonusActive ? (
              <span
                className="text-xs font-medium text-success"
                title={t("paint.flagBonus.title")}
              >
                {t("paint.flagBonus", { cost: costDisplay })}
              </span>
            ) : null}
          </span>
        </div>
      </div>

      {/* Action row — brush and eraser are mutually exclusive tools. */}
      <div className={cn("flex items-center gap-1.5 p-1.5", CONTROL_BG)} role="group" aria-label={t("paint.controls")}>
        <Button
          variant={brushActive ? "default" : "outline"}
          size="icon"
          onClick={toggleBrushTool}
          aria-pressed={brushActive}
          aria-label={t("paint.mode.toggle")}
          title={brushActive ? t("paint.mode.on") : t("paint.mode.off")}
        >
          {brushActive ? <Paintbrush className="size-4" aria-hidden /> : <Eye className="size-4" aria-hidden />}
        </Button>

        {isMobile ? (
          <>
            <span onClick={() => setPaletteOpen(true)}>{paletteButton}</span>
            <Sheet open={paletteOpen} onOpenChange={setPaletteOpen}>
              <SheetContent side="bottom" className="max-h-[75dvh] overflow-y-auto">
                <SheetHeader>
                  <SheetTitle>{t("paint.palette")}</SheetTitle>
                  <SheetDescription className="sr-only">{t("paint.palette")}</SheetDescription>
                </SheetHeader>
                <div className="px-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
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
            {/* Non-modal popover: map shortcuts keep working inside it (hotkeys.ts). */}
            <PopoverContent side="top" align="start" className="w-80" data-map-panel="">
              <PalettePanel />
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

        {/* Line tool — level-100 unlock; below that it sits dimmed+locked. */}
        <Button
          variant={lineActive ? "default" : "outline"}
          size="icon"
          className={cn("relative", !lineUnlocked && "opacity-50")}
          onClick={() => {
            if (!lineUnlocked) {
              toast.info(t("paint.line.locked"));
              return;
            }
            toggleLineTool();
          }}
          aria-pressed={lineActive}
          aria-disabled={!lineUnlocked}
          aria-label={lineUnlocked ? t("paint.line") : t("paint.line.locked")}
          title={
            !lineUnlocked
              ? t("paint.line.locked")
              : lineActive
                ? t("paint.line.on")
                : t("paint.line")
          }
        >
          <Slash className="size-4" aria-hidden />
          {!lineUnlocked ? (
            <Lock
              className="absolute -bottom-0.5 -right-0.5 size-3 rounded-full bg-surface-raised p-px text-text-muted"
              aria-hidden
            />
          ) : null}
        </Button>

        {/* Easy paint (template tool): strokes select only template pixels of the selected colour. */}
        <Button
          variant={easyPaint ? "default" : "outline"}
          size="icon"
          onClick={() => {
            const next = !easyPaint;
            setEasyPaint(next).then(
              // Only "on" explains itself: the button shows the state.
              () => (next ? toast.info(t("paint.easy.on"), { id: "easy-paint" }) : toast.dismiss("easy-paint")),
              () => toast.error(t("mapx.templates.error")),
            );
          }}
          aria-pressed={easyPaint}
          aria-label={t("paint.easy")}
          title={t(easyPaint ? "paint.easy.title.on" : "paint.easy.title")}
        >
          <WandSparkles className="size-4" aria-hidden />
        </Button>

        {isMobile ? null : undoButton}

        <Button
          variant="outline"
          size={isMobile ? "icon" : "sm"}
          disabled={queueLength === 0 || committing}
          onClick={clear}
          aria-label={t("paint.discard")}
          title={t("paint.discard")}
        >
          <X className="size-4" aria-hidden />
          {!isMobile ? <span className="ml-1">{t("common.cancel")}</span> : null}
        </Button>

        <Button
          size={isMobile ? "icon" : "sm"}
          disabled={!canSubmit}
          onClick={onCommit}
          aria-label={t("paint.submit", { count: queueLength })}
          title={
            tooExpensive
              ? t("paint.submit.disabled.charges", { need: costDisplay })
              : t("paint.submit", { count: queueLength })
          }
        >
          <Check className="size-4" aria-hidden />
          {!isMobile ? (
            <span className="ml-1">
              {committing ? t("paint.submit.working") : t("paint.submit", { count: queueLength })}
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
