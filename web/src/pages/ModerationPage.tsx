/**
 * `/moderation` — moderator ticket workspace (role-gated in App.tsx).
 * Server contract: GET /moderator/tickets?page&limit (paged; author,
 * reportedUser, reports[] with reportedLatitude/Longitude/zoom, reason,
 * notes, imageUrl data URL), GET /moderator/open-tickets-count,
 * POST /moderator/severe-open-tickets-count, GET /moderator/count-my-tickets,
 * POST /moderator/assign-new-tickets, POST /moderator/set-ticket-status
 * {ticketId, status: ignore|timeout|ban, assignedReason? (ban only)}.
 */
import { TicketEvidenceView } from "@/components/TicketEvidenceView";
import { ChatReportQuote } from "@/components/ChatReportQuote";
import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router";
import { Bot, Clock3, Eraser, History, Inbox, MapPin, MessagesSquare, Scale, ShieldAlert, Trash2, UserRoundSearch } from "lucide-react";
import { api } from "@/api";
import { withPixelOpProgress } from "@/components/staff/pixel-op-progress";
import { TicketCloseMessage, TicketConversation } from "@/components/staff/TicketConversation";
import {
  BAN_REASON_MESSAGES,
  type BanReason,
  type ModeratorTicket,
  type TicketResolution,
} from "@/api/types";
import { UserChip } from "@/components/staff/UserChip";
import { UserProfileModeration } from "@/components/staff/UserProfileModeration";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Label } from "@/components/ui/label";
import { Pager } from "@/components/ui/pager";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { StatusBadge } from "@/components/ui/status-badge";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/state";
import { useT } from "@/i18n";
import { onLive } from "@/lib/live";
import { BAN_REASONS, submitTicketResolution } from "@/lib/moderation";
import { debounce, LIVE_REFETCH_DEBOUNCE_MS } from "@/lib/debounce";
import { parsePositiveId } from "@/lib/parse";
import { useLatestRequest } from "@/lib/use-latest-request";

const PAGE_SIZE = 10;

function StatTile({ label, value, icon }: { label: string; value: number | null; icon: React.ReactNode }) {
  return (
    <Card className="py-0">
      <CardContent className="flex flex-col items-start gap-2 p-3 sm:flex-row sm:items-center sm:gap-3 sm:p-4">
        <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-info-bg text-primary sm:size-10">
          {icon}
        </div>
        <div className="flex flex-col">
          <span className="text-2xl font-semibold tabular-nums">{value ?? "-"}</span>
          <span className="text-xs leading-tight text-text-muted">{label}</span>
        </div>
      </CardContent>
    </Card>
  );
}

interface PendingResolution {
  ticket: ModeratorTicket;
  status: TicketResolution;
}

