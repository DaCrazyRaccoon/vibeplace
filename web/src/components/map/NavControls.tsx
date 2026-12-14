/**
 * Bottom-right navigation cluster: locate-me, measure tool,
 * templates, leaderboards, alliance, archive and about/help, anchored to the corner, with the
 * vector/satellite toggle on mobile.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useLocation } from "react-router";
import {
  CircleHelp,
  Ellipsis,
  History,
  LayoutTemplate,
  Loader2,
  LocateFixed,
  Ruler,
  Pencil,
  SlidersHorizontal,
  Trophy,
  UsersRound,
} from "lucide-react";
import { toast } from "sonner";
import { useMap } from "@/map";
import { cn } from "@/lib/utils";
import { useMapUi } from "./map-ui-store";
import { useTemplates } from "@/templates/store";
import { useT } from "@/i18n";
import { useAuthStore } from "@/stores/auth";
import {
  RAIL_BUTTONS,
  useRailPinned,
  type RailButton,
} from "@/lib/rail-buttons";
import { RailButtonsDialog } from "./RailButtonsDialog";
import { useMyChatUnread } from "./alliance-chat-unread";
import { useMyGoalsWaiting } from "./alliance-goals-waiting";

/** New alliance chat messages: on the alliance button, and on More while it hides that button. */
const UNREAD_DOT = "absolute right-1.5 top-1.5 size-2 rounded-full bg-primary ring-2 ring-map-control-bg";

/** Alliance rewards to claim: a count on the other corner, so it and the chat dot can both show. */
const REWARDS_BADGE =
  "absolute -left-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-danger px-1 text-[10px] font-semibold leading-none text-white tabular-nums";

const BTN =
  "flex h-10 w-10 items-center justify-center rounded-xl border border-border bg-map-control-bg text-map-control-text shadow-panel transition-colors hover:bg-surface-sunken";

const MORE_OPEN_KEY = "openplace:nav:more";

