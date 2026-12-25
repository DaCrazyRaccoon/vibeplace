/**
 * `/events/:id`: one ended event. Public. Final picture, the timelapse when
 * the Discord bot made one, what the event came to, and the leaderboard with
 * the signed-in player's own row.
 * Server contract: GET /event/history/:id (routes/event-extra.ts in the backend patch).
 */
import { useCallback, useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import { ArrowLeft, Download, Droplet, MapPin, SearchX, VideoOff } from "lucide-react";
import { api, ApiError } from "@/api";
import type { EventRankRow, PastEventResult, PastGameEventDetail } from "@/api/types";
import { downloadUrl } from "@/api/events-extra-urls";
import { EVENT_TYPE_ICONS } from "@/components/map/event-icons";
import { LEADERBOARD_SHORT } from "@/components/events/EventLeaderboard";
import { PastEventPicture } from "@/components/events/past-event-parts";
import { compactPoints, eventTime, resultLine } from "@/components/events/event-text";
import { PlayerLink } from "@/components/social/PlayerLink";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState, ErrorState } from "@/components/ui/state";
import { getColor } from "@/game/palette";
import { useLatestRequest } from "@/lib/use-latest-request";
import { useT } from "@/i18n";
import { cn } from "@/lib/utils";

const SECTION = "flex flex-col gap-3 max-sm:px-4";

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex min-w-0 flex-col">
      <dt className="text-xs text-text-muted">{label}</dt>
      <dd className="font-semibold break-words tabular-nums">{value}</dd>
    </div>
  );
}

function Teams({ result }: { result: Extract<PastEventResult, { kind: "clash" }> }) {
  const t = useT();
  return (
    <ul className="flex flex-col divide-y divide-border">
      {result.teams.map((team, index) => (
        <li key={index} className="flex items-center gap-2 py-1.5 text-sm">
          <span className="size-3.5 shrink-0 rounded-sm border border-border" style={{ backgroundColor: getColor(team.colorId)?.hex }} aria-hidden />
          <span className={cn("min-w-0 flex-1 break-words", team.winner && "font-semibold")}>
            {team.winner ? t("events.team.winner", { name: team.name }) : team.name}
          </span>
          <span className="shrink-0 text-text-muted tabular-nums">
            {t("events.team.score", { score: team.score.toLocaleString(), count: team.members, members: team.members.toLocaleString() })}
          </span>
        </li>
      ))}
    </ul>
  );
}

function Row({ row, own }: { row: EventRankRow; own: boolean }) {
  const t = useT();
  return (
    <tr className={cn("border-t border-border", own && "bg-info-bg font-medium")}>
      <td className="w-10 py-2 pr-2 text-right text-text-muted tabular-nums">{row.rank}</td>
      <td className="max-w-0 py-2 pr-2">
        <span className="flex min-w-0">
          <PlayerLink id={row.userId} name={row.name} className="max-sm:-my-3 max-sm:py-3" />
        </span>
      </td>
      {row.points !== undefined ? <td className="py-2 pr-2 text-right tabular-nums max-sm:hidden">{row.pixels.toLocaleString()}</td> : null}
      <td className="py-2 text-right tabular-nums sm:pr-2">
        {row.points !== undefined ? compactPoints(row.points) : row.pixels.toLocaleString()}
        {/* A phone has no room for a droplets column beside a 16-letter name: they go under the score. */}
        <span className="flex items-center justify-end gap-0.5 text-xs font-normal text-text-muted sm:hidden">
          <Droplet className="size-3 shrink-0" aria-hidden />
          <span className="sr-only">{t("events.col.droplets")}</span>
          {row.droplets.toLocaleString()}
        </span>
      </td>
      <td className="py-2 pr-2 text-right text-text-muted tabular-nums max-sm:hidden">{t("events.share", { percent: row.percent })}</td>
      <td className="py-2 text-right tabular-nums max-sm:hidden">{row.droplets.toLocaleString()}</td>
    </tr>
  );
}

