/**
 * The "Template" part of the alliance dialog: the one template an alliance
 * paints together, how far it is, and how many of its standing pixels each
 * member painted. Leaders choose it from their account templates, change it
 * and remove it; every member can put it on their own map.
 *
 * The numbers come from the server (GET /alliance/template), which counts
 * the canvas once a minute at most.
 */
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { MapPin } from "lucide-react";
import {
  api,
  type AllianceTemplateBoardRow,
  type AllianceTemplateInfo,
  type AllianceTemplateSummary,
  type AllianceTemplateView,
} from "@/api";
import { useMap } from "@/map";
import { onPaintEvent } from "@/map/paint-queue";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState, ErrorState } from "@/components/ui/state";
import { globalPixelToLngLat } from "@/game/coords";
import { useT } from "@/i18n";
import { formatRelativeTime } from "@/lib/format-time";
import { cn } from "@/lib/utils";
import { zoomToFit } from "@/templates/share";
import { useTemplates } from "@/templates/store";
import type { Template } from "@/templates/model";

/** The board is asked again after a paint, this often at most. */
export const ALLIANCE_TEMPLATE_REFRESH_MS = 60_000;

const ROW = "flex min-h-11 items-center gap-2.5 rounded-lg border border-border bg-surface-sunken px-3 py-1.5";
const PREVIEW = "flex shrink-0 items-center justify-center overflow-hidden rounded-md border border-border bg-surface-raised";

type LoadedView = Extract<AllianceTemplateView, { template: AllianceTemplateInfo }>;

/* The image of a template by its hash: asked once, shared by the preview and "Show on map". */
const images = new Map<string, Promise<string>>();
function templateImage(template: Pick<AllianceTemplateInfo, "imageHash" | "imageMime">): Promise<string> {
  let image = images.get(template.imageHash);
  if (!image) {
    image = api.getAllianceTemplateImage(template);
    images.set(template.imageHash, image);
    image.catch(() => images.delete(template.imageHash));
  }
  return image;
}

/** Test hook: forget the images held in the module. */
export function resetAllianceTemplateImages() {
  images.clear();
}

const samePlace = (a: Pick<Template, "gx" | "gy" | "w" | "h">, b: Pick<AllianceTemplateInfo, "gx" | "gy" | "w" | "h">) =>
  a.gx === b.gx && a.gy === b.gy && a.w === b.w && a.h === b.h;

const shareText = (percent: number) => percent.toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 });

function SectionSkeleton() {
  const t = useT();
  return (
    <div className="space-y-3" aria-label={t("common.loading")}>
      <div className="space-y-3 rounded-lg border border-border bg-surface-sunken p-3">
        <div className="flex items-start gap-3">
          <Skeleton className="size-16 shrink-0" />
          <div className="min-w-0 flex-1 space-y-2">
            <Skeleton className="h-4 w-2/3" />
            <Skeleton className="h-3 w-1/3" />
            <Skeleton className="h-3 w-1/2" />
          </div>
        </div>
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-2 w-full" />
        <Skeleton className="h-8 w-32 max-sm:h-11" />
      </div>
      <Skeleton className="h-4 w-28" />
      <div className="space-y-1">
        {Array.from({ length: 4 }, (_, i) => (
          <Skeleton key={i} className="h-11 w-full" />
        ))}
      </div>
    </div>
  );
}

