/**
 * `/status`: is the site working now, and how reliable it has been. Public.
 * Server contract: GET /status/summary (services/uptime.ts in the backend
 * patch). The server writes a check every five minutes; a missing check is
 * downtime. The page asks again every minute while the tab is visible.
 */
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { CircleCheck, RefreshCw, ServerCrash, TriangleAlert, X } from "lucide-react";
import { api } from "@/api";
import { ApiError, type KnownIssue, type StatusSummary } from "@/api/types";
import { Input } from "@/components/ui/input";
import { isAdminRole } from "@/lib/roles";
import { useAuthStore } from "@/stores/auth";
import { toast } from "sonner";
import { UptimeBars } from "@/components/status/UptimeBars";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { useT, type TranslationKey } from "@/i18n";

const REFRESH_MS = 60_000;
const SLOT_MINUTES = 5;

const WINDOWS: Array<{ key: keyof StatusSummary["uptime"]; label: TranslationKey }> = [
  { key: "day", label: "status.uptime.day" },
  { key: "week", label: "status.uptime.week" },
  { key: "month", label: "status.uptime.month" },
  { key: "quarter", label: "status.uptime.quarter" },
];

const TWO_DECIMALS = new Intl.NumberFormat(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
// Rounded down: "100.00" only when nothing was missed.
const percentText = (percent: number) => TWO_DECIMALS.format(Math.floor(percent * 100 + 1e-6) / 100);

const utcDay = (date: string) =>
  new Date(`${date}T00:00:00Z`).toLocaleDateString(undefined, { day: "numeric", month: "short", timeZone: "UTC" });
const DATE = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
// The viewer's own time zone, named.
const DATE_TIME = new Intl.DateTimeFormat(undefined, {
  day: "numeric",
  month: "short",
  hour: "numeric",
  minute: "2-digit",
  timeZoneName: "short",
});

type T = ReturnType<typeof useT>;

function durationText(t: T, minutes: number): string {
  if (minutes < 60) return t("status.duration.minutes", { count: minutes, n: minutes });
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m === 0 ? t("status.duration.wholeHours", { h }) : t("status.duration.hours", { h, m });
}

function StateLine({ data, failed, onRetry }: { data: StatusSummary | null; failed: boolean; onRetry: () => void }) {
  const t = useT();
  const state = failed ? "failed" : (data?.state ?? null);
  const look =
    state === "operational" ? { Icon: CircleCheck, tone: "bg-success-bg text-success" }
    : state === "degraded" ? { Icon: TriangleAlert, tone: "bg-warning-bg text-warning" }
    : { Icon: ServerCrash, tone: "bg-danger-bg text-danger" };
  return (
    <Card className="py-4">
      {/* One height for the loading, loaded and failed states. */}
      <CardContent className="flex min-h-11 flex-wrap items-center gap-3 max-sm:px-4">
        {state === null ? (
          <>
            <Skeleton className="size-10 rounded-full" />
            <Skeleton className="h-6 w-48" />
          </>
        ) : (
          <>
            <span className={cn("flex size-10 shrink-0 items-center justify-center rounded-full", look.tone)}>
              <look.Icon className="size-5" aria-hidden />
            </span>
            <p role={failed ? "alert" : "status"} className="min-w-0 flex-1 text-lg font-semibold">
              {t(`status.state.${state}`)}
            </p>
            {failed ? (
              <Button variant="outline" className="max-sm:h-11" onClick={onRetry}>
                <RefreshCw className="size-4" aria-hidden />
                {t("common.retry")}
              </Button>
            ) : null}
          </>
        )}
      </CardContent>
    </Card>
  );
}

export default function StatusPage() {
  const t = useT();
  const barsId = useId();
  const incidentsId = useId();
  const [data, setData] = useState<StatusSummary | null>(null);
  const [failed, setFailed] = useState(false);
  const loadedAt = useRef(0);

  const load = useCallback(() => {
    loadedAt.current = Date.now();
    api
      .getStatusSummary()
      .then((summary) => {
        setData(summary);
        setFailed(false);
      })
      .catch(() => setFailed(true));
  }, []);

  useEffect(() => {
    load();
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") load();
    }, REFRESH_MS);
    // Back on the tab after a minute or more away: ask at once.
    const onVisible = () => {
      if (document.visibilityState === "visible" && Date.now() - loadedAt.current >= REFRESH_MS) load();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [load]);

  const retry = () => {
    setFailed(false);
    load();
  };

  const dayLabel = (day: StatusSummary["days"][number]) => {
    const date = utcDay(day.date);
    if (day.expected === 0) return t("status.day.none", { date });
    if (day.seen >= day.expected) return t("status.day.full", { date });
    return t("status.day.partial", {
      date,
      percent: t("status.percent", { n: percentText((day.seen / day.expected) * 100) }),
      duration: durationText(t, (day.expected - day.seen) * SLOT_MINUTES),
    });
  };

  const missed = data?.days.reduce((sum, day) => sum + day.expected - day.seen, 0) ?? 0;
  const measured = data?.since != null;
  const idleLabel = !data
    ? ""
    : !measured ? t("status.noData")
    : missed === 0 ? t("status.bars.total.none")
    : t("status.bars.total", { duration: durationText(t, missed * SLOT_MINUTES) });

  // First load failed: there is nothing to show under the state line.
  const showSections = data !== null || !failed;

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-4">
      <h1 className="text-2xl font-semibold">{t("status.title")}</h1>
      <StateLine data={data} failed={failed} onRetry={retry} />
      {data ? <KnownIssues issues={data.knownIssues ?? []} onChange={(knownIssues) => setData({ ...data, knownIssues })} /> : null}

      {showSections ? (
        <>
          <Card>
            <CardContent className="flex flex-col gap-5 max-sm:px-4">
              <dl aria-label={t("status.uptime")} className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">
                {WINDOWS.map(({ key, label }) => {
                  const percent = data?.uptime[key] ?? null;
                  return (
                    <div key={key} className="flex min-w-0 flex-col gap-1">
                      <dt className="text-xs text-text-muted sm:text-sm">{t(label)}</dt>
                      <dd className="flex h-7 items-center text-xl font-semibold tabular-nums sm:text-2xl">
                        {!data ? (
                          <Skeleton className="h-6 w-20" />
                        ) : percent === null ? (
                          <span className="text-sm font-normal text-text-muted">{t("status.noData")}</span>
                        ) : (
                          t("status.percent", { n: percentText(percent) })
                        )}
                      </dd>
                    </div>
                  );
                })}
              </dl>

              <section className="flex flex-col gap-1">
                <h2 id={barsId} className="text-sm font-semibold">
                  {t("status.bars")}
                </h2>
                {/* The tip line and the strip keep one height while loading. */}
                {data ? (
                  <UptimeBars days={data.days} labelledBy={barsId} idleLabel={idleLabel} dayLabel={dayLabel} />
                ) : (
                  <Skeleton className="h-[5.75rem] w-full sm:h-[4.5rem]" />
                )}
                <div className="flex justify-between text-xs text-text-muted">
                  <span>{t("status.bars.start")}</span>
                  <span>{t("status.bars.end")}</span>
                </div>
              </section>

              <p className="text-sm text-text-muted">
                {t("status.method")}
                {data?.since ? ` ${t("status.since", { date: DATE.format(new Date(data.since)) })}` : null}
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardContent className="flex flex-col gap-2 max-sm:px-4">
              <h2 id={incidentsId} className="text-sm font-semibold">
                {t("status.incidents")}
              </h2>
              {!data ? (
                <Skeleton className="h-9 w-full" />
              ) : !measured ? (
                <p className="flex min-h-9 items-center text-sm text-text-muted">{t("status.noData")}</p>
              ) : data.incidents.length === 0 ? (
                <p className="flex min-h-9 items-center text-sm text-text-muted">{t("status.incidents.empty")}</p>
              ) : (
                <ul aria-labelledby={incidentsId} className="divide-y divide-border">
                  {data.incidents.map((incident) => (
                    <li key={incident.from} className="flex min-h-9 items-center justify-between gap-3 py-1.5 text-sm">
                      <time dateTime={incident.from}>{DATE_TIME.format(new Date(incident.from))}</time>
                      <span className="shrink-0 tabular-nums text-text-muted">{durationText(t, incident.minutes)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>

          {data?.lastSnapshotAt ? (
            <p className="text-sm text-text-muted">
              {t("status.snapshot", { date: DATE_TIME.format(new Date(data.lastSnapshotAt)) })}
            </p>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

/** Lines about problems being worked on. Shown only when there are some; admins add and remove them here. */
function KnownIssues({ issues, onChange }: { issues: KnownIssue[]; onChange: (issues: KnownIssue[]) => void }) {
  const t = useT();
  const admin = useAuthStore((s) => isAdminRole(s.user?.role));
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  if (issues.length === 0 && !admin) return null;
  const run = (work: Promise<{ knownIssues: KnownIssue[] }>, after?: () => void) => {
    setBusy(true);
    work
      .then((res) => {
        onChange(res.knownIssues);
        after?.();
      })
      .catch((e: unknown) => toast.error(e instanceof ApiError ? e.message : t("common.error.title")))
      .finally(() => setBusy(false));
  };
  return (
    <Card>
      <CardContent className="flex flex-col gap-2 max-sm:px-4">
        <h2 className="text-sm font-semibold">{t("status.known.title")}</h2>
        {issues.length === 0 ? (
          <p className="text-sm text-text-muted">{t("status.known.empty")}</p>
        ) : (
          <ul className="divide-y divide-border">
            {issues.map((issue) => (
              <li key={issue.id} className="flex min-h-9 items-center justify-between gap-3 py-1.5 text-sm">
                <span className="min-w-0 [overflow-wrap:anywhere]">{issue.title}</span>
                <span className="flex shrink-0 items-center gap-1">
                  <time dateTime={issue.createdAt} className="text-xs tabular-nums text-text-muted">
                    {DATE.format(new Date(issue.createdAt))}
                  </time>
                  {admin ? (
                    <Button variant="ghost" size="icon" className="size-8" disabled={busy} aria-label={t("status.known.remove")} onClick={() => run(api.removeKnownIssue(issue.id))}>
                      <X className="size-4" aria-hidden />
                    </Button>
                  ) : null}
                </span>
              </li>
            ))}
          </ul>
        )}
        {admin ? (
          <form
            className="flex gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              run(api.addKnownIssue(draft), () => setDraft(""));
            }}
          >
            <Input value={draft} maxLength={200} placeholder={t("status.known.placeholder")} aria-label={t("status.known.placeholder")} onChange={(e) => setDraft(e.target.value)} />
            <Button type="submit" variant="outline" disabled={busy || draft.trim().length < 3}>
              {t("status.known.add")}
            </Button>
          </form>
        ) : null}
      </CardContent>
    </Card>
  );
}
