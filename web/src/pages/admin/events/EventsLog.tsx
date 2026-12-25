/**
 * The events log of `/admin/events`: every event the server lists, in a box
 * of its own that scrolls, under one search field that looks through all a
 * row holds (id, title, description, type, status, dates, players, teams)
 * and status chips that narrow it. An ended event is one line that opens on
 * click; a running one starts open. Each row has one menu for its actions.
 */
import { compactPoints } from "@/components/events/event-text";
import { memo, useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router";
import {
  ArrowUpRight,
  ChevronRight,
  CircleStop,
  Clock3,
  Droplets,
  Ellipsis,
  MapPin,
  Pencil,
  ScrollText,
  Search,
  Timer,
  Trash2,
  X,
} from "lucide-react";
import type { AdminGameEvent } from "@/api/types";
import { EVENT_TYPE_ICONS } from "./TypedEventForms";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { StatusBadge } from "@/components/ui/status-badge";
import { ErrorState, LoadingState } from "@/components/ui/state";
import { cn } from "@/lib/utils";
import { eventCooldownSeconds } from "@/lib/event-cooldown";
import { useT } from "@/i18n";
import {
  EVENT_LIST_CAP,
  eventDetailParts,
  eventHeadText,
  eventStatus,
  matchesEventSearch,
  searchFold,
  searchSnippet,
  type EventStatus,
} from "./event-search";

interface RowActions {
  busy: boolean;
  onEdit: (event: AdminGameEvent) => void;
  onEnd: (event: AdminGameEvent) => void;
  onDelete: (event: AdminGameEvent) => void;
}

type StatusFilter = "all" | EventStatus;
const FILTERS: readonly StatusFilter[] = ["all", "active", "scheduled", "ended"];

/** Splits the three parts of a snippet: one string, so a memoised row can compare it. */
const SNIPPET_SEPARATOR = "\u0000";

const MENU_BUTTON = "size-9 shrink-0 touch-manipulation text-text-muted hover:text-text max-sm:size-11";

/**
 * The row's one menu. A thousand rows would mean a thousand menus, so a row
 * holds a plain button until it is first pressed and builds its menu then.
 */
function RowMenu({ event, ended, busy, onEdit, onEnd, onDelete }: RowActions & { event: AdminGameEvent; ended: boolean }) {
  const t = useT();
  const [armed, setArmed] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  // The chosen action runs once the menu has closed and its button has the
  // focus again: a confirmation then gives the focus back to that button.
  // Edit moves the focus to the form instead.
  const chosen = useRef<{ run: () => void; toButton: boolean } | null>(null);
  const label = t("admin.events.row.menu", { title: event.title });
  if (!armed) {
    return (
      <Button
        variant="ghost"
        size="icon"
        className={MENU_BUTTON}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={false}
        onClick={() => setArmed(true)}
      >
        <Ellipsis className="size-4" aria-hidden />
      </Button>
    );
  }
  return (
    <DropdownMenu defaultOpen>
      <DropdownMenuTrigger asChild>
        <Button ref={trigger} variant="ghost" size="icon" className={MENU_BUTTON} aria-label={label}>
          <Ellipsis className="size-4" aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        onCloseAutoFocus={(e) => {
          const action = chosen.current;
          if (!action) return;
          chosen.current = null;
          e.preventDefault();
          if (action.toButton) trigger.current?.focus();
          action.run();
        }}
      >
        {ended ? (
          <>
            <DropdownMenuItem asChild className="max-sm:min-h-11">
              <Link to={`/events/${event.id}`}>
                <ArrowUpRight className="size-4" aria-hidden />
                {t("admin.events.page")}
              </Link>
            </DropdownMenuItem>
            <DropdownMenuItem variant="destructive" className="max-sm:min-h-11" disabled={busy}
              onSelect={() => {
                chosen.current = { run: () => onDelete(event), toButton: true };
              }}
            >
              <Trash2 className="size-4" aria-hidden />
              {t("common.delete")}
            </DropdownMenuItem>
          </>
        ) : (
          <>
            <DropdownMenuItem
              className="max-sm:min-h-11"
              disabled={busy}
              onSelect={() => {
                chosen.current = { run: () => onEdit(event), toButton: false };
              }}
            >
              <Pencil className="size-4" aria-hidden />
              {t("admin.events.edit")}
            </DropdownMenuItem>
            <DropdownMenuItem variant="destructive" className="max-sm:min-h-11" disabled={busy}
              onSelect={() => {
                chosen.current = { run: () => onEnd(event), toButton: true };
              }}
            >
              <CircleStop className="size-4" aria-hidden />
              {t("admin.events.endNow")}
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** What a row shows once it is open: the numbers, the texts and the payout. */
function EventDetails({ event, id }: { event: AdminGameEvent; id: string }) {
  const t = useT();
  const eventType = event.type ?? "classic";
  const TypeIcon = EVENT_TYPE_ICONS[eventType];
  return (
    <div id={id} data-slot="event-details" className="flex flex-col gap-2.5 px-3 pb-3 pt-1">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-text-muted">
        {eventType !== "classic" ? (
          <span className="flex items-center gap-1">
            <TypeIcon className="size-3.5" aria-hidden />
            {t(`event.type.${eventType}`)}
          </span>
        ) : null}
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
            className="flex items-center gap-1 rounded-sm text-primary underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-sm:min-h-11"
            href={`/?lat=${event.locationLat}&lng=${event.locationLng}&zoom=12`}
            target="_blank"
            rel="noreferrer"
          >
            <MapPin className="size-3.5" aria-hidden />
            {t("common.openLocation")}
          </a>
        ) : null}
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
                      {p.points !== undefined ? `${t("event.hill.points", { points: compactPoints(p.points) })} · ` : null}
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
      ) : null}
    </div>
  );
}

const EventRow = memo(function EventRow({
  event,
  status,
  shown,
  snippet,
  ...actions
}: RowActions & {
  event: AdminGameEvent;
  status: EventStatus;
  shown: boolean;
  /** Where the search found this row, when that is not on its one line. */
  snippet: string | null;
}) {
  const t = useT();
  // Null until the row is clicked: an ended event is closed, a running one open.
  const [chosen, setChosen] = useState<boolean | null>(null);
  const open = chosen ?? status !== "ended";
  const detailsId = `event-details-${event.id}`;
  const [before, hit, after] = snippet?.split(SNIPPET_SEPARATOR) ?? [];
  return (
    <li
      data-slot="event-row"
      hidden={!shown}
      className={cn(
        "rounded-lg border border-border bg-card [content-visibility:auto]",
        open ? "[contain-intrinsic-size:auto_9rem]" : "[contain-intrinsic-size:auto_2.875rem]",
        !shown && "hidden",
      )}
    >
      <div className="flex items-start gap-1 p-1">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={detailsId}
          onClick={() => setChosen(!open)}
          className="flex min-h-9 min-w-0 flex-1 touch-manipulation flex-wrap items-center gap-x-2 gap-y-1 rounded-md px-2 py-1 text-left transition-colors duration-150 ease-out hover:bg-surface-sunken focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-sm:min-h-11"
        >
          <ChevronRight
            className={cn("size-4 shrink-0 text-text-muted transition-transform duration-150 ease-out", open && "rotate-90")}
            aria-hidden
          />
          <StatusBadge className="shrink-0" kind={status === "active" ? "success" : status === "ended" ? "info" : "warning"}>
            {t(`admin.events.status.${status}`)}
          </StatusBadge>
          {/* On a phone the title gets the second line: beside the status, id and date it would have no room. */}
          <span
            data-slot="event-title"
            className={cn(
              "min-w-0 font-medium max-sm:order-last max-sm:basis-full",
              open ? "[overflow-wrap:anywhere]" : "truncate",
            )}
          >
            {event.title}
          </span>
          <span className="shrink-0 text-xs tabular-nums text-text-muted">#{event.id}</span>
          {!open ? (
            <span className="ml-auto shrink-0 text-xs tabular-nums text-text-muted">
              {new Date(event.endsAt).toLocaleDateString(undefined, { dateStyle: "medium" })}
            </span>
          ) : null}
          {!open && before !== undefined ? (
            <span data-slot="event-snippet" className="order-last flex min-w-0 basis-full items-center gap-1.5 text-xs text-text-muted">
              <Search className="size-3 shrink-0" aria-hidden />
              <span className="sr-only">{t("admin.events.log.found")}</span>
              <span className="truncate">
                {before}
                {hit ? <mark className="rounded-sm bg-warning-bg px-0.5 text-text">{hit}</mark> : null}
                {after}
              </span>
            </span>
          ) : null}
        </button>
        <RowMenu event={event} ended={status === "ended"} {...actions} />
      </div>
      {open ? <EventDetails event={event} id={detailsId} /> : null}
    </li>
  );
});

export function EventsLog({
  events,
  failed,
  onRetry,
  action,
  children,
  ...actions
}: RowActions & {
  /** Null while the first load runs. */
  events: AdminGameEvent[] | null;
  failed: boolean;
  onRetry: () => void;
  /** The "New event" button, in the card's header. */
  action?: ReactNode;
  /** The event form, between the header and the list. */
  children?: ReactNode;
}) {
  const t = useT();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<StatusFilter>("all");
  // Typing stays instant: the list catches up when the browser has time.
  const deferredQuery = useDeferredValue(query);
  // The chip is pressed at once; the thousand rows follow in slices.
  const shownFilter = useDeferredValue(filter);
  const scroller = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);

  // One folded text per event, made when the list loads and not per key press.
  const index = useMemo(
    () =>
      (events ?? []).map((event) => {
        const status = eventStatus(event);
        const head = eventHeadText(event, { status: t(`admin.events.status.${status}`) });
        const parts = eventDetailParts(event, { type: t(`event.type.${event.type ?? "classic"}`) });
        return { status, head, parts, all: `${head} ${searchFold(parts.join(" \n "))}` };
      }),
    [events, t],
  );
  const found = useMemo(() => {
    const words = searchFold(deferredQuery).split(" ").filter(Boolean);
    const counts: Record<StatusFilter, number> = { all: 0, active: 0, scheduled: 0, ended: 0 };
    const rows = index.map((entry) => {
      if (words.length > 0 && !matchesEventSearch(entry.all, words)) return { match: false, snippet: null };
      counts.all += 1;
      counts[entry.status] += 1;
      const snippet = words.length > 0 ? searchSnippet(entry.head, entry.parts, words) : null;
      return {
        match: true,
        snippet: snippet ? [snippet.before, snippet.hit, snippet.after].join(SNIPPET_SEPARATOR) : null,
      };
    });
    return { rows, counts };
  }, [index, deferredQuery]);
  const shownCount = found.counts[shownFilter];

  // A new search starts at the top of the box.
  useEffect(() => {
    if (scroller.current) scroller.current.scrollTop = 0;
  }, [deferredQuery, shownFilter]);

  const total = events?.length ?? 0;

  return (
    <Card>
      <CardHeader className="items-center">
        <CardTitle className="flex items-center gap-2 text-base">
          <ScrollText className="size-4 text-primary" aria-hidden />
          {t("admin.events.log.title")}
        </CardTitle>
        {action ? <CardAction className="row-span-1 self-center">{action}</CardAction> : null}
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {children}
        {failed ? (
          <ErrorState onRetry={onRetry} />
        ) : events === null ? (
          <LoadingState />
        ) : total === 0 ? (
          <p className="text-sm text-text-muted">{t("admin.events.empty")}</p>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <div className="relative min-w-0 flex-1 basis-56">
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
              <div className="flex min-w-0 items-center gap-3 max-sm:w-full">
                {/* One line that scrolls sideways when the chips do not fit: wrapping would move the list. */}
                <div className="min-w-0 flex-1 overflow-x-auto overscroll-x-contain rounded-lg [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                  <div role="group" aria-label={t("admin.events.log.filter")} className="inline-flex rounded-lg bg-surface-sunken p-0.5">
                    {FILTERS.map((key) => (
                      <button
                        key={key}
                        type="button"
                        aria-pressed={filter === key}
                        onClick={() => setFilter(key)}
                        className={cn(
                          "flex min-h-8 shrink-0 touch-manipulation items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 text-xs font-medium text-text-muted transition-[color,background-color,box-shadow,transform] duration-150 ease-out hover:text-text focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-inset focus-visible:ring-ring/50 active:scale-[0.97] max-sm:min-h-11 max-sm:px-3",
                          filter === key && "bg-surface-raised text-text shadow-sm",
                        )}
                      >
                        {t(key === "all" ? "admin.events.log.filter.all" : `admin.events.status.${key}`)}
                        <span className="tabular-nums opacity-70">{found.counts[key]}</span>
                      </button>
                    ))}
                  </div>
                </div>
                {/* Wide enough for "200 of 200", so the chips keep their place while the count changes. */}
                <p
                  className="shrink-0 text-right text-xs tabular-nums text-text-muted"
                  style={{ minWidth: `${String(total).length * 2 + 4}ch` }}
                  role="status"
                >
                  {t("admin.events.log.count", { shown: shownCount, total })}
                </p>
              </div>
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
                {(events ?? []).map((event, i) => {
                  const entry = index[i];
                  const row = found.rows[i];
                  return (
                    <EventRow
                      key={event.id}
                      event={event}
                      status={entry?.status ?? "ended"}
                      shown={(row?.match ?? true) && (shownFilter === "all" || entry?.status === shownFilter)}
                      snippet={row?.snippet ?? null}
                      {...actions}
                    />
                  );
                })}
              </ul>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