function BoardRow({ row, rank, mine }: { row: AllianceTemplateBoardRow; rank: number; mine: boolean }) {
  const t = useT();
  return (
    <li className={cn(ROW, mine && "border-primary/60 bg-primary/10")} aria-current={mine ? "true" : undefined}>
      <span className="min-w-7 shrink-0 text-center text-sm font-semibold tabular-nums text-text-muted" aria-label={t("lb.rank", { rank })}>
        {rank}
      </span>
      <Avatar className="size-7">
        {row.picture ? <AvatarImage src={row.picture} alt="" /> : null}
        <AvatarFallback className="text-xs font-semibold" aria-hidden>
          {[...row.name][0]?.toUpperCase() ?? "?"}
        </AvatarFallback>
      </Avatar>
      <span dir="auto" className="min-w-0 flex-1 text-left text-sm font-medium [overflow-wrap:anywhere]">
        {row.name}
      </span>
      <span className="shrink-0 text-right tabular-nums">
        <span className="block text-sm font-semibold">{t("common.pixelCount", { count: row.pixels.toLocaleString() })}</span>
        <span className="block text-xs text-text-muted">{t("tpl.percent", { percent: shareText(row.percent) })}</span>
      </span>
    </li>
  );
}

function Board({ view, myId }: { view: LoadedView; myId: number }) {
  const t = useT();
  const { board, me, others, progress } = view;
  return (
    <section aria-label={t("alliance.tpl.board")} className="space-y-2">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-text-muted">{t("alliance.tpl.board")}</h3>
      {board.length === 0 && !me && others === 0 ? (
        <EmptyState title={t("alliance.tpl.board.empty")} />
      ) : (
        <ol className="space-y-1">
          {board.map((row, i) => (
            <BoardRow key={row.userId} row={row} rank={i + 1} mine={row.userId === myId} />
          ))}
          {me ? <BoardRow row={me} rank={me.rank} mine /> : null}
          {others > 0 ? (
            <li className={cn(ROW, "text-text-muted")}>
              <span className="min-w-0 flex-1 pl-[2.375rem] text-left text-sm [overflow-wrap:anywhere]">{t("alliance.tpl.others")}</span>
              <span className="shrink-0 text-right tabular-nums">
                <span className="block text-sm">{t("common.pixelCount", { count: others.toLocaleString() })}</span>
                <span className="block text-xs">
                  {t("tpl.percent", { percent: shareText(progress.total > 0 ? Math.floor((others / progress.total) * 1000) / 10 : 0) })}
                </span>
              </span>
            </li>
          ) : null}
        </ol>
      )}
    </section>
  );
}

