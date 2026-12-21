/** The reports kept on a player's account, for staff: those about the player and those they made. */
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { api } from "@/api";
import { BAN_REASON_MESSAGES, type BanReason, type UserReports } from "@/api/types";
import { ReporterRecord } from "@/components/staff/ReporterRecord";
import { TicketStateBadge } from "@/components/staff/TicketStateBadge";
import { useT } from "@/i18n";

const SIDES = [
  { key: "about", param: "reported", title: "staffProfile.reports.about" },
  { key: "filed", param: "reporter", title: "staffProfile.reports.filed" },
] as const;

export function UserReportsList({ userId }: { userId: number }) {
  const t = useT();
  const [reports, setReports] = useState<UserReports | null>(null);

  useEffect(() => {
    let alive = true;
    api
      .getUserReports(userId)
      .then((result) => alive && setReports(result))
      .catch(() => {
        // The panel works without the history.
      });
    return () => {
      alive = false;
    };
  }, [userId]);

  if (reports === null) return null;
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      {SIDES.map(({ key, param, title }) => {
        const side = reports[key];
        return (
          <section key={key} className="min-w-0">
            <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1">
              <h3 className="text-xs font-medium text-text-muted">{t(title, { count: side.total })}</h3>
              {key === "filed" ? <ReporterRecord record={reports.filed.record} /> : null}
            </div>
            {side.total === 0 ? (
              <p className="text-sm text-text-muted">{t("staffProfile.reports.none")}</p>
            ) : (
              <ul className="divide-y divide-border rounded-lg border border-border">
                {side.reports.map((report) => (
                  <li key={report.id}>
                    <Link
                      to={`/moderation/tickets?status=all&ticket=${report.id}`}
                      className="flex min-h-11 flex-wrap items-center gap-x-2 gap-y-1 px-3 py-2 text-sm hover:bg-surface-sunken"
                    >
                      <span className="min-w-0 flex-1 truncate max-sm:basis-full">
                        {BAN_REASON_MESSAGES[report.reason as BanReason] ?? report.reason}
                        <span className="text-text-muted">
                          {" "}
                          {t(key === "about" ? "staffProfile.reports.from" : "staffProfile.reports.on", { name: report.other.name })}
                        </span>
                      </span>
                      <TicketStateBadge resolution={report.resolution} />
                      <time dateTime={report.createdAt} className="text-xs tabular-nums text-text-muted">
                        {new Date(report.createdAt).toLocaleDateString()}
                      </time>
                    </Link>
                  </li>
                ))}
                {side.total > side.reports.length ? (
                  <li>
                    <Link to={`/moderation/tickets?status=all&${param}=${userId}`} className="flex min-h-11 items-center px-3 text-sm text-link hover:underline">
                      {t("staffProfile.reports.all")}
                    </Link>
                  </li>
                ) : null}
              </ul>
            )}
          </section>
        );
      })}
    </div>
  );
}
