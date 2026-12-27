/**
 * `/admin/linking` — Group F: the link requests of players (admins).
 * On a server with the link form, a player answers a few questions and an
 * admin approves (the account is linked) or declines (with an optional note
 * the player sees). Each row shows the player, the account's age and pixels
 * and the answers.
 * Server contract: GET /admin/link-requests?status=&page=,
 * POST /admin/link-requests/:id/approve, POST /admin/link-requests/:id/decline { note }.
 */
import { useCallback, useEffect, useRef, useState, type MouseEvent } from "react";
import { Link } from "react-router";
import { toast } from "sonner";
import { Link2 } from "lucide-react";
import { api, ApiError } from "@/api";
import type { AdminLinkRequest, AdminLinkRequestsPage as LinkRequestsPage, LinkRequestFilter } from "@/api/types-link";
import { DiscordAccount } from "@/components/social/DiscordAccount";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Label } from "@/components/ui/label";
import { Pager } from "@/components/ui/pager";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState, ErrorState } from "@/components/ui/state";
import { StatusBadge, type StatusKind } from "@/components/ui/status-badge";
import { Textarea } from "@/components/ui/textarea";
import { useT } from "@/i18n";
import { debounce, LIVE_REFETCH_DEBOUNCE_MS } from "@/lib/debounce";
import { formatDateTime } from "@/lib/format-time";
import { onLive } from "@/lib/live";
import { useLatestRequest } from "@/lib/use-latest-request";
import { cn } from "@/lib/utils";
import { useAuthStore } from "@/stores/auth";

const NOTE_MAX = 200;

const STATUS: Record<AdminLinkRequest["status"], { kind: StatusKind; key: "linking.state.pending" | "linking.state.approved" | "linking.state.declined" }> = {
  pending: { kind: "pending", key: "linking.state.pending" },
  approved: { kind: "success", key: "linking.state.approved" },
  declined: { kind: "danger", key: "linking.state.declined" },
};

