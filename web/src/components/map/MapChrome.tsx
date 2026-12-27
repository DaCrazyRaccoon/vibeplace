/**
 * MapChrome — the overlay layout for the full-screen map experience:
 *
 *   top-left:     brand + search (+ random) + region readout
 *   top-right:    account menu (level ring, unread badge, theme, logout)
 *                 + vector/satellite toggle
 *   bottom-right: locate / measure / leaderboards / help
 *   bottom-left:  paint controls + queued count
 *   (MapLibre's own controls are off: no zoom, compass, scale or attribution)
 *
 * Owns cross-chrome keyboard (Escape precedence), zoom tracking for
 * paint gating, and the pixel-inspection wiring (clicks in inspect mode).
 */
import { NATIVE_ZOOM } from "@/game/coords";
import { useEffect, useRef } from "react";
import { Link } from "react-router";
import { toast } from "sonner";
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
import {
  EventOutlineLayer,
  BlindOverlayLayer,
  MapView,
  PaintLayer,
  PixelDimToggle,
  PixelSelectionLayer,
  TileGridLayer,
  PaintAreaLayer,
  TileGridToggle,
  RegionLinesLayer,
  RegionModeToggle,
  useMap,
  type PixelSelection,
} from "@/map";
import { useAuthStore } from "@/stores/auth";
import { Button } from "@/components/ui/button";
import { useT } from "@/i18n";
import { useIsMobile } from "@/hooks/use-mobile";
import { useToastClearance } from "@/hooks/use-toast-clearance";
import { BrandMark } from "@/components/Layout";
import { PaintControls } from "@/components/paint/PaintControls";
import { PaintInputLayer } from "@/components/paint/PaintInputLayer";
import { BrushOutline } from "@/components/paint/BrushOutline";
import { ShapeSizeReadout } from "@/components/paint/ShapeSizeReadout";
import { ColorPickerLayer } from "@/components/paint/ColorPickerLayer";
import { MapModeToggle } from "@/map/MapModeToggle";
import { MapStylePicker } from "@/map/MapStylePicker";
import { shouldHandleShortcut } from "@/map/hotkeys";
import { HeatmapLayer } from "@/map/HeatmapLayer";
import { useHeatmap } from "@/map/heatmap";
import { HeatmapPanel } from "./HeatmapPanel";
import { HeatmapToggle } from "./HeatmapToggle";
import { Layers } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { isSuspended, useMapUi } from "./map-ui-store";
import { cn } from "@/lib/utils";
import { useTemplates } from "@/templates/store";
import { TemplateLayer } from "@/templates/TemplateLayer";
import { TemplateDrop } from "@/templates/TemplateDrop";
import { TemplatePlacement } from "@/templates/TemplatePlacement";
import { TemplatesPanel } from "@/templates/TemplatesPanel";
import { TemplateImportDialog, TemplateShareDialog } from "@/templates/TemplateDialogs";
import { TemplateEditor } from "@/templates/TemplateEditor";
import { SearchBar } from "./SearchBar";
import { RegionReadout } from "./RegionReadout";
import { EventChips } from "./EventChip";
import { AccountMenu } from "./AccountMenu";
import { NavControls } from "./NavControls";
import { PixelInfoPanel } from "./PixelInfoPanel";
import { ReportDialog } from "./ReportDialog";
import { FavoritesPanel } from "./FavoritesPanel";
import { FavoritesMarkers } from "./FavoritesMarkers";
import { AllianceHqMarkers } from "./AllianceHqMarkers";
import { AllianceTemplateSync } from "./AllianceTemplateSync";
import { NotificationsPanel } from "./NotificationsPanel";
import { LeaderboardDialog } from "./LeaderboardDialog";
import { AllianceDialog } from "./AllianceDialog";
import { MeasureHandles } from "./MeasureHandles";
import { enableMiddleButtonPan } from "@/map/middle-pan";
import { AboutDialog } from "./AboutDialog";
import { MeasureTool } from "./MeasureTool";
import { KeyboardPan } from "./KeyboardPan";
import { TemplateLink } from "./TemplateLink";

