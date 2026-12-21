/**
 * EventChip: one chip per running event. The chip shows the event's progress
 * at a glance; a click opens its panel: progress and milestones, the open
 * stop, the clash teams or the treasure clues (a classic event has none of
 * these), then the leaderboard and the link to the past events. A vote on
 * the next mosaic template gets a chip of its own in the same row.
 */
import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router";
import { toast } from "sonner";
import { Check, Circle, EyeOff, History, MapPin, Puzzle } from "lucide-react";
import { useEventChipHidden } from "@/map/event-chip-hidden";
import { api } from "@/api";
import type {
  ActiveGameEvent,
  ClashPlay,
  MosaicPlay,
  MyGameEvent,
  StopsPlay,
  TreasurePlay,
  BlindPlay,
  HillPlay,
} from "@/api/types";
import { PALETTE, getColor } from "@/game/palette";
import { usePaintQueue } from "@/map/paint-queue";
import { clashTeamColors, clashTeamLabel } from "@/game/clash";
import { useClashTeam } from "@/stores/clash-team";
import { NATIVE_ZOOM } from "@/game/coords";
import { EVENTS_CHANGED } from "@/map/EventOutlineLayer";
import { eventGhostShown, useEventGhost } from "@/map/event-ghost";
import { useAuthStore } from "@/stores/auth";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useT } from "@/i18n";
import { cn } from "@/lib/utils";
import { EVENT_TYPE_ICONS } from "./event-icons";
import { EventLeaderboard } from "@/components/events/EventLeaderboard";
import { EventPolls } from "@/components/events/EventPolls";
import { HillUnitToggle } from "@/components/events/HillUnitToggle";
import { useHillUnit } from "@/map/hill-unit";
import { useTemplates } from "@/templates/store";

const REFRESH_MS = 60_000;
const CHIP =
  "pointer-events-auto flex h-10 max-w-full shrink-0 items-center gap-1.5 rounded-xl border border-border bg-map-control-bg px-2.5 text-sm text-map-control-text shadow-panel";

type TypedEvent = ActiveGameEvent & { type: NonNullable<ActiveGameEvent["type"]> };

/** A classic event has no play state; every other type needs it to show its panel. */
function isTyped(event: ActiveGameEvent): event is TypedEvent {
  return !!event.type && (event.type === "classic" || !!event.play);
}

function asTyped(event: ActiveGameEvent): ActiveGameEvent {
  return event.type ? event : { ...event, type: "classic" };
}

const colorName = (colorId: number) => getColor(colorId)?.name ?? `#${colorId}`;

/** The few words shown on the chip itself. */
function useChipStatus() {
  const t = useT();
  return (event: TypedEvent): string => {
    if (event.type === "mosaic") return `${(event.play as MosaicPlay).percent}%`;
    if (event.type === "tour" || event.type === "tilebuild") {
      const play = event.play as StopsPlay;
      return play.stop >= play.stops
        ? t("event.stops.done")
        : `${play.stop + 1}/${play.stops}`;
    }
    if (event.type === "treasure") {
      const spots = (event.play as TreasurePlay).spots;
      return `${spots.filter((spot) => spot.found).length}/${spots.length}`;
    }
    if (event.type === "hill") {
      const leader = (event.play as HillPlay).top[0];
      return leader ? t("event.hill.chip", { name: leader.name, points: compactPoints(leader.points) }) : "";
    }
    if (event.type === "blind") return t("event.blind.chip", { count: (event.play as BlindPlay).painters });
    return "";
  };
}

function ProgressBar({ percent, marks, label }: { percent: number; marks: number[]; label: string }) {
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
      className="relative h-2.5 w-full overflow-hidden rounded-full bg-muted"
    >
      <div className="h-full rounded-full bg-primary" style={{ width: `${Math.min(100, percent)}%` }} />
      {marks.map((mark) => (
        <span
          key={mark}
          aria-hidden
          className="absolute top-0 h-full w-0.5 bg-foreground/50"
          style={{ left: `calc(${Math.min(100, mark)}% - 1px)` }}
        />
      ))}
    </div>
  );
}

