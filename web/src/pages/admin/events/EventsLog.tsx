/**
 * The events log of `/admin/events`: every event the server lists, in a box
 * of its own that scrolls, under one search field that looks through all a
 * row shows (id, title, description, type, status, dates, players, teams).
 */
import { memo, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router";
import { Clock3, Droplets, MapPin, Pencil, ScrollText, Search, Timer, Trash2, X } from "lucide-react";
import type { AdminGameEvent } from "@/api/types";
import { EVENT_TYPE_ICONS } from "./TypedEventForms";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { StatusBadge } from "@/components/ui/status-badge";
import { ErrorState, LoadingState } from "@/components/ui/state";
import { cn } from "@/lib/utils";
import { eventCooldownSeconds } from "@/lib/event-cooldown";
import { useT } from "@/i18n";
import { EVENT_LIST_CAP, eventSearchText, eventStatus, matchesEventSearch, searchFold } from "./event-search";

interface RowActions {
  busy: boolean;
  onEdit: (event: AdminGameEvent) => void;
  onEnd: (event: AdminGameEvent) => void;
  onDelete: (event: AdminGameEvent) => void;
}

const EventRow = memo(function EventRow({
  event,
  shown,
  busy,
  onEdit,
  onEnd,
  onDelete,
}: RowActions & { event: AdminGameEvent; shown: boolean }) {
  const t = useT();
  const status = eventStatus(event);
  const eventType = event.type ?? "classic";
  const TypeIcon = EVENT_TYPE_ICONS[eventType];
  return (
    <li
      data-slot="event-row"
      hidden={!shown}
      className={cn(
        "flex-col gap-2.5 rounded-lg border border-border bg-card p-3 [contain-intrinsic-size:auto_9rem] [content-visibility:auto]",
        shown ? "flex" : "hidden",
      )}
    >
      <div className="flex flex-wrap items-center gap-2">
        <StatusBadge kind={status === "active" ? "success" : status === "ended" ? "info" : "warning"}>
          {t(`admin.events.status.${status}`)}
        </StatusBadge>
        <span className="min-w-0 font-medium [overflow-wrap:anywhere]">{event.title}</span>
        <span className="text-xs text-text-muted">#{event.id}</span>
        {eventType !== "classic" ? (
          <span className="flex items-center gap-1 text-xs text-text-muted">
            <TypeIcon className="size-3.5" aria-hidden />
            {t(`event.type.${eventType}`)}
          </span>
        ) : null}
        <span className="ml-auto flex flex-wrap items-center gap-3 text-xs text-text-muted">
          {(eventType === "classic" || event.rewardDroplets > 0) && !event.payouts?.noRewards ? (
            <span className="flex items-center gap-1">
              <Droplets className="size-3.5" aria-hidden />
              {event.rewardDroplets.toLocaleString()}
            </span>
          ) : null}
          {event.lowerCooldown ? (
            <span className="flex items-center gap-1 text-warning">
              <Timer className="size-3.5" aria-hidden />
              {t("admin.events.lowCooldown", { seconds: eventCooldownSeconds(event) })}
            </span>
          ) : null}
          <span className="flex items-center gap-1">
            <Clock3 className="size-3.5" aria-hidden />
            {new Date(event.endsAt).toLocaleString()}
          </span>
          {eventType !== "treasure" ? (
            <a
              className="flex items-center gap-1 text-primary underline-offset-2 hover:underline"
              href={`/?lat=${event.locationLat}&lng=${event.locationLng}&zoom=12`}
              target="_blank"
              rel="noreferrer"
            >
              <MapPin className="size-3.5" aria-hidden />
              {t("common.openLocation")}
            </a>
          ) : null}
        </span>
      </div>
      <p className="text-xs text-text-muted">
        {eventType === "treasure"
          ? t("admin.events.spots", { count: (event.config as { spots?: unknown[] } | null)?.spots?.length ?? 0 })
          : t("admin.events.tiles", { count: event.tiles.length })}
        {event.templateCode ? ` · ${t("admin.events.template", { code: event.templateCode })}` : ""}
      </p>
      {event.message ? <p className="text-sm text-text-muted [overflow-wrap:anywhere]">{event.message}</p> : null}

      {event.payouts ? (
        <div className={cn("text-xs", !event.payouts.noRewards && "rounded-lg border border-border px-3 py-2")}>
          <p className={event.payouts.noRewards ? "text-text-muted" : "mb-1 font-semibold"}>
            {event.payouts.noRewards
              ? t("admin.events.payouts.noRewards")
              : t("admin.events.payouts.title", {
                  pixels: event.payouts.totalPixels.toLocaleString(),
                  count: event.payouts.participants.length,
                })}
          </p>
          {event.payouts.participants.length === 0 ? (
            event.payouts.noRewards ? null : (
              <p className="text-text-muted">{t("admin.events.payouts.none")}</p>
            )
          ) : (
            <ul className="flex flex-col gap-0.5">
              {event.payouts.participants.map((p) => {
                const total = event.payouts?.totalPixels ?? 0;
                const percent = p.percent ?? (total > 0 ? Math.round((p.pixels / total) * 1000) / 10 : 0);
                return (
                  <li key={p.userId} className="flex justify-between gap-3 tabular-nums">
                    <span className="min-w-0 [overflow-wrap:anywhere]">
                      {p.name} <span className="text-text-muted">#{p.userId}</span>
                    </span>
                    <span className="text-text-muted">
                      {t("admin.events.payouts.row", {
                        pixels: p.pixels.toLocaleString(),
                        percent,
                        droplets: p.droplets.toLocaleString(),
                      })}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      ) : status !== "ended" ? (
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" className="max-sm:h-11" disabled={busy} onClick={() => onEdit(event)}>
            <Pencil className="mr-1.5 size-4" aria-hidden />
            {t("admin.events.edit")}
          </Button>
          <Button variant="destructive" size="sm" className="max-sm:h-11" disabled={busy} onClick={() => onEnd(event)}>
            <Trash2 className="mr-1.5 size-4" aria-hidden />
            {t("admin.events.endNow")}
          </Button>
        </div>
      ) : null}
      {status === "ended" ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button asChild variant="outline" size="sm" className="max-sm:h-11">
            <Link to={`/events/${event.id}`}>{t("admin.events.page")}</Link>
          </Button>
          <Button variant="destructive" size="sm" className="max-sm:h-11" disabled={busy} onClick={() => onDelete(event)}>
            <Trash2 className="mr-1.5 size-4" aria-hidden />
            {t("common.delete")}
          </Button>
        </div>
      ) : null}
    </li>
  );
});

export function EventsLog({
  events,
  failed,
  onRetry,
  ...actions
}: RowActions & {
  /** Null while the first load runs. */
  events: AdminGameEvent[] | null;
  failed: boolean;
  onRetry: () => void;
}) {
  const t = useT();
  const [query, setQuery] = useState("");
  // Typing stays instant: the list catches up when the browser has time.
  const deferredQuery = useDeferredValue(query);
  const scroller = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);

  // One folded text per event, made when the list loads and not per key press.
  const index = useMemo(
    () =>
      (events ?? []).map((event) =>
        eventSearchText(event, {
          status: t(`admin.events.status.${eventStatus(event)}`),
          type: t(`event.type.${event.type ?? "classic"}`),
        }),
      ),
    [events, t],
  );
  const shown = useMemo(() => {
    const words = searchFold(deferredQuery).split(" ").filter(Boolean);
    return index.map((haystack) => words.length === 0 || matchesEventSearch(haystack, words));
  }, [index, deferredQuery]);
  const shownCount = shown.reduce((sum, yes) => sum + (yes ? 1 : 0), 0);

  // A new search starts at the top of the box.
  useEffect(() => {
    if (scroller.current) scroller.current.scrollTop = 0;
  }, [deferredQuery]);

  const total = events?.length ?? 0;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <ScrollText className="size-4 text-primary" aria-hidden />
          {t("admin.events.log.title")}
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {failed ? (
          <ErrorState onRetry={onRetry} />
        ) : events === null ? (
          <LoadingState />
        ) : total === 0 ? (
          <p className="text-sm text-text-muted">{t("admin.events.empty")}</p>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
              <div className="relative min-w-0 flex-1 basis-40">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-text-muted" aria-hidden />
                <Input
                  ref={field}
                  type="search"
                  enterKeyHint="search"
                  autoCapitalize="off"
                  autoCorrect="off"
                  spellCheck={false}
                  value={query}
                  maxLength={120}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape" && query !== "") {
                      e.preventDefault();
                      setQuery("");
                    }
                  }}
                  aria-label={t("admin.events.log.search")}
                  aria-controls="events-log-list"
                  placeholder={t("admin.events.log.placeholder")}
                  className="pl-8 pr-11 max-sm:h-11 sm:pr-9 [&::-webkit-search-cancel-button]:appearance-none"
                />
                {query !== "" ? (
                  <button
                    type="button"
                    aria-label={t("admin.events.log.clear")}
                    onClick={() => {
                      setQuery("");
                      field.current?.focus();
                    }}
                    className="absolute right-0 top-0 flex h-full w-11 touch-manipulation items-center justify-center rounded-md text-text-muted hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:w-9"
                  >
                    <X className="size-4" aria-hidden />
                  </button>
                ) : null}
              </div>
              {/* Wide enough for "200 of 200", so the field keeps its width while the count changes. */}
              <p
                className="shrink-0 text-right text-xs tabular-nums text-text-muted"
                style={{ minWidth: `${String(total).length * 2 + 4}ch` }}
                role="status"
              >
                {t("admin.events.log.count", { shown: shownCount, total })}
              </p>
            </div>
            {/* The server sends its newest 1,000 and has no search of its own (audit B-67). */}
            {total === EVENT_LIST_CAP ? (
              <p className="text-xs text-text-muted">{t("admin.events.log.capped", { count: total.toLocaleString() })}</p>
            ) : null}
            {/* The box scrolls by itself and is never taller than 60% of the
                screen, so there is always page left to put a finger on. A long
                log keeps that height while it is searched: the page does not jump. */}
            <div
              ref={scroller}
              id="events-log-list"
              role="region"
              aria-label={t("admin.events.log.title")}
              tabIndex={0}
              className={cn(
                total > 3 ? "h-[min(60dvh,34rem)]" : "max-h-[min(60dvh,34rem)]",
                "overflow-y-auto overscroll-contain rounded-lg border border-border bg-surface-sunken p-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              )}
            >
              {shownCount === 0 ? (
                <p className="px-2 py-8 text-center text-sm text-text-muted">{t("admin.events.log.noMatch")}</p>
              ) : null}
              <ul className="flex flex-col gap-2">
                {(events ?? []).map((event, i) => (
                  <EventRow key={event.id} event={event} shown={shown[i] ?? true} {...actions} />
                ))}
              </ul>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