const CONTROL_BG =
  "rounded-xl border border-border bg-map-control-bg text-map-control-text shadow-panel";

/** Escape precedence: Radix layers first, then measure, then pixel panel, then the templates panel, then the heatmap, then the paint tool (PaintLayer). */
function useEscapePrecedence() {
  const isMobile = useIsMobile();
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      // Escape in a text field (the search box), a menu or a dialog belongs
      // to that element — it must not also close the measure tool or the
      // pixel panel (audit B-60).
      if (event.key !== "Escape" || !shouldHandleShortcut(event)) return;
      const s = useMapUi.getState();
      // Radix-managed layers handle their own Escape — don't interfere.
      if (
        s.favoritesOpen ||
        s.notificationsOpen ||
        s.leaderboardOpen ||
        s.allianceOpen ||
        s.aboutOpen ||
        s.paletteOpen ||
        s.reportTarget != null ||
        (s.pixelInfoOpen && isMobile)
      ) {
        return;
      }
      // Template dialogs and the phone sheet are Radix layers too; placing a
      // template owns Escape (it cancels the move).
      const tpl = useTemplates.getState();
      if (tpl.importCode != null || tpl.sharingId != null || tpl.editing != null || tpl.placing != null || (tpl.panelOpen && isMobile)) return;
      if (s.measureActive) {
        event.stopImmediatePropagation();
        s.setMeasureActive(false);
        return;
      }
      if (s.pixelInfoOpen) {
        event.stopImmediatePropagation();
        s.closePixelInfo();
        return;
      }
      if (tpl.panelOpen) {
        event.stopImmediatePropagation();
        tpl.setPanelOpen(false);
        return;
      }
      // The heatmap panel is the last one to close.
      const heatmap = useHeatmap.getState();
      if (heatmap.on) {
        event.stopImmediatePropagation();
        heatmap.setOn(false);
      }
      // Otherwise fall through: PaintLayer unequips the active tool.
    };
    // Capture phase → runs before PaintLayer's bubble listener.
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [isMobile]);
}

/**
 * A middle-button drag moves the map, with or without a tool. Paint mode and
 * the area tool bring their own (they own the left button), so this one
 * stands down while either is on.
 */
function MiddleButtonPan() {
  const { map } = useMap();
  const paintMode = useMapUi((s) => s.paintMode);
  const measureActive = useMapUi((s) => s.measureActive);
  useEffect(() => {
    if (!map || paintMode || measureActive) return;
    return enableMiddleButtonPan(map);
  }, [map, paintMode, measureActive]);
  return null;
}

/**
 * Keep the paint-zoom gate in the ui store. Only the derived boolean is
 * stored and only when it changes (audit P19): the raw zoom used to be
 * written on every animation frame for a consumer that needs one bit.
 */
function ZoomTracker() {
  const { map } = useMap();
  const setBelowPaintZoom = useMapUi((s) => s.setBelowPaintZoom);
  useEffect(() => {
    if (!map) return;
    let last: boolean | null = null;
    const update = () => {
      const below = map.getZoom() < NATIVE_ZOOM;
      if (below === last) return;
      last = below;
      setBelowPaintZoom(below);
    };
    update();
    map.on("zoom", update);
    return () => {
      map.off("zoom", update);
    };
  }, [map, setBelowPaintZoom]);
  return null;
}

