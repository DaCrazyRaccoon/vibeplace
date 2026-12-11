/**
 * `/events`: the events that ended, newest first. Public. Each card is the
 * link to the event's own page (`/events/:id`): final picture, type, day it
 * ended and the first three players.
 * Server contract: GET /event/history (routes/event-extra.ts in the backend patch).
 */
import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router";
import { Film, Trophy } from "lucide-react";
import { api } from "@/api";
import type { PastGameEvent } from "@/api/types";
import { EVENT_TYPE_ICONS } from "@/components/map/event-icons";
import { PastEventPicture } from "@/components/events/past-event-parts";
import { eventDay, resultLine } from "@/components/events/event-text";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState, ErrorState } from "@/components/ui/state";
import { useLatestRequest } from "@/lib/use-latest-request";
import { useT } from "@/i18n";

const CARD = "flex min-w-0 flex-col gap-2.5 rounded-xl border border-border bg-surface-raised p-3";

function EventCard({ event }: { event: PastGameEvent }) {
  const t = useT();
  const Icon = EVENT_TYPE_ICONS[event.type];
  const result = resultLine(t, event.result);
  return (
    <li className="min-w-0">
      <Link
        to={`/events/${event.id}`}
        className={`${CARD} h-full touch-manipulation outline-none transition-[border-color,transform] duration-150 ease-out active:scale-[0.99] focus-visible:ring-[3px] focus-visible:ring-ring/50 [@media(hover:hover)_and_(pointer:fine)]:hover:border-primary`}
      >
        <PastEventPicture event={event} />
        <div className="flex min-w-0 flex-col gap-0.5">
          {/* Two lines at most, so the cards of a row stay level; the event's page has the whole title. */}
          <h2 className="line-clamp-2 font-semibold break-words" title={event.title}>
            {event.title}
          </h2>
          {/* The icon keeps its place beside the first line when the text wraps. */}
          <p className="flex items-start gap-x-1.5 text-xs text-text-muted">
            <Icon className="mt-px size-3.5 shrink-0" aria-hidden />
            <span className="flex min-w-0 flex-wrap items-center gap-x-1.5">
              <span className="min-w-0">{t("events.card.meta", { type: t(`event.type.${event.type}`), date: eventDay(event.endedAt) })}</span>
              {event.hasTimelapse ? (
                <span className="flex items-center gap-1">
                  <Film className="size-3.5" aria-hidden />
                  {t("events.timelapse")}
                </span>
              ) : null}
            </span>
          </p>
        </div>
        {result ? <p className="text-sm">{result}</p> : null}
        {event.winners.length > 0 ? (
          <ol className="flex flex-col gap-0.5 text-sm">
            {event.winners.map((row) => (
              <li key={row.userId} className="flex items-baseline gap-2">
                <span className="w-4 shrink-0 text-right text-xs text-text-muted tabular-nums">{row.rank}</span>
                <bdi className="min-w-0 flex-1 truncate text-left">{row.name}</bdi>
                <span className="shrink-0 text-text-muted tabular-nums">{t("events.pixels", { count: row.pixels, pixels: row.pixels.toLocaleString() })}</span>
              </li>
            ))}
          </ol>
        ) : (
          <p className="text-sm text-text-muted">{t("events.card.nobody")}</p>
        )}
      </Link>
    </li>
  );
}

function CardSkeleton() {
  return (
    <li className={CARD}>
      <Skeleton className="aspect-[4/3] w-full rounded-lg" />
      <Skeleton className="h-5 w-2/3" />
      <Skeleton className="h-3 w-1/2" />
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-full" />
    </li>
  );
}

export default function EventsPage() {
  const t = useT();
  const latest = useLatestRequest();
  const [events, setEvents] = useState<PastGameEvent[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [more, setMore] = useState<"idle" | "busy" | "failed">("idle");

  const load = useCallback(() => {
    latest.run(
      api.getEventHistory(),
      (page) => {
        setEvents(page.events);
        setNext(page.nextBefore);
        setFailed(false);
      },
      () => setFailed(true),
    );
  }, [latest]);

  useEffect(() => {
    load();
    return () => latest.cancel();
  }, [load, latest]);

  const retry = () => {
    setFailed(false);
    load();
  };

  const loadMore = () => {
    if (!next) return;
    setMore("busy");
    latest.run(
      api.getEventHistory(next),
      (page) => {
        setEvents((current) => [...(current ?? []), ...page.events]);
        setNext(page.nextBefore);
        setMore("idle");
      },
      () => setMore("failed"),
    );
  };

  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-4">
      <h1 className="text-2xl font-semibold">{t("events.title")}</h1>
      {failed ? (
        <ErrorState onRetry={retry} />
      ) : events === null ? (
        <ul aria-busy="true" aria-label={t("common.loading")} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {[0, 1, 2].map((card) => (
            <CardSkeleton key={card} />
          ))}
        </ul>
      ) : events.length === 0 ? (
        <EmptyState icon={<Trophy />} title={t("events.empty")} />
      ) : (
        <>
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {events.map((event) => (
              <EventCard key={event.id} event={event} />
            ))}
          </ul>
          {next ? (
            <div className="flex flex-col items-center gap-2">
              {more === "failed" ? (
                <p role="alert" className="text-sm text-danger">
                  {t("events.moreError")}
                </p>
              ) : null}
              <Button variant="outline" className="touch-manipulation select-none max-sm:h-11" disabled={more === "busy"} onClick={loadMore}>
                {t("events.more")}
              </Button>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
