/**
 * `/reports`: the reports the signed-in player filed and what became of
 * them. The page never says which moderator handled a report or what the
 * action was.
 */
import { useCallback, useEffect, useState } from "react";
import { Flag } from "lucide-react";
import { api, BAN_REASON_MESSAGES, type BanReason, type MyReportStatus, type MyReportsResponse } from "@/api";
import { ReportConversation } from "@/components/ReportConversation";
import { PlayerLink } from "@/components/social/PlayerLink";
import { Card, CardContent } from "@/components/ui/card";
import { Pager } from "@/components/ui/pager";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState, ErrorState } from "@/components/ui/state";
import { StatusBadge, type StatusKind } from "@/components/ui/status-badge";
import { useT } from "@/i18n";
import { formatDateTime } from "@/lib/format-time";
import { onLive } from "@/lib/live";
import { useLatestRequest } from "@/lib/use-latest-request";

const STATUS_KIND: Record<MyReportStatus, StatusKind> = { review: "pending", action: "success", none: "neutral" };

function reasonLabel(reason: string): string {
  return BAN_REASON_MESSAGES[reason as BanReason] ?? BAN_REASON_MESSAGES.other;
}

function localTime(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "-" : formatDateTime(date);
}

export default function ReportsPage() {
  const t = useT();
  const latest = useLatestRequest();
  const [page, setPage] = useState(1);
  const [data, setData] = useState<MyReportsResponse | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(() => {
    latest.run(
      api.getMyReports(page),
      (reports) => {
        setData(reports);
        setFailed(false);
      },
      () => setFailed(true),
    );
  }, [latest, page]);

  useEffect(() => {
    load();
    // The "Update on your report" notification arrives live: show the new status at once.
    return onLive("notification", load);
  }, [load]);

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-4 py-2">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold">{t("reports.title")}</h1>
        <p className="text-sm text-text-muted">{t("reports.description")}</p>
      </header>

      {failed ? (
        <ErrorState
          description={t("reports.error")}
          onRetry={() => {
            setFailed(false);
            setData(null);
            load();
          }}
        />
      ) : data === null ? (
        <div className="space-y-2" role="status" aria-label={t("reports.loading")}>
          {Array.from({ length: 4 }, (_, i) => (
            <Skeleton key={i} className="h-20 w-full" />
          ))}
        </div>
      ) : data.reports.length === 0 ? (
        <EmptyState icon={<Flag />} title={t("reports.empty.title")} description={t("reports.empty.body")} />
      ) : (
        <>
          <ul className="space-y-2">
            {data.reports.map((report) => (
              <li key={report.id}>
                <Card>
                  <CardContent className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
                    <div className="min-w-0 flex-1 space-y-1">
                      <p className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-sm font-medium">
                        <PlayerLink id={report.reportedUserId} name={report.reportedName} className="max-sm:-my-3 max-sm:py-3" />
                        {/* A deleted account has its number as its name: said once. */}
                        {report.reportedName === `#${report.reportedUserId}` ? null : (
                          <span className="text-text-muted tabular-nums">#{report.reportedUserId}</span>
                        )}
                      </p>
                      <p className="break-words text-sm">{reasonLabel(report.reason)}</p>
                      <p className="text-xs text-text-muted">
                        <time dateTime={report.createdAt}>{localTime(report.createdAt)}</time>
                      </p>
                    </div>
                    <StatusBadge kind={STATUS_KIND[report.status] ?? "neutral"}>{t(`reports.status.${report.status}`)}</StatusBadge>
                    <ReportConversation report={report} onSent={load} />
                  </CardContent>
                </Card>
              </li>
            ))}
          </ul>
          <Pager page={data.page} totalPages={Math.ceil(data.total / data.pageSize)} onPageChange={setPage} />
        </>
      )}
    </div>
  );
}
