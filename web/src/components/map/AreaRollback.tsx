/**
 * Area rollback (admins and the owner): remove what was painted in the
 * measured rectangle during a time window, by everyone or by one player.
 * Server: POST /admin/pixels/rollback/preview and /admin/pixels/rollback.
 *
 * The server keeps only the newest pixel of each spot, so the pixels that
 * were there before do not come back; the panel says so before the confirm.
 * The removed pixels go to the recycle bin as one batch, which undoes it.
 */
import { useState } from "react";
import { History } from "lucide-react";
import { toast } from "sonner";
import { api, ApiError } from "@/api";
import type { AreaPainter, Season } from "@/api/types";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useT, type TranslationKey } from "@/i18n";

const HOUR_MS = 3_600_000;
const WINDOWS: Array<{ key: TranslationKey; ms: number | null }> = [
  { key: "rollback.window.1h", ms: HOUR_MS },
  { key: "rollback.window.6h", ms: 6 * HOUR_MS },
  { key: "rollback.window.24h", ms: 24 * HOUR_MS },
  { key: "rollback.window.7d", ms: 7 * 24 * HOUR_MS },
  { key: "rollback.window.custom", ms: null },
];

// 16px text: a smaller field makes iOS zoom the page on focus.
const FIELD =
  "h-9 w-full min-w-0 rounded-md border border-border bg-surface px-2 text-base text-text focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50";

/** The value a datetime-local input takes for a time, in the viewer's zone. */
function localInput(time: number): string {
  const d = new Date(time - new Date(time).getTimezoneOffset() * 60_000);
  return d.toISOString().slice(0, 16);
}

interface Preview {
  key: string;
  from: string;
  to: string;
  painted: number;
  kept: number;
  max: number;
}

