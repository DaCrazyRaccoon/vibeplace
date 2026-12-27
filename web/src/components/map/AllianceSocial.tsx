/**
 * Parts of the alliance dialog added by group A: the chat, the activity
 * feed, the member contribution table, the level badge and level card, the
 * join requests of leaders and the invite link with its limits.
 *
 * Server routes: src/routes/alliance-social.ts ("Alliance social" in
 * protocol-spa-patch.md).
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link } from "react-router";
import { toast } from "sonner";
import {
  ArrowUpCircle,
  ChevronDown,
  Coins,
  PencilLine,
  DoorOpen,
  EllipsisVertical,
  Flag as FlagIcon,
  Image as ImageIcon,
  ImageOff,
  Send,
  ShieldCheck,
  Trash2,
  Trophy,
  UserCheck,
  UserMinus,
  UserPlus,
  Activity as ActivityIcon,
} from "lucide-react";
import {
  api,
  ApiError,
  type Alliance,
  type AllianceActivityEntry,
  type AllianceChatMessage,
  type AllianceContributionSort,
  type AllianceContributions,
  type AllianceInviteInfo,
  type AllianceInviteLimits,
  type AllianceJoinRequest,
  type AllianceJoinRequests,
  type AllianceLevelStep,
} from "@/api";
import { LinkNotice, showedLinkRefusal, useSocialNeedsLink } from "@/components/account/social-link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { CopyValue } from "@/components/ui/copy-value";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState, ErrorState } from "@/components/ui/state";
import { Switch } from "@/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { ALLIANCE_CHAT_MAX, alliancePagePath, levelProgress, playerPagePath } from "@/game/alliance";
import { useT, type TranslationKey } from "@/i18n";
import { formatDateTime, formatRelativeTime } from "@/lib/format-time";
import { onLive } from "@/lib/live";
import { useLatestRequest } from "@/lib/use-latest-request";
import { cn } from "@/lib/utils";
import { useMapUi } from "./map-ui-store";

const ROW = "flex items-center gap-2.5 rounded-lg border border-border bg-surface-sunken px-3 py-2";
const SECTION_HEADING = "text-xs font-medium text-text-muted";
/** The small round count beside a label (requests that wait, rewards to claim). */
export const COUNT_BADGE =
  "flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold leading-none tabular-nums text-primary-foreground";
const NAME_LINK =
  "relative min-w-0 font-medium text-text underline-offset-2 outline-none [overflow-wrap:anywhere] focus-visible:underline active:underline max-sm:after:absolute max-sm:after:inset-x-0 max-sm:after:-inset-y-3 max-sm:after:content-[''] [@media(hover:hover)_and_(pointer:fine)]:hover:underline";
const ICON_BUTTON =
  "flex size-8 shrink-0 items-center justify-center rounded-md text-text-muted outline-none touch-manipulation select-none transition-[transform,background-color,color] duration-150 ease-out focus-visible:ring-[3px] focus-visible:ring-ring/50 active:scale-[0.97] active:bg-surface-raised active:text-text disabled:pointer-events-none disabled:opacity-40 max-sm:size-11 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-raised [@media(hover:hover)_and_(pointer:fine)]:hover:text-text";

/** The chat asks again this often while it is open (the live signal is the fast path). */
export const ALLIANCE_CHAT_POLL_MS = 30_000;

/** "2.1B", "124K" from this number on: where the digits have no room. The exact number goes in a title. */
const COMPACT_FROM = 100_000;
export const compactNumber = (value: number) =>
  value < COMPACT_FROM ? value.toLocaleString() : new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 }).format(value);

const dateText = (iso: string) => new Date(iso).toLocaleDateString(undefined, { dateStyle: "medium" });

/** A player's name as a plain link to their profile page. */
export function PlayerLink({ id, name, className }: { id: number; name: string; className?: string }) {
  return (
    <Link to={playerPagePath(id)} className={cn(NAME_LINK, className)}>
      {/* bdi, not dir: a right-to-left name keeps its place at the start of the row. */}
      <bdi>{name}</bdi>
    </Link>
  );
}

