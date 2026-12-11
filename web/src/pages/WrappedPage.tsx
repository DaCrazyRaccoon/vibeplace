/**
 * `/wrapped`: the player's year as a row of cards, one number each, and a
 * summary card that can be saved as a picture.
 *
 * Audience: lib/wrapped.ts WRAPPED_AUDIENCE (the owner only, for now). The
 * server has the same switch and answers 404 to everyone else.
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { ChevronLeft, ChevronRight, Download, Sparkles } from "lucide-react";
import { api, type WrappedYear } from "@/api";
import { BRAND_NAME } from "@/brand";
import { RequireAuth, RequireRole } from "@/components/guards";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState, ErrorState } from "@/components/ui/state";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useT } from "@/i18n";
import { useLatestRequest } from "@/lib/use-latest-request";
import { WRAPPED_AUDIENCE } from "@/lib/wrapped";
import { wrappedCards, wrappedSummary } from "@/lib/wrapped-cards";
import { saveWrappedSummary } from "@/lib/wrapped-image";
import { cn } from "@/lib/utils";

/** Server services/wrapped.ts WRAPPED_FIRST_YEAR. */
const FIRST_YEAR = 2025;

const TONES = [
  "from-blue-700 to-violet-700",
  "from-emerald-700 to-teal-600",
  "from-fuchsia-700 to-rose-600",
  "from-amber-700 to-orange-600",
  "from-sky-700 to-indigo-700",
  "from-rose-700 to-purple-700",
] as const;

/** Every slide and the loading box: as tall as the summary, the tallest slide, so Previous and Next stay put. */
const SLIDE_HEIGHT = "min-h-[max(60dvh,31rem)] sm:min-h-[32rem]";

/** A long value gets smaller letters: a number is never cut in two, a long place name stays a few lines. */
function valueSize(value: string): string {
  if (value.length <= 10) return "text-5xl sm:text-7xl";
  if (value.length <= 13) return "text-[min(2.25rem,9vw)] sm:text-6xl";
  return "text-[min(1.875rem,8vw)] sm:text-4xl";
}

function Slide({ tone, children, label }: { tone: number; children: ReactNode; label: string }) {
  return (
    <section
      aria-roledescription="slide"
      aria-label={label}
      className={cn(
        "flex flex-col items-center justify-center gap-4 rounded-2xl bg-gradient-to-br p-6 text-center text-white sm:p-10",
        SLIDE_HEIGHT,
        TONES[tone % TONES.length],
      )}
    >
      {children}
    </section>
  );
}

