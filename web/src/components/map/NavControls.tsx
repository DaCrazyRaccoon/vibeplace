/**
 * Bottom-right navigation cluster: locate-me, measure tool,
 * templates, leaderboards, alliance, archive and about/help, anchored to the corner, with the
 * vector/satellite toggle on mobile.
 */
import { useEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router";
import { CircleHelp, Ellipsis, History, LayoutTemplate, Loader2, LocateFixed, Ruler, Pencil, Trophy, UsersRound } from "lucide-react";
import { toast } from "sonner";
import { useMap } from "@/map";
import { cn } from "@/lib/utils";
import { useMapUi } from "./map-ui-store";
import { useTemplates } from "@/templates/store";
import { useIsMobile } from "@/hooks/use-mobile";
import { useT } from "@/i18n";

const BTN =
  "flex h-10 w-10 items-center justify-center rounded-xl border border-border bg-map-control-bg text-map-control-text shadow-panel transition-colors hover:bg-surface-sunken";

export function NavControls() {
  const t = useT();
  const { flyTo } = useMap();
  // The archive opens at the place the player is looking at.
  const { search } = useLocation();
  const [locating, setLocating] = useState(false);
  const measureActive = useMapUi((s) => s.measureActive);
  const setMeasureActive = useMapUi((s) => s.setMeasureActive);
  const setLeaderboardOpen = useMapUi((s) => s.setLeaderboardOpen);
  const setAllianceOpen = useMapUi((s) => s.setAllianceOpen);
  const setAboutOpen = useMapUi((s) => s.setAboutOpen);
  const templatesOpen = useTemplates((s) => s.panelOpen);
  const setTemplatesOpen = useTemplates((s) => s.setPanelOpen);
  const openEditor = useTemplates((s) => s.openEditor);
  const [moreOpen, setMoreOpen] = useState(false);
  const isMobile = useIsMobile();
  const rail = useRef<HTMLDivElement>(null);
  const moreButton = useRef<HTMLButtonElement>(null);
  // A tap anywhere else folds More again.
  useEffect(() => {
    if (!moreOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!rail.current?.contains(event.target as Node)) setMoreOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setMoreOpen(false);
      moreButton.current?.focus();
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    // The revealed buttons come first in the rail: start the keyboard there.
    if (moreButton.current === document.activeElement) {
      rail.current?.querySelector<HTMLElement>("#nav-more button")?.focus();
    }
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [moreOpen]);

  const locate = () => {
    if (!("geolocation" in navigator)) {
      toast.error(t("mapx.locate.error"));
      return;
    }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating(false);
        flyTo({ lng: pos.coords.longitude, lat: pos.coords.latitude }, 13);
      },
      () => {
        setLocating(false);
        toast.error(t("mapx.locate.error"));
      },
      { timeout: 10_000, maximumAge: 60_000 },
    );
  };

  // A new player has to find this one: on a wide screen it stays out of More.
  const help = (
    <button
      type="button"
      onClick={() => setAboutOpen(true)}
      aria-label={t("mapx.help")}
      title={t("about.help")}
      className={BTN}
    >
      <CircleHelp className="size-5" aria-hidden />
    </button>
  );

  const secondary = (
    <>
      <button
        type="button"
        onClick={() => setLeaderboardOpen(true)}
        aria-label={t("mapx.leaderboard")}
        title={t("mapx.leaderboard")}
        className={BTN}
      >
        <Trophy className="size-5" aria-hidden />
      </button>
      <button
        type="button"
        onClick={() => setAllianceOpen(true)}
        aria-label={t("mapx.alliance")}
        title={t("mapx.alliance")}
        className={BTN}
      >
        <UsersRound className="size-5" aria-hidden />
      </button>
      <Link
        to={{ pathname: "/archive", search }}
        aria-label={t("mapx.archive")}
        title={t("mapx.archive")}
        className={BTN}
      >
        <History className="size-5" aria-hidden />
      </Link>
      {isMobile ? help : null}
    </>
  );

  return (
    // A phone held sideways is too short for one column: the rail folds into two.
    <div ref={rail} className="pointer-events-auto flex flex-col items-end gap-1.5 [@media(max-height:520px)]:grid [@media(max-height:520px)]:grid-flow-col [@media(max-height:520px)]:grid-rows-4">
      {/* The lesser buttons wait behind More, so the rail covers less of the map. They open above the
          rail, which hangs from the bottom: the main buttons stay where they are. */}
      {moreOpen ? (
        <div id="nav-more" className="flex flex-col items-end gap-1.5 [@media(max-height:520px)]:contents" onClick={() => setMoreOpen(false)}>
          {secondary}
        </div>
      ) : null}
      {isMobile ? null : help}
      <button
        type="button"
        onClick={locate}
        disabled={locating}
        aria-label={locating ? t("mapx.locate.loading") : t("mapx.locate")}
        title={t("mapx.locate")}
        className={cn(BTN, "disabled:opacity-60")}
      >
        {locating ? (
          <Loader2 className="size-5 animate-spin" aria-hidden />
        ) : (
          <LocateFixed className="size-5" aria-hidden />
        )}
      </button>
      <button
        type="button"
        onClick={() => setMeasureActive(!measureActive)}
        aria-pressed={measureActive}
        aria-label={measureActive ? t("mapx.measure.exit") : t("mapx.measure")}
        title={measureActive ? t("mapx.measure.exit") : t("mapx.measure")}
        className={cn(BTN, measureActive && "bg-primary text-primary-foreground hover:bg-primary/90")}
      >
        <Ruler className="size-5" aria-hidden />
      </button>
      <button
        type="button"
        onClick={() => setTemplatesOpen(!templatesOpen)}
        aria-expanded={templatesOpen}
        aria-controls="templates-panel"
        aria-label={t("mapx.templates")}
        title={t("mapx.templates")}
        className={cn(BTN, templatesOpen && "bg-primary text-primary-foreground hover:bg-primary/90")}
      >
        <LayoutTemplate className="size-5" aria-hidden />
      </button>
      <button
        type="button"
        onClick={() => openEditor()}
        aria-haspopup="dialog"
        aria-label={t("tpl.editor")}
        title={t("tpl.editor")}
        className={BTN}
      >
        <Pencil className="size-5" aria-hidden />
      </button>
      <button
        type="button"
        ref={moreButton}
        onClick={() => setMoreOpen(!moreOpen)}
        aria-expanded={moreOpen}
        aria-controls={moreOpen ? "nav-more" : undefined}
        aria-label={t("mapx.more")}
        title={t("mapx.more")}
        className={cn(BTN, moreOpen && "border-primary bg-surface-sunken")}
      >
        <Ellipsis className="size-5" aria-hidden />
      </button>
    </div>
  );
}