export default function MapChrome() {
  const t = useT();
  // Only what the chrome itself shows: every /me answer is a new user
  // object, which used to re-render the whole chrome (audit P-52b).
  const signedIn = useAuthStore((s) => s.user != null);
  const banned = useAuthStore((s) => s.user?.banned ?? false);
  const timeoutUntil = useAuthStore((s) => s.user?.timeoutUntil ?? null);
  const paintMode = useMapUi((s) => s.paintMode);
  const measureActive = useMapUi((s) => s.measureActive);
  const colorPickerActive = useMapUi((s) => s.colorPickerActive);
  const selectPixel = useMapUi((s) => s.selectPixel);

  // Suspended players can look around, but every game control answers with
  // the appeal prompt instead of acting — appeals happen on the website.
  // The prompt lives in the ui store: the Space/E hotkeys open it too.
  const suspended = signedIn && isSuspended({ banned, timeoutUntil });
  const suspendedPrompt = useMapUi((s) => s.suspendedPrompt);
  const setSuspendedPrompt = useMapUi((s) => s.setSuspendedPrompt);
  const guardSuspended = (event: React.MouseEvent) => {
    if (!suspended) return;
    event.preventDefault();
    event.stopPropagation();
    setSuspendedPrompt(true);
  };

  // A suspension changing mid-session (SSE → /me refetch) is announced on
  // the spot: the appeal prompt opens when it lands, a toast when it lifts.
  // Only true transitions of the same signed-in account count — never the
  // initial render or signing in while suspended.
  useEffect(() => {
    return useAuthStore.subscribe((state, previous) => {
      if (!state.user || !previous.user || state.user.id !== previous.user.id) return;
      const was = isSuspended(previous.user);
      const now = isSuspended(state.user);
      if (was === now) return;
      if (now) {
        setSuspendedPrompt(true);
      } else {
        setSuspendedPrompt(false);
        toast.success(t("suspended.lifted"));
      }
    });
  }, [t, setSuspendedPrompt]);
  // The prompt belongs to this page: leaving the map (e.g. through its appeal
  // link) closes it, as the old component state did.
  useEffect(() => () => setSuspendedPrompt(false), [setSuspendedPrompt]);

  useEscapePrecedence();
  const isMobile = useIsMobile();
  /* Desktop toasts rise above the paint buttons when those reach the middle. */
  const paintCluster = useRef<HTMLDivElement>(null);
  useToastClearance(paintCluster, !isMobile);
  const { mode } = useMap();
  const overlayToggleOn = useMapUi((s) => s.regionLines || s.pixelsDimmed || s.tileGrid);
  const heatmapOn = useHeatmap((s) => s.on);
  const anyToggleOn = overlayToggleOn || heatmapOn || mode === "satellite";
  const mapToggles = (
    <>
      <MapModeToggle />
      <MapStylePicker />
      <RegionModeToggle />
      <PixelDimToggle />
      <TileGridToggle />
      <HeatmapToggle />
    </>
  );

  // One button for the four map toggles: they cover less of the map. On a
  // phone it sits under the account button and opens downwards.
  const mapOptions = (phone: boolean) => (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={t("mapx.mapOptions")}
          title={t("mapx.mapOptions")}
          className={cn(
            "flex h-10 w-10 items-center justify-center rounded-xl border bg-map-control-bg shadow-panel transition-colors hover:bg-surface-sunken data-[state=open]:border-primary data-[state=open]:bg-surface-sunken",
            // Folded, it still says that one of its toggles is on.
            anyToggleOn ? "border-primary text-primary" : "border-border text-map-control-text",
          )}
        >
          <Layers className="size-5" aria-hidden />
        </button>
      </PopoverTrigger>
      {/* On a phone the toggles go down the right edge: a row would cover the region chip. */}
      <PopoverContent side="bottom" align="end" sideOffset={6} className={cn("flex w-auto gap-1.5 border-0 bg-transparent p-0 shadow-none", phone && "flex-col")}>
        {mapToggles}
      </PopoverContent>
    </Popover>
  );

  // Placing a template takes the bottom of the screen: its own bar replaces
  // the paint and nav clusters until Done or Cancel.
  const placing = useTemplates((s) => s.placing != null);

  // Inspect mode only: clicking selects a pixel (paint/measure modes consume
  // clicks through their own layers).
  const onSelect = (selection: PixelSelection | null) => selectPixel(selection);

  return (
    <>
      {/* Layers + trackers (no visual output of their own) */}
      <MapView />
      <ZoomTracker />
      <KeyboardPan />
      <TemplateLink />
      <PaintLayer />
      <HeatmapLayer />
      <TemplateLayer />
      <RegionLinesLayer />
      <TileGridLayer />
      <PaintAreaLayer />
      <EventOutlineLayer />
      <BlindOverlayLayer />
      <PaintInputLayer />
      <BrushOutline />
      <ShapeSizeReadout />
      <ColorPickerLayer />
      <PixelSelectionLayer
        enabled={!paintMode && !measureActive && !colorPickerActive}
        onSelect={onSelect}
      />
      <FavoritesMarkers />
      <AllianceHqMarkers />
      <AllianceTemplateSync />

      {/* Chrome corners */}
      <div
        className="pointer-events-none absolute inset-0 z-10"
        style={{
          paddingTop: "max(0.75rem, env(safe-area-inset-top))",
          paddingRight: "max(0.75rem, env(safe-area-inset-right))",
          paddingLeft: "max(0.75rem, env(safe-area-inset-left))",
        }}
      >
        {/* Top row */}
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 flex-1 flex-col items-start gap-2 sm:max-w-2xl">
            <div className="pointer-events-auto flex w-full items-center gap-2">
              <div className={CONTROL_BG + " flex h-10 shrink-0 items-center px-1 sm:h-auto sm:px-3 sm:py-2"}>
                <BrandMark compact />
              </div>
              {/* Capped at the field's own limit plus the dice button, so no
                  empty stretch is left before the map toggles. */}
              <SearchBar className="min-w-0 flex-1 sm:max-w-[27rem]" />
              {/* Map toggles — icon-only, next to the dice button. On phones
                  they sit under the account button (no room in this row). */}
              {isMobile ? null : mapOptions(false)}
            </div>
            <RegionReadout />
            <EventChips />
          </div>
          <div className="pointer-events-auto flex shrink-0 flex-col items-end gap-2">
            {signedIn ? (
              <div className={CONTROL_BG + " p-1"}>
                <AccountMenu />
              </div>
            ) : (
              <Button asChild className="h-10">
                <Link to="/login">{t("common.signIn")}</Link>
              </Button>
            )}
            {isMobile ? mapOptions(true) : null}
          </div>
        </div>

        {/* Bottom row: pinned to the bottom edge. On a short screen (a phone held sideways) it
            overlaps the top row instead of being pushed below the screen, out of reach. */}
        <div
          className={placing ? "hidden" : "absolute flex items-end justify-between gap-2"}
          style={{
            right: "max(0.75rem, env(safe-area-inset-right))",
            bottom: "max(0.75rem, env(safe-area-inset-bottom))",
            left: "max(0.75rem, env(safe-area-inset-left))",
          }}
        >
          {/* Paint cluster */}
          {/* Level with the bottom of the map buttons beside it: no empty band under the bar. */}
          <div ref={paintCluster} className="min-w-0" onClickCapture={guardSuspended}>
            <PaintControls />
          </div>
          {/* Nav cluster — anchored to the corner (the built-in zoom/compass
              controls it used to clear were removed). */}
          <div onClickCapture={guardSuspended}>
            <NavControls />
          </div>
        </div>
      </div>

      {/* Suspended players: every game control opens this instead. */}
      <AlertDialog open={suspendedPrompt} onOpenChange={setSuspendedPrompt}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("suspended.gate.title")}</AlertDialogTitle>
            <AlertDialogDescription>{t("suspended.gate.body")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.close")}</AlertDialogCancel>
            <AlertDialogAction asChild>
              <Link to="/appeal">{t("suspended.gate.appeal")}</Link>
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Panels, sheets & dialogs */}
      <PixelInfoPanel />
      <TemplatePlacement />
      <TemplateDrop />
      <TemplatesPanel />
      <TemplateImportDialog />
      <TemplateShareDialog />
      <TemplateEditor />
      <MeasureTool />
      <MeasureHandles />
      <MiddleButtonPan />
      <HeatmapPanel />
      <ReportDialog />
      <FavoritesPanel />
      <NotificationsPanel />
      <LeaderboardDialog />
      <AllianceDialog />
      <AboutDialog />
    </>
  );
}