function MosaicBody({ play }: { play: MosaicPlay }) {
  const t = useT();
  return (
    <>
      <ProgressBar
        percent={play.percent}
        marks={play.milestones.map((m) => m.percent)}
        label={t("event.progress")}
      />
      <p className="text-xs text-text-muted">
        {t("event.pixels", { percent: play.percent, correct: play.correct.toLocaleString(), total: play.total.toLocaleString() })}
      </p>
      {play.milestones.length > 0 ? (
        <ul className="flex flex-col gap-1 text-sm">
          {play.milestones.map((milestone) => (
            <li key={milestone.percent} className={cn("flex items-center gap-1.5", milestone.reached && "text-text-muted")}>
              {milestone.reached ? (
                <Check className="size-3.5 shrink-0 text-success" aria-hidden />
              ) : (
                <Circle className="size-3.5 shrink-0 text-text-muted" aria-hidden />
              )}
              {t(milestone.reached ? "event.mosaic.milestoneDone" : "event.mosaic.milestone", {
                percent: milestone.percent,
                droplets: milestone.droplets.toLocaleString(),
              })}
            </li>
          ))}
        </ul>
      ) : null}
      <p className="text-xs text-text-muted">{t("event.qualify", { pixels: play.minPixels.toLocaleString() })}</p>
    </>
  );
}

function StopsBody({ event, play }: { event: TypedEvent; play: StopsPlay }) {
  const t = useT();
  if (play.stop >= play.stops) return <p className="text-sm">{t("event.stops.allDone")}</p>;
  const position = { n: play.stop + 1, total: play.stops };
  return (
    <>
      <p className="text-sm font-medium">
        {t(event.type === "tour" ? "event.stops.tour" : "event.stops.tile", position)}
        {play.stopTitle ? `: ${play.stopTitle}` : ""}
      </p>
      <ProgressBar percent={play.percent} marks={[play.completePercent]} label={t("event.progress")} />
      <p className="text-xs text-text-muted">
        {t("event.pixels", { percent: play.percent, correct: play.correct.toLocaleString(), total: play.total.toLocaleString() })}
      </p>
      <p className="text-xs text-text-muted">
        {t("event.stops.rule", { percent: play.completePercent, droplets: play.stopReward.toLocaleString() })}
      </p>
    </>
  );
}

