/**
 * `/archive`: the canvas as it was on an earlier date.
 * A full-screen, read-only map of one snapshot (map/ArchiveMapView) with one
 * control, the date slider. `?date=<snapshot id>` picks the snapshot; without
 * it the newest one shows. `?lat&lng&zoom` are owned by the map.
 */
import { useCallback, useEffect, useMemo, useState, type CSSProperties } from "react";
import { Link, useSearchParams } from "react-router";
import { ArrowLeft, History } from "lucide-react";
import { api, type ArchiveSnapshot } from "@/api";
import ArchiveMapView from "@/map/ArchiveMapView";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/state";
import { useT } from "@/i18n";

const PANEL = "rounded-xl border border-border bg-map-control-bg text-map-control-text shadow-panel";

/** The slider moves freely; the map follows once it rests this long. */
const SETTLE_MS = 200;

type Load =
  | { status: "loading" }
  | { status: "error" }
  | { status: "ready"; snapshots: ArchiveSnapshot[] };

// The time zone is named: a shared link shows another local time to another player.
const dateTime = new Intl.DateTimeFormat(undefined, {
  year: "numeric",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  timeZoneName: "short",
});
const dateOnly = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

export default function ArchivePage() {
  const t = useT();
  const [searchParams, setSearchParams] = useSearchParams();
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  /** Slider position while the player drags; null = follow the URL. */
  const [dragIndex, setDragIndex] = useState<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .getArchiveSnapshots()
      .then(({ snapshots }) => {
        if (!cancelled) setLoad({ status: "ready", snapshots });
      })
      .catch(() => {
        if (!cancelled) setLoad({ status: "error" });
      });
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  const retry = useCallback(() => {
    setLoad({ status: "loading" });
    setAttempt((n) => n + 1);
  }, []);

  const snapshots = load.status === "ready" ? load.snapshots : null;
  const dateParam = searchParams.get("date");
  // The snapshot the URL names, or the newest one.
  const urlIndex = useMemo(() => {
    if (!snapshots || snapshots.length === 0) return -1;
    const found = snapshots.findIndex((snapshot) => snapshot.id === dateParam);
    return found >= 0 ? found : snapshots.length - 1;
  }, [snapshots, dateParam]);

  // The slider rests: put the snapshot in the URL, which moves the map.
  useEffect(() => {
    if (dragIndex == null || !snapshots) return;
    const timer = window.setTimeout(() => {
      const id = snapshots[dragIndex]?.id;
      if (id) {
        setSearchParams(
          (previous) => {
            const params = new URLSearchParams(previous);
            params.set("date", id);
            return params;
          },
          { replace: true },
        );
      }
      setDragIndex(null);
    }, SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [dragIndex, snapshots, setSearchParams]);

  // Back to the live map at the same place.
  const liveSearch = useMemo(() => {
    const params = new URLSearchParams();
    for (const key of ["lat", "lng", "zoom"]) {
      const value = searchParams.get(key);
      if (value) params.set(key, value);
    }
    const query = params.toString();
    return query ? `?${query}` : "";
  }, [searchParams]);

  const index = dragIndex ?? urlIndex;
  const shown = snapshots && urlIndex >= 0 ? snapshots[urlIndex] : null;
  const labelled = snapshots && index >= 0 ? snapshots[index] : null;

  return (
    <div
      className="openplace-map bg-surface"
      style={{ position: "relative", width: "100%", height: "100dvh", overflow: "hidden" }}
    >
      {shown ? <ArchiveMapView snapshotId={shown.id} /> : null}

      <div
        className="pointer-events-none absolute inset-0 z-10 flex flex-col justify-between gap-2"
        style={{
          paddingTop: "max(0.75rem, env(safe-area-inset-top))",
          paddingRight: "max(0.75rem, env(safe-area-inset-right))",
          paddingBottom: "max(0.75rem, env(safe-area-inset-bottom))",
          paddingLeft: "max(0.75rem, env(safe-area-inset-left))",
        }}
      >
        <div className="flex items-start">
          <Link
            to={{ pathname: "/", search: liveSearch }}
            className={`${PANEL} pointer-events-auto flex h-11 items-center gap-2 px-3 text-sm font-medium sm:h-10 transition-colors hover:bg-surface-sunken`}
          >
            <ArrowLeft className="size-4" aria-hidden />
            {t("archive.live")}
          </Link>
        </div>

        {load.status === "loading" ? (
          <div className="flex flex-1 items-center justify-center">
            <LoadingState />
          </div>
        ) : null}
        {load.status === "error" ? (
          <div className="pointer-events-auto flex flex-1 items-center justify-center">
            <ErrorState onRetry={retry} />
          </div>
        ) : null}
        {snapshots && snapshots.length === 0 ? (
          <div className="flex flex-1 items-center justify-center">
            <EmptyState icon={<History />} title={t("archive.empty.title")} description={t("archive.empty.body")} />
          </div>
        ) : null}

        {snapshots && labelled ? (
          <div className={`${PANEL} pointer-events-auto mx-auto w-full max-w-xl px-4 py-3`}>
            <div className="flex items-baseline justify-between gap-3">
              <h1 className="text-sm font-medium text-text-muted">{t("archive.title")}</h1>
              <p className="min-w-0 truncate text-sm font-semibold tabular-nums" aria-live="polite">
                {dateTime.format(new Date(labelled.takenAt))}
              </p>
            </div>
            {snapshots.length > 1 ? (
              <>
                <input
                  type="range"
                  min={0}
                  max={snapshots.length - 1}
                  step={1}
                  value={index}
                  onChange={(event) => setDragIndex(Number(event.target.value))}
                  aria-label={t("archive.slider")}
                  aria-valuetext={dateTime.format(new Date(labelled.takenAt))}
                  className="archive-slider mt-1 block h-11 w-full cursor-pointer"
                  style={{ "--fill": `${(index / (snapshots.length - 1)) * 100}%` } as CSSProperties}
                />
                <div className="flex justify-between gap-3 text-xs text-text-muted">
                  <span>{dateOnly.format(new Date(snapshots[0].takenAt))}</span>
                  <span>{dateOnly.format(new Date(snapshots[snapshots.length - 1].takenAt))}</span>
                </div>
              </>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