function readMoreOpen(): boolean {
  try {
    return window.localStorage.getItem(MORE_OPEN_KEY) === "1";
  } catch {
    return false;
  }
}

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
  // More stays the way the player left it, also on the next visit.
  const [moreOpen, setMoreOpenState] = useState(readMoreOpen);
  const setMoreOpen = (open: boolean) => {
    setMoreOpenState(open);
    try {
      window.localStorage.setItem(MORE_OPEN_KEY, open ? "1" : "0");
    } catch {
      /* private mode: it lasts for this visit only */
    }
  };
  // The player chooses which buttons stay in view (kept on the account); the rest wait behind More.
  const pinned = useRailPinned();
  const signedIn = useAuthStore((s) => s.user !== null);
  const chatUnread = useMyChatUnread();
  const rewards = useMyGoalsWaiting();
  const allianceLabel = chatUnread ? t("mapx.alliance.unread") : rewards > 0 ? t("mapx.alliance.rewards") : t("mapx.alliance");
  const [customizeOpen, setCustomizeOpen] = useState(false);
  const rail = useRef<HTMLDivElement>(null);
  const moreButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    // The revealed buttons come first in the rail: start the keyboard there.
    if (moreOpen && moreButton.current === document.activeElement) {
      rail.current?.querySelector<HTMLElement>("#nav-more button")?.focus();
    }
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

  const element: Record<RailButton, ReactNode> = {
    leaderboard: (
      <button
        key="leaderboard"
        type="button"
        onClick={() => setLeaderboardOpen(true)}
        aria-label={t("mapx.leaderboard")}
        title={t("mapx.leaderboard")}
        className={BTN}
      >
        <Trophy className="size-5" aria-hidden />
      </button>
    ),
    alliance: (
      <button
        key="alliance"
        type="button"
        // With unread messages the dialog opens on the chat; with rewards, on the goals.
        onClick={() => setAllianceOpen(true, chatUnread ? "chat" : rewards > 0 ? "overview" : undefined)}
        aria-label={allianceLabel}
        title={allianceLabel}
        className={cn(BTN, "relative")}
      >
        <UsersRound className="size-5" aria-hidden />
        {chatUnread ? <span aria-hidden data-testid="rail-chat-unread" className={UNREAD_DOT} /> : null}
        {rewards > 0 ? (
          <span aria-hidden data-testid="rail-alliance-rewards" className={REWARDS_BADGE}>
            {rewards > 9 ? "9+" : rewards}
          </span>
        ) : null}
      </button>
    ),
    archive: (
      <Link
        key="archive"
        to={{ pathname: "/archive", search }}
        aria-label={t("mapx.archive")}
        title={t("mapx.archive")}
        className={BTN}
      >
        <History className="size-5" aria-hidden />
      </Link>
    ),
    help: (
      <button
        key="help"
        type="button"
        onClick={() => setAboutOpen(true)}
        aria-label={t("mapx.help")}
        title={t("about.help")}
        className={BTN}
      >
        <CircleHelp className="size-5" aria-hidden />
      </button>
    ),
    locate: (
      <button
        key="locate"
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
    ),
    measure: (
      <button
        key="measure"
        type="button"
        onClick={() => setMeasureActive(!measureActive)}
        aria-pressed={measureActive}
        aria-label={measureActive ? t("mapx.measure.exit") : t("mapx.measure")}
        title={measureActive ? t("mapx.measure.exit") : t("mapx.measure")}
        className={cn(
          BTN,
          measureActive &&
            "bg-primary text-primary-foreground hover:bg-primary/90",
        )}
      >
        <Ruler className="size-5" aria-hidden />
      </button>
    ),
    templates: (
      <button
        key="templates"
        type="button"
        onClick={() => setTemplatesOpen(!templatesOpen)}
        aria-expanded={templatesOpen}
        aria-controls="templates-panel"
        aria-label={t("mapx.templates")}
        title={t("mapx.templates")}
        className={cn(
          BTN,
          templatesOpen &&
            "bg-primary text-primary-foreground hover:bg-primary/90",
        )}
      >
        <LayoutTemplate className="size-5" aria-hidden />
      </button>
    ),
    editor: (
      <button
        key="editor"
        type="button"
        onClick={() => openEditor()}
        aria-haspopup="dialog"
        aria-label={t("tpl.editor")}
        title={t("tpl.editor")}
        className={BTN}
      >
        <Pencil className="size-5" aria-hidden />
      </button>
    ),
  };
  const hidden = RAIL_BUTTONS.filter((id) => !pinned.includes(id));
  // More is there while it has something to reveal: hidden buttons, or the chooser.
  const hasMore = hidden.length > 0 || signedIn;
  // The alliance button is folded away: More carries its dot.
  const allianceFolded = !moreOpen && hidden.includes("alliance");
  const moreUnread = (chatUnread || rewards > 0) && allianceFolded;
  const moreLabel = !moreUnread ? t("mapx.more") : chatUnread ? t("mapx.more.unread") : t("mapx.more.rewards");
  const names: Record<RailButton, { icon: ReactNode; label: string }> = {
    leaderboard: {
      icon: <Trophy className="size-5" aria-hidden />,
      label: t("mapx.leaderboard"),
    },
    alliance: {
      icon: <UsersRound className="size-5" aria-hidden />,
      label: t("mapx.alliance"),
    },
    archive: {
      icon: <History className="size-5" aria-hidden />,
      label: t("mapx.archive"),
    },
    help: {
      icon: <CircleHelp className="size-5" aria-hidden />,
      label: t("mapx.help"),
    },
    locate: {
      icon: <LocateFixed className="size-5" aria-hidden />,
      label: t("mapx.locate"),
    },
    measure: {
      icon: <Ruler className="size-5" aria-hidden />,
      label: t("mapx.measure"),
    },
    templates: {
      icon: <LayoutTemplate className="size-5" aria-hidden />,
      label: t("mapx.templates"),
    },
    editor: {
      icon: <Pencil className="size-5" aria-hidden />,
      label: t("tpl.editor"),
    },
  };

  return (
    // A phone held sideways is too short for one column: the rail folds into two.
    <div
      ref={rail}
      className="pointer-events-auto flex flex-col items-end gap-1.5 [@media(max-height:520px)]:grid [@media(max-height:520px)]:grid-flow-col [@media(max-height:520px)]:grid-rows-4"
    >
      {/* The lesser buttons wait behind More, so the rail covers less of the map. They open above the
          rail, which hangs from the bottom: the main buttons stay where they are. More sits at the top
          of the rail, right under the buttons it reveals. */}
      {hasMore && moreOpen ? (
        <div
          id="nav-more"
          className="flex flex-col items-end gap-1.5 duration-150 ease-out animate-in fade-in-0 slide-in-from-bottom-2 motion-reduce:animate-none [@media(max-height:520px)]:contents"
        >
          {signedIn ? (
            <button
              type="button"
              onClick={() => setCustomizeOpen(true)}
              aria-haspopup="dialog"
              aria-label={t("mapx.rail.customize")}
              title={t("mapx.rail.customize")}
              className={BTN}
            >
              <SlidersHorizontal className="size-5" aria-hidden />
            </button>
          ) : null}
          {hidden.map((id) => element[id])}
        </div>
      ) : null}
      {hasMore ? (
        <button
          type="button"
          ref={moreButton}
          onClick={() => setMoreOpen(!moreOpen)}
          aria-expanded={moreOpen}
          aria-controls={moreOpen ? "nav-more" : undefined}
          aria-label={moreLabel}
          title={t("mapx.more")}
          className={cn(BTN, "relative", moreOpen && "border-primary bg-surface-sunken")}
        >
          {moreUnread ? <span aria-hidden className={UNREAD_DOT} /> : null}
          <Ellipsis
            className={cn(
              "size-5 transition-transform duration-150 ease-out motion-reduce:transition-none",
              moreOpen && "rotate-90",
            )}
            aria-hidden
          />
        </button>
      ) : null}
      {pinned.map((id) => element[id])}
      {signedIn ? (
        <RailButtonsDialog
          open={customizeOpen}
          onOpenChange={setCustomizeOpen}
          buttons={names}
        />
      ) : null}
    </div>
  );
}
