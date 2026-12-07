/**
 * `/admin/activity`: painters per day (whole history), painters per hour
 * and players online (30 days). Server contract: GET /admin/stats/activity
 * (admins and the owner; services/activity.ts in the backend patch).
 */
import { useCallback, useEffect, useId, useMemo, useState } from "react";
import { api } from "@/api";
import type { AdminActivity } from "@/api/types";
import { ActivityChart } from "@/components/admin/ActivityChart";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { DAY_MS, fillGaps, HOUR_MS, lastSpan, type ChartPoint } from "@/lib/activity";
import { cn } from "@/lib/utils";
import { useT, type TranslationKey } from "@/i18n";

interface Range {
  key: TranslationKey;
  /** Milliseconds back from now; null = everything. */
  span: number | null;
}

const DAY_RANGES: Range[] = [
  { key: "admin.activity.range.30d", span: 30 * DAY_MS },
  { key: "admin.activity.range.90d", span: 90 * DAY_MS },
  { key: "admin.activity.range.1y", span: 365 * DAY_MS },
  { key: "admin.activity.range.all", span: null },
];

const HOUR_RANGES: Range[] = [
  { key: "admin.activity.range.24h", span: DAY_MS },
  { key: "admin.activity.range.7d", span: 7 * DAY_MS },
  { key: "admin.activity.range.30d", span: 30 * DAY_MS },
];

const COMPACT = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });

const dayText = (t: number) =>
  `${new Date(t).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })} UTC`;
const hourText = (t: number) =>
  new Date(t).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

function RangePicker({
  ranges,
  value,
  onChange,
  label,
}: {
  ranges: Range[];
  value: number;
  onChange: (index: number) => void;
  label: string;
}) {
  const t = useT();
  return (
    <div role="group" aria-label={label} className="inline-flex rounded-lg bg-surface-sunken p-0.5">
      {ranges.map((range, i) => (
        <button
          key={range.key}
          type="button"
          aria-pressed={i === value}
          onClick={() => onChange(i)}
          className={cn(
            "min-h-8 touch-manipulation rounded-md px-2.5 text-xs [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:px-3 font-medium text-text-muted transition-[color,background-color,border-color,box-shadow,transform,filter] duration-150 ease-out active:scale-[0.97] hover:text-text focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50",
            i === value && "bg-surface-raised text-text shadow-sm",
          )}
        >
          {t(range.key)}
        </button>
      ))}
    </div>
  );
}

function ChartCard({
  title,
  ranges,
  points,
  empty,
  axisLabel,
  loading,
  failed,
  now,
}: {
  title: string;
  ranges: Range[];
  points: ChartPoint[];
  /** Shown in place of the chart when the server has no rows at all; null when it has rows. */
  empty: string | null;
  axisLabel: (t: number) => string;
  loading: boolean;
  failed: boolean;
  now: number;
}) {
  const t = useT();
  const titleId = useId();
  const [range, setRange] = useState(1);
  const shown = useMemo(() => lastSpan(points, ranges[range]!.span, now), [points, ranges, range, now]);
  const peak = shown.reduce<ChartPoint | null>((best, p) => (best && best.value >= p.value ? best : p), null);
  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
        <CardTitle className="text-base">
          <h2 id={titleId}>{title}</h2>
        </CardTitle>
        <RangePicker
          ranges={ranges}
          value={range}
          onChange={setRange}
          label={t("admin.activity.range", { chart: title })}
        />
      </CardHeader>
      {/* One height for the loading, empty and loaded states, so the page holds still. */}
      <CardContent className="min-h-[225px] sm:min-h-[205px]">
        {loading ? (
          <Skeleton className="h-[225px] w-full sm:h-[205px]" />
        ) : failed ? (
          // No data is not "empty": the alert above says why, a dash stands in (UI rule 2).
          <p className="flex h-[225px] items-center justify-center text-sm text-text-muted sm:h-[205px]">-</p>
        ) : empty !== null ? (
          <p className="flex h-[225px] items-center justify-center text-center text-sm text-text-muted sm:h-[205px]">
            {empty}
          </p>
        ) : shown.length === 0 ? (
          <p className="flex h-[225px] items-center justify-center text-center text-sm text-text-muted sm:h-[205px]">
            {t("admin.activity.emptyRange")}
          </p>
        ) : (
          <ActivityChart
            points={shown}
            labelledBy={titleId}
            idleLabel={peak ? t("admin.activity.peak", { text: peak.label }) : ""}
            axisLabel={axisLabel}
          />
        )}
      </CardContent>
    </Card>
  );
}