function Leaderboard({ event }: { event: PastGameEventDetail }) {
  const t = useT();
  const [all, setAll] = useState(false);
  const shown = all ? event.leaderboard : event.leaderboard.slice(0, LEADERBOARD_SHORT);
  const me = event.me;
  // King of the hill is ranked and paid by points; the standing pixels are only extra there.
  const byPoints = event.leaderboard.some((row) => row.points !== undefined);
  const pinned = me && !shown.some((row) => row.userId === me.userId) ? me : null;
  return (
    <Card>
      <CardContent className={SECTION}>
        <h2 className="text-lg font-semibold">{t("eventx.board.title")}</h2>
        {event.leaderboard.length === 0 ? (
          <p className="text-sm text-text-muted">{t("events.card.nobody")}</p>
        ) : (
          <>
            <table className="w-full table-fixed text-sm">
              <thead>
                <tr className="text-left text-xs text-text-muted">
                  <th scope="col" className="w-10 pb-1.5 pr-2 text-right font-normal">{t("events.col.rank")}</th>
                  <th scope="col" className="pb-1.5 pr-2 font-normal">{t("events.col.player")}</th>
                  {byPoints ? <th scope="col" className="w-20 pb-1.5 pr-2 text-right font-normal max-sm:hidden">{t("events.col.pixels")}</th> : null}
                  <th scope="col" className={cn("w-24 pb-1.5 text-right font-normal sm:pr-2", byPoints ? "sm:w-20" : "sm:w-28")}>{t(byPoints ? "events.col.points" : "events.col.pixels")}</th>
                  <th scope="col" className="w-16 pb-1.5 pr-2 text-right font-normal max-sm:hidden">{t("events.col.share")}</th>
                  <th scope="col" className="w-28 pb-1.5 text-right font-normal max-sm:hidden">{t("events.col.droplets")}</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((row) => (
                  <Row key={row.userId} row={row} own={row.userId === me?.userId} />
                ))}
              </tbody>
              {pinned ? (
                <tbody aria-label={t("eventx.board.you")} className="border-t-2 border-dashed border-border">
                  <Row row={pinned} own />
                </tbody>
              ) : null}
            </table>
            {!all && event.leaderboard.length > LEADERBOARD_SHORT ? (
              <Button variant="ghost" size="sm" className="touch-manipulation select-none self-start max-sm:h-11" onClick={() => setAll(true)}>
                {t("eventx.board.showAll", { count: event.leaderboard.length })}
              </Button>
            ) : null}
          </>
        )}
      </CardContent>
    </Card>
  );
}

/** Above this many characters the message opens folded: an event message may be 4000. */
const MESSAGE_FOLD = 320;

function Message({ text }: { text: string }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const folded = text.length > MESSAGE_FOLD && !open;
  return (
    <div className="flex flex-col items-start">
      <p className={cn("text-sm [overflow-wrap:anywhere] whitespace-pre-line", folded && "line-clamp-4")}>{text}</p>
      {folded ? (
        <Button variant="ghost" size="sm" className="-ml-2.5 touch-manipulation select-none max-sm:h-11" onClick={() => setOpen(true)}>
          {t("events.more")}
        </Button>
      ) : null}
    </div>
  );
}

/** The video in a box of its final shape; a line in its place when the file does not load. */
function Timelapse({ url, title }: { url: string; title: string }) {
  const t = useT();
  const [failed, setFailed] = useState(false);
  if (failed) {
    return (
      <p role="alert" className="flex aspect-video w-full flex-col items-center justify-center gap-1 rounded-lg border border-border bg-surface-sunken text-xs text-text-muted">
        <VideoOff className="size-5" aria-hidden />
        {t("events.timelapse.error")}
      </p>
    );
  }
  return (
    <>
      <video controls preload="metadata" playsInline src={url} onError={() => setFailed(true)} aria-label={t("events.timelapse.label", { title })} className="aspect-video w-full rounded-lg bg-black" />
      <Button asChild variant="outline" className="touch-manipulation select-none self-start max-sm:h-11 max-sm:self-stretch">
        <a href={downloadUrl(url)} download>
          <Download className="size-4" aria-hidden />
          {t("events.timelapse.download")}
        </a>
      </Button>
    </>
  );
}

function DetailSkeleton() {
  const t = useT();
  return (
    <div aria-busy="true" aria-label={t("common.loading")} className="flex flex-col gap-4">
      <Skeleton className="h-8 w-2/3" />
      <Skeleton className="h-4 w-1/2" />
      <Skeleton className="aspect-[4/3] w-full rounded-lg" />
      <Skeleton className="h-24 w-full rounded-xl" />
      <Skeleton className="h-64 w-full rounded-xl" />
    </div>
  );
}

