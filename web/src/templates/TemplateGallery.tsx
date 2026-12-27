/**
 * The template gallery: templates players published for everyone. Opened
 * from the Templates panel.
 *
 * Browse: a search field, a sort choice and a grid of cards; a card opens
 * the entry, which can be added to the player's own templates (at the place
 * its maker set), reported, deleted by its author or taken down by staff.
 * Mine: publish one of the account's templates and manage what is published.
 */
import { useCallback, useEffect, useState } from "react";
import { ArrowLeft, Flag, ImageOff, Images, Loader2, MapPin, Plus, Search, Trash2, Upload } from "lucide-react";
import { Link } from "react-router";
import { toast } from "sonner";
import { api } from "@/api";
import { ApiError, type GalleryEntry, type GalleryLimits, type GallerySort } from "@/api/types";
import { LinkNotice, showedLinkRefusal, useSocialNeedsLink } from "@/components/account/social-link";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { CopyValue } from "@/components/ui/copy-value";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState, ErrorState } from "@/components/ui/state";
import { StatusBadge } from "@/components/ui/status-badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { globalPixelToLngLat } from "@/game/coords";
import { useT, type TranslationKey } from "@/i18n";
import { roleSatisfies } from "@/lib/roles";
import { cn } from "@/lib/utils";
import { profilePath } from "@/lib/social-links";
import { useLatestRequest } from "@/lib/use-latest-request";
import { useMap } from "@/map";
import { useAuthStore } from "@/stores/auth";
import { isAllianceTemplate } from "./alliance-sync";
import { addGalleryTemplate, parseGalleryTags, useGallery } from "./gallery";
import { positionText } from "./model";
import { zoomToFit } from "./share";
import { useTemplates } from "./store";

export const GALLERY_SEARCH_DELAY_MS = 300;
const SKELETON_CARDS = 6;
const GRID = "grid grid-cols-2 gap-3 sm:grid-cols-3";
const PICTURE_BOX = "flex aspect-square w-full items-center justify-center overflow-hidden rounded-md border border-border bg-surface-sunken p-2";
// Fills its box: pixel art is small, and at its own size a 16 px template is a speck.
const PICTURE = "size-full object-contain [image-rendering:pixelated]";

/** The server's fallback limits, shown until the first answer. */
const DEFAULT_LIMITS: GalleryLimits = { maxEntries: 10, minAccountAgeHours: 24, minPixels: 500, titleMin: 3, titleMax: 40, descriptionMax: 200, maxTags: 5, tagMin: 2, tagMax: 16 };

type Load<T> = { kind: "loading" } | { kind: "error" } | { kind: "ready"; value: T };

interface Page {
  entries: GalleryEntry[];
  nextBefore: number | null;
  nextOffset: number | null;
}

const COMPACT_FROM = 10_000;
const compactCount = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });

/** Size and times added. `compact` (a card, a row) shortens a large count so the line is never cut. */
function Meta({ entry, compact = false }: { entry: GalleryEntry; compact?: boolean }) {
  const t = useT();
  const size = t("tpl.size", { w: entry.width.toLocaleString(), h: entry.height.toLocaleString() });
  const full = t("gallery.imports", { count: entry.imports.toLocaleString() });
  const short = compact && entry.imports >= COMPACT_FROM;
  return (
    <p className={(compact ? "truncate" : "break-words") + " text-xs tabular-nums text-text-muted"} title={short ? full : undefined}>
      {size}
      {" · "}
      {short ? t("gallery.imports", { count: compactCount.format(entry.imports) }) : full}
    </p>
  );
}

/** A gallery picture, or a quiet mark in its place when the file does not load. */
function Picture({ src, className }: { src: string; className?: string }) {
  const [failed, setFailed] = useState<string | null>(null);
  if (failed === src) return <ImageOff className="size-5 text-text-muted" aria-hidden />;
  return <img src={src} alt="" loading="lazy" decoding="async" draggable={false} onError={() => setFailed(src)} className={cn(PICTURE, className)} />;
}

/** Where the template sits, shown and copied like the pixel panel's coordinates. */
function PlaceValue({ gx, gy }: { gx: number; gy: number }) {
  const t = useT();
  const text = positionText(gx, gy);
  const [tileX = 0, tileY = 0, x = 0, y = 0] = (text.match(/\d+/g) ?? []).map(Number);
  return (
    <CopyValue
      value={text}
      label={t("pixel.copy")}
      copiedMessage={t("pixel.copied")}
      spoken={t("pixel.coords", { tileX, tileY, x, y })}
      icon={<MapPin className="size-3.5 shrink-0 text-primary" aria-hidden />}
      className="w-fit max-w-full text-xs font-semibold tabular-nums max-sm:min-h-11"
    />
  );
}