function Tile({ label, value }: { label: string; value: string }) {
  return (
    <Card className="min-w-0">
      <CardContent className="flex h-full min-w-0 flex-col justify-between gap-1 max-sm:px-3">
        <span className="text-xs text-text-muted sm:text-sm">{label}</span>
        <span className="text-xl font-semibold tabular-nums sm:text-2xl">{value}</span>
      </CardContent>
    </Card>
  );
}

export default function AdminActivityPage() {
  const t = useT();
  const [data, setData] = useState<AdminActivity | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(() => {
    api
      .getAdminActivity()
      .then(setData)
      .catch(() => setFailed(true));
  }, []);
  useEffect(load, [load]);

  const now = data ? Date.parse(data.generatedAt) : 0;
  const thisDay = Math.floor(now / DAY_MS) * DAY_MS;
  const thisHour = Math.floor(now / HOUR_MS) * HOUR_MS;

  const series = useMemo(() => {
    const n = (value: number) => value.toLocaleString();
    const painterLabel = (when: string, painters: number, pixels: number) =>
      t("admin.activity.point", {
        when,
        value: `${t("admin.activity.painters", { count: painters, n: n(painters) })}, ${t("admin.activity.pixels", { count: pixels, n: n(pixels) })}`,
      });
    // The day and the hour that are still running stay out of the charts.
    const days = fillGaps(
      (data?.days ?? []).map((d) => ({ t: Date.parse(`${d.date}T00:00:00Z`), painters: d.painters, pixels: d.pixels })),
      DAY_MS,
      thisDay - DAY_MS,
    ).map((b) => ({ t: b.t, value: b.painters, label: painterLabel(dayText(b.t), b.painters, b.pixels) }));
    const hours = fillGaps(
      (data?.hours ?? []).map((h) => ({ t: Date.parse(h.hour), painters: h.painters, pixels: h.pixels })),
      HOUR_MS,
      thisHour - HOUR_MS,
    ).map((b) => ({ t: b.t, value: b.painters, label: painterLabel(hourText(b.t), b.painters, b.pixels) }));
    const online = (data?.online ?? []).map((o) => {
      const at = Date.parse(o.hour);
      return {
        t: at,
        value: o.players,
        label: t("admin.activity.point", { when: hourText(at), value: t("admin.activity.upTo", { n: n(o.players) }) }),
      };
    });
    return { days, hours, online };
  }, [data, t, thisDay, thisHour]);

  const today = data?.days.at(-1);
  const paintersToday = today && Date.parse(`${today.date}T00:00:00Z`) === thisDay ? today.painters : 0;
  // The live count can be above every stored sample.
  const peakOnline = Math.max(data?.onlineNow.players ?? 0, data?.online.reduce((max, o) => Math.max(max, o.players), 0) ?? 0);
  // 10,000 or more is shortened so three tiles fit side by side on a narrow phone.
  const tile = (value: number) =>
    !data ? "-" : value >= 10_000 ? COMPACT.format(value) : value.toLocaleString();

  return (
    <div className="flex flex-col gap-4">
      {failed ? (
        <div role="alert" className="flex flex-wrap items-center gap-3 rounded-md border border-danger/40 bg-danger/10 px-3 py-2 text-sm">
          <span>{t("admin.activity.failed")}</span>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              setFailed(false);
              load();
            }}
          >
            {t("common.retry")}
          </Button>
        </div>
      ) : null}
      <div className="grid grid-cols-3 gap-2 sm:gap-4">
        <Tile label={t("admin.activity.onlineNow")} value={tile(data?.onlineNow.players ?? 0)} />
        <Tile label={t("admin.activity.paintersToday")} value={tile(paintersToday)} />
        <Tile label={t("admin.activity.peakOnline")} value={tile(peakOnline)} />
      </div>
      <ChartCard
        title={t("admin.activity.days")}
        ranges={DAY_RANGES}
        points={series.days}
        empty={data && data.days.length > 0 ? null : t("admin.activity.days.empty")}
        axisLabel={dayText}
        loading={!data && !failed}
        failed={failed}
        now={thisDay}
      />
      <ChartCard
        title={t("admin.activity.hours")}
        ranges={HOUR_RANGES}
        points={series.hours}
        empty={data && data.hours.length > 0 ? null : t("admin.activity.hours.empty")}
        axisLabel={hourText}
        loading={!data && !failed}
        failed={failed}
        now={thisHour}
      />
      <ChartCard
        title={t("admin.activity.online")}
        ranges={HOUR_RANGES}
        points={series.online}
        empty={data && data.online.length > 0 ? null : t("admin.activity.online.empty")}
        axisLabel={hourText}
        loading={!data && !failed}
        failed={failed}
        now={now}
      />
    </div>
  );
}
