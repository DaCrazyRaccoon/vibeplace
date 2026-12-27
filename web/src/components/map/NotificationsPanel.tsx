/**
 * Notifications: list + detail views, mark one/all read, sender
 * metadata and relative time. Server messages are HTML — rendered as plain
 * text (tag-stripped) so unsanitised markup never reaches the DOM.
 */
import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  Bell,
  CheckCheck,
  Gift,
  Info,
  ListFilter,
  Loader2,
  MapPin,
  PartyPopper,
  Puzzle,
  Shield,
  Trash2,
  Wrench,
} from "lucide-react";
import { toast } from "sonner";
import { api, type NotificationItem } from "@/api";
import type { ActiveGameEvent, EventLocation } from "@/api/types";
import { useTemplates } from "@/templates/store";
import { getTemplatePreview } from "@/lib/template-preview";
import { formatDateTime, formatRelativeTime } from "@/lib/format-time";
import { onLive } from "@/lib/live";
import { Button } from "@/components/ui/button";
import { CopyValue } from "@/components/ui/copy-value";
import { NotificationLinks } from "@/components/social/NotificationLinks";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Switch } from "@/components/ui/switch";
import {
  CATEGORY_LABEL,
  LOCKED_CATEGORIES,
  NOTIFICATION_CATEGORIES,
  useHiddenCategories,
  useNotificationFilter,
  visibleNotifications,
  type HiddenCategories,
} from "@/lib/notification-categories";
import { useAuthStore } from "@/stores/auth";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState, ErrorState } from "@/components/ui/state";
import { cn } from "@/lib/utils";
import { useIsMobile } from "@/hooks/use-mobile";
import { useT } from "@/i18n";
import { useMapUi } from "./map-ui-store";
import { useEventChipHidden } from "@/map/event-chip-hidden";
import { NotificationBody } from "./NotificationBody";
import { htmlToText, noticeTitle } from "@/lib/notice-text";
import { localTimes } from "@/lib/notice-time";
import { useStableNavigate } from "@/lib/use-stable-navigate";

/**
 * True while the game event a notification announced is still running. A
 * notice of a newer server names its event; an older one carries only the
 * event's location and template code, so those are what match then. Such a notice cannot be deleted: a player who clears
 * it by accident has no other way back to the event's place and template.
 */
function announcesRunningEvent(
  item: NotificationItem,
  events: ActiveGameEvent[],
): boolean {
  return runningEventOf(item, events) !== undefined;
}

/** The running event a notification announced, if it still runs. */
function runningEventOf(
  item: NotificationItem,
  events: ActiveGameEvent[],
): ActiveGameEvent | undefined {
  const { location, templateCode } = item;
  if (item.eventId != null) return events.find((event) => event.id === item.eventId);
  if (!location && !templateCode) return undefined;
  return events.find(
    (event) =>
      (!!templateCode && event.templateCode === templateCode) ||
      (!!location &&
        Math.abs(event.locationLat - location.lat) < 1e-6 &&
        Math.abs(event.locationLng - location.lng) < 1e-6),
  );
}

/**
 * A list row names its sender only when that is a person. The server sends
 * every staff notice as "Admin team" (id 0) and broadcasts as the system, which
 * says nothing on a row; the detail view still shows it.
 */
function hasNamedSender(item: NotificationItem): boolean {
  return !item.isSystem && item.sendingUser.id > 0;
}

/** Icon-preset rendering (matches the admin composer's preset names). */
function NotificationIcon({
  icon,
  className,
}: {
  icon: string;
  className?: string;
}) {
  const cls = cn("size-4", className);
  switch (icon) {
    case "warning":
      return <AlertTriangle className={cn(cls, "text-warning")} aria-hidden />;
    case "event":
      return <PartyPopper className={cn(cls, "text-primary")} aria-hidden />;
    case "maintenance":
      return <Wrench className={cn(cls, "text-text-muted")} aria-hidden />;
    case "moderation":
    case "report":
      return <Shield className={cn(cls, "text-danger")} aria-hidden />;
    case "gift":
      return <Gift className={cn(cls, "text-success")} aria-hidden />;
    case "info":
      return <Info className={cn(cls, "text-primary")} aria-hidden />;
    default:
      return <Bell className={cn(cls, "text-text-muted")} aria-hidden />;
  }
}