export default function ModerationPage() {
  const t = useT();
  const [tickets, setTickets] = useState<ModeratorTicket[] | null>(null);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [failed, setFailed] = useState(false);
  const [stats, setStats] = useState<{
    open: number | null;
    severe: number | null;
    mine: number | null;
    appeals: number | null;
  }>({
    open: null,
    severe: null,
    mine: null,
    appeals: null,
  });
  const [pending, setPending] = useState<PendingResolution | null>(null);
  /** Goes to the reporter when the ticket is closed. */
  const [closeMessage, setCloseMessage] = useState("");
  const [banReason, setBanReason] = useState<BanReason>("griefing");
  const [busy, setBusy] = useState(false);
  /** Reported user whose pixels are about to be wiped (recycle-bin tool). */
  const [wipeTarget, setWipeTarget] = useState<{ userId: number; name: string } | null>(null);
  /** Profile-moderation lookup (pfp + name tools). */
  const [profileQuery, setProfileQuery] = useState("");
  const [profileUserId, setProfileUserId] = useState<number | null>(null);

  // Ticket counters and the appeal counter are refreshed by their own live
  // signal (audit P24/F4-3): an appeal no longer refires the ticket queries.
  const loadTicketStats = useCallback(() => {
    api.getModeratorOpenTicketsCount().then(({ tickets }) => setStats((s) => ({ ...s, open: tickets }))).catch(() => {});
    api.getModeratorSevereOpenTicketsCount().then(({ tickets }) => setStats((s) => ({ ...s, severe: tickets }))).catch(() => {});
    api.countMyModeratorTickets().then((mine) => setStats((s) => ({ ...s, mine }))).catch(() => {});
  }, []);
  /** Open restore requests. */
  const [restoreRequests, setRestoreRequests] = useState(0);
  useEffect(() => {
    api.getRestoreRequestCount().then(({ count }) => setRestoreRequests(count)).catch(() => {});
  }, []);
  /** Discord tickets: null on a site without the bot. */
  const [discordTickets, setDiscordTickets] = useState<number | null>(null);
  useEffect(() => {
    const read = () => {
      api.getDiscordTicketCount().then(({ enabled, open }) => setDiscordTickets(enabled ? open : null)).catch(() => {});
    };
    read();
    return onLive("discord-ticket", read);
  }, []);
  const loadAppealCount = useCallback(() => {
    api.getPendingAppealCount().then(({ count }) => setStats((s) => ({ ...s, appeals: count }))).catch(() => {});
  }, []);
  const loadStats = useCallback(() => {
    loadTicketStats();
    loadAppealCount();
  }, [loadTicketStats, loadAppealCount]);

  // Refetches keep the queue on screen; a stale answer is ignored (audit
  // BUG-40/F4-1). Resolving the last ticket of a later page steps back to
  // the last non-empty page instead of stranding the moderator (audit BUG-48).
  const latestTickets = useLatestRequest();
  const loadTickets = useCallback(
    (targetPage: number) => {
      latestTickets.run(
        api.getModeratorTickets(targetPage, PAGE_SIZE),
        (res) => {
          const pages = Math.max(1, res.pagination.totalPages);
          if (res.tickets.length === 0 && targetPage > 1) {
            setPage(Math.min(targetPage - 1, pages));
            return;
          }
          setTickets(res.tickets);
          setTotalPages(pages);
          setFailed(false);
        },
        () => setFailed(true),
      );
    },
    [latestTickets],
  );

  useEffect(() => {
    loadStats();
  }, [loadStats]);
  useEffect(() => {
    loadTickets(page);
  }, [loadTickets, page]);
  // Live push: new reports appear in the queue without a reload. A burst of
  // signals refetches once (audit P24).
  useEffect(() => {
    const refetch = debounce(() => {
      loadTicketStats();
      loadTickets(page);
    }, LIVE_REFETCH_DEBOUNCE_MS);
    const off = onLive("ticket", refetch);
    return () => {
      off();
      refetch.cancel();
    };
  }, [loadTicketStats, loadTickets, page]);
  // Open bot flags: the badge on the Bot review button, live.
  const [botFlags, setBotFlags] = useState(0);
  const loadBotFlags = useCallback(() => {
    void api
      .getBotFlagCount()
      .then((count) => setBotFlags(count.open))
      .catch(() => {
        // A server without the anti-bot routes: no badge.
      });
  }, []);
  useEffect(() => {
    loadBotFlags();
    const refetch = debounce(loadBotFlags, LIVE_REFETCH_DEBOUNCE_MS);
    const off = onLive("botflag", refetch);
    return () => {
      off();
      refetch.cancel();
    };
  }, [loadBotFlags]);
  // New appeals bump the badge on the Appeals button the moment they land.
  useEffect(() => {
    const refetch = debounce(loadAppealCount, LIVE_REFETCH_DEBOUNCE_MS);
    const off = onLive("appeal", refetch);
    return () => {
      off();
      refetch.cancel();
    };
  }, [loadAppealCount]);

  const ask = (ticket: ModeratorTicket, status: TicketResolution) => {
    setCloseMessage("");
    setPending({ ticket, status });
  };

  const resolve = () => {
    if (!pending) return;
    setBusy(true);
    void submitTicketResolution({
      ticketId: pending.ticket.id,
      status: pending.status,
      banReason,
      message: closeMessage,
      t,
      onSuccess: () => {
        setPending(null);
        loadTickets(page);
        loadStats();
      },
    }).finally(() => setBusy(false));
  };

  const wipePixels = () => {
    if (!wipeTarget) return;
    const target = wipeTarget;
    // The dialog closes right away — progress lives in a bottom-right toast.
    setWipeTarget(null);
    void withPixelOpProgress(
      t("pixelops.wipe.label"),
      (opId) => api.wipeUserPixels(target.userId, opId),
      ({ deleted }) => t("moderation.wipe.success", { count: deleted }),
    );
  };

  const reportedName = pending?.ticket.reportedUser?.name ?? t("moderation.ticket.deletedUser");

  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">{t("moderation.title")}</h1>
        <div className="flex flex-wrap gap-2">
          <Button asChild variant="outline" className="relative max-sm:h-11">
            <Link to="/moderation/tickets">
              <Inbox className="mr-2 size-4" aria-hidden />
              {t("moderation.allTickets")}
              {stats.open != null && stats.open > 0 ? (
                <span
                  data-testid="tickets-badge"
                  className="absolute -right-1.5 -top-1.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold text-primary-foreground"
                >
                  {stats.open > 9 ? "9+" : stats.open}
                </span>
              ) : null}
            </Link>
          </Button>
          {discordTickets !== null ? (
            <Button asChild variant="outline" className="relative max-sm:h-11">
              <Link to="/moderation/discord-tickets">
                <MessagesSquare className="mr-2 size-4" aria-hidden />
                {t("discordTickets.title")}
                {discordTickets > 0 ? (
                  <span className="absolute -right-1.5 -top-1.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold text-primary-foreground">
                    {discordTickets > 9 ? "9+" : discordTickets}
                  </span>
                ) : null}
              </Link>
            </Button>
          ) : null}
          <Button asChild variant="outline" className="max-sm:h-11">
            <Link to="/moderation/recycle-bin">
              <Trash2 className="mr-2 size-4" aria-hidden />
              {t("moderation.recycleBin")}
            </Link>
          </Button>
          <Button asChild variant="outline" className="relative max-sm:h-11">
            <Link to="/moderation/bot-flags">
              <Bot className="mr-2 size-4" aria-hidden />
              {t("antibot.flags.nav")}
              {botFlags > 0 ? (
                <span className="absolute -right-1.5 -top-1.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold text-primary-foreground">
                  {botFlags > 9 ? "9+" : botFlags}
                </span>
              ) : null}
            </Link>
          </Button>
          <Button asChild variant="outline" className="relative max-sm:h-11">
            <Link to="/moderation/restore-requests">
              <History className="mr-2 size-4" aria-hidden />
              {t("restoreRequests.nav")}
              {restoreRequests > 0 ? (
                <span className="absolute -right-1.5 -top-1.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold text-primary-foreground">
                  {restoreRequests > 9 ? "9+" : restoreRequests}
                </span>
              ) : null}
            </Link>
          </Button>
          <Button asChild variant="outline" className="relative max-sm:h-11">
            <Link to="/moderation/appeals">
              <Scale className="mr-2 size-4" aria-hidden />
              {t("appeals.nav")}
              {stats.appeals != null && stats.appeals > 0 ? (
                <span className="absolute -right-1.5 -top-1.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold text-primary-foreground">
                  {stats.appeals > 9 ? "9+" : stats.appeals}
                </span>
              ) : null}
            </Link>
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-3 gap-2 sm:gap-3">
        <StatTile label={t("moderation.stats.open")} value={stats.open} icon={<Inbox className="size-5" aria-hidden />} />
        <StatTile label={t("moderation.stats.severe")} value={stats.severe} icon={<ShieldAlert className="size-5" aria-hidden />} />
        <StatTile label={t("moderation.stats.mine")} value={stats.mine} icon={<UserRoundSearch className="size-5" aria-hidden />} />
      </div>

      {/* Profile moderation: pfp history, resets, direct punish. */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t("staffProfile.title")}</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              // "12abc" is not user 12 (audit T-7).
              setProfileUserId(parsePositiveId(profileQuery));
            }}
          >
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="profile-user">{t("common.userId")}</Label>
              <Input
                id="profile-user"
                inputMode="numeric"
                value={profileQuery}
                onChange={(e) => setProfileQuery(e.target.value)}
                className="w-32 max-sm:h-11"
              />
            </div>
            {/* A running ticket action does not block the lookup (audit B-72:
                the two shared one busy flag). */}
            <Button type="submit" variant="outline" className="max-sm:h-11">
              <UserRoundSearch className="mr-2 size-4" aria-hidden />
              {t("common.lookUp")}
            </Button>
          </form>
          {/* A new user id mounts a fresh panel: it never shows user A while
              its buttons act on user B (audit B-39). */}
          {profileUserId !== null ? (
            <UserProfileModeration key={profileUserId} userId={profileUserId} />
          ) : null}
        </CardContent>
      </Card>

      {failed ? (
        <ErrorState onRetry={() => loadTickets(page)} />
      ) : tickets === null ? (
        <LoadingState />
      ) : tickets.length === 0 ? (
        <EmptyState title={t("moderation.empty")} />
      ) : (
        <div className="flex flex-col gap-4">
          {tickets.map((ticket) => (
            <Card key={ticket.id}>
              <CardHeader className="pb-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
                    <div className="flex flex-col gap-1">
                      <span className="text-xs text-text-muted">{t("moderation.ticket.reportedUser")}</span>
                      {ticket.reportedUser ? (
                        <UserChip user={ticket.reportedUser} />
                      ) : (
                        <span className="text-sm text-text-muted">{t("moderation.ticket.deletedUser")}</span>
                      )}
                    </div>
                    <div className="flex flex-col gap-1">
                      <span className="text-xs text-text-muted">{t("moderation.ticket.author")}</span>
                      {ticket.author ? (
                        <UserChip user={ticket.author} />
                      ) : (
                        <span className="text-sm text-text-muted">{t("moderation.ticket.deletedUser")}</span>
                      )}
                    </div>
                  </div>
                  <div className="flex flex-col items-start gap-1 sm:items-end sm:text-right">
                    <StatusBadge kind="pending">
                      {t("moderation.ticket.reportCount", { count: ticket.reports.length })}
                    </StatusBadge>
                    <span className="flex items-center gap-1 text-xs text-text-muted">
                      <Clock3 className="size-3.5" aria-hidden />
                      {new Date(ticket.createdAt).toLocaleString()}
                    </span>
                  </div>
                </div>
              </CardHeader>
              <CardContent className="flex flex-col gap-3">
                {ticket.reports.map((report) => (
                  <div key={report.id} className="rounded-lg border border-border bg-surface-sunken/50 p-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <StatusBadge kind="warning">
                        {BAN_REASON_MESSAGES[report.reason] ?? report.reason}
                      </StatusBadge>
                      {/* A chat report has no place on the map. */}
                      {report.chat ? null : (
                        <Link
                          to={`/?lat=${report.reportedLatitude}&lng=${report.reportedLongitude}&zoom=${report.zoom || 14}`}
                          className="inline-flex items-center gap-1 text-xs text-link underline-offset-4 hover:underline max-sm:min-h-11"
                        >
                          <MapPin className="size-3.5" aria-hidden />
                          {t("moderation.ticket.viewOnMap")}
                        </Link>
                      )}
                      <span className="ml-auto text-xs text-text-muted">
                        {new Date(report.createdAt).toLocaleString()}
                      </span>
                    </div>
                    {report.chat ? (
                      <ChatReportQuote chat={report.chat} className="mt-2 bg-background" />
                    ) : report.notes ? (
                      <p className="mt-2 whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{report.notes}</p>
                    ) : null}
                    {report.imageUrl ? (
                      <img
                        src={report.imageUrl}
                        alt={t("moderation.ticket.evidence")}
                        className="mt-2 max-h-48 rounded-md border border-border object-contain"
                      />
                    ) : null}
                    {report.evidence ? (
                      <TicketEvidenceView
                        evidence={report.evidence}
                        currentName={ticket.reportedUser?.name}
                        className="mt-2"
                      />
                    ) : null}
                  </div>
                ))}

                <TicketConversation
                  ticketId={ticket.id}
                  reporterName={ticket.author?.name ?? t("moderation.ticket.deletedUser")}
                  open
                  messageCount={ticket.messageCount}
                  waiting={ticket.waiting}
                  claimedBy={ticket.claimedBy}
                  onChanged={() => {
                    loadTickets(page);
                    loadTicketStats();
                  }}
                />

                <div className="flex flex-wrap justify-end gap-2 pt-1">
                  {ticket.reportedUser ? (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={busy}
                      className="mr-auto text-danger hover:text-danger max-sm:h-11"
                      onClick={() =>
                        setWipeTarget({
                          userId: ticket.reportedUser!.userId,
                          name: ticket.reportedUser!.name,
                        })
                      }
                    >
                      <Eraser className="mr-1.5 size-4" aria-hidden />
                      {t("moderation.wipe")}
                    </Button>
                  ) : null}
                  <Button
                    variant="outline"
                    size="sm" className="max-sm:h-11"
                    disabled={busy}
                    onClick={() => ask(ticket, "ignore")}
                  >
                    {t("moderation.resolve.ignore")}
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm" className="max-sm:h-11"
                    disabled={busy}
                    onClick={() => ask(ticket, "timeout")}
                  >
                    {t("moderation.resolve.timeout")}
                  </Button>
                  <Button
                    variant="destructive"
                    size="sm" className="max-sm:h-11"
                    disabled={busy}
                    onClick={() => ask(ticket, "ban")}
                  >
                    {t("moderation.resolve.ban")}
                  </Button>
                </div>
              </CardContent>
            </Card>
          ))}
          <Pager page={page} totalPages={totalPages} onPageChange={setPage} />
        </div>
      )}

      {/* Ignore / timeout confirmations */}
      <ConfirmDialog
        open={pending !== null && pending.status !== "ban"}
        onOpenChange={(open) => !open && setPending(null)}
        destructive={pending?.status === "timeout"}
        busy={busy}
        title={
          pending?.status === "timeout"
            ? t("moderation.resolve.confirm.timeout.title", { name: reportedName })
            : t("moderation.resolve.confirm.ignore.title")
        }
        description={
          pending?.status === "timeout"
            ? t("moderation.resolve.confirm.timeout.body")
            : t("moderation.resolve.confirm.ignore.body")
        }
        onConfirm={resolve}
      >
        <TicketCloseMessage value={closeMessage} onChange={setCloseMessage} />
      </ConfirmDialog>

      {/* Pixel wipe confirmation (recycle bin) */}
      <ConfirmDialog
        open={wipeTarget !== null}
        onOpenChange={(open) => !open && setWipeTarget(null)}
        destructive
        busy={busy}
        title={t("moderation.wipe.confirm.title", { name: wipeTarget?.name ?? "" })}
        description={t("moderation.wipe.confirm.body")}
        confirmLabel={t("moderation.wipe")}
        onConfirm={wipePixels}
      />

      {/* Ban confirmation with reason picker */}
      <ConfirmDialog
        open={pending?.status === "ban"}
        onOpenChange={(open) => !open && setPending(null)}
        destructive
        busy={busy}
        title={t("moderation.resolve.confirm.ban.title", { name: reportedName })}
        description={
          <span className="flex flex-col gap-3">
            <span>{t("moderation.resolve.confirm.ban.body")}</span>
            <span className="flex flex-col gap-1.5">
              <Label htmlFor="ban-reason">{t("moderation.resolve.banReason")}</Label>
              <Select value={banReason} onValueChange={(value) => setBanReason(value as BanReason)}>
                <SelectTrigger id="ban-reason">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {BAN_REASONS.map((reason) => (
                    <SelectItem key={reason} value={reason}>
                      {BAN_REASON_MESSAGES[reason]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </span>
          </span>
        }
        onConfirm={resolve}
      >
        <TicketCloseMessage value={closeMessage} onChange={setCloseMessage} />
      </ConfirmDialog>
    </div>
  );
}