function ClashBody({
  event,
  play,
  mine,
  onJoined,
}: {
  event: TypedEvent;
  play: ClashPlay;
  mine: MyGameEvent | undefined;
  onJoined: () => void;
}) {
  const t = useT();
  const signedIn = useAuthStore((state) => !!state.user);
  const [busy, setBusy] = useState(false);
  const myTeam = mine?.team != null ? play.teams[mine.team] : undefined;
  const join = () => {
    setBusy(true);
    api
      .joinGameEvent(event.id)
      .then((result) => {
        const team = play.teams[result.team];
        toast.success(t("event.clash.joined", { name: team ? clashTeamLabel(team, result.team) : colorName(result.teamColorId) }));
        onJoined();
      })
      .catch(() => toast.error(t("event.clash.joinError")))
      .finally(() => setBusy(false));
  };
  return (
    <>
      <ul className="flex flex-col gap-1 text-sm">
        {play.teams.map((team, index) => (
          <li key={team.colorId} className="flex items-center gap-2">
            <span className="flex shrink-0 gap-0.5">
              {clashTeamColors(team).map((colorId) => (
                <span
                  key={colorId}
                  role="img"
                  aria-label={colorName(colorId)}
                  title={colorName(colorId)}
                  className="size-4 rounded-sm border border-border"
                  style={{ background: getColor(colorId)?.hex }}
                />
              ))}
            </span>
            <span className={cn("min-w-0 flex-1 truncate", mine?.team === index && "font-semibold")}>
              {mine?.team === index
                ? t("event.clash.yours", { name: clashTeamLabel(team, index) })
                : clashTeamLabel(team, index)}
            </span>
            <span className="shrink-0 text-xs text-text-muted tabular-nums">
              {t("event.clash.score", { score: team.score.toLocaleString(), size: team.size.toLocaleString() })}
            </span>
          </li>
        ))}
      </ul>
      {mine?.team == null ? (
        signedIn ? (
          <Button size="sm" disabled={busy} onClick={join}>
            {t("event.clash.join")}
          </Button>
        ) : (
          <p className="text-xs text-text-muted">{t("event.clash.signIn")}</p>
        )
      ) : null}
      {myTeam ? (
        <div className="flex flex-col gap-1">
          <p className="text-xs font-medium text-text-muted">{t("event.clash.colors")}</p>
          <ul className="flex flex-wrap gap-x-3 gap-y-1 text-sm">
            {clashTeamColors(myTeam).map((colorId) => (
              <li key={colorId} className="flex items-center gap-1.5">
                <span aria-hidden className="size-4 shrink-0 rounded-sm border border-border" style={{ background: getColor(colorId)?.hex }} />
                {colorName(colorId)}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <p className="text-xs text-text-muted">{t("event.clash.rule")}</p>
      <p className="text-xs text-text-muted">
        {t("event.clash.prize", {
          prize: play.prize.toLocaleString(),
          participation: play.participation.toLocaleString(),
          pixels: play.minPixels.toLocaleString(),
        })}
      </p>
    </>
  );
}

function TreasureBody({ play, onOpen }: { play: TreasurePlay; onOpen: (lat: number, lng: number) => void }) {
  const t = useT();
  return (
    <>
      <ol className="flex flex-col gap-2 text-sm">
        {play.spots.map((spot, index) => (
          <li key={index} className="flex flex-col gap-0.5">
            <span className="text-xs font-medium text-text-muted">{t("event.treasure.spot", { n: index + 1 })}</span>
            <span className="break-words">{spot.clue}</span>
            <span className="text-xs text-text-muted">
              {spot.winnerNames.length > 0
                ? t("event.treasure.found", { names: spot.winnerNames.join(", ") })
                : t("event.treasure.prize", {
                    winners: spot.winners.toLocaleString(),
                    droplets: spot.droplets.toLocaleString(),
                  })}
            </span>
            {spot.location ? (
              <Button
                variant="outline"
                size="sm"
                className="self-start"
                onClick={() => onOpen(spot.location!.lat, spot.location!.lng)}
              >
                <MapPin className="size-3.5" aria-hidden />
                {t("common.openLocation")}
              </Button>
            ) : null}
          </li>
        ))}
      </ol>
      <p className="text-xs text-text-muted">{t("event.treasure.hint")}</p>
    </>
  );
}

function BlindBody({ play }: { play: BlindPlay }) {
  const t = useT();
  return (
    <>
      <p className="text-sm">{t("event.blind.body")}</p>
      <p className="text-sm tabular-nums">
        {t("event.blind.counts", { painters: play.painters.toLocaleString(), pixels: play.pixels.toLocaleString() })}
      </p>
      <p className="text-xs text-text-muted">
        {play.prize > 0
          ? t("event.blind.hint", { width: play.box.width, height: play.box.height, prize: play.prize.toLocaleString(), min: play.minPixels.toLocaleString() })
          : t("event.blind.hint.noPrize", { width: play.box.width, height: play.box.height })}
      </p>
    </>
  );
}

/** Hill points grow by the second: 12.3K and 4.5M read better than every digit. */
const COMPACT = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });
function compactPoints(points: number): string {
  return COMPACT.format(Math.max(0, points));
}

/** A colour-limited event: its colours, each one a button that picks it (owned or not, it paints there). */
function EventColorsRow({ colors }: { colors: number[] }) {
  const t = useT();
  const selected = usePaintQueue((s) => s.selectedColor);
  const setSelectedColor = usePaintQueue((s) => s.setSelectedColor);
  return (
    <div className="flex flex-col gap-1.5 rounded-md border border-border bg-surface-sunken px-2 py-1.5">
      <p className="text-xs text-text-muted">{t("event.colors.only")}</p>
      <div className="flex flex-wrap gap-1.5">
        {colors.map((index) => {
          const color = PALETTE[index];
          if (!color) return null;
          return (
            <button
              key={index}
              type="button"
              aria-pressed={selected === index}
              aria-label={t("event.colors.pick", { name: color.name })}
              title={color.name}
              onClick={() => setSelectedColor(index)}
              className={cn(
                "size-7 touch-manipulation rounded border border-border transition-[box-shadow] max-sm:size-9",
                selected === index && "ring-2 ring-primary ring-offset-1 ring-offset-surface",
              )}
              style={{ backgroundColor: color.hex }}
            />
          );
        })}
      </div>
    </div>
  );
}

function HillBody({ play }: { play: HillPlay }) {
  const t = useT();
  const unit = useHillUnit((state) => state.unit);
  return (
    <>
      <div className="flex items-center justify-between gap-2">
        <p className="min-w-0 text-sm">
          {play.top[0] ? t("event.hill.leader", { name: play.top[0].name }) : t("event.hill.nobody")}
        </p>
        {play.top.length > 0 ? <HillUnitToggle /> : null}
      </div>
      {play.top.length > 0 ? (
        <ol className="flex flex-col gap-1 text-sm">
          {play.top.map((player, index) => (
            <li key={player.userId} className="flex items-center justify-between gap-3">
              <span className="min-w-0 truncate">
                <span className="mr-1.5 tabular-nums text-text-muted">{index + 1}</span>
                {player.name}
              </span>
              {unit === "pixels" ? (
                <span className="shrink-0 tabular-nums text-text-muted">
                  {t("event.hill.pixels", { pixels: (player.standing ?? 0).toLocaleString() })}
                </span>
              ) : (
                <span className="shrink-0 tabular-nums text-text-muted" title={t("event.hill.exact", { points: player.points.toLocaleString() })}>
                  {play.points > 0
                    ? t("event.hill.share", { points: compactPoints(player.points), percent: Math.floor((player.points * 100) / play.points) })
                    : t("event.hill.points", { points: compactPoints(player.points) })}
                </span>
              )}
            </li>
          ))}
        </ol>
      ) : null}
      <p className="text-xs text-text-muted">
        {play.prize > 0 ? t("event.hill.hint", { prize: play.prize.toLocaleString() }) : t("event.hill.hint.noPrize")}
      </p>
    </>
  );
}

export function EventChips() {
  const t = useT();
  const navigate = useNavigate();
  const signedIn = useAuthStore((state) => !!state.user);
  const ghostHidden = useEventGhost((state) => state.hidden);
  const setGhostShown = useEventGhost((state) => state.setShown);
  const chipStatus = useChipStatus();
  const chipsHidden = useEventChipHidden((state) => state.hidden);
  const setChipShown = useEventChipHidden((state) => state.setShown);
  const [events, setEvents] = useState<TypedEvent[]>([]);
  const [mine, setMine] = useState<MyGameEvent[]>([]);
  const [openId, setOpenId] = useState<number | null>(null);
  /** The first answer came (or failed): the poll chip may join the row. */
  const [loaded, setLoaded] = useState(false);

  const refresh = useCallback(() => {
    api
      .getActiveGameEvents()
      .then((result) => {
        const typed = result.events.map(asTyped).filter(isTyped);
        setEvents(typed);
        // A classic event keeps nothing per player: nothing to ask for.
        if (!typed.some((event) => event.type !== "classic") || !useAuthStore.getState().user) {
          useClashTeam.getState().setTeam(null);
          return setMine([]);
        }
        return api.getMyGameEvents().then((own) => {
          setMine(own.events);
          // The palette shows the colours of the player's clash team first.
          let team: ReturnType<typeof useClashTeam.getState>["team"] = null;
          for (const event of typed) {
            const entry = own.events.find((e) => e.id === event.id);
            const mineTeam = event.type === "clash" && entry?.team != null ? (event.play as ClashPlay).teams[entry.team] : undefined;
            if (mineTeam) {
              team = { eventId: event.id, name: clashTeamLabel(mineTeam, entry!.team!), colors: entry!.teamColors ?? clashTeamColors(mineTeam) };
              break;
            }
          }
          useClashTeam.getState().setTeam(team);
        });
      })
      .catch(() => {})
      .finally(() => setLoaded(true));
  }, []);

  useEffect(() => {
    refresh();
    const timer = window.setInterval(() => {
      if (document.visibilityState !== "hidden") refresh();
    }, REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [refresh, signedIn]);

  // An open panel shows fresh numbers.
  useEffect(() => {
    if (openId !== null) refresh();
  }, [openId, refresh]);

  const openPlace = (lat: number, lng: number) => {
    setOpenId(null);
    navigate(`/?lat=${lat}&lng=${lng}&zoom=${NATIVE_ZOOM + 1}`);
  };

  return (
    <div className="pointer-events-auto flex max-w-full gap-2 overflow-x-auto pb-1 empty:hidden sm:flex-wrap sm:overflow-visible sm:pb-0">
      {events.filter((event) => !chipsHidden.includes(event.id)).map((event) => {
        const Icon = EVENT_TYPE_ICONS[event.type];
        const own = mine.find((entry) => entry.id === event.id);
        const status = chipStatus(event);
        const hasTemplate = (event.activeTiles?.length ?? 0) > 0;
        const ghostId = `event-ghost-${event.id}`;
        // The share code of what is painted now: a tour or tile build sends its open stop's.
        const code = event.templateCode;
        return (
          <Popover key={event.id} open={openId === event.id} onOpenChange={(open) => setOpenId(open ? event.id : null)}>
            <PopoverTrigger asChild>
              {/* A width of its own on a phone (the row scrolls): a chip that shrank to make room would move its neighbours when the poll chip joins. */}
              <button type="button" className={cn(CHIP, "touch-manipulation select-none max-sm:max-w-44")} title={event.title} aria-label={t("event.chip", { title: event.title })}>
                <Icon className="size-4 shrink-0 text-warning" aria-hidden />
                <span className="min-w-0 truncate font-medium">{event.title}</span>
                {status ? <span className="shrink-0 text-xs text-text-muted tabular-nums">{status}</span> : null}
              </button>
            </PopoverTrigger>
            <PopoverContent align="start" collisionPadding={12} className="flex max-h-[70dvh] w-80 max-w-[calc(100vw-1.5rem)] flex-col gap-2.5 overflow-y-auto overscroll-contain">
              <div className="flex flex-col gap-0.5">
                <p className="font-semibold break-words">{event.title}</p>
                <p className="text-xs text-text-muted">
                  {t("event.header", { type: t(`event.type.${event.type}`), endsAt: new Date(event.endsAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) })}
                </p>
              </div>
              {event.type === "clash" || event.type === "hill" ? (
                <p className="rounded-md border border-border bg-surface-sunken px-2 py-1.5 text-xs text-text-muted">{t("event.paintOver")}</p>
              ) : null}
              {event.paintColors && event.paintColors.length > 0 ? <EventColorsRow colors={event.paintColors} /> : null}
              {event.type === "mosaic" ? <MosaicBody play={event.play as MosaicPlay} /> : null}
              {event.type === "tour" || event.type === "tilebuild" ? (
                <StopsBody event={event} play={event.play as StopsPlay} />
              ) : null}
              {event.type === "clash" ? (
                <ClashBody
                  event={event}
                  play={event.play as ClashPlay}
                  mine={own}
                  onJoined={() => {
                    refresh();
                    window.dispatchEvent(new Event(EVENTS_CHANGED));
                  }}
                />
              ) : null}
              {event.type === "treasure" ? <TreasureBody play={event.play as TreasurePlay} onOpen={openPlace} /> : null}
              {event.type === "hill" ? <HillBody play={event.play as HillPlay} /> : null}
              {event.type === "blind" ? <BlindBody play={event.play as BlindPlay} /> : null}
              {own && own.droplets > 0 ? (
                <p className="text-sm">{t("event.earned", { droplets: own.droplets.toLocaleString() })}</p>
              ) : null}
              {hasTemplate ? (
                <div className="flex items-center gap-2">
                  <Checkbox id={ghostId} checked={eventGhostShown(ghostHidden, event.id)} onCheckedChange={(checked) => setGhostShown(event.id, checked === true)} />
                  <Label htmlFor={ghostId} className="text-sm font-normal">
                    {t("event.showTemplate")}
                  </Label>
                </div>
              ) : null}
              {event.type !== "treasure" ? (
                <div className="flex gap-2">
                  <Button variant="outline" size="sm" className={cn("px-2.5 max-sm:h-11", code && "min-w-0 flex-auto")} onClick={() => openPlace(event.locationLat, event.locationLng)}>
                    <MapPin className="size-3.5" aria-hidden />
                    {t("common.openLocation")}
                  </Button>
                  {code ? (
                    <Button
                      variant="outline"
                      size="sm"
                      className="min-w-0 flex-auto px-2.5 max-sm:h-11"
                      onClick={() => {
                        setOpenId(null);
                        useTemplates.getState().openImport(code);
                      }}
                    >
                      <Puzzle className="size-3.5" aria-hidden />
                      {t("notif.event.import")}
                    </Button>
                  ) : null}
                </div>
              ) : null}
              {/* Above the leaderboard: the list grows when its rows arrive, and nothing under it may move. */}
              <Link
                to="/events"
                className="flex min-h-9 w-fit shrink-0 touch-manipulation items-center gap-1.5 text-sm text-text-muted underline-offset-2 max-sm:min-h-11 [@media(hover:hover)_and_(pointer:fine)]:hover:text-text [@media(hover:hover)_and_(pointer:fine)]:hover:underline"
              >
                <History className="size-3.5" aria-hidden />
                {t("events.title")}
              </Link>
              {/* Back from its notice: the "Show in the event bar" switch there. */}
              <Button
                variant="ghost"
                size="sm"
                className="w-fit shrink-0 px-0 text-text-muted max-sm:h-11"
                onClick={() => {
                  setOpenId(null);
                  setChipShown(event.id, false);
                  toast.success(t("event.chip.hidden", { title: event.title }));
                }}
              >
                <EyeOff className="size-3.5" aria-hidden />
                {t("event.chip.hide")}
              </Button>
              <EventLeaderboard eventId={event.id} onNavigate={() => setOpenId(null)} />
            </PopoverContent>
          </Popover>
        );
      })}
      <EventPolls chipClassName={CHIP} ready={loaded} />
    </div>
  );
}
