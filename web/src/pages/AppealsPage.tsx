/**
 * `/moderation/appeals` — the staff appeal queue (moderator+).
 * Suspended players submit appeals on the website (/appeal); staff resolve
 * them here. Each appeal shows the player, the suspension being appealed,
 * their message, and the ticket that caused the suspension. Approving
 * lifts the ban/timeout (binned pixels restore in the background);
 * rejecting is final for that suspension (one appeal per suspension).
 */
import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router";
import { toast } from "sonner";
import { ArrowLeft, MapPin, Scale, Ticket as TicketIcon } from "lucide-react";
import { api, ApiError } from "@/api";
import { BAN_REASON_MESSAGES, type Appeal, type AppealStatus, type BanReason } from "@/api/types";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { StatusBadge } from "@/components/ui/status-badge";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/state";
import { useT } from "@/i18n";
import { debounce, LIVE_REFETCH_DEBOUNCE_MS } from "@/lib/debounce";
import { onLive } from "@/lib/live";
import { useLatestRequest } from "@/lib/use-latest-request";

/** GET /appeal answers at most this many appeals (backend `take: 100`). */
const APPEAL_LIST_CAP = 100;

type Filter = AppealStatus | "all";

export default function AppealsPage() {
  const t = useT();
  const [filter, setFilter] = useState<Filter>("pending");
  const [appeals, setAppeals] = useState<Appeal[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [pending, setPending] = useState<{ appeal: Appeal; decision: "approved" | "rejected" } | null>(null);

  // Refetches keep the current list on screen and a stale answer (an older
  // request landing after a newer one) is ignored (audit BUG-40/F4-1).
  const latest = useLatestRequest();
  const load = useCallback(() => {
    latest.run(
      api.getAppeals(filter),
      (rows) => {
        setAppeals(rows);
        setFailed(false);
      },
      () => setFailed(true),
    );
  }, [filter, latest]);

  useEffect(() => {
    load();
  }, [load]);
  // Live push: new appeals appear without a reload; a burst refetches once
  // (audit R-69, P24).
  useEffect(() => {
    const refetch = debounce(load, LIVE_REFETCH_DEBOUNCE_MS);
    const off = onLive("appeal", refetch);
    return () => {
      off();
      refetch.cancel();
    };
  }, [load]);

  const resolve = () => {
    if (!pending) return;
    setBusy(true);
    api
      .resolveAppeal(pending.appeal.id, pending.decision, notes[pending.appeal.id]?.trim() || undefined)
      .then(() => {
        toast.success(t("appeals.resolved"));
        setPending(null);
        load();
      })
      .catch((e: unknown) => toast.error(e instanceof ApiError ? e.message : t("common.error.title")))
      .finally(() => setBusy(false));
  };

  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-6">
      <div className="flex flex-wrap items-center gap-3">
        <Button asChild variant="ghost" size="icon" aria-label={t("common.back")}>
          <Link to="/moderation">
            <ArrowLeft className="size-4" aria-hidden />
          </Link>
        </Button>
        <h1 className="flex items-center gap-2 text-2xl font-semibold">
          <Scale className="size-6 text-primary" aria-hidden />
          {t("appeals.title")}
        </h1>
      </div>

      <Card>
        <CardContent className="flex flex-wrap items-end gap-4 pt-6">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="appeal-status">{t("tickets.filter.status")}</Label>
            <Select value={filter} onValueChange={(value) => setFilter(value as Filter)}>
              <SelectTrigger id="appeal-status" className="w-40">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="pending">{t("appeals.filter.pending")}</SelectItem>
                <SelectItem value="approved">{t("appeals.filter.approved")}</SelectItem>
                <SelectItem value="rejected">{t("appeals.filter.rejected")}</SelectItem>
                <SelectItem value="all">{t("appeals.filter.all")}</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </CardContent>
      </Card>

      {failed ? (
        <ErrorState onRetry={load} />
      ) : appeals === null ? (
        <LoadingState />
      ) : appeals.length === 0 ? (
        <EmptyState title={t("appeals.empty")} />
      ) : (
        <div className="flex flex-col gap-3">
          {/* The server sends at most 100: a full list is not everything (audit B-67). */}
          {appeals.length >= APPEAL_LIST_CAP ? (
            <p className="text-xs text-text-muted">
              {filter === "pending"
                ? t("appeals.capped.pending", { count: appeals.length })
                : t("common.showingNewest", { count: appeals.length })}
            </p>
          ) : null}
          {appeals.map((appeal) => (
            <Card key={appeal.id}>
              <CardContent className="flex flex-col gap-3 pt-4">
                <div className="flex flex-wrap items-center gap-2">
                  <StatusBadge kind={appeal.suspension === "ban" ? "danger" : "warning"}>
                    {t(appeal.suspension === "ban" ? "appeals.suspension.ban" : "appeals.suspension.timeout")}
                  </StatusBadge>
                  {appeal.suspensionReason ? (
                    <span className="text-xs text-text-muted">
                      {BAN_REASON_MESSAGES[appeal.suspensionReason as BanReason] ?? appeal.suspensionReason}
                    </span>
                  ) : null}
                  <span className="text-sm font-medium">{appeal.userName}</span>
                  <span className="text-xs text-text-muted">#{appeal.userId}</span>
                  <span className="ml-auto text-xs text-text-muted">
                    {new Date(appeal.createdAt).toLocaleString()}
                  </span>
                </div>

                <p className="whitespace-pre-line rounded-lg bg-surface-sunken px-3 py-2 text-sm [overflow-wrap:anywhere]">
                  {appeal.message}
                </p>

                {/* The ticket that caused the suspension */}
                <div className="rounded-lg border border-border px-3 py-2 text-xs">
                  <p className="mb-1 flex items-center gap-1.5 font-semibold text-text">
                    <TicketIcon className="size-3.5 text-primary" aria-hidden />
                    {t("appeals.ticket.title")}
                  </p>
                  {appeal.ticket ? (
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-text-muted">
                      <span>
                        {t("appeals.ticket.by", {
                          resolution: appeal.ticket.resolution,
                          name: appeal.ticket.moderatorName ?? "-",
                        })}
                      </span>
                      <span>{BAN_REASON_MESSAGES[appeal.ticket.reason as BanReason] ?? appeal.ticket.reason}</span>
                      <span>{new Date(appeal.ticket.resolvedAt).toLocaleString()}</span>
                      <a
                        className="flex items-center gap-1 text-primary underline-offset-2 hover:underline"
                        href={`/?lat=${appeal.ticket.latitude}&lng=${appeal.ticket.longitude}&zoom=${appeal.ticket.zoom}`}
                        target="_blank"
                        rel="noreferrer"
                      >
                        <MapPin className="size-3" aria-hidden />
                        {t("common.openLocation")}
                      </a>
                    </div>
                  ) : (
                    <p className="text-text-muted">{t("appeals.ticket.none")}</p>
                  )}
                </div>

                {appeal.status === "pending" ? (
                  <div className="flex flex-col gap-2">
                    <div className="flex flex-col gap-1.5">
                      <Label htmlFor={`note-${appeal.id}`}>{t("appeals.note.label")}</Label>
                      <Textarea
                        id={`note-${appeal.id}`}
                        rows={2}
                        maxLength={1000}
                        value={notes[appeal.id] ?? ""}
                        onChange={(e) => setNotes((n) => ({ ...n, [appeal.id]: e.target.value }))}
                      />
                    </div>
                    <div className="flex flex-wrap justify-end gap-2">
                      <Button
                        variant="outline"
                        disabled={busy}
                        onClick={() => setPending({ appeal, decision: "rejected" })}
                      >
                        {t("appeals.reject")}
                      </Button>
                      <Button disabled={busy} onClick={() => setPending({ appeal, decision: "approved" })}>
                        {t("appeals.approve")}
                      </Button>
                    </div>
                  </div>
                ) : (
                  <p className="text-xs text-text-muted">
                    {/* One localised decision, not the raw value twice (audit B-71). */}
                    <StatusBadge kind={appeal.status === "approved" ? "success" : "danger"}>
                      {t(`appeal.status.${appeal.status}`)}
                    </StatusBadge>{" "}
                    {appeal.reviewedByName ? t("appeals.reviewed", { name: appeal.reviewedByName }) : null}
                    {appeal.reviewNote ? ` · ${appeal.reviewNote}` : ""}
                  </p>
                )}
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      <ConfirmDialog
        open={pending !== null}
        onOpenChange={(open) => !open && setPending(null)}
        destructive={pending?.decision === "rejected"}
        busy={busy}
        title={t(
          pending?.decision === "approved" ? "appeals.approve.confirm.title" : "appeals.reject.confirm.title",
          { name: pending?.appeal.userName ?? "" },
        )}
        description={t(
          pending?.decision === "approved" ? "appeals.approve.confirm.body" : "appeals.reject.confirm.body",
        )}
        confirmLabel={t(pending?.decision === "approved" ? "appeals.approve" : "appeals.reject")}
        onConfirm={resolve}
      />
    </div>
  );
}