export function AreaRollback({
  season,
  boxes,
  painters,
  onDone,
}: {
  season: Season;
  /** The rectangle as server boxes (two across the antimeridian). */
  boxes: Array<[number, number, number, number]>;
  /** The painters of the rectangle, for the player choice. */
  painters: AreaPainter[];
  /** Called after pixels were removed. */
  onDone: () => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [windowIndex, setWindowIndex] = useState(0);
  const [customFrom, setCustomFrom] = useState(() => localInput(Date.now() - HOUR_MS));
  const [customTo, setCustomTo] = useState(() => localInput(Date.now()));
  const [userId, setUserId] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // A preview belongs to the inputs it was asked for; any change hides it.
  const key = `${JSON.stringify(boxes)}|${windowIndex}|${customFrom}|${customTo}|${userId}`;
  const shown = preview?.key === key ? preview : null;
  const custom = WINDOWS[windowIndex]!.ms === null;
  const player = userId === "" ? undefined : Number(userId);

  const range = (): { from: string; to: string } | null => {
    const ms = WINDOWS[windowIndex]!.ms;
    const now = Date.now();
    if (ms !== null) return { from: new Date(now - ms).toISOString(), to: new Date(now).toISOString() };
    const from = new Date(customFrom);
    const to = new Date(customTo);
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || from >= to) return null;
    return { from: from.toISOString(), to: to.toISOString() };
  };

  const fail = (caught: unknown, fallback: TranslationKey) =>
    setError(
      caught instanceof ApiError && caught.status === 400 ? caught.message
      : caught instanceof ApiError && caught.status === 403 ? t("rollback.forbidden")
      : t(fallback),
    );

  const runPreview = () => {
    const window = range();
    if (!window) {
      setError(t("rollback.badWindow"));
      return;
    }
    setError(null);
    setBusy(true);
    Promise.all(
      boxes.map(([x0, y0, x1, y1]) => api.previewAreaRollback(season, x0, y0, x1, y1, window.from, window.to, player)),
    )
      .then((answers) =>
        setPreview({
          key,
          ...window,
          painted: answers.reduce((sum, a) => sum + a.painted, 0),
          kept: answers.reduce((sum, a) => sum + a.kept, 0),
          max: answers[0]?.max ?? 0,
        }),
      )
      .catch((caught: unknown) => fail(caught, "rollback.previewFailed"))
      .finally(() => setBusy(false));
  };

  const run = () => {
    if (!shown) return;
    setBusy(true);
    let removedSome = false;
    // One request per box, in turn, with the window the preview counted.
    boxes
      .reduce<Promise<number>>(
        (total, [x0, y0, x1, y1]) =>
          total.then(async (sum) => {
            const { removed } = await api.rollbackArea(season, x0, y0, x1, y1, shown.from, shown.to, player);
            if (removed > 0) removedSome = true;
            return sum + removed;
          }),
        Promise.resolve(0),
      )
      .then((removed) => {
        toast.success(t("rollback.success", { count: removed, n: removed.toLocaleString() }));
        // The painter list is fetched again; a player who has no pixel left is not in it.
        setUserId("");
        setConfirmOpen(false);
        setPreview(null);
        if (removed > 0) onDone();
      })
      .catch((caught: unknown) => {
        setConfirmOpen(false);
        fail(caught, "rollback.failed");
        // The first box may have landed before the second failed.
        if (removedSome) {
          setPreview(null);
          setUserId("");
          onDone();
        }
      })
      .finally(() => setBusy(false));
  };

  if (!open) {
    return (
      <Button
        variant="outline"
        size="sm"
        className="w-full"
        onClick={() => {
          // Custom times start at the last hour before the panel opened.
          setCustomFrom(localInput(Date.now() - HOUR_MS));
          setCustomTo(localInput(Date.now()));
          setOpen(true);
        }}
      >
        <History className="size-4" aria-hidden />
        <span className="ml-1.5">{t("rollback.open")}</span>
      </Button>
    );
  }

  const tooMany = shown !== null && shown.painted > shown.max;
  const canRun = !!shown && shown.painted > 0 && !tooMany;

  return (
    <section aria-label={t("rollback.open")} className="space-y-2 border-t border-border pt-2">
      <h3 className="text-xs font-semibold text-text-muted">{t("rollback.open")}</h3>
      <div className="grid grid-cols-2 gap-2">
        <label className="flex min-w-0 flex-col gap-1 text-xs text-text-muted">
          {t("rollback.window")}
          <select
            className={FIELD}
            value={windowIndex}
            onChange={(e) => {
              setError(null);
              setWindowIndex(Number(e.target.value));
            }}
          >
            {WINDOWS.map((option, i) => (
              <option key={option.key} value={i}>
                {t(option.key)}
              </option>
            ))}
          </select>
        </label>
        <label className="flex min-w-0 flex-col gap-1 text-xs text-text-muted">
          {t("rollback.player")}
          <select className={FIELD} value={userId} onChange={(e) => {
              setError(null);
              setUserId(e.target.value);
            }}>
            <option value="">{t("rollback.player.all")}</option>
            {painters.map((painter) => (
              <option key={painter.userId} value={painter.userId}>
                {painter.name} #{painter.userId}
              </option>
            ))}
          </select>
        </label>
        {custom ? (
          // One column at every width: the panel is never wide enough for two date-time fields.
          <div className="col-span-2 grid grid-cols-1 gap-2">
            <label className="flex min-w-0 flex-col gap-1 text-xs text-text-muted">
              {t("rollback.from")}
              <input
                type="datetime-local"
                className={FIELD}
                value={customFrom}
                onChange={(e) => {
                  setError(null);
                  setCustomFrom(e.target.value);
                }}
              />
            </label>
            <label className="flex min-w-0 flex-col gap-1 text-xs text-text-muted">
              {t("rollback.to")}
              <input
                type="datetime-local"
                className={FIELD}
                value={customTo}
                onChange={(e) => {
                  setError(null);
                  setCustomTo(e.target.value);
                }}
              />
            </label>
          </div>
        ) : null}
      </div>

      {error ? (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : null}

      {/* Always there and of one height: the count arriving moves nothing. */}
      <div aria-live="polite" className="min-h-[5.75rem] space-y-1 rounded-md bg-surface-sunken p-2 text-xs">
        {shown ? (
          <>
            <p className="text-sm font-semibold tabular-nums">
              {t("rollback.preview.count", { count: shown.painted, n: shown.painted.toLocaleString() })}
            </p>
            {shown.kept > 0 ? <p>{t("rollback.preview.kept", { count: shown.kept, n: shown.kept.toLocaleString() })}</p> : null}
            {tooMany ? (
              <p className="text-danger">{t("rollback.preview.tooMany", { max: shown.max.toLocaleString() })}</p>
            ) : shown.painted > 0 ? (
              <p className="text-text-muted">{t("rollback.preview.limit")}</p>
            ) : null}
          </>
        ) : (
          <p className="text-text-muted">{t("rollback.preview.none")}</p>
        )}
      </div>

      {/* Two rows that keep their place: a second tap on "Count" never lands on "Remove". */}
      <Button variant="outline" size="sm" className="w-full" disabled={busy} onClick={runPreview}>
        {t(busy && !confirmOpen ? "rollback.counting" : shown ? "rollback.recount" : "rollback.preview")}
      </Button>
      <Button
        variant="destructive"
        size="sm"
        className="w-full"
        disabled={busy || !canRun}
        onClick={() => setConfirmOpen(true)}
      >
        {canRun && shown
          ? t("rollback.run", { count: shown.painted, n: shown.painted.toLocaleString() })
          : t("rollback.run.idle")}
      </Button>

      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        destructive
        busy={busy}
        title={t("rollback.confirm.title", { count: shown?.painted ?? 0, n: shown?.painted.toLocaleString() ?? "0" })}
        description={t("rollback.confirm.body")}
        confirmLabel={t("rollback.confirm.label")}
        cancelLabel={t("common.cancel")}
        onConfirm={run}
      />
    </section>
  );
}
