/**
 * `/moderation/tickets` — the unified ticket browser (moderator+).
 * ALL tickets, open and closed, with status/reason filters (deep-linkable via
 * query params — the admin dashboard's tiles pre-select them), each row
 * showing resolution tags, the reported user's suspension state, whether
 * their pixels are in the recycle bin, the time left in the appeal window,
 * and a restore action. Open tickets resolve inline (ignore/timeout/ban).
 */
import { ChatReportQuote } from "@/components/ChatReportQuote";
import { useCallback, useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { ArchiveRestore, ArrowLeft, Clock3, Eraser, MapPin, RotateCcw, Ticket as TicketIcon } from "lucide-react";
import { toast } from "sonner";
import { api, ApiError } from "@/api";
import { withPixelOpProgress } from "@/components/staff/pixel-op-progress";
import { TicketStateBadge } from "@/components/staff/TicketStateBadge";
import { TicketCloseMessage, TicketConversation } from "@/components/staff/TicketConversation";
import {
  BAN_REASON_MESSAGES,
  type BanReason,
  type BrowseTicket,
  type BrowseTicketFilters,
  type BrowseTicketsResponse,
  type TicketResolution,
} from "@/api/types";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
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
import { debounce, LIVE_REFETCH_DEBOUNCE_MS } from "@/lib/debounce";
import { onLive } from "@/lib/live";
import { BAN_REASONS, daysLeft, submitTicketResolution } from "@/lib/moderation";
import { parsePositiveId } from "@/lib/parse";
import { useLatestRequest } from "@/lib/use-latest-request";

const PAGE_SIZE = 15;
const STATUSES = ["all", "open", "waiting", "mine", "closed"] as const;

export default function TicketBrowserPage() {
  const t = useT();
  const [searchParams, setSearchParams] = useSearchParams();
  // Only the known values reach the API; anything else is "open", what staff
  // come here for. Any other is a choice, kept in the address.
  const statusParam = searchParams.get("status");
  const status = STATUSES.find((value) => value === statusParam) ?? "open";
  // Same rule for ?reason=: an unknown value is "all", so the API never gets
  // it and the select never shows an empty trigger (audit B-72).
  const reasonParam = searchParams.get("reason") ?? "";
  const reason = (BAN_REASONS as string[]).includes(reasonParam) ? reasonParam : "";
  // One ticket or one player's reports, from the links on a staff profile.
  const ticketId = searchParams.get("ticket") ?? "";
  const reportedUserId = parsePositiveId(searchParams.get("reported") ?? "") ?? undefined;
  const reporterId = parsePositiveId(searchParams.get("reporter") ?? "") ?? undefined;
  const page = Math.max(1, Number.parseInt(searchParams.get("page") ?? "1", 10) || 1);

  const [data, setData] = useState<BrowseTicketsResponse | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<{ ticket: BrowseTicket; status: TicketResolution } | null>(null);
  /** Goes to the reporter when the ticket is closed. */
  const [closeMessage, setCloseMessage] = useState("");
  const [banReason, setBanReason] = useState<BanReason>("griefing");
  const [reopenTarget, setReopenTarget] = useState<BrowseTicket | null>(null);
  const [restoreTarget, setRestoreTarget] = useState<BrowseTicket | null>(null);

  const setFilter = (patch: Record<string, string>) => {
    const next = new URLSearchParams(searchParams);
    for (const [key, value] of Object.entries(patch)) {
      if (key === "status" ? value === "open" : value === "" || value === "all") next.delete(key);
      else next.set(key, value);
    }
    next.delete("page");
    setSearchParams(next, { replace: true });
  };

  // Refetches keep the list on screen; a stale answer is ignored (audit BUG-40/F4-1).
  const latest = useLatestRequest();
  const load = useCallback(() => {
    const filters: BrowseTicketFilters = { status, page, limit: PAGE_SIZE };
    if (reason) filters.reason = reason;
    if (ticketId) filters.ticketId = ticketId;
    if (reportedUserId) filters.reportedUserId = reportedUserId;
    if (reporterId) filters.reporterId = reporterId;
    latest.run(
      api.browseTickets(filters),
      (result) => {
        // Resolving the last ticket of the last page (or a deep link past
        // the end) steps back instead of stranding the moderator on an empty
        // page without a pager — the ModerationPage rule (audit B-40, BUG-48).
        if (result.tickets.length === 0 && page > 1) {
          const target = Math.min(page - 1, Math.max(1, result.pagination.totalPages));
          setSearchParams(
            (current) => {
              const next = new URLSearchParams(current);
              if (target > 1) next.set("page", String(target));
              else next.delete("page");
              return next;
            },
            { replace: true },
          );
          return;
        }
        setData(result);
        setFailed(false);
      },
      () => setFailed(true),
    );
  }, [status, reason, ticketId, reportedUserId, reporterId, page, latest, setSearchParams]);

  useEffect(() => {
    load();
  }, [load]);
  // Live push: new tickets appear without a reload; a burst refetches once
  // (audit R-69, P24).
  useEffect(() => {
    const refetch = debounce(load, LIVE_REFETCH_DEBOUNCE_MS);
    const off = onLive("ticket", refetch);
    return () => {
      off();
      refetch.cancel();
    };
  }, [load]);

  const ask = (ticket: BrowseTicket, status: TicketResolution) => {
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
        load();
      },
    }).finally(() => setBusy(false));
  };

  const reopen = () => {
    if (!reopenTarget) return;
    setBusy(true);
    api
      .reopenTicket(reopenTarget.id)
      .then(() => {
        toast.success(t("tickets.reopen.done"));
        setReopenTarget(null);
        load();
      })
      .catch((e: unknown) => toast.error(e instanceof ApiError ? e.message : t("tickets.chat.error")))
      .finally(() => setBusy(false));
  };

  const only = ticketId
    ? t("tickets.filter.single")
    : reportedUserId
      ? t("tickets.filter.reported", { id: reportedUserId })
      : reporterId
        ? t("tickets.filter.reporter", { id: reporterId })
        : null;

  const restore = () => {
    if (!restoreTarget) return;
    const target = restoreTarget;
    // The dialog closes right away — progress lives in a bottom-right toast.
    setRestoreTarget(null);
    void withPixelOpProgress(
      t("pixelops.restore.label"),
      (opId) => api.restoreUserPixels(target.reportedUser.userId, opId),
      ({ restored, skipped }) => t("pixelbin.restore.success", { count: restored, skipped }),
    ).finally(() => load());
  };

  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-6">
      <div className="flex flex-wrap items-center gap-3">
        <Button asChild variant="ghost" size="icon" className="max-sm:size-11" aria-label={t("common.back")}>
          <Link to="/moderation">
            <ArrowLeft className="size-4" aria-hidden />
          </Link>
        </Button>
        <h1 className="flex items-center gap-2 text-2xl font-semibold">
          <TicketIcon className="size-6 text-primary" aria-hidden />
          {t("tickets.title")}
        </h1>
      </div>

      {/* Filters — deep-linkable (?status=open&reason=griefing) */}
      <Card>
        <CardContent className="flex flex-wrap items-end gap-4 pt-6">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="filter-status">{t("tickets.filter.status")}</Label>
            <Select value={status} onValueChange={(value) => setFilter({ status: value })}>
              <SelectTrigger id="filter-status" className="w-40 max-sm:h-11">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {STATUSES.map((value) => (
                  <SelectItem key={value} value={value}>
                    {t(`tickets.status.${value}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="filter-reason">{t("common.reason")}</Label>
            <Select
              value={reason === "" ? "all" : reason}
              onValueChange={(value) => setFilter({ reason: value })}
            >
              <SelectTrigger id="filter-reason" className="w-52 max-sm:h-11">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{t("tickets.reason.all")}</SelectItem>
                {BAN_REASONS.map((value) => (
                  <SelectItem key={value} value={value}>
                    {BAN_REASON_MESSAGES[value]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {data ? (
            <p className="text-sm text-text-muted">
              {t("tickets.total", { count: data.pagination.total })}
            </p>
          ) : null}
          {only ? (
            <p className="flex w-full flex-wrap items-center gap-x-3 text-sm">
              {only}
              <Link to="/moderation/tickets" className="text-link underline-offset-4 hover:underline max-sm:py-3">
                {t("tickets.filter.clear")}
              </Link>
            </p>
          ) : null}
        </CardContent>
      </Card>

      {failed ? (
        <ErrorState onRetry={load} />
      ) : data === null ? (
        <LoadingState />
      ) : data.tickets.length === 0 ? (
        <EmptyState title={t("tickets.empty")} />
      ) : (
        <div className="flex flex-col gap-3">
          {data.tickets.map((ticket) => (
            <Card key={ticket.id}>
              <CardContent className="flex flex-col gap-2.5 pt-4">
                <div className="flex flex-wrap items-center gap-2">
                  <TicketStateBadge resolution={ticket.resolution} />
                  <StatusBadge kind="warning">
                    {BAN_REASON_MESSAGES[ticket.reason as BanReason] ?? ticket.reason}
                  </StatusBadge>
                  {ticket.severe ? <StatusBadge kind="danger">{t("tickets.severe")}</StatusBadge> : null}
                  {ticket.reportedUser.banned ? (
                    <StatusBadge kind="danger">{t("tickets.user.banned")}</StatusBadge>
                  ) : ticket.reportedUser.timedOut ? (
                    <StatusBadge kind="warning">{t("tickets.user.timedOut")}</StatusBadge>
                  ) : null}
                  <span className="ml-auto flex items-center gap-1 text-xs text-text-muted">
                    <Clock3 className="size-3.5" aria-hidden />
                    {new Date(ticket.createdAt).toLocaleString()}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
                  <span>
                    <span className="text-text-muted">{t("tickets.reported")}: </span>
                    <span className="font-medium">
                      {ticket.reportedUser.name} #{ticket.reportedUser.userId}
                    </span>
                  </span>
                  <span className="text-text-muted">
                    {t("tickets.by")} {ticket.author.name}
                  </span>
                  {ticket.moderator ? (
                    <span className="text-text-muted">
                      {t("tickets.resolvedBy", { name: ticket.moderator.name })}
                    </span>
                  ) : null}
                  {/* A chat report has no place on the map. */}
                  {ticket.chat ? null : (
                    <Link
                      to={`/?lat=${ticket.latitude}&lng=${ticket.longitude}&zoom=${ticket.zoom || 14}`}
                      className="inline-flex items-center gap-1 text-xs text-link underline-offset-4 hover:underline max-sm:min-h-11"
                    >
                      <MapPin className="size-3.5" aria-hidden />
                      {t("moderation.ticket.viewOnMap")}
                    </Link>
                  )}
                </div>

                {ticket.chat ? (
                  <ChatReportQuote chat={ticket.chat} />
                ) : ticket.notes ? (
                  <p className="whitespace-pre-wrap rounded-lg bg-surface-sunken/60 px-3 py-2 text-sm [overflow-wrap:anywhere]">
                    {ticket.notes}
                  </p>
                ) : null}

                {/* Recycle-bin state + appeal countdown for the reported user */}
                {ticket.pixelsErased > 0 && ticket.appealExpiresAt ? (
                  <div className="flex flex-wrap items-center gap-2 rounded-lg border border-danger/40 bg-danger/5 px-3 py-2 text-sm">
                    <Eraser className="size-4 text-danger" aria-hidden />
                    <span>
                      {t("tickets.pixelsErased", { count: ticket.pixelsErased.toLocaleString() })}
                    </span>
                    <span
                      className={
                        daysLeft(ticket.appealExpiresAt) <= 5
                          ? "font-medium text-danger"
                          : "text-text-muted"
                      }
                    >
                      {t("common.daysLeft", { days: Math.max(0, daysLeft(ticket.appealExpiresAt)) })}
                    </span>
                    <Button
                      variant="outline"
                      size="sm"
                      className="ml-auto"
                      disabled={busy}
                      onClick={() => setRestoreTarget(ticket)}
                    >
                      <ArchiveRestore className="mr-1.5 size-4" aria-hidden />
                      {t("pixelbin.restore")}
                    </Button>
                  </div>
                ) : null}

                <TicketConversation
                  ticketId={ticket.id}
                  reporterName={ticket.author.name}
                  reportedName={ticket.reportedUser.name}
                  open={ticket.resolution === null}
                  messageCount={ticket.messageCount}
                  waiting={ticket.waiting}
                  claimedBy={ticket.claimedBy}
                  withEvidence
                  onChanged={load}
                />

                {/* Open tickets resolve inline */}
                {ticket.resolution === null ? (
                  <div className="flex flex-wrap justify-end gap-2 pt-1">
                    <Button variant="outline" size="sm" className="max-sm:h-11" disabled={busy} onClick={() => ask(ticket, "ignore")}>
                      {t("moderation.resolve.ignore")}
                    </Button>
                    <Button variant="secondary" size="sm" className="max-sm:h-11" disabled={busy} onClick={() => ask(ticket, "timeout")}>
                      {t("moderation.resolve.timeout")}
                    </Button>
                    <Button variant="destructive" size="sm" className="max-sm:h-11" disabled={busy} onClick={() => ask(ticket, "ban")}>
                      {t("moderation.resolve.ban")}
                    </Button>
                  </div>
                ) : (
                  <Button variant="outline" size="sm" className="self-end max-sm:h-11" disabled={busy} onClick={() => setReopenTarget(ticket)}>
                    <RotateCcw className="mr-1.5 size-4" aria-hidden />
                    {t("tickets.reopen")}
                  </Button>
                )}
              </CardContent>
            </Card>
          ))}
          <Pager
            page={page}
            totalPages={data.pagination.totalPages}
            onPageChange={(next) => {
              const params = new URLSearchParams(searchParams);
              params.set("page", String(next));
              setSearchParams(params, { replace: true });
            }}
          />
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
            ? t("moderation.resolve.confirm.timeout.title", { name: pending.ticket.reportedUser.name })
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

      {/* Ban confirmation with reason picker */}
      <ConfirmDialog
        open={pending?.status === "ban"}
        onOpenChange={(open) => !open && setPending(null)}
        destructive
        busy={busy}
        title={t("moderation.resolve.confirm.ban.title", { name: pending?.ticket.reportedUser.name ?? "" })}
        description={
          <span className="flex flex-col gap-3">
            <span>{t("moderation.resolve.confirm.ban.body")}</span>
            <span className="flex flex-col gap-1.5">
              <Label htmlFor="browse-ban-reason">{t("moderation.resolve.banReason")}</Label>
              <Select value={banReason} onValueChange={(value) => setBanReason(value as BanReason)}>
                <SelectTrigger id="browse-ban-reason">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {BAN_REASONS.map((value) => (
                    <SelectItem key={value} value={value}>
                      {BAN_REASON_MESSAGES[value]}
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

      <ConfirmDialog
        open={reopenTarget !== null}
        onOpenChange={(open) => !open && setReopenTarget(null)}
        busy={busy}
        title={t("tickets.reopen.title")}
        description={t("tickets.reopen.body")}
        confirmLabel={t("tickets.reopen")}
        onConfirm={reopen}
      />

      {/* Restore the reported user's binned pixels */}
      <ConfirmDialog
        open={restoreTarget !== null}
        onOpenChange={(open) => !open && setRestoreTarget(null)}
        busy={busy}
        title={t("pixelbin.restoreAll.confirm.title")}
        description={t("pixelbin.restoreAll.confirm.body")}
        confirmLabel={t("pixelbin.restore")}
        onConfirm={restore}
      />
    </div>
  );
}
