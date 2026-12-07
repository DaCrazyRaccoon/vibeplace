/**
 * Bottom-right navigation cluster: locate-me, measure tool,
 * templates, leaderboards, alliance, archive and about/help, anchored to the corner, with the
 * vector/satellite toggle on mobile.
 */
import { useState } from "react";
import { Link, useLocation } from "react-router";
import { CircleHelp, Flame, History, LayoutTemplate, Loader2, LocateFixed, Ruler, Trophy, UsersRound } from "lucide-react";
import { toast } from "sonner";
import { useMap } from "@/map";
import { cn } from "@/lib/utils";
import { useMapUi } from "./map-ui-store";
import { useTemplates } from "@/templates/store";
import { useHeatmap } from "@/map/heatmap";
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
  const heatmapOn = useHeatmap((s) => s.on);
  const setHeatmapOn = useHeatmap((s) => s.setOn);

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

  return (
    <div className="pointer-events-auto flex flex-col items-end gap-1.5">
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
        onClick={() => setHeatmapOn(!heatmapOn)}
        aria-pressed={heatmapOn}
        aria-label={t("heatmap.title")}
        title={t("heatmap.title")}
        className={cn(BTN, heatmapOn && "bg-primary text-primary-foreground hover:bg-primary/90")}
      >
        <Flame className="size-5" aria-hidden />
      </button>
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
      <button
        type="button"
        onClick={() => setAboutOpen(true)}
        aria-label={t("mapx.help")}
        title={t("about.help")}
        className={BTN}
      >
        <CircleHelp className="size-5" aria-hidden />
      </button>
    </div>
  );
}