/** Small image of an attached template (share service; silent when absent). */
function TemplatePreview({ code }: { code: string }) {
  const t = useT();
  // The loaded preview is keyed by its code, so a new code shows the
  // skeleton without a synchronous reset in the effect.
  const [loaded, setLoaded] = useState<{
    code: string;
    url: string | null;
  } | null>(null);
  useEffect(() => {
    let alive = true;
    void getTemplatePreview(code).then((url) => {
      if (!alive) return;
      setLoaded({ code, url });
    });
    return () => {
      alive = false;
    };
  }, [code]);
  const pending = loaded?.code !== code;
  const src = pending ? null : (loaded?.url ?? null);
  if (pending) return <Skeleton className="h-20 w-28 rounded-md" />;
  if (!src) return null;
  return (
    <img
      src={src}
      alt={t("notif.event.templatePreview")}
      title={t("notif.event.templatePreview")}
      className="h-24 max-w-full self-start rounded-md border border-border bg-surface-sunken object-contain p-1 [image-rendering:pixelated]"
    />
  );
}

function RelativeTime({ iso, className }: { iso: string; className?: string }) {
  const date = new Date(iso);
  return (
    <time
      dateTime={iso}
      title={formatDateTime(date)}
      className={cn("text-xs text-text-muted", className)}
    >
      {formatRelativeTime(date)}
    </time>
  );
}

/** The header's filter button: one switch per category of notification. */
function CategoryFilter({ userId, hidden }: { userId: number; hidden: HiddenCategories }) {
  const t = useT();
  const setCategory = useNotificationFilter((s) => s.setCategory);
  const count = hidden.length;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={
            count === 0
              ? t("notif.filter")
              : count === 1
                ? t("notif.filter.active.one")
                : t("notif.filter.active", { count })
          }
          title={t("notif.filter")}
          className={cn(
            // 28 px to look at, 44 px to press.
            "relative flex size-7 shrink-0 touch-manipulation items-center justify-center rounded-md outline-none transition-colors before:absolute before:-inset-2 before:content-[''] hover:bg-surface-sunken focus-visible:ring-[3px] focus-visible:ring-ring/50 data-[state=open]:bg-surface-sunken",
            count > 0 ? "text-primary" : "text-text-muted",
          )}
        >
          <ListFilter className="size-4" aria-hidden />
          {count > 0 ? (
            <span
              aria-hidden
              className="absolute -right-1.5 -top-1.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold leading-none tabular-nums text-primary-foreground"
            >
              {count}
            </span>
          ) : null}
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        collisionPadding={12}
        className="w-64 max-w-[calc(100vw-1.5rem)] p-2"
      >
        <p className="px-2 pb-1 pt-1 text-xs font-medium text-text-muted">
          {t("notif.filter.title")}
        </p>
        <ul>
          {NOTIFICATION_CATEGORIES.map((category) => {
            const locked = LOCKED_CATEGORIES.has(category);
            const id = `notif-filter-${category}`;
            return (
              <li key={category} className="flex min-h-11 items-center gap-3 rounded-md px-2">
                <label htmlFor={id} className="flex min-w-0 flex-1 cursor-pointer flex-col self-stretch justify-center text-sm">
                  {t(CATEGORY_LABEL[category])}
                  {locked ? (
                    <span className="text-xs text-text-muted">{t("notif.filter.locked")}</span>
                  ) : null}
                </label>
                <Switch
                  id={id}
                  checked={locked || !hidden.includes(category)}
                  disabled={locked}
                  onCheckedChange={(shown) => setCategory(userId, category, shown)}
                />
              </li>
            );
          })}
        </ul>
      </PopoverContent>
    </Popover>
  );
}