function AuthorLink({ entry, onNavigate }: { entry: GalleryEntry; onNavigate: () => void }) {
  return (
    <Link
      to={profilePath(entry.author.id)}
      onClick={onNavigate}
      className="block min-w-0 truncate text-xs font-medium text-primary underline-offset-4 hover:underline max-sm:-my-1.5 max-sm:py-3"
      title={entry.author.name}
    >
      {entry.author.name}
    </Link>
  );
}

function Card({ entry, onOpen, onNavigate }: { entry: GalleryEntry; onOpen: () => void; onNavigate: () => void }) {
  return (
    <li className="min-w-0">
      <button
        type="button"
        onClick={onOpen}
        className="block w-full min-w-0 touch-manipulation select-none rounded-md text-left outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 transition-opacity duration-150 ease-out [@media(hover:hover)_and_(pointer:fine)]:hover:opacity-90"
      >
        <span className={PICTURE_BOX}>
          <Picture src={api.galleryImageUrl(entry, "thumb")} />
        </span>
        <span dir="auto" className="mt-1.5 block truncate text-sm font-medium" title={entry.title}>
          {entry.title}
        </span>
      </button>
      <AuthorLink entry={entry} onNavigate={onNavigate} />
      <Meta entry={entry} compact />
    </li>
  );
}

/** The grid while it loads: cards of the size the real ones have. */
function SkeletonGrid() {
  const t = useT();
  return (
    <ul className={GRID} role="status" aria-label={t("common.loading")}>
      {Array.from({ length: SKELETON_CARDS }, (_, i) => (
        <li key={i} className="min-w-0">
          <Skeleton className="aspect-square w-full" />
          <Skeleton className="mt-1.5 h-5 w-3/4" />
          <Skeleton className="mt-1 h-4 w-1/2" />
          <Skeleton className="mt-1 h-4 w-2/3" />
        </li>
      ))}
    </ul>
  );
}