function Rows({ count, className }: { count: number; className: string }) {
  const t = useT();
  return (
    <div className="space-y-1" aria-label={t("common.loading")}>
      {Array.from({ length: count }, (_, i) => (
        <Skeleton key={i} className={className} />
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Level                                                               */
/* ------------------------------------------------------------------ */

export function AllianceLevelBadge({ level, className }: { level: number | undefined; className?: string }) {
  const t = useT();
  if (level == null) return null;
  return (
    <Badge variant="outline" className={cn("shrink-0 tabular-nums", className)}>
      {t("alliance.level.badge", { level })}
    </Badge>
  );
}

/**
 * Overview: the level in one row (level, how far the next one is, what it
 * gives). The row opens the table of what every level gives.
 */
export function AllianceLevelCard({ alliance }: { alliance: Alliance }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const { level, levelStart, nextLevelAt, levels } = alliance;
  if (level == null || levelStart == null || !levels) return null;
  const next = nextLevelAt ?? null;
  const percent = Math.floor(levelProgress(alliance.pixelsPainted, levelStart, next) * 100);
  const perkOf = (step: AllianceLevelStep) => {
    if ((step.paybackMultiplier ?? 1) > 1 || step.crest) return t("alliance.level.perk.top", { percent: step.discountPercent });
    return step.discountPercent > 0 ? t("alliance.level.perk", { percent: step.discountPercent }) : t("alliance.level.perk.none");
  };
  const nextStep = next == null ? undefined : levels.find((step) => step.level === level + 1);
  const progress = next == null ? t("alliance.level.max") : t("alliance.level.progress", { pixels: alliance.pixelsPainted.toLocaleString(), next: next.toLocaleString() });
  const nextPerk = nextStep ? t("alliance.level.next", { perk: perkOf(nextStep) }) : null;
  return (
    <section aria-label={t("alliance.level.badge", { level })} className="rounded-lg border border-border bg-surface-sunken">
      {/* The whole row is the button (its ::after covers the bar too). */}
      <div className="relative space-y-2 p-3">
        <h3 className="text-sm">
          <button
            type="button"
            onClick={() => setOpen(!open)}
            aria-expanded={open}
            aria-controls="alliance-level-perks"
            // Read with the exact numbers, and with pauses between the three parts.
            aria-label={[t("alliance.level.badge", { level }), progress, nextPerk].filter(Boolean).join(", ")}
            title={t("alliance.level.perks")}
            className="group flex w-full items-start gap-2 text-left outline-none touch-manipulation select-none after:absolute after:inset-0 after:rounded-lg after:content-[''] focus-visible:after:ring-[3px] focus-visible:after:ring-ring/50"
          >
            <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
              <span className="font-semibold">{t("alliance.level.badge", { level })}</span>
              <span
                className="text-xs tabular-nums text-text-muted"
                title={next == null ? undefined : progress}
              >
                {next == null ? progress : t("alliance.level.progress", { pixels: compactNumber(alliance.pixelsPainted), next: compactNumber(next) })}
              </span>
              {nextPerk ? <span className="text-xs text-text-muted">{nextPerk}</span> : null}
            </span>
            <ChevronDown
              className={cn(
                "mt-0.5 size-4 shrink-0 text-text-muted transition-[transform,color] duration-150 ease-out group-active:text-text motion-reduce:transition-none [@media(hover:hover)_and_(pointer:fine)]:group-hover:text-text",
                open && "rotate-180",
              )}
              aria-hidden
            />
          </button>
        </h3>
        {next == null ? null : (
          <div
            role="progressbar"
            aria-label={t("alliance.level.progress.label", { level: level + 1 })}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent}
            className="h-2 overflow-hidden rounded-full bg-text-muted/30"
          >
            <div className="h-full origin-left rounded-full bg-primary transition-transform duration-300 ease-out" style={{ transform: `scaleX(${percent / 100})` }} />
          </div>
        )}
      </div>
      {open ? (
        <div id="alliance-level-perks" className="space-y-1 px-3 pb-3">
          <h4 className={SECTION_HEADING}>{t("alliance.level.perks")}</h4>
          <ol className="space-y-0.5">
            {levels.map((step) => (
              <li
                key={step.level}
                aria-current={step.level === level ? "true" : undefined}
                className={cn(
                  "flex items-center gap-2 rounded-md px-2 py-1 text-xs tabular-nums max-[359px]:flex-wrap",
                  step.level === level ? "bg-primary/10 font-semibold text-text" : step.level < level ? "text-text" : "text-text-muted",
                )}
              >
                <span className="w-14 shrink-0">{t("alliance.level.badge", { level: step.level })}</span>
                <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{perkOf(step)}</span>
                <span className="shrink-0 text-right max-[359px]:basis-full">
                  {step.level === level ? t("alliance.level.current") : t("alliance.level.needs", { pixels: step.pixels.toLocaleString() })}
                </span>
              </li>
            ))}
          </ol>
        </div>
      ) : null}
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* Chat                                                                */
/* ------------------------------------------------------------------ */

const NEAR_BOTTOM_PX = 48;

function chatErrorKey(error: unknown): TranslationKey {
  if (!(error instanceof ApiError)) return "alliance.chat.error.send";
  if (error.status === 429) return "alliance.chat.error.rate";
  if (error.status === 403) return "alliance.chat.error.suspended";
  if (error.status === 400) return "alliance.chat.error.refused";
  return "alliance.chat.error.send";
}

const mergeMessages = (a: AllianceChatMessage[], b: AllianceChatMessage[]) => {
  const byId = new Map<number, AllianceChatMessage>();
  for (const message of a) byId.set(message.id, message);
  for (const message of b) byId.set(message.id, message);
  return [...byId.values()].sort((x, y) => x.id - y.id);
};

export function AllianceChat({ myId, onSeen }: { myId: number; onSeen: (latestId: number) => void }) {
  const t = useT();
  const [messages, setMessages] = useState<AllianceChatMessage[] | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [canModerate, setCanModerate] = useState(false);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const needsLink = useSocialNeedsLink();
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [deleting, setDeleting] = useState<AllianceChatMessage | null>(null);
  // Apart from the message: the question keeps its text while it closes (its box does not shrink on the way out).
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [unseenBelow, setUnseenBelow] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  /** What the next render does to the scroll position. */
  const scrollPlan = useRef<{ kind: "bottom" } | { kind: "keep"; height: number } | null>({ kind: "bottom" });
  const removed = useRef(new Set<number>());
  // Reported here a moment ago: the next page of the server may still be on its way without it.
  const [reportedHere, setReportedHere] = useState<ReadonlySet<number>>(() => new Set());
  const setChatReportTarget = useMapUi((s) => s.setChatReportTarget);

  const askDelete = (message: AllianceChatMessage) => {
    setDeleting(message);
    setDeleteOpen(true);
  };
  /** Opens the report dialog of the map (ReportDialog) for a message of someone else. */
  const report = (message: AllianceChatMessage) =>
    setChatReportTarget({
      messageId: message.id,
      authorName: message.name,
      body: message.body,
      onReported: () => {
        setReportedHere((current) => new Set(current).add(message.id));
      },
    });

  const refresh = useCallback(() => {
    api
      .getAllianceChat()
      .then((page) => {
        setCanModerate(page.canModerate);
        setFailed(false);
        setMessages((current) => {
          if (current == null) {
            setHasMore(page.hasMore);
            scrollPlan.current = { kind: "bottom" };
            return page.messages;
          }
          const fresh = page.messages.filter((message) => !removed.current.has(message.id));
          const oldest = fresh[0]?.id ?? Infinity;
          const newestKnown = current.at(-1)?.id ?? 0;
          // A message of the newest page that is gone was deleted by someone.
          const kept = current.filter((message) => message.id < oldest || fresh.some((entry) => entry.id === message.id));
          const next = mergeMessages(kept, fresh);
          if ((next.at(-1)?.id ?? 0) > newestKnown) {
            if (atBottom.current) scrollPlan.current = { kind: "bottom" };
            else setUnseenBelow(true);
          }
          return next;
        });
      })
      .catch(() => setFailed(true));
  }, []);

  useEffect(() => {
    refresh();
    const off = onLive("alliance-chat", refresh);
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") refresh();
    }, ALLIANCE_CHAT_POLL_MS);
    return () => {
      off();
      clearInterval(timer);
    };
  }, [refresh, attempt]);

  useLayoutEffect(() => {
    const el = list.current;
    const plan = scrollPlan.current;
    if (!el || !plan) return;
    scrollPlan.current = null;
    if (plan.kind === "bottom") {
      el.scrollTop = el.scrollHeight;
      atBottom.current = true;
    } else {
      el.scrollTop += el.scrollHeight - plan.height;
    }
  }, [messages]);

  const newest = messages?.at(-1)?.id ?? 0;
  useEffect(() => {
    if (newest > 0) onSeen(newest);
  }, [newest, onSeen]);

  const onScroll = () => {
    const el = list.current;
    if (!el) return;
    atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight <= NEAR_BOTTOM_PX;
    if (atBottom.current) setUnseenBelow(false);
  };

  const toBottom = () => {
    const el = list.current;
    if (el) el.scrollTop = el.scrollHeight;
    atBottom.current = true;
    setUnseenBelow(false);
  };

  const loadEarlier = () => {
    const first = messages?.[0];
    if (!first || loadingEarlier) return;
    setLoadingEarlier(true);
    api
      .getAllianceChat(first.id)
      .then((page) => {
        scrollPlan.current = { kind: "keep", height: list.current?.scrollHeight ?? 0 };
        setHasMore(page.hasMore);
        setMessages((current) => mergeMessages(page.messages, current ?? []));
      })
      .catch(() => toast.error(t("alliance.chat.error")))
      .finally(() => setLoadingEarlier(false));
  };

  const body = text.trim();
  const send = (event: FormEvent) => {
    event.preventDefault();
    if (!body || sending) return;
    setSending(true);
    api
      .postAllianceChat(body)
      .then(({ message }) => {
        setText("");
        scrollPlan.current = { kind: "bottom" };
        setMessages((current) => mergeMessages(current ?? [], [message]));
      })
      .catch((error: unknown) => showedLinkRefusal(error) || toast.error(t(chatErrorKey(error))))
      .finally(() => setSending(false));
  };

  const remove = () => {
    if (!deleting) return;
    const target = deleting;
    setDeleteBusy(true);
    api
      .deleteAllianceChatMessage(target.id)
      .then(() => {
        removed.current.add(target.id);
        setMessages((current) => current?.filter((message) => message.id !== target.id) ?? null);
        toast.success(t("alliance.chat.deleted"));
        setDeleteOpen(false);
      })
      .catch(() => toast.error(t("alliance.error.action")))
      .finally(() => setDeleteBusy(false));
  };

  if (failed && messages == null) {
    return <ErrorState description={t("alliance.chat.error")} onRetry={() => setAttempt((n) => n + 1)} retryLabel={t("common.retry")} />;
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      {/* The list takes the height the tab has left (the dialog is one height on every tab). */}
      <div className="relative min-h-72 flex-1 max-sm:min-h-56">
        <div
          ref={list}
          onScroll={onScroll}
          role="log"
          aria-label={t("alliance.chat.list")}
          tabIndex={0}
          className="absolute inset-0 overflow-y-auto overscroll-contain rounded-lg border border-border bg-surface-sunken p-2 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
        >
          {messages == null ? (
            // At the bottom, where the newest messages land.
            <div className="flex min-h-full flex-col justify-end gap-2" aria-label={t("common.loading")}>
              {Array.from({ length: 5 }, (_, i) => (
                // On the sunken list the usual skeleton colour is the list's own: the bubbles' colour shows.
                <Skeleton key={i} className={cn("h-11 bg-surface-raised", i % 2 ? "ml-auto w-1/2" : "w-2/3")} />
              ))}
            </div>
          ) : messages.length === 0 ? (
            <EmptyState title={t("alliance.chat.empty")} className="min-h-full p-4" />
          ) : (
            // A short chat sits at the bottom, by the message box.
            <ul className="flex min-h-full flex-col justify-end gap-1.5">
              {hasMore ? (
                <li className="flex justify-center">
                  <Button variant="outline" size="sm" className="max-sm:h-11" onClick={loadEarlier} disabled={loadingEarlier}>
                    {t("alliance.chat.earlier")}
                  </Button>
                </li>
              ) : null}
              {messages.map((message) => {
                const mine = message.userId === myId;
                const when = new Date(message.createdAt);
                const reported = message.reported || reportedHere.has(message.id);
                return (
                  <li key={message.id} data-mine={mine ? "true" : undefined} className={cn("flex items-end gap-1", mine && "flex-row-reverse")}>
                    <div
                      className={cn(
                        "min-w-0 max-w-[85%] rounded-lg border px-2.5 py-1.5 text-sm",
                        mine ? "border-primary/40 bg-primary/10" : "border-border bg-surface-raised",
                      )}
                    >
                      <p className="flex flex-wrap items-baseline gap-x-2 text-xs text-text-muted">
                        {mine ? <span className="font-semibold text-text">{t("alliance.chat.you")}</span> : <PlayerLink id={message.userId} name={message.name} className="font-semibold" />}
                        <time dateTime={message.createdAt} title={formatDateTime(when)} className="shrink-0 tabular-nums">
                          {formatRelativeTime(when)}
                        </time>
                        {reported ? (
                          <span data-testid="chat-reported" className="inline-flex shrink-0 items-center gap-1" title={t("alliance.chat.reported.label", { name: message.name })}>
                            <FlagIcon className="size-3" aria-hidden />
                            {t("alliance.chat.reported")}
                          </span>
                        ) : null}
                      </p>
                      <p dir="auto" className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
                        {message.body}
                      </p>
                    </div>
                    {mine ? (
                      <button
                        type="button"
                        onClick={() => askDelete(message)}
                        aria-label={t("alliance.chat.delete.label", { name: t("alliance.chat.you") })}
                        title={t("common.delete")}
                        className={ICON_BUTTON}
                      >
                        <Trash2 className="size-4" aria-hidden />
                      </button>
                    ) : canModerate ? (
                      // A leader has two actions on a message of someone else: one button opens both.
                      <DropdownMenu>
                        <DropdownMenuTrigger aria-label={t("alliance.chat.actions", { name: message.name })} className={ICON_BUTTON}>
                          <EllipsisVertical className="size-4" aria-hidden />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="start">
                          <DropdownMenuItem className="max-sm:min-h-11" disabled={reported} onSelect={() => report(message)}>
                            <FlagIcon aria-hidden />
                            {t(reported ? "alliance.chat.reported" : "pixel.report")}
                          </DropdownMenuItem>
                          <DropdownMenuItem className="max-sm:min-h-11" variant="destructive" onSelect={() => askDelete(message)}>
                            <Trash2 aria-hidden />
                            {t("common.delete")}
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    ) : reported ? null : (
                      <button
                        type="button"
                        onClick={() => report(message)}
                        aria-label={t("alliance.chat.report.label", { name: message.name })}
                        title={t("pixel.report")}
                        className={ICON_BUTTON}
                      >
                        <FlagIcon className="size-4" aria-hidden />
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
        {unseenBelow ? (
          <Button size="sm" className="absolute bottom-2 left-1/2 -translate-x-1/2 shadow-md max-sm:h-11" onClick={toBottom}>
            {t("alliance.chat.new")}
          </Button>
        ) : null}
      </div>
      {needsLink ? (
        <LinkNotice text="linking.social.chat" />
      ) : (
        <form onSubmit={send} className="flex items-center gap-2">
          <Input
            value={text}
            onChange={(event) => setText(event.target.value)}
            maxLength={ALLIANCE_CHAT_MAX}
            aria-label={t("alliance.chat.label")}
            placeholder={t("alliance.chat.placeholder")}
            autoComplete="off"
            enterKeyHint="send"
            className="max-sm:h-11"
          />
          <Button type="submit" className="shrink-0 max-sm:h-11" disabled={!body || sending} aria-label={t("alliance.chat.send")}>
            <Send className="size-4" aria-hidden />
            <span className="max-sm:hidden">{t("alliance.chat.send")}</span>
          </Button>
        </form>
      )}
      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title={t("alliance.chat.delete.title")}
        description={
          deleting ? (
            <span dir="auto" className="line-clamp-4 break-words [overflow-wrap:anywhere]">
              {deleting.body}
            </span>
          ) : undefined
        }
        confirmLabel={t("common.delete")}
        destructive
        busy={deleteBusy}
        onConfirm={remove}
      />
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Activity                                                            */
/* ------------------------------------------------------------------ */

const TREASURY_KIND_KEYS: Record<string, TranslationKey> = {
  avatar: "alliance.treasury.kind.avatar",
  banner: "alliance.treasury.kind.banner",
  "hq-show": "alliance.treasury.kind.hq-show",
  "hq-move": "alliance.treasury.kind.hq-move",
};

const ACTIVITY_ICONS: Record<string, ReactNode> = {
  join: <UserPlus className="size-4" aria-hidden />,
  leave: <DoorOpen className="size-4" aria-hidden />,
  removed: <UserMinus className="size-4" aria-hidden />,
  restored: <UserCheck className="size-4" aria-hidden />,
  promoted: <ShieldCheck className="size-4" aria-hidden />,
  claim: <Trophy className="size-4" aria-hidden />,
  level: <ArrowUpCircle className="size-4" aria-hidden />,
  "template-set": <ImageIcon className="size-4" aria-hidden />,
  "template-removed": <ImageOff className="size-4" aria-hidden />,
  "request-approved": <UserCheck className="size-4" aria-hidden />,
  treasury: <Coins className="size-4" aria-hidden />,
  renamed: <PencilLine className="size-4" aria-hidden />,
};

/** One entry of the feed as a sentence. */
export function activityText(entry: AllianceActivityEntry, t: ReturnType<typeof useT>): string {
  const name = entry.name ?? "-";
  const by = entry.byName ?? "-";
  // 1 stays a number: the singular text is chosen by it.
  const number = (value: unknown) => (typeof value === "number" ? (value === 1 ? 1 : value.toLocaleString()) : "-");
  switch (entry.kind) {
    case "join":
      return t("alliance.activity.join", { name });
    case "leave":
      return t("alliance.activity.leave", { name });
    case "removed":
      return t("alliance.activity.removed", { name, by });
    case "restored":
      return t("alliance.activity.restored", { name, by });
    case "promoted":
      return t("alliance.activity.promoted", { name, by });
    case "claim":
      return t("alliance.activity.claim", { name, count: number(entry.data.reward) });
    case "level":
      return t("alliance.activity.level", { level: number(entry.data.level) });
    case "template-set":
      return t("alliance.activity.template-set", { name, template: typeof entry.data.name === "string" ? entry.data.name : "-" });
    case "template-removed":
      return t("alliance.activity.template-removed", { name });
    case "request-approved":
      return t("alliance.activity.request-approved", { name, by });
    case "treasury": {
      const kind = TREASURY_KIND_KEYS[String(entry.data.kind)];
      return t("alliance.activity.treasury", { name, count: number(entry.data.amount), what: kind ? t(kind) : "-" });
    }
    case "renamed":
      return t("alliance.activity.renamed", { name, to: typeof entry.data.to === "string" ? entry.data.to : "-" });
    default:
      return t("alliance.activity.other");
  }
}

export function AllianceActivity() {
  const t = useT();
  const [entries, setEntries] = useState<AllianceActivityEntry[] | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const latest = useLatestRequest();

  useEffect(() => {
    latest.run(
      api.getAllianceActivity(),
      (page) => {
        setEntries(page.entries);
        setHasMore(page.hasMore);
        setFailed(false);
      },
      () => setFailed(true),
    );
    return () => latest.cancel();
  }, [latest, attempt]);

  const more = () => {
    const last = entries?.at(-1);
    if (!last) return;
    setBusy(true);
    latest.run(
      api.getAllianceActivity(last.id),
      (page) => {
        setEntries((current) => [...(current ?? []), ...page.entries]);
        setHasMore(page.hasMore);
        setBusy(false);
      },
      () => {
        toast.error(t("alliance.activity.error"));
        setBusy(false);
      },
    );
  };

  if (failed && entries == null) {
    return <ErrorState description={t("alliance.activity.error")} onRetry={() => setAttempt((n) => n + 1)} retryLabel={t("common.retry")} />;
  }
  // As many rows as fill the tab: a feed is rarely shorter, and "Leave alliance" under it stays where it will be.
  if (entries == null) return <Rows count={12} className="h-11 w-full" />;
  if (entries.length === 0) return <EmptyState title={t("alliance.activity.empty")} />;
  return (
    <div className="space-y-2">
      <ul className="space-y-1">
        {entries.map((entry) => {
          const when = new Date(entry.createdAt);
          return (
            <li key={entry.id} className={cn(ROW, "min-h-11")}>
              <span className="flex size-6 shrink-0 items-center justify-center text-text-muted">
                {ACTIVITY_ICONS[entry.kind] ?? <ActivityIcon className="size-4" aria-hidden />}
              </span>
              <span dir="auto" className="min-w-0 flex-1 text-left text-sm [overflow-wrap:anywhere]">
                {activityText(entry, t)}
              </span>
              <time dateTime={entry.createdAt} title={formatDateTime(when)} className="shrink-0 text-xs tabular-nums text-text-muted">
                {formatRelativeTime(when)}
              </time>
            </li>
          );
        })}
      </ul>
      {hasMore ? (
        <div className="flex justify-center">
          <Button variant="outline" size="sm" className="max-sm:h-11" onClick={more} disabled={busy}>
            {t("alliance.activity.more")}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Contributions                                                       */
/* ------------------------------------------------------------------ */

const SORTS: AllianceContributionSort[] = ["week", "donated"];

export function AllianceContributionTable({ myId }: { myId: number }) {
  const t = useT();
  const [sort, setSort] = useState<AllianceContributionSort>("week");
  const [loaded, setLoaded] = useState<AllianceContributions | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const latest = useLatestRequest();
  const busy = loaded != null && loaded.sort !== sort && !failed;

  useEffect(() => {
    latest.run(
      api.getAllianceContributions(sort),
      (next) => {
        setLoaded(next);
        setFailed(false);
      },
      () => setFailed(true),
    );
    return () => latest.cancel();
  }, [latest, sort, attempt]);

  return (
    <div className="space-y-3">
      <ToggleGroup
        type="single"
        value={sort}
        onValueChange={(value) => value && setSort(value as AllianceContributionSort)}
        aria-label={t("alliance.contrib.sort")}
        variant="outline"
        size="sm"
        className="grid w-full grid-cols-2"
      >
        {SORTS.map((value) => (
          <ToggleGroupItem key={value} value={value} className="text-xs max-sm:h-11 sm:text-sm">
            {t(`alliance.contrib.sort.${value}`)}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      {failed ? (
        <ErrorState description={t("alliance.contrib.error")} onRetry={() => setAttempt((n) => n + 1)} retryLabel={t("common.retry")} />
      ) : loaded == null ? (
        <Rows count={8} className="h-[3.25rem] w-full" />
      ) : loaded.members.length === 0 ? (
        <EmptyState title={t("alliance.contrib.empty")} />
      ) : (
        <ol className={cn("space-y-1 transition-opacity", busy && "pointer-events-none opacity-50")} aria-busy={busy}>
          {loaded.members.map((member, i) => (
            <li
              key={member.userId}
              aria-current={member.userId === myId ? "true" : undefined}
              className={cn(ROW, "min-h-[3.25rem] max-[359px]:flex-wrap", member.userId === myId && "border-primary/60 bg-primary/10")}
            >
              <span className="w-7 shrink-0 text-center text-sm font-semibold tabular-nums text-text-muted" aria-label={t("lb.rank", { rank: i + 1 })}>
                {i + 1}
              </span>
              <span className="min-w-0 flex-1 text-left">
                <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-sm">
                  <PlayerLink id={member.userId} name={member.name} />
                  {member.role === "admin" ? (
                    <Badge variant="secondary" className="shrink-0">
                      {t("alliance.role.leader")}
                    </Badge>
                  ) : null}
                </span>
                {member.joinedAt ? <span className="block text-xs text-text-muted">{t("alliance.contrib.joined", { date: dateText(member.joinedAt) })}</span> : null}
              </span>
              {/* On the narrowest phones the numbers go under the name: neither is cut. */}
              <span className="shrink-0 text-right text-xs tabular-nums max-[359px]:order-last max-[359px]:basis-full">
                <span className={cn("block", sort === "week" ? "font-semibold text-text" : "text-text-muted")}>
                  {t("alliance.contrib.week", { count: member.weekPixels.toLocaleString() })}
                </span>
                <span className={cn("block", sort === "donated" ? "font-semibold text-text" : "text-text-muted")}>
                  {t("alliance.contrib.donated", { count: member.donated.toLocaleString() })}
                </span>
              </span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Join requests (leaders)                                             */
/* ------------------------------------------------------------------ */

/** The list under its heading row: the heading, how many wait, and the switch that takes requests or not. */
export function AllianceRequests({ openCount = 0, onChanged }: { openCount?: number; onChanged: () => void }) {
  const t = useT();
  const [view, setView] = useState<AllianceJoinRequests | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [settingBusy, setSettingBusy] = useState(false);
  const latest = useLatestRequest();

  useEffect(() => {
    latest.run(
      api.getAllianceJoinRequests(),
      (next) => {
        setView(next);
        setFailed(false);
      },
      () => setFailed(true),
    );
    return () => latest.cancel();
  }, [latest, attempt]);

  const answer = (request: AllianceJoinRequest, approve: boolean) => {
    setBusyId(request.userId);
    (approve ? api.approveAllianceJoinRequest(request.userId) : api.declineAllianceJoinRequest(request.userId))
      .then(() => {
        // Gone at once: until the list is read again its buttons would answer a second time.
        setView((current) => (current ? { ...current, requests: current.requests.filter((row) => row.userId !== request.userId) } : current));
        toast.success(approve ? t("alliance.requests.approved", { name: request.name }) : t("alliance.requests.declined"));
      })
      .catch((error: unknown) => {
        const conflict = error instanceof ApiError && error.status === 409;
        toast.error(t(conflict ? (/removed/i.test(error.message) ? "alliance.requests.error.removed" : "alliance.requests.error.gone") : "alliance.error.action"));
      })
      .finally(() => {
        setBusyId(null);
        setAttempt((n) => n + 1);
        onChanged();
      });
  };

  const setAccept = (acceptRequests: boolean) => {
    setSettingBusy(true);
    api
      .setAllianceAcceptRequests(acceptRequests)
      .then((result) => {
        setView((current) => (current ? { ...current, acceptRequests: result.acceptRequests } : current));
        toast.success(t(result.acceptRequests ? "alliance.requests.on" : "alliance.requests.off"));
        onChanged();
      })
      .catch(() => toast.error(t("alliance.error.action")))
      .finally(() => setSettingBusy(false));
  };

  /** As tall with the switch as without: nothing under it moves when the answer arrives. */
  const heading = (control: ReactNode) => (
    <div className="flex min-h-6 items-center justify-between gap-3 max-sm:min-h-11">
      <h3 className={cn(SECTION_HEADING, "flex min-w-0 items-center gap-1.5")}>
        {t("alliance.roster.requests")}
        {openCount > 0 ? (
          <span aria-hidden className={COUNT_BADGE}>
            {openCount.toLocaleString()}
          </span>
        ) : null}
      </h3>
      {control}
    </div>
  );

  if (failed && view == null) {
    return (
      <div className="space-y-1.5">
        {heading(null)}
        <ErrorState description={t("alliance.requests.error")} onRetry={() => setAttempt((n) => n + 1)} retryLabel={t("common.retry")} />
      </div>
    );
  }
  if (view == null) {
    return (
      <div className="space-y-1.5">
        {heading(<Skeleton className="h-6 w-24 shrink-0" />)}
        <Rows count={3} className="h-[4.5rem] w-full" />
      </div>
    );
  }
  return (
    <div className="space-y-1.5">
      {heading(
        // The short word is what is seen; the switch is named in full.
        <label className="flex shrink-0 cursor-pointer items-center gap-2 text-xs font-medium text-text-muted touch-manipulation select-none max-sm:min-h-11">
          {t("alliance.requests.accept.short")}
          <Switch id="alliance-accept-requests" label={t("alliance.requests.accept")} checked={view.acceptRequests} onCheckedChange={setAccept} disabled={settingBusy} />
        </label>,
      )}
      {view.requests.length === 0 ? (
        <EmptyState title={t("alliance.requests.empty")} />
      ) : (
        <ul className="space-y-1">
          {view.requests.map((request) => {
            const when = new Date(request.createdAt);
            return (
              // The message takes the whole row: beside the buttons a long one was a narrow column.
              <li key={request.userId} className={cn(ROW, "flex-wrap gap-y-1.5")}>
                <p className="flex min-w-0 flex-1 basis-40 flex-wrap items-baseline gap-x-2 text-left text-sm">
                  <PlayerLink id={request.userId} name={request.name} />
                  <span className="shrink-0 text-xs tabular-nums text-text-muted">{t("common.pixelCount", { count: request.pixelsPainted.toLocaleString() })}</span>
                  <time dateTime={request.createdAt} title={formatDateTime(when)} className="shrink-0 text-xs tabular-nums text-text-muted">
                    {formatRelativeTime(when)}
                  </time>
                </p>
                {request.message ? (
                  <p dir="auto" className="basis-full whitespace-pre-wrap text-left text-sm text-text-muted [overflow-wrap:anywhere] sm:order-last">
                    {request.message}
                  </p>
                ) : null}
                <div className="flex shrink-0 gap-2">
                  <Button
                    size="sm"
                    className="max-sm:h-11"
                    disabled={busyId != null}
                    aria-label={t("alliance.requests.approve.label", { name: request.name })}
                    onClick={() => answer(request, true)}
                  >
                    {t("alliance.requests.approve")}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    className="max-sm:h-11"
                    disabled={busyId != null}
                    aria-label={t("alliance.requests.decline.label", { name: request.name })}
                    onClick={() => answer(request, false)}
                  >
                    {t("alliance.requests.decline")}
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Invite link (leaders)                                               */
/* ------------------------------------------------------------------ */

const EXPIRY_CHOICES: AllianceInviteLimits["expiresInDays"][] = [null, 1, 7];
const USES_CHOICES: AllianceInviteLimits["maxUses"][] = [null, 1, 10, 50];
const choiceValue = (value: number | null) => (value == null ? "none" : String(value));

const COPY_ROW = "min-h-[46px] w-full text-xs sm:min-h-9";
const COPY_TAG = "w-10 shrink-0 text-text-muted";

/** Settings: the two links to copy (invite, public page), then the limits of the invite. */
export function AllianceInviteControls({ allianceId }: { allianceId: number }) {
  const t = useT();
  const [invite, setInviteState] = useState<AllianceInviteInfo | null>(null);
  /** The expiry choice made here; the server keeps the date only. */
  const [days, setDays] = useState<AllianceInviteLimits["expiresInDays"] | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  // Whether the date has passed, as of the last answer of the server.
  const [expired, setExpired] = useState(false);
  const setInvite = (next: AllianceInviteInfo) => {
    setInviteState(next);
    setExpired(next.expiresAt != null && Date.parse(next.expiresAt) <= Date.now());
  };

  useEffect(() => {
    let stale = false;
    api
      .getAllianceInvite()
      .then((next) => {
        if (stale) return;
        setInvite(next);
        setDays(next.expiresAt == null ? null : undefined);
        setFailed(false);
      })
      .catch(() => {
        if (!stale) setFailed(true);
      });
    return () => {
      stale = true;
    };
  }, [attempt]);

  const maxUses = (USES_CHOICES as (number | null)[]).includes(invite?.maxUses ?? null) ? ((invite?.maxUses ?? null) as AllianceInviteLimits["maxUses"]) : null;

  const save = (limits: AllianceInviteLimits) => {
    setBusy(true);
    api
      .updateAllianceInvite(limits)
      .then((next) => {
        setInvite(next);
        setDays(limits.expiresInDays);
        toast.success(t("alliance.invite.saved"));
      })
      .catch(() => toast.error(t("alliance.error.action")))
      .finally(() => setBusy(false));
  };

  const regenerate = () => {
    setBusy(true);
    api
      // A date that is already set starts again from now only when it was chosen here.
      .regenerateAllianceInvite({ expiresInDays: days ?? null, maxUses })
      .then((next) => {
        setInvite(next);
        setDays(next.expiresAt == null ? null : days);
        setConfirmOpen(false);
        toast.success(t("alliance.invite.regenerate.done"));
      })
      .catch(() => toast.error(t("alliance.error.action")))
      .finally(() => setBusy(false));
  };

  const pageLink = (
    <CopyValue
      value={`${window.location.origin}${alliancePagePath(allianceId)}`}
      label={t("alliance.page.copy")}
      copiedMessage={t("alliance.page.copied")}
      icon={<span className={COPY_TAG}>{t("alliance.links.page")}</span>}
      className={COPY_ROW}
    />
  );

  if (failed && invite == null) {
    return (
      <section className="space-y-1.5" aria-label={t("alliance.links")}>
        <h3 className={SECTION_HEADING}>{t("alliance.links")}</h3>
        <ErrorState description={t("alliance.invite.error")} onRetry={() => setAttempt((n) => n + 1)} retryLabel={t("common.retry")} className="min-h-0 p-3" />
        {pageLink}
      </section>
    );
  }

  return (
    <section className="space-y-2" aria-label={t("alliance.links")}>
      <h3 className={SECTION_HEADING}>{t("alliance.links")}</h3>
      {invite ? (
        <>
          <div className="space-y-1">
            <CopyValue
              value={`${window.location.origin}/join?invite=${encodeURIComponent(invite.code)}`}
              label={t("alliance.invite.copy")}
              copiedMessage={t("alliance.invite.copied")}
              icon={<span className={COPY_TAG}>{t("alliance.links.invite")}</span>}
              className={COPY_ROW}
            />
            {pageLink}
          </div>
          <p className="flex flex-wrap gap-x-3 text-xs tabular-nums text-text-muted">
            <span>
              {invite.maxUses == null
                ? t("alliance.invite.uses", { count: invite.uses === 1 ? 1 : invite.uses.toLocaleString() })
                : t("alliance.invite.uses.of", { count: invite.uses.toLocaleString(), max: invite.maxUses.toLocaleString() })}
            </span>
            {invite.expiresAt ? (
              <span className={cn(expired && "text-danger")} title={formatDateTime(new Date(invite.expiresAt))}>
                {expired ? t("alliance.invite.expired") : t("alliance.invite.expires", { when: formatRelativeTime(new Date(invite.expiresAt)) })}
              </span>
            ) : null}
          </p>
          <div className="space-y-1">
            <p id="alliance-invite-expiry" className="text-xs text-text-muted">
              {t("alliance.invite.expiry")}
            </p>
            <ToggleGroup
              type="single"
              value={days === undefined ? "" : choiceValue(days)}
              onValueChange={(value) => {
                if (!value) return;
                save({ expiresInDays: value === "none" ? null : (Number(value) as 1 | 7), maxUses });
              }}
              aria-labelledby="alliance-invite-expiry"
              variant="outline"
              size="sm"
              disabled={busy}
              className="grid w-full grid-cols-3"
            >
              {EXPIRY_CHOICES.map((choice) => (
                <ToggleGroupItem key={choiceValue(choice)} value={choiceValue(choice)} className="text-xs max-sm:h-11 sm:text-sm">
                  {t(choice == null ? "alliance.invite.expiry.never" : `alliance.invite.expiry.${choice}`)}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </div>
          <div className="space-y-1">
            <p id="alliance-invite-uses" className="text-xs text-text-muted">
              {t("alliance.invite.maxUses")}
            </p>
            <ToggleGroup
              type="single"
              value={choiceValue(maxUses)}
              onValueChange={(value) => {
                if (!value || days === undefined) {
                  // The date stays as the server has it: only the uses change.
                  if (value) save({ expiresInDays: keepDays(invite), maxUses: value === "none" ? null : (Number(value) as 1 | 10 | 50) });
                  return;
                }
                save({ expiresInDays: days, maxUses: value === "none" ? null : (Number(value) as 1 | 10 | 50) });
              }}
              aria-labelledby="alliance-invite-uses"
              variant="outline"
              size="sm"
              disabled={busy}
              className="grid w-full grid-cols-4"
            >
              {USES_CHOICES.map((choice) => (
                <ToggleGroupItem key={choiceValue(choice)} value={choiceValue(choice)} className="px-1 text-xs tabular-nums max-sm:h-11 sm:text-sm">
                  {choice == null ? t("alliance.invite.maxUses.unlimited") : choice.toLocaleString()}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </div>
          <Button variant="outline" size="sm" className="max-sm:h-11" onClick={() => setConfirmOpen(true)} disabled={busy}>
            {t("alliance.invite.regenerate")}
          </Button>
        </>
      ) : (
        <>
          <div className="space-y-1">
            {/* The invite link with its tag in front: two lines, three on a phone. */}
            <Skeleton className="h-[58px] w-full sm:h-[46px]" />
            {pageLink}
          </div>
          <Skeleton className="h-4 w-40" />
          <Skeleton className="h-[3.25rem] w-full max-sm:h-[4.125rem]" />
          <Skeleton className="h-[3.25rem] w-full max-sm:h-[4.125rem]" />
          <Skeleton className="h-8 w-24 max-sm:h-11" />
        </>
      )}
      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title={t("alliance.invite.regenerate.title")}
        description={t("alliance.invite.regenerate.body")}
        confirmLabel={t("alliance.invite.regenerate")}
        destructive
        busy={busy}
        onConfirm={regenerate}
      />
    </section>
  );
}

/** A date set earlier, as the nearest choice: changing the uses must not drop it. */
function keepDays(invite: AllianceInviteInfo): AllianceInviteLimits["expiresInDays"] {
  if (invite.expiresAt == null) return null;
  const left = Date.parse(invite.expiresAt) - Date.now();
  return left > 86_400_000 ? 7 : 1;
}