function Picker({ myId, busy, onPick, onCancel }: { myId: number; busy: boolean; onPick: (template: Template) => void; onCancel: () => void }) {
  const t = useT();
  const templates = useTemplates((s) => s.templates);
  // Only templates saved to the account can be copied by the server.
  const own = templates.filter((template) => template.remoteId != null && template.owner === myId);
  return (
    <section aria-label={t("alliance.tpl.choose.title")} className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-text-muted">{t("alliance.tpl.choose.title")}</h3>
        <Button variant="outline" size="sm" className="max-sm:h-11" onClick={onCancel} disabled={busy}>
          {t("common.cancel")}
        </Button>
      </div>
      {own.length === 0 ? (
        <p className="text-sm text-text-muted">{t("alliance.tpl.choose.empty")}</p>
      ) : (
        <ul className="space-y-1">
          {own.map((template) => (
            <li key={template.id}>
              <button
                type="button"
                disabled={busy}
                onClick={() => onPick(template)}
                aria-label={t("alliance.tpl.choose.pick", { name: template.name })}
                className="flex min-h-11 w-full items-center gap-2.5 rounded-lg border border-border bg-surface-sunken p-2 text-left outline-none touch-manipulation transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50 active:bg-surface-raised disabled:opacity-50 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-raised"
              >
                <span className={cn(PREVIEW, "size-11")}>
                  <img src={template.image} alt="" width={44} height={44} className="size-full object-contain [image-rendering:pixelated]" draggable={false} />
                </span>
                <span className="min-w-0 flex-1">
                  <span dir="auto" className="block text-sm font-medium [overflow-wrap:anywhere]">
                    {template.name}
                  </span>
                  <span className="block text-xs tabular-nums text-text-muted">
                    {t("tpl.size", { w: template.w.toLocaleString(), h: template.h.toLocaleString() })}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function AllianceTemplateSection({
  summary,
  leader,
  myId,
  close,
  onChanged,
}: {
  /** What the alliance view says: a template is set, or not. */
  summary: AllianceTemplateSummary | undefined;
  leader: boolean;
  myId: number;
  close: () => void;
  /** The template was set or removed: the alliance view is stale. */
  onChanged: () => void;
}) {
  const t = useT();
  const { flyTo } = useMap();
  // What this section did itself (set, removed) is known before the alliance view is read again.
  const [override, setOverride] = useState<boolean | null>(null);
  const hasTemplate = override ?? summary != null;
  const [view, setView] = useState<AllianceTemplateView | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [image, setImage] = useState<{ hash: string; url: string } | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [removeOpen, setRemoveOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const loadedAt = useRef(0);

  useEffect(() => {
    if (!hasTemplate) return;
    let stale = false;
    loadedAt.current = Date.now();
    api
      .getAllianceTemplate()
      .then((next) => {
        if (stale) return;
        setView(next);
        setFailed(false);
      })
      .catch(() => {
        if (!stale) setFailed(true);
      });
    return () => {
      stale = true;
    };
  }, [hasTemplate, attempt]);

  const template = hasTemplate && view?.template ? view.template : null;
  const imageHash = template?.imageHash;
  const imageMime = template?.imageMime;
  useEffect(() => {
    if (!imageHash || !imageMime) return;
    let stale = false;
    templateImage({ imageHash, imageMime })
      .then((url) => {
        if (!stale) setImage({ hash: imageHash, url });
      })
      .catch(() => {});
    return () => {
      stale = true;
    };
  }, [imageHash, imageMime]);

  // My paint may have changed the count: ask again, once a minute at most.
  useEffect(() => {
    if (!hasTemplate) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const off = onPaintEvent((event) => {
      if (event !== "committed" || timer) return;
      timer = setTimeout(
        () => {
          timer = null;
          setAttempt((n) => n + 1);
        },
        Math.max(0, loadedAt.current + ALLIANCE_TEMPLATE_REFRESH_MS - Date.now()),
      );
    });
    return () => {
      off();
      if (timer) clearTimeout(timer);
    };
  }, [hasTemplate]);

  const pick = (source: Template) => {
    if (source.remoteId == null) return;
    setBusy(true);
    api
      .setAllianceTemplate(source.remoteId)
      .then(() => {
        toast.success(t("alliance.tpl.set.done"));
        setChoosing(false);
        setView(null);
        setOverride(true);
        setAttempt((n) => n + 1);
        onChanged();
      })
      .catch(() => toast.error(t("alliance.error.action")))
      .finally(() => setBusy(false));
  };

  const remove = () => {
    setBusy(true);
    api
      .removeAllianceTemplate()
      .then(() => {
        toast.success(t("alliance.tpl.remove.done"));
        setRemoveOpen(false);
        setView(null);
        setOverride(false);
        onChanged();
      })
      .catch(() => toast.error(t("alliance.error.action")))
      .finally(() => setBusy(false));
  };

  const showOnMap = async () => {
    if (!template) return;
    setBusy(true);
    try {
      const store = useTemplates.getState();
      // Already in my list (my own account copy, or added before): only made visible.
      let mine = store.templates.find((entry) => samePlace(entry, template) && entry.remoteImageHash === template.imageHash);
      if (!mine) {
        const url = await templateImage(template);
        mine =
          useTemplates.getState().templates.find((entry) => samePlace(entry, template) && entry.image === url) ??
          store.add({
            name: template.name,
            image: url,
            naturalW: template.naturalW,
            naturalH: template.naturalH,
            gx: template.gx,
            gy: template.gy,
            w: template.w,
            h: template.h,
            locked: true,
            visible: true,
          });
      }
      if (!mine.visible) store.update(mine.id, { visible: true });
      flyTo(globalPixelToLngLat(template.gx + template.w / 2, template.gy + template.h / 2), zoomToFit(template.w, template.h));
      close();
    } catch {
      toast.error(t("alliance.tpl.error.image"));
    } finally {
      setBusy(false);
    }
  };

  if (choosing) return <Picker myId={myId} busy={busy} onPick={pick} onCancel={() => setChoosing(false)} />;

  if (!hasTemplate || (view != null && !view.template)) {
    return (
      <EmptyState
        title={t("alliance.tpl.none")}
        action={leader ? <Button className="max-sm:h-11" onClick={() => setChoosing(true)}>{t("alliance.tpl.choose")}</Button> : undefined}
      />
    );
  }
  if (failed && view == null) {
    return <ErrorState description={t("alliance.tpl.error")} onRetry={() => setAttempt((n) => n + 1)} retryLabel={t("common.retry")} />;
  }
  if (view == null || !view.template) return <SectionSkeleton />;

  const { progress } = view;
  const info = view.template;
  return (
    <div className="space-y-3">
      <div className="space-y-3 rounded-lg border border-border bg-surface-sunken p-3">
        <div className="flex items-start gap-3">
          <span className={cn(PREVIEW, "size-16")}>
            {image?.hash === info.imageHash ? (
              <img src={image.url} alt="" width={64} height={64} className="size-full object-contain [image-rendering:pixelated]" draggable={false} />
            ) : (
              <Skeleton className="size-full rounded-none" />
            )}
          </span>
          <div className="min-w-0 flex-1 space-y-0.5">
            <p dir="auto" className="text-sm font-semibold [overflow-wrap:anywhere]">
              {info.name}
            </p>
            <p className="text-xs tabular-nums text-text-muted">{t("tpl.size", { w: info.w.toLocaleString(), h: info.h.toLocaleString() })}</p>
            <p className="text-xs text-text-muted [overflow-wrap:anywhere]">
              {t("alliance.tpl.setBy", { name: info.setBy.name, when: formatRelativeTime(new Date(info.setAt)) })}
            </p>
          </div>
        </div>
        <div className="space-y-1.5">
          <div className="flex items-baseline justify-between gap-2 text-sm tabular-nums">
            <span className="min-w-0 text-text-muted [overflow-wrap:anywhere]">
              {t("alliance.tpl.count", { correct: progress.correct.toLocaleString(), total: progress.total.toLocaleString() })}
            </span>
            <span className="shrink-0 font-semibold">{t("tpl.percent", { percent: progress.percent })}</span>
          </div>
          <div
            role="progressbar"
            aria-label={t("tpl.progress", { name: info.name, percent: progress.percent })}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progress.percent}
            className="h-2 overflow-hidden rounded-full bg-text-muted/30"
          >
            <div
              className={cn("h-full origin-left rounded-full transition-transform duration-300 ease-out", progress.percent === 100 ? "bg-success" : "bg-primary")}
              style={{ transform: `scaleX(${progress.percent / 100})` }}
            />
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" className="max-sm:h-11" onClick={() => void showOnMap()} disabled={busy}>
            <MapPin className="size-4" aria-hidden />
            {t("alliance.tpl.show")}
          </Button>
          {leader ? (
            <>
              <Button variant="outline" size="sm" className="max-sm:h-11" onClick={() => setChoosing(true)} disabled={busy}>
                {t("alliance.tpl.change")}
              </Button>
              <Button variant="outline" size="sm" className="text-danger max-sm:h-11" onClick={() => setRemoveOpen(true)} disabled={busy}>
                {t("alliance.tpl.remove")}
              </Button>
            </>
          ) : null}
        </div>
      </div>

      <Board view={view} myId={myId} />

      <ConfirmDialog
        open={removeOpen}
        onOpenChange={setRemoveOpen}
        title={t("alliance.tpl.remove.title")}
        description={t("alliance.tpl.remove.body")}
        confirmLabel={t("alliance.tpl.remove")}
        destructive
        busy={busy}
        onConfirm={remove}
      />
    </div>
  );
}