function Browse({ onOpen, onNavigate, reloadKey }: { onOpen: (entry: GalleryEntry) => void; onNavigate: () => void; reloadKey: number }) {
  const t = useT();
  const [text, setText] = useState("");
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<GallerySort>("new");
  const [load, setLoad] = useState<Load<Page>>({ kind: "loading" });
  const [more, setMore] = useState(false);
  const [retry, setRetry] = useState(0);
  const latest = useLatestRequest();

  // The search runs a moment after the last key.
  useEffect(() => {
    const timer = window.setTimeout(() => setQ(text.trim()), GALLERY_SEARCH_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [text]);

  useEffect(() => {
    latest.run(
      api.getGallery({ q: q || undefined, sort }),
      (page) => setLoad({ kind: "ready", value: page }),
      () => setLoad({ kind: "error" }),
    );
    return () => latest.cancel();
  }, [latest, q, sort, retry, reloadKey]);

  const restart = (change: () => void) => {
    setLoad({ kind: "loading" });
    change();
  };

  const loadMore = () => {
    if (load.kind !== "ready") return;
    const page = load.value;
    setMore(true);
    latest.run(
      api.getGallery({ q: q || undefined, sort, before: page.nextBefore ?? undefined, offset: page.nextOffset ?? undefined }),
      (next) => {
        setMore(false);
        setLoad({ kind: "ready", value: { ...next, entries: [...page.entries, ...next.entries] } });
      },
      () => {
        setMore(false);
        toast.error(t("gallery.error"));
      },
    );
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-0 flex-1 basis-48">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-text-muted" aria-hidden />
          <Input
            type="search"
            enterKeyHint="search"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            value={text}
            maxLength={40}
            onChange={(event) => {
              const value = event.target.value;
              if (value.trim() !== q) setLoad({ kind: "loading" });
              setText(value);
            }}
            aria-label={t("gallery.search")}
            placeholder={t("gallery.search")}
            className="pl-8 max-sm:h-11"
          />
        </div>
        <ToggleGroup
          type="single"
          variant="outline"
          value={sort}
          onValueChange={(value) => {
            if (value && value !== sort) restart(() => setSort(value as GallerySort));
          }}
          aria-label={t("gallery.sort")}
        >
          <ToggleGroupItem value="new" className="max-sm:h-11">
            {t("gallery.sort.new")}
          </ToggleGroupItem>
          <ToggleGroupItem value="popular" className="max-sm:h-11">
            {t("gallery.sort.popular")}
          </ToggleGroupItem>
        </ToggleGroup>
      </div>

      {load.kind === "loading" ? (
        <SkeletonGrid />
      ) : load.kind === "error" ? (
        <ErrorState description={t("gallery.error")} onRetry={() => restart(() => setRetry((n) => n + 1))} />
      ) : load.value.entries.length === 0 ? (
        <EmptyState icon={<Images className="size-6" aria-hidden />} title={t(q ? "gallery.empty.search" : "gallery.empty")} />
      ) : (
        <>
          <ul className={GRID} aria-label={t("gallery.title")}>
            {load.value.entries.map((entry) => (
              <Card key={entry.id} entry={entry} onOpen={() => onOpen(entry)} onNavigate={onNavigate} />
            ))}
          </ul>
          {load.value.nextBefore != null || load.value.nextOffset != null ? (
            <Button variant="outline" className="w-full max-sm:h-11" disabled={more} onClick={loadMore}>
              {more ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
              {t("gallery.more")}
            </Button>
          ) : null}
        </>
      )}
    </div>
  );
}

type Ask = "report" | "delete" | "remove" | null;

function Detail({ entry, onBack, onGone, onAdded, onNavigate }: { entry: GalleryEntry; onBack: () => void; onGone: () => void; onAdded: () => void; onNavigate: () => void }) {
  const t = useT();
  const { flyTo } = useMap();
  const user = useAuthStore((s) => s.user);
  const [adding, setAdding] = useState(false);
  const [ask, setAsk] = useState<Ask>(null);
  const [busy, setBusy] = useState(false);
  const own = user?.id === entry.author.id;
  const staff = !!user && roleSatisfies(user.role, "moderator");

  const add = () => {
    setAdding(true);
    addGalleryTemplate(entry)
      .then((template) => {
        // The count is the gallery's business: adding works without it.
        if (user) api.importGalleryTemplate(entry.id).catch(() => {});
        toast.success(t("tpl.import.done", { name: template.name }));
        onAdded();
        flyTo(globalPixelToLngLat(template.gx + template.w / 2, template.gy + template.h / 2), zoomToFit(template.w, template.h));
        const templates = useTemplates.getState();
        templates.setExpanded(template.id);
        templates.setPanelOpen(true);
      })
      .catch(() => toast.error(t("gallery.add.error")))
      .finally(() => setAdding(false));
  };

  const confirm = () => {
    if (!ask) return;
    const report = ask === "report";
    setBusy(true);
    (report ? api.reportGalleryTemplate(entry.id) : api.deleteGalleryTemplate(entry.id))
      .then(() => {
        toast.success(t(report ? "gallery.report.done" : ask === "remove" ? "gallery.remove.done" : "gallery.delete.done"));
        setAsk(null);
        if (!report) onGone();
      })
      .catch((error: unknown) => {
        const status = error instanceof ApiError ? error.status : 0;
        toast.error(t(report ? (status === 409 ? "gallery.report.open" : status === 429 ? "gallery.report.limit" : "gallery.report.error") : "gallery.delete.error"));
      })
      .finally(() => setBusy(false));
  };

  const ASK_TEXT: Record<Exclude<Ask, null>, { title: TranslationKey; body: TranslationKey; confirm: TranslationKey }> = {
    report: { title: "gallery.report.title", body: "gallery.report.body", confirm: "gallery.report" },
    delete: { title: "gallery.delete.title", body: "gallery.delete.body", confirm: "common.delete" },
    remove: { title: "gallery.remove.title", body: "gallery.remove.body", confirm: "gallery.remove" },
  };

  return (
    <div className="space-y-3">
      <Button variant="ghost" size="sm" className="-ml-2 max-sm:h-11" onClick={onBack}>
        <ArrowLeft className="size-4" aria-hidden />
        {t("common.back")}
      </Button>
      <div className="flex flex-col gap-3 sm:flex-row">
        {/* Lower on a phone: the actions stay in view without scrolling. */}
        <div className={PICTURE_BOX + " max-sm:aspect-[3/2] sm:w-56 sm:shrink-0 sm:self-start"}>
          <Picture src={api.galleryImageUrl(entry, "image")} />
        </div>
        <div className="min-w-0 flex-1 space-y-2">
          <h3 dir="auto" className="break-words text-base font-semibold [overflow-wrap:anywhere]">{entry.title}</h3>
          <AuthorLink entry={entry} onNavigate={onNavigate} />
          {entry.description ? <p dir="auto" className="break-words text-sm [overflow-wrap:anywhere]">{entry.description}</p> : null}
          {entry.tags.length > 0 ? (
            <ul className="flex flex-wrap gap-1.5" aria-label={t("gallery.tags")}>
              {entry.tags.map((tag) => (
                <li key={tag} className="rounded-full bg-surface-sunken px-2 py-0.5 text-xs text-text-muted">
                  {tag}
                </li>
              ))}
            </ul>
          ) : null}
          <Meta entry={entry} />
          <PlaceValue gx={entry.gx} gy={entry.gy} />
          <div className="flex flex-wrap gap-2 pt-1">
            <Button className="max-sm:h-11 max-sm:w-full" disabled={adding} onClick={add}>
              {adding ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Plus className="size-4" aria-hidden />}
              {t("gallery.add")}
            </Button>
            {own ? (
              <Button variant="outline" className="max-sm:h-11" onClick={() => setAsk("delete")}>
                <Trash2 className="size-4" aria-hidden />
                {t("common.delete")}
              </Button>
            ) : user ? (
              <>
                <Button variant="outline" className="max-sm:h-11" onClick={() => setAsk("report")}>
                  <Flag className="size-4" aria-hidden />
                  {t("gallery.report")}
                </Button>
                {staff ? (
                  <Button variant="outline" className="text-danger max-sm:h-11" onClick={() => setAsk("remove")}>
                    <Trash2 className="size-4" aria-hidden />
                    {t("gallery.remove")}
                  </Button>
                ) : null}
              </>
            ) : null}
          </div>
        </div>
      </div>
      {ask ? (
        <ConfirmDialog
          open
          onOpenChange={(next) => !next && setAsk(null)}
          destructive={ask !== "report"}
          busy={busy}
          title={t(ASK_TEXT[ask].title)}
          description={t(ASK_TEXT[ask].body, { name: entry.title })}
          confirmLabel={t(ASK_TEXT[ask].confirm)}
          onConfirm={confirm}
        />
      ) : null}
    </div>
  );
}

const PUBLISH_ERRORS: Record<number, TranslationKey> = {
  400: "gallery.publish.error.fields",
  403: "gallery.publish.error.account",
  409: "gallery.publish.error.full",
  413: "gallery.publish.error.large",
  429: "gallery.publish.error.limit",
};

function Mine({ onChanged }: { onChanged: () => void }) {
  const t = useT();
  const templates = useTemplates((s) => s.templates);
  /** Only a template the account holds, as it is now, can be published. */
  const publishable = templates.filter((template) => template.remoteId != null && !template.dirty && !isAllianceTemplate(template));
  const [load, setLoad] = useState<Load<GalleryEntry[]>>({ kind: "loading" });
  const [limits, setLimits] = useState(DEFAULT_LIMITS);
  const [reload, setReload] = useState(0);
  const [templateId, setTemplateId] = useState("");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [tags, setTags] = useState("");
  const [publishing, setPublishing] = useState(false);
  const [deleting, setDeleting] = useState<GalleryEntry | null>(null);
  const [busy, setBusy] = useState(false);
  const latest = useLatestRequest();

  useEffect(() => {
    latest.run(
      api.getMyGallery(),
      (answer) => {
        setLimits(answer.limits);
        setLoad({ kind: "ready", value: answer.entries });
      },
      () => setLoad({ kind: "error" }),
    );
    return () => latest.cancel();
  }, [latest, reload]);

  const refetch = () => {
    setReload((n) => n + 1);
    onChanged();
  };

  const chosen = publishable.find((template) => template.id === templateId) ?? null;
  const cleanTitle = title.trim();
  const tagList = parseGalleryTags(tags);
  const titleOk = [...cleanTitle].length >= limits.titleMin;
  const tagsOk = tagList.length <= limits.maxTags && tagList.every((tag) => [...tag].length >= limits.tagMin && [...tag].length <= limits.tagMax && /^[\p{L}\p{N}-]+$/u.test(tag));

  const needsLink = useSocialNeedsLink();
  const publish = () => {
    if (!chosen || chosen.remoteId == null) return;
    setPublishing(true);
    api
      .publishGalleryTemplate({ templateId: chosen.remoteId, title: cleanTitle, description: description.trim(), tags: tagList })
      .then(() => {
        toast.success(t("gallery.publish.done"));
        setTemplateId("");
        setTitle("");
        setDescription("");
        setTags("");
        refetch();
      })
      .catch((error: unknown) => {
        if (showedLinkRefusal(error)) return;
        const key = error instanceof ApiError ? PUBLISH_ERRORS[error.status] : undefined;
        toast.error(t(key ?? "gallery.publish.error", { max: limits.maxEntries, hours: limits.minAccountAgeHours, pixels: limits.minPixels.toLocaleString() }));
      })
      .finally(() => setPublishing(false));
  };

  const remove = () => {
    if (!deleting) return;
    setBusy(true);
    api
      .deleteGalleryTemplate(deleting.id)
      .then(() => {
        toast.success(t("gallery.delete.done"));
        setDeleting(null);
        refetch();
      })
      .catch(() => toast.error(t("gallery.delete.error")))
      .finally(() => setBusy(false));
  };

  const FIELD = "block text-xs font-medium text-text-muted";
  return (
    <div className="space-y-4">
      <form
        className="space-y-2 rounded-lg border border-border p-3"
        aria-label={t("gallery.publish.title")}
        onSubmit={(event) => {
          event.preventDefault();
          publish();
        }}
      >
        <h3 className="text-sm font-semibold">{t("gallery.publish.title")}</h3>
        {needsLink ? (
          <LinkNotice text="linking.social.publish" />
        ) : publishable.length === 0 ? (
          <p className="text-sm text-text-muted">{t("gallery.publish.none")}</p>
        ) : (
          <>
            <div className="flex items-center gap-3">
              <div className="flex size-16 shrink-0 items-center justify-center overflow-hidden rounded-md border border-border bg-surface-sunken p-1">
                {chosen ? <img src={chosen.image} alt="" className={PICTURE} /> : <Images className="size-5 text-text-muted" aria-hidden />}
              </div>
              <label className={FIELD + " min-w-0 flex-1"}>
                {t("gallery.publish.template")}
                <select
                  aria-label={t("gallery.publish.template")}
                  value={templateId}
                  onChange={(event) => {
                    const next = publishable.find((template) => template.id === event.target.value);
                    setTemplateId(event.target.value);
                    if (next && !cleanTitle) setTitle([...next.name].slice(0, limits.titleMax).join(""));
                  }}
                  className="mt-1 h-9 w-full min-w-0 rounded-md border border-border bg-surface-sunken px-2 text-sm text-text outline-none focus-visible:border-primary max-sm:h-11 max-sm:text-base"
                >
                  <option value="">{t("gallery.publish.choose")}</option>
                  {publishable.map((template) => (
                    <option key={template.id} value={template.id}>
                      {template.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <label className={FIELD}>
              {t("gallery.publish.name")}
              <Input value={title} maxLength={limits.titleMax} onChange={(event) => setTitle(event.target.value)} className="mt-1 text-text max-sm:h-11" />
            </label>
            <label className={FIELD}>
              {t("gallery.publish.description")}
              <Textarea value={description} maxLength={limits.descriptionMax} rows={2} onChange={(event) => setDescription(event.target.value)} className="mt-1 text-text" />
            </label>
            <label className={FIELD}>
              {t("gallery.publish.tags", { max: limits.maxTags })}
              <Input
                value={tags}
                maxLength={120}
                aria-invalid={!tagsOk}
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                onChange={(event) => setTags(event.target.value)}
                className="mt-1 text-text max-sm:h-11"
              />
            </label>
            {!tagsOk ? <p className="text-xs text-danger">{t("gallery.publish.tags.bad", { max: limits.maxTags, min: limits.tagMin, most: limits.tagMax })}</p> : null}
            <Button type="submit" className="max-sm:h-11 max-sm:w-full" disabled={!chosen || !titleOk || !tagsOk || publishing}>
              {publishing ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Upload className="size-4" aria-hidden />}
              {t("gallery.publish")}
            </Button>
          </>
        )}
      </form>

      <section className="space-y-2" aria-label={t("gallery.mine.title")}>
        <h3 className="flex items-baseline gap-2 text-sm font-semibold">
          {t("gallery.mine.title")}
          {load.kind === "ready" ? (
            <span className="text-xs font-normal tabular-nums text-text-muted">
              {t("tpl.count", { count: load.value.filter((entry) => !entry.removed).length, max: limits.maxEntries })}
            </span>
          ) : null}
        </h3>
        {load.kind === "loading" ? (
          <ul className="space-y-2" role="status" aria-label={t("common.loading")}>
            {[0, 1].map((i) => (
              <li key={i}>
                <Skeleton className="h-16 w-full" />
              </li>
            ))}
          </ul>
        ) : load.kind === "error" ? (
          <ErrorState description={t("gallery.error")} onRetry={() => {
            setLoad({ kind: "loading" });
            setReload((n) => n + 1);
          }} />
        ) : load.value.length === 0 ? (
          <p className="text-sm text-text-muted">{t("gallery.empty")}</p>
        ) : (
          <ul className="space-y-2">
            {load.value.map((entry) => (
              <li key={entry.id} className="flex h-16 items-center gap-3 rounded-lg border border-border bg-surface-sunken p-2">
                <div className="flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-md bg-surface-raised p-1">
                  <Picture src={api.galleryImageUrl(entry, "thumb")} />
                </div>
                <div className="min-w-0 flex-1">
                  <p dir="auto" className="truncate text-sm font-medium" title={entry.title}>
                    {entry.title}
                  </p>
                  {entry.removed ? <StatusBadge kind="danger">{t("gallery.mine.removed")}</StatusBadge> : <Meta entry={entry} compact />}
                </div>
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-9 shrink-0 text-text-muted hover:text-danger max-sm:size-11"
                  aria-label={t("gallery.delete.name", { name: entry.title })}
                  onClick={() => setDeleting(entry)}
                >
                  <Trash2 className="size-4" aria-hidden />
                </Button>
              </li>
            ))}
          </ul>
        )}
      </section>
      {deleting ? (
        <ConfirmDialog
          open
          onOpenChange={(next) => !next && setDeleting(null)}
          destructive
          busy={busy}
          title={t("gallery.delete.title")}
          description={t("gallery.delete.body", { name: deleting.title })}
          confirmLabel={t("common.delete")}
          onConfirm={remove}
        />
      ) : null}
    </div>
  );
}

export function TemplateGalleryDialog() {
  const t = useT();
  const open = useGallery((s) => s.open);
  const setOpen = useGallery((s) => s.setOpen);
  const signedIn = useAuthStore((s) => s.user != null);
  const [tab, setTab] = useState("browse");
  const [entry, setEntry] = useState<GalleryEntry | null>(null);
  /** Raised when the published list changed, so Browse reads it again. */
  const [changed, setChanged] = useState(0);
  const bump = useCallback(() => setChanged((n) => n + 1), []);
  // The next opening starts at the list, not at the entry that was open.
  const close = () => {
    setOpen(false);
    setEntry(null);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setEntry(null);
      }}
    >
      {/* One height: the box does not jump (and move the search field) as results come and go. */}
      <DialogContent className="flex h-[85dvh] max-h-[85dvh] flex-col sm:h-[min(85dvh,44rem)] sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t("gallery.title")}</DialogTitle>
          <DialogDescription>{t("gallery.body")}</DialogDescription>
        </DialogHeader>
        <div className="-mx-1 min-h-0 flex-1 overflow-y-auto overscroll-contain px-1 pb-1">
          {entry ? (
            <Detail
              entry={entry}
              onBack={() => setEntry(null)}
              onGone={() => {
                setEntry(null);
                bump();
              }}
              onAdded={close}
              onNavigate={close}
            />
          ) : null}
          {/* Kept while an entry is open: Back returns to the same list. */}
          {open ? (
            <Tabs value={signedIn ? tab : "browse"} onValueChange={setTab} className={entry ? "hidden" : undefined}>
              {signedIn ? (
                <TabsList className="max-sm:h-auto">
                  <TabsTrigger value="browse" className="max-sm:h-11 max-sm:px-4">{t("gallery.tab.browse")}</TabsTrigger>
                  <TabsTrigger value="mine" className="max-sm:h-11 max-sm:px-4">{t("gallery.tab.mine")}</TabsTrigger>
                </TabsList>
              ) : null}
              <TabsContent value="browse">
                <Browse onOpen={setEntry} onNavigate={close} reloadKey={changed} />
              </TabsContent>
              {signedIn ? (
                <TabsContent value="mine">
                  <Mine onChanged={bump} />
                </TabsContent>
              ) : null}
            </Tabs>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}