function Wrapped() {
  const t = useT();
  const latest = useLatestRequest();
  const currentYear = new Date().getUTCFullYear();
  const years = useMemo(() => Array.from({ length: Math.max(1, currentYear - FIRST_YEAR + 1) }, (_, i) => currentYear - i), [currentYear]);
  const [year, setYear] = useState(currentYear);
  /** The answer (or failure) and the year it is for. */
  const [kept, setKept] = useState<{ year: number; data: WrappedYear | null } | null>(null);
  const [index, setIndex] = useState(0);
  const [saving, setSaving] = useState(false);

  const load = useCallback(() => {
    latest.run(
      api.getWrapped(year),
      (answer) => setKept({ year, data: answer }),
      () => setKept({ year, data: null }),
    );
  }, [latest, year]);

  useEffect(load, [load]);

  const current = kept?.year === year ? kept : null;
  const data = current?.data ?? null;
  const failed = current !== null && current.data === null;
  const pickYear = (next: number) => {
    setIndex(0);
    setYear(next);
  };
  const retry = () => {
    setKept(null);
    load();
  };

  const cards = useMemo(() => (data ? wrappedCards(data, t) : []), [data, t]);
  // Intro, one slide per number, then the summary.
  const total = cards.length + 2;
  const go = (step: number) => setIndex((i) => Math.min(total - 1, Math.max(0, i + step)));

  const save = () => {
    if (!data) return;
    setSaving(true);
    saveWrappedSummary(wrappedSummary(data, t), `wrapped-${data.year}.png`)
      .then((ok) => (ok ? toast.success(t("wrapped.saved")) : toast.error(t("wrapped.saveFailed"))))
      .catch(() => toast.error(t("wrapped.saveFailed")))
      .finally(() => setSaving(false));
  };

  const card = index >= 1 && index <= cards.length ? cards[index - 1] : undefined;
  return (
    <div className="mx-auto flex max-w-xl flex-col gap-4 py-2">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold">{t("wrapped.title")}</h1>
        {years.length > 1 ? (
          <ToggleGroup
            type="single"
            variant="outline"
            value={String(year)}
            onValueChange={(value) => value && pickYear(Number(value))}
            aria-label={t("wrapped.year")}
          >
            {years.map((y) => (
              <ToggleGroupItem key={y} value={String(y)} className="px-3 tabular-nums max-sm:h-11">
                {y}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        ) : null}
      </header>

      {failed ? (
        <ErrorState description={t("wrapped.error")} onRetry={retry} />
      ) : data === null ? (
        <Skeleton className={cn("w-full rounded-2xl", SLIDE_HEIGHT)} aria-label={t("wrapped.loading")} role="status" />
      ) : data.pixels === 0 ? (
        <EmptyState icon={<Sparkles />} title={t("wrapped.empty.title", { year: data.year })} description={t("wrapped.empty.body")} />
      ) : (
        <div
          className="flex flex-col gap-3 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
          role="group"
          aria-roledescription="carousel"
          aria-label={t("wrapped.title")}
          tabIndex={0}
          onKeyDown={(event) => {
            if (event.key === "ArrowRight") go(1);
            if (event.key === "ArrowLeft") go(-1);
          }}
        >
          {index === 0 ? (
            <Slide tone={0} label={t("wrapped.position", { index: 1, total })}>
              <Sparkles className="size-10" aria-hidden />
              <p className="text-6xl font-bold tabular-nums sm:text-7xl">{data.year}</p>
              <p className="max-w-full break-words text-xl">{t("wrapped.intro", { name: data.name, brand: BRAND_NAME })}</p>
            </Slide>
          ) : card ? (
            <Slide tone={index} label={t("wrapped.position", { index: index + 1, total })}>
              <p className={cn("max-w-full break-words font-bold tabular-nums", valueSize(card.value))}>{card.value}</p>
              <p className="max-w-full break-words text-xl">{card.caption}</p>
            </Slide>
          ) : (
            <Slide tone={index} label={t("wrapped.position", { index: total, total })}>
              <h2 className="text-2xl font-bold">{t("wrapped.summary.title", { year: data.year })}</h2>
              <p className="max-w-full truncate text-lg" title={data.name}>
                <bdi>{data.name}</bdi>
              </p>
              <dl className="grid w-full max-w-sm grid-cols-1 gap-1.5 text-left">
                {wrappedSummary(data, t).lines.map((line) => (
                  <div key={line.label} className="flex items-baseline justify-between gap-3 rounded-md bg-white/15 px-3 py-1.5">
                    {/* One line each, like the saved picture: the label keeps its width, a long place name is cut (its slide shows it whole). */}
                    <dt className="shrink-0 text-sm">{line.label}</dt>
                    <dd className="min-w-0 truncate text-right font-semibold tabular-nums" title={line.value}>
                      {line.value}
                    </dd>
                  </div>
                ))}
              </dl>
              <Button variant="secondary" className="touch-manipulation select-none max-sm:h-11" disabled={saving} onClick={save}>
                <Download className="size-4" aria-hidden />
                <span className="ml-1.5">{t("wrapped.save")}</span>
              </Button>
            </Slide>
          )}

          <div className="flex items-center justify-between gap-2">
            <Button variant="outline" className="touch-manipulation select-none max-sm:h-11" disabled={index === 0} onClick={() => go(-1)}>
              <ChevronLeft className="size-4" aria-hidden />
              <span className="ml-1">{t("common.previous")}</span>
            </Button>
            <p className="text-sm tabular-nums text-text-muted" aria-live="polite">
              {t("wrapped.position", { index: index + 1, total })}
            </p>
            <Button variant="outline" className="touch-manipulation select-none max-sm:h-11" disabled={index >= total - 1} onClick={() => go(1)}>
              <span className="mr-1">{t("common.next")}</span>
              <ChevronRight className="size-4" aria-hidden />
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

export default function WrappedPage() {
  // One switch for the audience: lib/wrapped.ts WRAPPED_AUDIENCE.
  return (WRAPPED_AUDIENCE as string) === "everyone" ? (
    <RequireAuth>
      <Wrapped />
    </RequireAuth>
  ) : (
    <RequireRole role="owner">
      <Wrapped />
    </RequireRole>
  );
}