/** Three rows shaped like a request, so the list does not jump when it arrives. */
function ListSkeleton() {
  const t = useT();
  return (
    <div className="flex flex-col gap-3" role="status" aria-label={t("common.loadingLabel")}>
      {[0, 1, 2].map((i) => (
        <Card key={i}>
          <CardContent className="flex flex-col gap-3">
            <Skeleton className="h-5 w-48 max-w-full" />
            <Skeleton className="h-4 w-64 max-w-full" />
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-9 w-40 self-end max-sm:h-11" />
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

export default function AdminLinkRequestsPage() {
  const t = useT();
  const [filter, setFilter] = useState<LinkRequestFilter>("pending");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<LinkRequestsPage | null>(null);
  const [failed, setFailed] = useState(false);
  const [busyIds, setBusyIds] = useState<ReadonlySet<number>>(() => new Set());
  const [declining, setDeclining] = useState<AdminLinkRequest | null>(null);
  const [note, setNote] = useState("");

  // A refetch keeps the list on screen; an older answer that lands late is dropped.
  const latest = useLatestRequest();
  const myName = useAuthStore((s) => s.user?.name ?? null);
  // While the mouse is on the list, a refetch of the same page waits: a row
  // that left would pull the next row's buttons under the pointer. The counts
  // are shown at once, the rows when the pointer leaves the list.
  const overList = useRef(false);
  const waiting = useRef<LinkRequestsPage | null>(null);
  const shown = useRef<LinkRequestsPage | null>(null);
  useEffect(() => {
    shown.current = data;
    // No list on screen (loading, empty, error): nothing to hold still.
    if (!data || data.requests.length === 0) overList.current = false;
  }, [data]);
  const load = useCallback(() => {
    latest.run(
      api.getAdminLinkRequests(filter, page),
      (next) => {
        setFailed(false);
        const current = shown.current;
        if (overList.current && current && current.page === next.page) {
          waiting.current = next;
          setData({ ...current, total: next.total, pending: next.pending });
          return;
        }
        waiting.current = null;
        setData(next);
      },
      () => {
        setFailed(true);
        // A page that did not load: the pager goes back to the page on screen.
        if (shown.current) setPage(shown.current.page);
      },
    );
  }, [filter, page, latest]);
  const releaseList = () => {
    overList.current = false;
    if (waiting.current) setData(waiting.current);
    waiting.current = null;
  };

  useEffect(() => {
    load();
  }, [load]);
  // A new request, or a decision of another admin, shows without a reload.
  useEffect(() => {
    const refetch = debounce(load, LIVE_REFETCH_DEBOUNCE_MS);
    const off = onLive("link-request", refetch);
    return () => {
      off();
      refetch.cancel();
    };
  }, [load]);

  const changeFilter = (next: LinkRequestFilter) => {
    waiting.current = null;
    setData(null);
    setFailed(false);
    setPage(1);
    setFilter(next);
  };

  const inFlight = useRef(new Set<number>());
  const decide = (request: AdminLinkRequest, approve: boolean) => {
    if (inFlight.current.has(request.id)) return;
    inFlight.current.add(request.id);
    setBusyIds(new Set(inFlight.current));
    const staffNote = approve ? null : note.trim() || null;
    (approve ? api.approveLinkRequest(request.id) : api.declineLinkRequest(request.id, staffNote ?? undefined))
      .then(() => {
        toast.success(t(approve ? "admin.linking.approved" : "admin.linking.declined"));
        // The row shows the decision in place until the list is read again.
        const decided: AdminLinkRequest = {
          ...request,
          status: approve ? "approved" : "declined",
          staffNote,
          formLinked: approve || request.formLinked,
          decidedByName: myName,
          decidedAt: new Date().toISOString(),
        };
        setData((prev) => prev && { ...prev, requests: prev.requests.map((row) => (row.id === request.id ? decided : row)) });
        if (!approve) {
          setDeclining(null);
          setNote("");
        }
      })
      .catch((e: unknown) => toast.error(e instanceof ApiError ? e.message : t("common.error.title")))
      .finally(() => {
        inFlight.current.delete(request.id);
        setBusyIds(new Set(inFlight.current));
        // Also after a refusal: another admin may have decided it.
        load();
      });
  };
  /** The second click of a double click may land on the row that moved up: it decides nothing. */
  const firstClick = (event: MouseEvent, action: () => void) => {
    if (event.detail <= 1) action();
  };
  const decliningBusy = declining !== null && busyIds.has(declining.id);

  const totalPages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="flex items-center gap-2 text-xl font-semibold">
          <Link2 className="size-5 text-primary" aria-hidden />
          {t("admin.linking.title")}
        </h2>
        {data && data.pending > 0 ? (
          <StatusBadge kind="pending">
            <span className="tabular-nums">{t("admin.linking.waiting", { count: data.pending })}</span>
          </StatusBadge>
        ) : null}
        <div className="ml-auto flex items-center gap-2">
          <Label htmlFor="link-requests-status">{t("admin.linking.filter")}</Label>
          <Select value={filter} onValueChange={(value) => changeFilter(value as LinkRequestFilter)}>
            <SelectTrigger id="link-requests-status" className="w-36 max-sm:data-[size=default]:h-11">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem className="max-sm:min-h-11" value="pending">{t("admin.linking.filter.pending")}</SelectItem>
              <SelectItem className="max-sm:min-h-11" value="approved">{t("admin.linking.filter.approved")}</SelectItem>
              <SelectItem className="max-sm:min-h-11" value="declined">{t("admin.linking.filter.declined")}</SelectItem>
              <SelectItem className="max-sm:min-h-11" value="all">{t("admin.linking.filter.all")}</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>

      {failed && data === null ? (
        <ErrorState onRetry={load} />
      ) : data === null ? (
        <ListSkeleton />
      ) : data.requests.length === 0 ? (
        <EmptyState title={t(filter === "pending" ? "admin.linking.empty.pending" : "admin.linking.empty")} />
      ) : (
        <ul
          className={cn("flex flex-col gap-3 transition-opacity duration-150 ease-out", data.page !== page && "opacity-60")}
          aria-busy={data.page !== page}
          onPointerEnter={(event) => {
            if (event.pointerType === "mouse") overList.current = true;
          }}
          onPointerLeave={releaseList}
        >
          {data.requests.map((request) => (
            <li key={request.id}>
              <Card>
                <CardContent className="flex flex-col gap-3">
                  <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
                    {request.name === null ? (
                      <span className="text-sm font-medium text-text-muted">{t("admin.linking.gone")}</span>
                    ) : (
                      <Link
                        to={`/admin/users?user=${request.userId}`}
                        className="inline-flex min-h-11 min-w-0 items-center text-sm font-medium text-primary underline-offset-4 hover:underline sm:min-h-0"
                      >
                        <span dir="auto" className="[overflow-wrap:anywhere]">{request.name}</span>
                      </Link>
                    )}
                    <span className="text-xs tabular-nums text-text-muted">#{request.userId}</span>
                    <StatusBadge kind={STATUS[request.status].kind}>{t(STATUS[request.status].key)}</StatusBadge>
                    {request.banned ? <StatusBadge kind="banned">{t("common.banned")}</StatusBadge> : null}
                    {request.formLinked && request.status !== "approved" ? (
                      <StatusBadge kind="info">{t("admin.linking.formLinked")}</StatusBadge>
                    ) : null}
                    <span className="ml-auto text-xs tabular-nums text-text-muted">
                      {t("linking.sent", { date: formatDateTime(new Date(request.createdAt)) })}
                    </span>
                  </div>

                  <p className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-text-muted">
                    <span>
                      {request.accountCreatedAt
                        ? t("admin.linking.joined", { date: formatDateTime(new Date(request.accountCreatedAt)) })
                        : "-"}
                    </span>
                    <span className="tabular-nums">
                      {t("admin.linking.pixels", { count: request.pixelsPainted, amount: request.pixelsPainted.toLocaleString() })}
                    </span>
                  </p>

                  {request.discordUserId ? <DiscordAccount name={request.discord} /> : null}

                  <dl className="flex flex-col gap-2 rounded-lg bg-surface-sunken px-3 py-2 text-sm">
                    {request.answers.map((row, i) => (
                      <div key={i} className="min-w-0">
                        <dt dir="auto" className="text-xs text-text-muted [overflow-wrap:anywhere]">{row.question}</dt>
                        <dd dir="auto" className="whitespace-pre-wrap [overflow-wrap:anywhere]">{row.answer}</dd>
                      </div>
                    ))}
                  </dl>

                  {request.status === "pending" ? (
                    <div className="flex flex-wrap justify-end gap-2">
                      <Button
                        variant="outline"
                        className="touch-manipulation select-none max-sm:h-11"
                        disabled={busyIds.has(request.id)}
                        onClick={(event) =>
                          firstClick(event, () => {
                            setNote("");
                            setDeclining(request);
                          })
                        }
                      >
                        {t("admin.linking.decline")}
                      </Button>
                      <Button
                        className="touch-manipulation select-none max-sm:h-11"
                        disabled={busyIds.has(request.id)}
                        onClick={(event) => firstClick(event, () => decide(request, true))}
                      >
                        {t("admin.linking.approve")}
                      </Button>
                    </div>
                  ) : (
                    // As tall as the buttons it stands in for: a decision moves no row.
                    <div className="flex min-h-9 flex-col justify-center gap-1 text-xs text-text-muted max-sm:min-h-11">
                      {request.decidedAt ? (
                        <p>
                          {t("admin.linking.decidedBy", {
                            name: request.decidedByName ?? "-",
                            date: formatDateTime(new Date(request.decidedAt)),
                          })}
                        </p>
                      ) : null}
                      {request.staffNote ? (
                        <p dir="auto" className="[overflow-wrap:anywhere]">{t("admin.linking.staffNote", { note: request.staffNote })}</p>
                      ) : null}
                    </div>
                  )}
                </CardContent>
              </Card>
            </li>
          ))}
        </ul>
      )}

      {data ? <Pager page={page} totalPages={totalPages} onPageChange={setPage} /> : null}

      <ConfirmDialog
        open={declining !== null}
        onOpenChange={(next) => !next && !decliningBusy && setDeclining(null)}
        destructive
        busy={decliningBusy}
        title={t("admin.linking.decline.title", { name: declining?.name ?? `#${declining?.userId ?? ""}` })}
        description={t("admin.linking.decline.body")}
        confirmLabel={t("admin.linking.decline")}
        onConfirm={() => declining && decide(declining, false)}
      >
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="link-decline-note">{t("admin.linking.decline.note")}</Label>
          <Textarea
            id="link-decline-note"
            rows={2}
            maxLength={NOTE_MAX}
            value={note}
            disabled={decliningBusy}
            enterKeyHint="done"
            onChange={(e) => setNote(e.target.value.replace(/[\r\n]+/g, " "))}
          />
          <span className="self-end text-xs tabular-nums text-text-muted">
            {t("linking.form.counter", { count: note.length, max: NOTE_MAX })}
          </span>
        </div>
      </ConfirmDialog>
    </div>
  );
}