export function NotificationsPanel() {
  const t = useT();
  const userId = useAuthStore((s) => s.user?.id);
  const hidden = useHiddenCategories(userId);
  const showAll = useNotificationFilter((s) => s.showAll);
  // Stable: a camera move (URL write) does not re-render the panel (audit P-30).
  const [navigate, navigateBridge] = useStableNavigate();
  const isMobile = useIsMobile();
  const open = useMapUi((s) => s.notificationsOpen);
  const setOpen = useMapUi((s) => s.setNotificationsOpen);
  const [items, setItems] = useState<NotificationItem[] | null>(null);
  const [error, setError] = useState(false);
  const [selected, setSelected] = useState<NotificationItem | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmDeleteAll, setConfirmDeleteAll] = useState(false);

  // A stale check mark must not carry over to another notification's code:
  // the mark remembers which notification it belongs to.

  // All state writes happen in promise callbacks (never synchronously in an
  // effect). Stale-while-revalidate: previously loaded items stay visible
  // while the panel re-fetches on open.
  const [runningEvents, setRunningEvents] = useState<ActiveGameEvent[]>([]);
  const chipsHidden = useEventChipHidden((state) => state.hidden);
  const setChipShown = useEventChipHidden((state) => state.setShown);
  const load = () => {
    api
      .getNotificationPage()
      .then((page) => {
        setItems(page.notifications);
        setError(false);
      })
      .catch(() => setError(true));
    // Which events are still on decides which notices can be deleted.
    api
      .getActiveGameEvents()
      .then((result) => setRunningEvents(result.events))
      .catch(() => {
        // Unknown: notices stay deletable, as before.
      });
  };

  useEffect(() => {
    if (!open) return;
    load();
    // Live push: a notification arriving while the panel is open appears
    // immediately, no reload needed.
    return onLive("notification", load);
  }, [open]);

  // The relative times ("3 minutes ago") move on once a minute while the
  // panel is open. They used to follow the map chrome's re-render on every
  // /me poll and camera move, which audits P-30 and P-52b removed.
  const [, setMinuteTick] = useState(0);
  useEffect(() => {
    if (!open) return;
    const id = window.setInterval(
      () => setMinuteTick((tick) => tick + 1),
      60_000,
    );
    return () => window.clearInterval(id);
  }, [open]);

  const markRead = (item: NotificationItem) => {
    if (item.read) return;
    // Optimistic — reconcile on failure.
    setItems(
      (list) =>
        list?.map((n) => (n.id === item.id ? { ...n, read: true } : n)) ?? null,
    );
    setSelected((current) =>
      current?.id === item.id ? { ...current, read: true } : current,
    );
    api.markNotificationsRead([item.id]).catch(() => load());
  };

  const deleteOne = (item: NotificationItem) => {
    // Optimistic removal — reload if the server refuses.
    setItems((list) => list?.filter((n) => n.id !== item.id) ?? null);
    setSelected((current) => (current?.id === item.id ? null : current));
    api.deleteNotifications([item.id]).catch(() => {
      toast.error(t("notif.deleteError"));
      load();
    });
  };

  /* Event attachments: jump the map, copy or import the template code. */
  const openLocation = (location: EventLocation) => {
    setOpen(false);
    navigate(`/?lat=${location.lat}&lng=${location.lng}&zoom=${location.zoom}`);
  };

  const importTemplate = (code: string) => {
    setOpen(false);
    useTemplates.getState().openImport(code);
  };

  // What the filter leaves: the list, the unread count and "mark all" use it.
  const shown = useMemo(
    () => (items ? visibleNotifications(items, hidden) : null),
    [items, hidden],
  );

  const markAll = () => {
    setBusy(true);
    // With a filter on, hidden notifications stay unread.
    const ids = hidden.length > 0 ? (shown ?? []).filter((n) => !n.read).map((n) => n.id) : null;
    setItems(
      (list) =>
        list?.map((n) => (ids && !ids.includes(n.id) ? n : { ...n, read: true })) ?? null,
    );
    (ids ? api.markNotificationsRead(ids) : api.markAllNotificationsRead())
      .then(() => toast.success(t("notif.markedAll")))
      .catch(() => load())
      .finally(() => setBusy(false));
  };

  const unreadCount = shown?.filter((n) => !n.read).length ?? 0;
  const deletable = shown?.filter((n) => !announcesRunningEvent(n, runningEvents)) ?? [];

  const deleteAll = () => {
    setBusy(true);
    // With a filter on, only what the list shows goes.
    (hidden.length > 0 ? api.deleteNotifications(deletable.map((n) => n.id)) : api.deleteAllNotifications())
      .then(() => toast.success(t("notif.deletedAll")))
      .catch(() => toast.error(t("notif.deleteAllError")))
      .finally(() => {
        setBusy(false);
        setConfirmDeleteAll(false);
        load();
      });
  };

  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setSelected(null);
      }}
    >
      {navigateBridge}
      <SheetContent
        side={isMobile ? "bottom" : "right"}
        className="flex w-full flex-col sm:max-w-md"
      >
        <SheetHeader className="flex-row items-center gap-2">
          <SheetTitle className="flex min-w-0 flex-1 items-center gap-2">
            {selected ? (
              <button
                type="button"
                onClick={() => setSelected(null)}
                aria-label={t("notif.back")}
                className="flex size-7 shrink-0 items-center justify-center rounded-md hover:bg-surface-sunken"
              >
                <ArrowLeft className="size-4" aria-hidden />
              </button>
            ) : (
              <Bell className="size-4" aria-hidden />
            )}
            {/* An event title may be one unbroken word of 120 letters. */}
            <span className="min-w-0 [overflow-wrap:anywhere]">{selected ? noticeTitle(selected) : t("notif.title")}</span>
          </SheetTitle>
          <SheetDescription className="sr-only">
            {t("notif.title")}
          </SheetDescription>
          {!selected ? (
            // The right margin clears the sheet's close button; the gap keeps
            // the two 44 px press areas from overlapping.
            <div className="mr-10 flex shrink-0 items-center gap-4">
              <button
                type="button"
                onClick={markAll}
                disabled={busy || unreadCount === 0}
                aria-label={t("notif.markAll")}
                title={t("notif.markAll")}
                className="relative flex size-7 shrink-0 touch-manipulation items-center justify-center rounded-md text-text-muted outline-none transition-colors before:absolute before:-inset-2 before:content-[''] hover:bg-surface-sunken focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-40 disabled:hover:bg-transparent"
              >
                {busy ? (
                  <Loader2 className="size-4 animate-spin" aria-hidden />
                ) : (
                  <CheckCheck className="size-4" aria-hidden />
                )}
              </button>
              <button
                type="button"
                onClick={() => setConfirmDeleteAll(true)}
                disabled={busy || deletable.length === 0}
                aria-label={t("notif.deleteAll")}
                title={t("notif.deleteAll")}
                className="relative flex size-7 shrink-0 touch-manipulation items-center justify-center rounded-md text-text-muted outline-none transition-colors before:absolute before:-inset-2 before:content-[''] hover:bg-danger-bg hover:text-danger focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-text-muted"
              >
                <Trash2 className="size-4" aria-hidden />
              </button>
              {userId ? <CategoryFilter userId={userId} hidden={hidden} /> : null}
            </div>
          ) : null}
        </SheetHeader>

        <ConfirmDialog
          open={confirmDeleteAll}
          onOpenChange={setConfirmDeleteAll}
          title={t(hidden.length > 0 ? "notif.deleteAll.title.filtered" : "notif.deleteAll.title")}
          description={t(hidden.length > 0 ? "notif.deleteAll.body.filtered" : "notif.deleteAll.body")}
          confirmLabel={t("notif.deleteAll")}
          destructive
          busy={busy}
          onConfirm={deleteAll}
        />
        <div className="flex-1 overflow-y-auto px-4 pb-4">
          {error ? (
            <ErrorState
              description={t("notif.error")}
              onRetry={load}
              retryLabel={t("common.retry")}
            />
          ) : items == null ? (
            <div className="space-y-1.5 py-2" aria-label={t("common.loading")}>
              <Skeleton className="h-20 w-full rounded-lg" />
              <Skeleton className="h-20 w-full rounded-lg" />
              <Skeleton className="h-20 w-full rounded-lg" />
            </div>
          ) : selected ? (
            /* ---------------- Detail view ---------------- */
            <article className="space-y-3 py-2">
              <div className="flex items-center justify-between gap-2 text-xs text-text-muted">
                <span className="flex items-center gap-1.5">
                  <NotificationIcon icon={selected.icon} />
                  {selected.isSystem
                    ? t("notif.system")
                    : t("notif.from", { name: selected.sendingUser.name })}
                </span>
                <RelativeTime iso={selected.createdAt} />
              </div>
              {selected.updateNote ? (
                <p className="rounded-md bg-info-bg px-3 py-2 text-sm font-medium">{selected.updateNote}</p>
              ) : null}
              <NotificationBody html={selected.message} />
              <NotificationLinks key={selected.id} icon={selected.icon} sender={selected.sendingUser} onLeave={() => setOpen(false)} />
              {selected.location || selected.templateCode ? (
                <div className="flex flex-col gap-2 rounded-lg border border-border p-3">
                  {selected.templateCode ? (
                    <TemplatePreview code={selected.templateCode} />
                  ) : null}
                  {selected.location ? (
                    <Button
                      variant="outline"
                      size="sm"
                      className="self-start max-sm:h-11"
                      onClick={() => openLocation(selected.location!)}
                    >
                      <MapPin className="size-4 text-primary" aria-hidden />
                      <span className="ml-1.5">
                        {t("notif.event.openLocation")}
                      </span>
                    </Button>
                  ) : null}
                  {selected.templateCode ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <CopyValue
                        key={selected.id}
                        value={selected.templateCode}
                        label={t("notif.event.copyCode")}
                        copiedMessage={t("notif.event.codeCopied")}
                        icon={<Puzzle className="size-3.5 shrink-0 text-primary" aria-hidden />}
                        className="font-mono text-xs max-sm:h-11"
                      />
                      <Button
                        size="sm"
                        className="max-sm:h-11"
                        onClick={() => importTemplate(selected.templateCode!)}
                      >
                        {t("notif.event.import")}
                      </Button>
                    </div>
                  ) : null}
                </div>
              ) : null}
              {(() => {
                const running = runningEventOf(selected, runningEvents);
                return running ? (
                  <div className="flex items-center justify-between gap-3 rounded-md border border-border bg-surface-sunken px-3 py-2">
                    <label htmlFor={`event-chip-${running.id}`} className="text-sm">
                      {t("notif.event.showChip")}
                    </label>
                    <Switch
                      id={`event-chip-${running.id}`}
                      label={t("notif.event.showChip")}
                      checked={!chipsHidden.includes(running.id)}
                      onCheckedChange={(shown) => setChipShown(running.id, shown)}
                    />
                  </div>
                ) : null;
              })()}
              {announcesRunningEvent(selected, runningEvents) ? (
                <p className="text-right text-xs text-text-muted">
                  {t("notif.event.keepWhileRunning")}
                </p>
              ) : (
                <div className="flex justify-end">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => deleteOne(selected)}
                  >
                    <Trash2 className="size-4 text-danger" aria-hidden />
                    <span className="ml-1.5">{t("notif.delete")}</span>
                  </Button>
                </div>
              )}
            </article>
          ) : items.length === 0 ? (
            <EmptyState
              icon={<Bell className="size-6" aria-hidden />}
              title={t("notif.empty")}
              description={t("notif.empty.body")}
            />
          ) : !shown || shown.length === 0 ? (
            <EmptyState
              icon={<ListFilter className="size-6" aria-hidden />}
              title={t("notif.filter.empty")}
              action={
                <Button
                  variant="outline"
                  size="sm"
                  className="max-sm:h-11"
                  onClick={() => userId && showAll(userId)}
                >
                  {t("notif.filter.showAll")}
                </Button>
              }
            />
          ) : (
            /* ---------------- List view ---------------- */
            <ul className="space-y-1.5 py-2" aria-label={t("notif.title")}>
              {shown.map((item) => (
                <li key={item.id} className="relative">
                  <button
                    type="button"
                    onClick={() => {
                      // Opening a notification reads it — no extra click.
                      setSelected(item);
                      markRead(item);
                    }}
                    className={cn(
                      "flex w-full items-start gap-2.5 rounded-lg border p-3 pr-10 text-left transition-colors",
                      item.read
                        ? "border-border bg-surface-raised hover:bg-surface-sunken"
                        : "border-primary/40 bg-info-bg hover:bg-surface-sunken",
                    )}
                  >
                    <span
                      aria-hidden
                      className={cn(
                        "mt-1.5 size-2 shrink-0 rounded-full",
                        item.read ? "bg-transparent" : "bg-primary",
                      )}
                    />
                    <NotificationIcon
                      icon={item.icon}
                      className="mt-0.5 shrink-0"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-baseline justify-between gap-2">
                        <span className="flex min-w-0 items-baseline gap-1.5">
                          <span
                            className={cn(
                              "truncate text-sm",
                              !item.read && "font-semibold",
                            )}
                          >
                            {noticeTitle(item)}
                          </span>
                          {item.updateNote ? (
                            <span className="shrink-0 rounded bg-primary px-1.5 text-xs font-medium text-primary-foreground">
                              {t("notif.updated")}
                            </span>
                          ) : null}
                          {!item.read ? (
                            <span className="sr-only">{t("notif.unread")}</span>
                          ) : null}
                        </span>
                        <RelativeTime
                          iso={item.createdAt}
                          className="shrink-0"
                        />
                      </span>
                      <span className="mt-0.5 line-clamp-2 text-xs text-text-muted [overflow-wrap:anywhere]">
                        {item.updateNote ?? localTimes(htmlToText(item.message))}
                      </span>
                      {hasNamedSender(item) ? (
                        <span className="mt-1 block truncate text-xs text-text-muted">
                          {t("notif.from", { name: item.sendingUser.name })}
                        </span>
                      ) : null}
                    </span>
                  </button>
                  {/* Sibling (not nested) so the row button stays valid HTML. */}
                  {announcesRunningEvent(item, runningEvents) ? null : (
                    <button
                      type="button"
                      aria-label={t("notif.delete")}
                      title={t("notif.delete")}
                      onClick={() => deleteOne(item)}
                      className="absolute right-1.5 top-1/2 flex size-7 -translate-y-1/2 items-center justify-center rounded-md text-text-muted transition-colors hover:bg-danger-bg hover:text-danger"
                    >
                      <Trash2 className="size-4" aria-hidden />
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