export default function EventDetailPage() {
  const t = useT();
  const params = useParams();
  const id = /^\d{1,10}$/.test(params.id ?? "") ? Number(params.id) : null;
  const latest = useLatestRequest();
  const [event, setEvent] = useState<PastGameEventDetail | null>(null);
  const [loaded, setState] = useState<"loading" | "ready" | "missing" | "failed">("loading");
  const state = id === null ? "missing" : loaded;

  const load = useCallback(() => {
    if (id === null) return;
    latest.run(
      api.getEventHistoryDetail(id),
      (detail) => {
        setEvent(detail);
        setState("ready");
      },
      (error) => setState(error instanceof ApiError && (error.status === 404 || error.status === 400) ? "missing" : "failed"),
    );
  }, [id, latest]);

  useEffect(() => {
    load();
    return () => latest.cancel();
  }, [load, latest]);

  const back = (
    <Link to="/events" className="flex min-h-11 w-fit items-center gap-1.5 text-sm text-text-muted underline-offset-2 touch-manipulation [@media(hover:hover)_and_(pointer:fine)]:hover:text-text [@media(hover:hover)_and_(pointer:fine)]:hover:underline sm:min-h-9">
      <ArrowLeft className="size-4" aria-hidden />
      {t("events.title")}
    </Link>
  );

  if (state === "missing") {
    return (
      <div className="mx-auto flex max-w-2xl flex-col gap-2">
        {back}
        <EmptyState icon={<SearchX />} title={t("events.missing")} />
      </div>
    );
  }
  if (state === "failed") {
    return (
      <div className="mx-auto flex max-w-2xl flex-col gap-2">
        {back}
        <ErrorState
          onRetry={() => {
            setState("loading");
            load();
          }}
        />
      </div>
    );
  }
  if (state === "loading" || !event) {
    return (
      <div className="mx-auto flex max-w-2xl flex-col gap-2">
        {back}
        <DetailSkeleton />
      </div>
    );
  }

  const Icon = EVENT_TYPE_ICONS[event.type];
  const result = resultLine(t, event.result);
  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-4">
      <div className="flex flex-col gap-1">
        {back}
        <h1 className="text-2xl font-semibold break-words">{event.title}</h1>
        {/* No wrap: the icon stays on the first line of the text, however long it is. */}
        <p className="flex items-start gap-x-1.5 text-sm text-text-muted">
          <Icon className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span className="min-w-0">
            {t("events.detail.meta", { type: t(`event.type.${event.type}`), start: eventTime(event.startsAt), end: eventTime(event.endedAt) })}
          </span>
        </p>
        {event.message ? <Message key={event.id} text={event.message} /> : null}
      </div>

      <PastEventPicture event={event} />
      {event.location ? (
        <Button asChild variant="outline" className="touch-manipulation select-none self-start max-sm:h-11 max-sm:self-stretch">
          <Link to={`/?lat=${event.location.lat}&lng=${event.location.lng}&zoom=${event.location.zoom}`}>
            <MapPin className="size-4" aria-hidden />
            {t("events.openMap")}
          </Link>
        </Button>
      ) : null}

      {event.timelapseUrl ? (
        <Card>
          <CardContent className={SECTION}>
            <h2 className="text-lg font-semibold">{t("events.timelapse")}</h2>
            <Timelapse key={event.timelapseUrl} url={event.timelapseUrl} title={event.title} />
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardContent className={SECTION}>
          <h2 className="text-lg font-semibold">{t("events.results")}</h2>
          {event.noRewards ? <p className="text-sm text-text-muted">{t("events.noRewards")}</p> : null}
          {/* The team list marks the winner: the line above it would say it twice. */}
          {event.result?.kind === "clash" ? <Teams result={event.result} /> : result ? <p className="text-sm">{result}</p> : null}
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <Stat label={t("events.stat.pixels")} value={event.totalPixels.toLocaleString()} />
            <Stat label={t("events.stat.players")} value={event.participants.toLocaleString()} />
            {event.rewardDroplets > 0 && !event.noRewards ? (
              <Stat label={t("events.stat.reward")} value={event.rewardDroplets.toLocaleString()} />
            ) : null}
          </dl>
        </CardContent>
      </Card>

      <Leaderboard event={event} />
    </div>
  );
}
