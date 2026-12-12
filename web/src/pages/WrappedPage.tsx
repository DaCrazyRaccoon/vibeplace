/**
 * `/wrapped`: the player's year as a story (components/wrapped), a few
 * slides of grouped numbers, and a summary that can be saved as a picture.
 *
 * Audience: lib/wrapped.ts WRAPPED_AUDIENCE (the owner only, for now). The
 * server has the same switch and answers 404 to everyone else.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { ChevronLeft, ChevronRight, Sparkles } from "lucide-react";
import { api, type WrappedYear } from "@/api";
import { RequireAuth, RequireRole } from "@/components/guards";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState, ErrorState } from "@/components/ui/state";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useT } from "@/i18n";
import { useLatestRequest } from "@/lib/use-latest-request";
import { WRAPPED_AUDIENCE } from "@/lib/wrapped";
import { wrappedSlides, wrappedSummary } from "@/lib/wrapped-cards";
import { saveWrappedSummary } from "@/lib/wrapped-image";
import { cn } from "@/lib/utils";
import { STAGE_HEIGHT, WrappedStory } from "@/components/wrapped/WrappedStory";

/** Server services/wrapped.ts WRAPPED_FIRST_YEAR. */
const FIRST_YEAR = 2025;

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

  const slides = useMemo(() => (data ? wrappedSlides(data, t) : []), [data, t]);
  // Intro, the slides, then the summary.
  const total = slides.length + 2;
  const summary = useMemo(() => (data ? wrappedSummary(data, t) : null), [data, t]);
  const go = (step: number) => setIndex((i) => Math.min(total - 1, Math.max(0, i + step)));

  const save = () => {
    if (!data) return;
    setSaving(true);
    saveWrappedSummary(summary ?? wrappedSummary(data, t), `recap-${data.year}.png`)
      .then((ok) => (ok ? toast.success(t("wrapped.saved")) : toast.error(t("wrapped.saveFailed"))))
      .catch(() => toast.error(t("wrapped.saveFailed")))
      .finally(() => setSaving(false));
  };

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
        <Skeleton className={cn("mx-auto w-full max-w-[26rem] rounded-3xl", STAGE_HEIGHT)} aria-label={t("wrapped.loading")} role="status" />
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
          <WrappedStory data={data} slides={slides} summary={summary!} index={index} onIndex={setIndex} saving={saving} onSave={save} />

          <div className="mx-auto flex w-full max-w-[26rem] items-center justify-between gap-2">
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
