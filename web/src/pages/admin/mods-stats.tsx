/**
 * Shared moderator-stats table for /admin/mods and /admin/mods/reports-leaderboard.
 * Server contract: GET /admin/closed-tickets?start&end and GET
 * /admin/closed-reports?start&end return {items: [{user, total, ban, ignored,
 * timeout, suspensionRate}]} when a date range is given (ModeratorStats).
 * Dates are parsed server-side with new Date(string) — ISO yyyy-mm-dd works.
 */
import {useEffect, useState, type FormEvent } from "react";
import { api } from "@/api";
import type { ModeratorStats } from "@/api/types";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/state";
import { useT } from "@/i18n";

function isoDaysAgo(days: number): string {
  const date = new Date();
  date.setDate(date.getDate() - days);
  return date.toISOString().slice(0, 10);
}

export function ModsStatsPanel({ mode }: { mode: "tickets" | "reports" }) {
  const t = useT();
  const [start, setStart] = useState(() => isoDaysAgo(30));
  const [end, setEnd] = useState(() => isoDaysAgo(0));
  // The APPLIED range drives the request (the form only submits on Apply);
  // the answer is keyed by mode + range, so loading is derived, not stored.
  const [applied, setApplied] = useState(() => ({ start: isoDaysAgo(30), end: isoDaysAgo(0) }));
  const [attempt, setAttempt] = useState(0);
  const requestKey = `${mode}|${applied.start}|${applied.end}|${attempt}`;
  const [result, setResult] = useState<{ key: string; stats: ModeratorStats | null; failed: boolean } | null>(null);

  useEffect(() => {
    let stale = false;
    const request =
      mode === "tickets" ? api.getAdminClosedTickets(applied) : api.getAdminClosedReports(applied);
    request
      .then((res) => {
        if (stale) return;
        // With a range the server returns ModeratorStats; guard anyway.
        setResult({ key: requestKey, stats: "items" in res ? res : { items: [] }, failed: false });
      })
      .catch(() => {
        if (!stale) setResult({ key: requestKey, stats: null, failed: true });
      });
    return () => {
      stale = true;
    };
  }, [mode, applied, requestKey]);

  const loading = result?.key !== requestKey;
  const failed = !loading && result?.failed === true;
  const stats = !loading && result ? result.stats : null;
  const load = () => setAttempt((n) => n + 1);

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    setApplied({ start, end });
    setAttempt((n) => n + 1);
  };

  return (
    <Card>
      <CardHeader>
        <CardDescription>
          {mode === "tickets" ? t("admin.mods.leaderboard.hint") : t("admin.mods.reports.hint")}
        </CardDescription>
        <form onSubmit={onSubmit} className="mt-2 flex flex-wrap items-end gap-3">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`start-${mode}`}>{t("admin.mods.range.start")}</Label>
            <Input
              id={`start-${mode}`}
              type="date"
              value={start}
              onChange={(e) => setStart(e.target.value)}
              className="w-40"
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`end-${mode}`}>{t("admin.mods.range.end")}</Label>
            <Input
              id={`end-${mode}`}
              type="date"
              value={end}
              onChange={(e) => setEnd(e.target.value)}
              className="w-40"
            />
          </div>
          <Button type="submit" variant="outline" disabled={loading}>
            {t("common.apply")}
          </Button>
        </form>
      </CardHeader>
      <CardContent>
        {failed ? (
          <ErrorState onRetry={load} />
        ) : loading || stats === null ? (
          <LoadingState />
        ) : stats.items.length === 0 ? (
          <EmptyState title={t("admin.mods.empty")} />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("admin.mods.table.moderator")}</TableHead>
                <TableHead className="text-right">{t("admin.mods.table.total")}</TableHead>
                <TableHead className="text-right">{t("admin.mods.table.bans")}</TableHead>
                <TableHead className="text-right">{t("admin.mods.table.timeouts")}</TableHead>
                <TableHead className="text-right">{t("admin.mods.table.ignored")}</TableHead>
                <TableHead className="text-right">{t("admin.mods.table.rate")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {[...stats.items]
                .sort((a, b) => b.total - a.total)
                .map((item) => (
                  <TableRow key={item.user.id}>
                    <TableCell>
                      {item.user.name}{" "}
                      <span className="text-xs text-text-muted">#{item.user.id}</span>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{item.total}</TableCell>
                    <TableCell className="text-right tabular-nums">{item.ban}</TableCell>
                    <TableCell className="text-right tabular-nums">{item.timeout}</TableCell>
                    <TableCell className="text-right tabular-nums">{item.ignored}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {Math.round(item.suspensionRate * 100)}%
                    </TableCell>
                  </TableRow>
                ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}
