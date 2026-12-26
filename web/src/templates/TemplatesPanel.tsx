/**
 * The Templates panel: one list of the player's templates. Desktop: a side
 * panel that leaves the map usable, so the colours a template still needs
 * stay in reach while painting. Phone: a bottom sheet.
 *
 * A row shows the template (picture, name, percent painted, pixels left)
 * and its actions: go to, show or hide, lock, share, delete. Opening a row
 * shows its controls (opacity, move or resize) and its colours:
 * tick the ones to work on, sort them, pick one as the paint colour.
 */
import { useEffect, useRef, useState } from "react";
import { ChevronDown, Eye, EyeOff, ImagePlus, Images, Import, LayoutTemplate, Loader2, Lock, MapPin, Move, Share2, Pencil, Trash2, X } from "lucide-react";
import { Link } from "react-router";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { EmptyState } from "@/components/ui/state";
import { Switch } from "@/components/ui/switch";
import { globalPixelToLngLat } from "@/game/coords";
import { PALETTE, isColorUnlocked } from "@/game/palette";
import { useIsMobile } from "@/hooks/use-mobile";
import { useT } from "@/i18n";
import { roleSatisfies } from "@/lib/roles";
import { cn } from "@/lib/utils";
import { useMap, usePaintQueue } from "@/map";
import { useAuthStore } from "@/stores/auth";
import { OUTLINE_MODES, TEMPLATE_LIMITS, type OutlineMode, type Template } from "./model";
import { missingStepLimit, progressPercent } from "./progress";
import { TEMPLATE_FILE_ACCEPT, useAddTemplateFile } from "./add-file";
import { zoomToFit } from "./share";
import { colorTotals, stepMissingPixel, templateGrid } from "./analysis";
import { deviceOnlyReason, syncTemplates, useTemplates, type ColorSort, type ProgressSummary } from "./store";
import { TemplateRestore } from "./TemplateRestore";
import { useGallery } from "./gallery";
import { TemplateGalleryDialog } from "./TemplateGallery";
import { isAllianceTemplate } from "./alliance-sync";

/** A row action whose state is on (hidden). */
const ICON_BUTTON_ON = "bg-surface-raised text-text";

const DISPLAY_ROW = "flex min-h-9 cursor-pointer items-center justify-between gap-3 text-sm max-sm:min-h-11";
const DISPLAY_ROW_OFF = "cursor-default opacity-50";

const ICON_BUTTON =
  "flex size-9 shrink-0 items-center justify-center rounded-md text-text-muted outline-none transition-[color,background-color,transform] duration-150 ease-out hover:bg-surface-raised hover:text-text focus-visible:ring-[3px] focus-visible:ring-ring/50 active:scale-[0.96] disabled:pointer-events-none disabled:opacity-40 max-sm:size-11";

const SORTS: readonly ColorSort[] = ["left", "leftAsc", "total", "totalAsc", "id", "name"];

/** Drawn pixels per palette colour (every pixel, or the outline's), left-out colours included; null until counted. */
function useColorTotals(template: Template): Int32Array | null {
  const [counted, setCounted] = useState<{ base: string; totals: Int32Array } | null>(null);
  const outline = useTemplates((s) => s.settings.outline);
  const base = `${template.id}|${template.w}x${template.h}|${template.image.length}|${outline}`;
  // Leaving a colour out changes the outlines around it; without outlines the totals stay.
  const key = outline === "off" ? base : `${base}|${template.disabled.join(",")}`;
  useEffect(() => {
    let live = true;
    templateGrid(template)
      .then((grid) => {
        if (live) setCounted({ base, totals: colorTotals(template, grid.indices, outline) });
      })
      .catch(() => {});
    return () => {
      live = false;
    };
    // The key names everything of the template the count depends on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return counted?.base === base ? counted.totals : null;
}

/**
 * A template's progress as last measured. Ticking a colour measures the
 * template again: until that is done the row keeps what it showed, and the
 * colours keep their counts (a colour's count does not depend on which other
 * colours are ticked), so nothing in the list moves. A template that moved
 * or changed its image, or another outline mode, starts again from nothing.
 */
function useSteadyProgress(template: Template, progress: ProgressSummary | undefined, outline: OutlineMode) {
  const key = `${template.id}|${template.gx},${template.gy}|${template.w}x${template.h}|${template.image.length}|${outline}`;
  const [seen, setSeen] = useState<{ key: string; from: ProgressSummary | undefined; last: ProgressSummary | undefined; left: ReadonlyMap<number, number> }>({
    key: "",
    from: undefined,
    last: undefined,
    left: new Map(),
  });
  if (seen.key === key && seen.from === progress) return seen;
  const same = seen.key === key;
  const left = new Map(same ? seen.left : []);
  for (const color of progress?.everyColor ?? progress?.colors ?? []) left.set(color.index, color.total - color.correct);
  const next = { key, from: progress, last: progress ?? (same ? seen.last : undefined), left };
  setSeen(next);
  return next;
}

/**
 * The template's colours: tick the ones to work on (the rest leave the
 * overlay and the count), sort them, and pick one as the paint colour.
 * `leftOf` has the pixels left per colour as last measured, the colours
 * left out included: a tick changes neither the order nor which rows show.
 */
function ColorList({ template, progress, leftOf }: { template: Template; progress: ProgressSummary | undefined; leftOf: ReadonlyMap<number, number> }) {
  const t = useT();
  const selectedColor = usePaintQueue((s) => s.selectedColor);
  const setSelectedColor = usePaintQueue((s) => s.setSelectedColor);
  const bitmap = useAuthStore((s) => s.user?.extraColorsBitmap ?? 0);
  const isMobile = useIsMobile();
  const setPanelOpen = useTemplates((s) => s.setPanelOpen);
  const update = useTemplates((s) => s.update);
  const sort = useTemplates((s) => s.settings.colorSort);
  const hideDone = useTemplates((s) => s.settings.hideDone);
  const { map, flyTo } = useMap();
  const setSettings = useTemplates((s) => s.setSettings);
  const totals = useColorTotals(template);

  if (!totals) return <p className="min-h-9 text-xs text-text-muted max-sm:min-h-11">{t("tpl.colors.measuring")}</p>;

  const off = new Set(template.disabled);
  const rows: { index: number; total: number; left: number | null }[] = [];
  for (let index = 0; index < totals.length; index++) {
    if (totals[index]! > 0) rows.push({ index, total: totals[index]!, left: leftOf.get(index) ?? null });
  }
  // A colour that is not counted yet sorts by its size.
  const left = (row: (typeof rows)[number]) => row.left ?? row.total;
  rows.sort((a, b) => {
    switch (sort) {
      case "leftAsc":
        return left(a) - left(b) || a.index - b.index;
      case "total":
        return b.total - a.total || a.index - b.index;
      case "totalAsc":
        return a.total - b.total || a.index - b.index;
      case "id":
        return a.index - b.index;
      case "name":
        return PALETTE[a.index]!.name.localeCompare(PALETTE[b.index]!.name);
      default:
        return left(b) - left(a) || a.index - b.index;
    }
  });

  const pick = (index: number) => {
    const name = PALETTE[index]!.name;
    if (!isColorUnlocked(index, bitmap)) {
      toast.info(t("tpl.color.locked", { name }));
      return;
    }
    setSelectedColor(index);
    // On a phone the sheet covers the map: picking a colour is the way back to it.
    if (isMobile) setPanelOpen(false);
  };

  const goToMissing = (index: number, back: boolean) => {
    const spot = stepMissingPixel(template, index, back);
    if (!spot) return;
    // Close enough to paint, never further out than the player already is.
    flyTo(globalPixelToLngLat(spot.gx + 0.5, spot.gy + 0.5), Math.max(map?.getZoom() ?? 0, 15));
    toast.info(t("tpl.color.goTo.at", { name: PALETTE[index]!.name, at: spot.at, count: spot.count }), { id: "template-missing" });
    if (isMobile) setPanelOpen(false);
  };

  // A finished colour leaves the list, ticked or not; one that is not counted yet stays.
  const shown = hideDone ? rows.filter((row) => row.left !== 0) : rows;

  const setOff = (index: number, isOff: boolean) =>
    update(template.id, { disabled: isOff ? [...template.disabled, index] : template.disabled.filter((entry) => entry !== index) });

  // The count column is as wide as its widest text, so the buttons before it line up and stay put.
  const digits = rows.reduce((most, row) => Math.max(most, row.total.toLocaleString().length), t("tpl.color.off").length);
  // The two counts sit one above the other, so the colour name keeps the room.
  const countWidth = `${digits + 2}ch`;

  const SMALL_BUTTON =
    "h-9 shrink-0 rounded-md border border-border bg-surface-raised px-2.5 text-xs font-medium outline-none transition-[border-color,transform] duration-150 ease-out hover:border-primary/60 focus-visible:ring-[3px] focus-visible:ring-ring/50 active:scale-[0.96] disabled:pointer-events-none disabled:opacity-40 max-sm:h-11";

  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-1.5">
        <select
          value={sort}
          onChange={(event) => setSettings({ colorSort: event.target.value as ColorSort })}
          aria-label={t("tpl.colors.sort")}
          // 16 px on phones: a smaller field makes iOS zoom the page.
          className="h-9 min-w-0 flex-1 rounded-md border border-border bg-surface-raised px-2 text-xs outline-none focus-visible:border-primary max-sm:h-11 max-sm:text-base"
        >
          {SORTS.map((value) => (
            <option key={value} value={value}>
              {t(`tpl.colors.sort.${value}`)}
            </option>
          ))}
        </select>
        <button type="button" className={SMALL_BUTTON} disabled={off.size === 0} onClick={() => update(template.id, { disabled: [] })}>
          {t("tpl.colors.all")}
        </button>
        <button
          type="button"
          className={SMALL_BUTTON}
          disabled={rows.every((row) => off.has(row.index))}
          onClick={() => update(template.id, { disabled: rows.map((row) => row.index) })}
        >
          {t("tpl.colors.none")}
        </button>
      </div>
      <ul className="max-h-64 overflow-y-auto overscroll-contain rounded-md border border-border bg-surface-raised" aria-label={t("tpl.colors")}>
        {shown.length === 0 ? <li className="px-2.5 py-2 text-xs text-text-muted">{t("tpl.colors.allDone")}</li> : null}
        {shown.map((row) => {
          const color = PALETTE[row.index]!;
          const stepLimit = missingStepLimit(row.total);
          const isOff = off.has(row.index);
          // Only a current measurement knows where the missing pixels are.
          const counted = !isOff && progress != null && row.left != null;
          const canGo = counted && row.left! > 0 && row.left! <= stepLimit;
          const goTitle =
            !counted || row.left == null
              ? isOff
                ? t("tpl.color.use", { name: color.name })
                : t("tpl.color.goTo.wait")
              : row.left === 0
                ? t("tpl.color.goTo.done", { name: color.name })
                : row.left > stepLimit
                  ? t("tpl.color.goTo.many", { count: stepLimit.toLocaleString() })
                  : t("tpl.color.goTo", { name: color.name });
          const locked = !isColorUnlocked(row.index, bitmap);
          const selected = selectedColor === row.index;
          return (
            <li key={row.index} className={cn("flex items-center gap-1 pl-1 pr-2.5", selected && "bg-primary/10")}>
              <label className="flex size-9 shrink-0 cursor-pointer items-center justify-center max-sm:size-11">
                <input
                  type="checkbox"
                  checked={!isOff}
                  onChange={(event) => setOff(row.index, !event.target.checked)}
                  aria-label={t("tpl.color.use", { name: color.name })}
                  className="size-4 accent-primary"
                />
              </label>
              <button
                type="button"
                onClick={() => pick(row.index)}
                aria-pressed={selected}
                aria-label={t("tpl.color.pick", { name: color.name })}
                className={cn(
                  "group/pick flex h-9 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md text-left text-xs outline-none transition-opacity duration-150 ease-out focus-visible:ring-[3px] focus-visible:ring-ring/50 max-sm:h-11 max-sm:text-sm",
                  isOff && "opacity-50",
                )}
              >
                <span
                  aria-hidden
                  className={cn(
                    "relative size-5 shrink-0 rounded-[5px] border border-black/15 transition-[box-shadow,transform] duration-150 ease-out group-active/pick:scale-90 [@media(hover:hover)_and_(pointer:fine)]:group-hover/pick:ring-2 [@media(hover:hover)_and_(pointer:fine)]:group-hover/pick:ring-primary/60",
                    selected && "ring-2 ring-primary",
                  )}
                  style={{ backgroundColor: color.hex }}
                >
                  {locked ? <Lock className="absolute -bottom-1 -right-1 size-3 rounded-full bg-surface-raised p-px text-text-muted" /> : null}
                </span>
                <span className={cn("min-w-0 truncate", selected && "font-semibold")} title={color.name}>
                  {color.name}
                </span>
              </button>
              <button
                type="button"
                disabled={!canGo}
                onClick={(event) => goToMissing(row.index, event.shiftKey)}
                aria-label={goTitle}
                title={goTitle}
                className="flex h-9 w-7 shrink-0 items-center justify-center rounded-md text-text-muted outline-none transition-[color,transform] duration-150 ease-out hover:text-primary focus-visible:ring-[3px] focus-visible:ring-ring/50 active:scale-[0.94] disabled:pointer-events-none disabled:opacity-25 max-sm:size-11"
              >
                <MapPin className="size-4" aria-hidden />
              </button>
              <span
                className={cn("flex shrink-0 flex-col items-end whitespace-nowrap text-right text-xs leading-tight tabular-nums", isOff && "opacity-50")}
                style={{ minWidth: countWidth }}
              >
                <span>{isOff ? t("tpl.color.off") : row.left == null ? "-" : row.left.toLocaleString()}</span>{" "}
                <span className="text-[10px] text-text-muted">/ {row.total.toLocaleString()}</span>
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function TemplateRow({ template, onDelete }: { template: Template; onDelete: (template: Template) => void }) {
  const t = useT();
  const isMobile = useIsMobile();
  const { flyTo } = useMap();
  const outline = useTemplates((s) => s.settings.outline);
  // Counts of another outline mode are not shown: the new ones are a moment away.
  const progress = useTemplates((s) => ((s.progress[template.id]?.outline ?? "off") === outline ? s.progress[template.id] : undefined));
  const steady = useSteadyProgress(template, progress, outline);
  const expanded = useTemplates((s) => s.expandedId === template.id);
  const setExpanded = useTemplates((s) => s.setExpanded);
  const update = useTemplates((s) => s.update);
  const startPlacing = useTemplates((s) => s.startPlacing);
  const setSharing = useTemplates((s) => s.setSharing);
  const setPanelOpen = useTemplates((s) => s.setPanelOpen);
  const [name, setName] = useState<string | null>(null);
  const isStaff = useAuthStore((s) => s.user != null && roleSatisfies(s.user.role, "moderator"));
  // The alliance template belongs to the alliance: it can be found, hidden and
  // dimmed here, but not shared, edited, renamed, moved or deleted.
  const own = !isAllianceTemplate(template);

  const percent = steady.last ? progressPercent(steady.last) : null;
  const left = steady.last ? steady.last.total - steady.last.correct : null;
  const reason = deviceOnlyReason(template);
  const detailsId = `template-details-${template.id}`;

  const goTo = () => {
    flyTo(globalPixelToLngLat(template.gx + template.w / 2, template.gy + template.h / 2), zoomToFit(template.w, template.h));
    if (isMobile) setPanelOpen(false);
  };

  const move = () => {
    startPlacing(template.id);
    goTo();
    setPanelOpen(false);
  };

  const commitName = () => {
    if (name != null && name.trim() && name.trim() !== template.name) update(template.id, { name });
    setName(null);
  };

  return (
    <li className={cn("rounded-lg border bg-surface-sunken", expanded ? "border-primary/50" : "border-border")}>
      <button
        type="button"
        onClick={() => setExpanded(expanded ? null : template.id)}
        aria-expanded={expanded}
        aria-controls={detailsId}
        className="flex w-full items-center gap-2.5 rounded-t-lg p-2 text-left outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
      >
        <span className={cn("flex size-11 shrink-0 items-center justify-center overflow-hidden rounded-md border border-border bg-surface-raised", !template.visible && "opacity-50")}>
          <img src={template.image} alt="" width={44} height={44} className="size-full object-contain [image-rendering:pixelated]" draggable={false} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium" title={template.name}>
            {template.name}
          </span>
          <span className="block truncate text-xs tabular-nums text-text-muted">
            {/* The size never changes; the count that arrives later comes after it. */}
            {t("tpl.size", { w: template.w.toLocaleString(), h: template.h.toLocaleString() })}
            {" · "}
            {left == null ? "-" : left === 0 ? t("tpl.done") : t("tpl.left", { count: left.toLocaleString() })}
          </span>
        </span>
        <span className="w-10 shrink-0 text-right text-sm font-semibold tabular-nums">{percent == null ? "-" : t("tpl.percent", { percent })}</span>
        <ChevronDown className={cn("size-4 shrink-0 text-text-muted transition-transform duration-200 ease-out", expanded && "rotate-180")} aria-hidden />
      </button>

      <div
        role="progressbar"
        aria-label={percent == null ? template.name : t("tpl.progress", { name: template.name, percent })}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent ?? 0}
        className="mx-2 h-1.5 overflow-hidden rounded-full bg-text-muted/30"
      >
        <div
          className={cn("h-full origin-left rounded-full transition-transform duration-300 ease-out", percent === 100 ? "bg-success" : "bg-primary")}
          style={{ transform: `scaleX(${(percent ?? 0) / 100})` }}
        />
      </div>

      <div className={cn("flex items-center gap-0.5 px-1 py-1", own ? "justify-between" : "justify-start")}>
        <button type="button" className={ICON_BUTTON} onClick={goTo} aria-label={t("tpl.goTo.name", { name: template.name })} title={t("tpl.goTo")}>
          <MapPin className="size-4" aria-hidden />
        </button>
        <button
          type="button"
          className={cn(ICON_BUTTON, !template.visible && ICON_BUTTON_ON)}
          onClick={() => update(template.id, { visible: !template.visible })}
          aria-label={t(template.visible ? "tpl.hide.name" : "tpl.show.name", { name: template.name })}
          title={t(template.visible ? "tpl.hide" : "tpl.show")}
        >
          {template.visible ? <Eye className="size-4" aria-hidden /> : <EyeOff className="size-4" aria-hidden />}
        </button>
        {own ? (
          <>
        <button type="button" className={ICON_BUTTON} onClick={() => setSharing(template.id)} aria-label={t("tpl.share.name", { name: template.name })} title={t("tpl.share")}>
          <Share2 className="size-4" aria-hidden />
        </button>
        <button
          type="button"
          className={ICON_BUTTON}
          onClick={() => useTemplates.getState().openEditor(template.id)}
          aria-label={t("tpl.editor.open.name", { name: template.name })}
          title={t("tpl.editor.open")}
        >
          <Pencil className="size-4" aria-hidden />
        </button>
        <button
          type="button"
          className={cn(ICON_BUTTON, "hover:text-danger")}
          onClick={() => onDelete(template)}
          aria-label={t("tpl.delete.name", { name: template.name })}
          title={t("tpl.delete")}
        >
          <Trash2 className="size-4" aria-hidden />
        </button>
          </>
        ) : null}
      </div>

      {expanded ? (
        <div id={detailsId} className="space-y-3 border-t border-border p-2.5">
          {reason ? (
            <p className="rounded-md bg-surface-raised px-2 py-1.5 text-xs text-text-muted">
              <span className="font-medium text-text">{t("tpl.deviceOnly")}</span>
              {". "}
              {t(`tpl.deviceOnly.${reason}`)}
            </p>
          ) : null}
          {own ? (
          <label className="flex items-center gap-2 text-xs font-medium">
            <span className="w-14 shrink-0 text-text-muted">{t("tpl.name")}</span>
            <input
              type="text"
              value={name ?? template.name}
              maxLength={TEMPLATE_LIMITS.nameMax}
              onChange={(event) => setName(event.target.value)}
              onBlur={commitName}
              onKeyDown={(event) => {
                if (event.key === "Enter") event.currentTarget.blur();
                if (event.key === "Escape") {
                  // Escape gives the edit up; it does not close the panel.
                  event.stopPropagation();
                  setName(null);
                }
              }}
              // 16 px on phones: a smaller field makes iOS zoom the page.
              className="h-9 min-w-0 flex-1 rounded-md border border-border bg-surface-raised px-2 text-sm font-normal outline-none focus-visible:border-primary max-sm:h-11 max-sm:text-base"
            />
          </label>
          ) : null}
          <label className="flex items-center gap-2 text-xs font-medium">
            <span className="w-14 shrink-0 text-text-muted">{t("tpl.opacity")}</span>
            <input
              type="range"
              min={10}
              max={100}
              step={5}
              value={Math.round(template.opacity * 100)}
              onChange={(event) => update(template.id, { opacity: Number(event.target.value) / 100 })}
              className="h-9 min-w-0 flex-1 accent-primary max-sm:h-11"
            />
            <span className="w-9 shrink-0 text-right tabular-nums text-text-muted">{Math.round(template.opacity * 100)}%</span>
          </label>
          {own ? (
          <Button variant="outline" size="sm" className="w-full max-sm:h-11" onClick={move}>
            <Move className="size-4" aria-hidden />
            <span className="truncate">{t("tpl.move")}</span>
          </Button>
          ) : null}
          {isStaff ? <TemplateRestore template={template} /> : null}
          <div>
            <p className="mb-1.5 text-xs font-medium text-text-muted">{t("tpl.colors")}</p>
            <ColorList template={template} progress={progress} leftOf={steady.left} />
          </div>
        </div>
      ) : null}
    </li>
  );
}

/**
 * Says the overlay is cut down to one colour, and undoes it: an overlay that
 * looks empty is otherwise a puzzle. It lives in the header, so no row moves
 * when it comes and goes.
 */
function ColorFilterChip({ className }: { className?: string }) {
  const t = useT();
  const on = useTemplates((s) => s.settings.onlySelectedColor && !s.settings.highlight);
  const setSettings = useTemplates((s) => s.setSettings);
  const selectedColor = usePaintQueue((s) => s.selectedColor);
  const color = on && selectedColor > 0 ? PALETTE[selectedColor] : undefined;
  return (
    <span role="status" className={cn("flex min-w-0", className)}>
      {color ? (
        <button
          type="button"
          data-testid="template-color-filter"
          onClick={() => setSettings({ onlySelectedColor: false })}
          aria-label={t("tpl.display.onlyColor.off", { name: color.name })}
          title={t("tpl.display.onlyColor.off", { name: color.name })}
          className="flex h-8 min-w-0 items-center gap-1.5 rounded-full border border-border bg-surface-sunken pl-2 pr-1.5 text-xs font-medium outline-none transition-[border-color,transform] duration-150 ease-out focus-visible:ring-[3px] focus-visible:ring-ring/50 active:scale-[0.97] max-sm:h-11 max-sm:px-3 [@media(hover:hover)_and_(pointer:fine)]:hover:border-primary/60"
        >
          <span aria-hidden className="size-3.5 shrink-0 rounded-[4px] shadow-[inset_0_0_0_1px_rgb(128_128_128/0.5)]" style={{ backgroundColor: color.hex }} />
          <span className="min-w-0 truncate">{t("tpl.display.onlyColor.on", { name: color.name })}</span>
          <X className="size-3.5 shrink-0 text-text-muted" aria-hidden />
        </button>
      ) : null}
    </span>
  );
}

function PanelBody() {
  const t = useT();
  const isMobile = useIsMobile();
  const ready = useTemplates((s) => s.ready);
  const templates = useTemplates((s) => s.templates);
  const settings = useTemplates((s) => s.settings);
  const setSettings = useTemplates((s) => s.setSettings);
  const syncFailed = useTemplates((s) => s.syncFailed);
  const storageBlocked = useTemplates((s) => s.storageBlocked);
  const signedIn = useAuthStore((s) => s.user != null);
  const fileInput = useRef<HTMLInputElement>(null);
  const { reading, addFile } = useAddTemplateFile();
  const [deleting, setDeleting] = useState<Template | null>(null);

  return (
    <>
      <div className="flex gap-2">
        <Button className="min-w-0 flex-1 max-sm:h-11" disabled={reading} onClick={() => fileInput.current?.click()}>
          {reading ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <ImagePlus className="size-4" aria-hidden />}
          <span className="truncate">{t(reading ? "tpl.add.reading" : "tpl.add")}</span>
        </Button>
        <Button variant="outline" className="min-w-0 flex-1 max-sm:h-11" onClick={() => useTemplates.getState().openImport()}>
          <Import className="size-4" aria-hidden />
          <span className="truncate">{t("tpl.import")}</span>
        </Button>
        <input
          ref={fileInput}
          type="file"
          accept={TEMPLATE_FILE_ACCEPT}
          className="sr-only"
          tabIndex={-1}
          aria-hidden
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) void addFile(file);
          }}
        />
      </div>
      <Button
        variant="outline"
        className="w-full max-sm:h-11"
        onClick={() => {
          useGallery.getState().setOpen(true);
          // A phone has room for one sheet: the gallery takes the panel's place.
          if (isMobile) useTemplates.getState().setPanelOpen(false);
        }}
      >
        <Images className="size-4" aria-hidden />
        {t("gallery.open")}
      </Button>

      {!ready ? (
        <p className="py-8 text-center text-sm text-text-muted">{t("tpl.loading")}</p>
      ) : templates.length === 0 ? (
        <EmptyState icon={<LayoutTemplate className="size-6" aria-hidden />} title={t("tpl.empty")} />
      ) : (
        <ul className="space-y-2" aria-label={t("tpl.title")}>
          {templates.map((template) => (
            <TemplateRow key={template.id} template={template} onDelete={setDeleting} />
          ))}
        </ul>
      )}

      {/* Below the list: a note that arrives late must not push the rows down. */}
      {syncFailed ? (
        <p className="flex items-center gap-2 rounded-md border border-warning/50 bg-warning/10 px-2.5 py-2 text-xs">
          <span className="min-w-0 flex-1">{t("tpl.syncFailed")}</span>
          <Button variant="outline" size="sm" className="shrink-0 max-sm:h-11" onClick={() => void syncTemplates()}>
            {t("tpl.retry")}
          </Button>
        </p>
      ) : !signedIn && templates.length > 0 ? (
        <p className="rounded-md bg-surface-sunken px-2.5 py-2 text-xs text-text-muted">
          {storageBlocked ? t("tpl.storageBlocked") : t("tpl.signedOut")}{" "}
          <Link to="/login" className="font-medium text-primary underline-offset-4 hover:underline">
            {t("common.signIn")}
          </Link>
        </p>
      ) : null}

      {templates.length > 0 ? (
        <div className="space-y-1 border-t border-border pt-3">
          <p className="text-xs font-medium text-text-muted">{t("tpl.display")}</p>
          <div className="space-y-1.5 py-1.5 text-sm">
            <span id="template-display-outline" className="block">{t("tpl.display.outline")}</span>
            <div role="group" aria-labelledby="template-display-outline" className="flex rounded-md border border-border bg-surface-sunken p-0.5">
              {OUTLINE_MODES.map((mode) => (
                <button
                  key={mode}
                  type="button"
                  aria-pressed={settings.outline === mode}
                  onClick={() => setSettings({ outline: mode })}
                  className={cn(
                    "h-8 min-w-0 flex-1 whitespace-nowrap rounded-[5px] px-1.5 text-xs font-medium outline-none transition-colors duration-150 ease-out focus-visible:ring-[3px] focus-visible:ring-ring/50 max-sm:h-11",
                    settings.outline === mode ? "bg-surface-raised text-text shadow-sm" : "text-text-muted",
                  )}
                >
                  {t(`tpl.display.outline.${mode}`)}
                </button>
              ))}
            </div>
          </div>
          <label htmlFor="template-display-highlight" className="flex min-h-9 cursor-pointer items-center justify-between gap-3 py-1 text-sm max-sm:min-h-11">
            <span className="min-w-0">
              {t("tpl.display.highlight")}
              <span id="template-display-highlight-note" className="block text-xs text-text-muted">{t("tpl.display.highlight.note")}</span>
            </span>
            <Switch
              id="template-display-highlight"
              aria-label={t("tpl.display.highlight")}
              aria-describedby="template-display-highlight-note"
              checked={settings.highlight}
              onCheckedChange={(highlight) => setSettings({ highlight })}
            />
          </label>
          {/* The highlight decides these three itself. */}
          <label htmlFor="template-display-dots" className={cn(DISPLAY_ROW, settings.highlight && DISPLAY_ROW_OFF)}>
            {t("tpl.display.dots")}
            <Switch id="template-display-dots" disabled={settings.highlight} checked={settings.dots} onCheckedChange={(dots) => setSettings({ dots })} />
          </label>
          <label htmlFor="template-display-color" className={cn(DISPLAY_ROW, settings.highlight && DISPLAY_ROW_OFF)}>
            {t("tpl.display.onlyColor")}
            <Switch id="template-display-color" disabled={settings.highlight} checked={settings.onlySelectedColor} onCheckedChange={(onlySelectedColor) => setSettings({ onlySelectedColor })} />
          </label>
          <label htmlFor="template-display-missing" className={cn(DISPLAY_ROW, settings.highlight && DISPLAY_ROW_OFF)}>
            {t("tpl.display.missingOnly")}
            <Switch id="template-display-missing" disabled={settings.highlight} checked={settings.missingOnly} onCheckedChange={(missingOnly) => setSettings({ missingOnly })} />
          </label>
          <label htmlFor="template-display-done" className={DISPLAY_ROW}>
            {t("tpl.display.hideDone")}
            <Switch id="template-display-done" checked={settings.hideDone} onCheckedChange={(hideDone) => setSettings({ hideDone })} />
          </label>
        </div>
      ) : null}

      <ConfirmDialog
        open={deleting != null}
        onOpenChange={(open) => !open && setDeleting(null)}
        title={t("tpl.delete.title")}
        description={deleting ? t(deleting.remoteId != null ? "tpl.delete.body" : "tpl.delete.body.local", { name: deleting.name }) : undefined}
        confirmLabel={t("tpl.delete")}
        destructive
        onConfirm={() => {
          if (deleting) useTemplates.getState().remove(deleting.id);
          setDeleting(null);
          toast.success(t("tpl.deleted"));
        }}
      />
      {isMobile ? <div className="h-[env(safe-area-inset-bottom)]" /> : null}
    </>
  );
}

export function TemplatesPanel() {
  const t = useT();
  const isMobile = useIsMobile();
  const open = useTemplates((s) => s.panelOpen);
  const setOpen = useTemplates((s) => s.setPanelOpen);
  // The alliance template is not one of the player's: it does not count towards the limit.
  const count = useTemplates((s) => s.templates.reduce((n, template) => (isAllianceTemplate(template) ? n : n + 1), 0));
  const max = useTemplates((s) => s.limits.maxTemplates);
  const signedIn = useAuthStore((s) => s.user != null);
  const countText = signedIn && count > 0 ? t("tpl.count", { count, max }) : null;

  if (isMobile) {
    return (
      <>
      <TemplateGalleryDialog />
      <Sheet open={open} onOpenChange={setOpen}>
        {/* Only the list scrolls: the title and the close button stay in reach. */}
        <SheetContent side="bottom" className="flex max-h-[85dvh] flex-col gap-0 overflow-hidden">
          {/* One row: the chip takes what the title and its count leave, and shortens itself. */}
          <SheetHeader className="shrink-0 flex-row items-center gap-2 pr-14">
            <SheetTitle className="flex shrink-0 items-center gap-2">
              <LayoutTemplate className="size-4" aria-hidden />
              {t("tpl.title")}
              {countText ? <span className="shrink-0 text-xs font-normal tabular-nums text-text-muted">{countText}</span> : null}
            </SheetTitle>
            <ColorFilterChip className="-my-2 ml-auto" />
            <SheetDescription className="sr-only">{t("about.templates.body")}</SheetDescription>
          </SheetHeader>
          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-4 pb-4">
            <PanelBody />
          </div>
        </SheetContent>
      </Sheet>
      </>
    );
  }

  return (
    <>
      <TemplateGalleryDialog />
      {open ? <DesktopPanel countText={countText} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function DesktopPanel({ countText, onClose }: { countText: string | null; onClose: () => void }) {
  const t = useT();
  const panel = useRef<HTMLDivElement>(null);

  // Opening moves focus into the panel; closing gives it back to where it was.
  useEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const el = panel.current;
    el?.focus({ preventScroll: true });
    return () => {
      const active = document.activeElement;
      if (before?.isConnected && (active == null || active === document.body || el?.contains(active))) before.focus({ preventScroll: true });
    };
  }, []);

  return (
    <div
      ref={panel}
      id="templates-panel"
      tabIndex={-1}
      role="dialog"
      // Non-modal side panel: map shortcuts keep working inside it (hotkeys.ts).
      data-map-panel=""
      aria-label={t("tpl.title")}
      className="pointer-events-auto absolute right-16 top-20 z-20 flex outline-none w-[22rem] max-w-[calc(100vw-5rem)] flex-col rounded-xl border border-border bg-surface-raised shadow-panel animate-in fade-in-0 slide-in-from-right-2 duration-200 ease-out motion-reduce:animate-none"
      style={{ maxHeight: "calc(100dvh - 8rem)" }}
    >
      <div className="flex items-center justify-between gap-2 px-4 pb-1 pt-3">
        <h2 className="flex shrink-0 items-center gap-2 text-sm font-semibold">
          <LayoutTemplate className="size-4 shrink-0" aria-hidden />
          {t("tpl.title")}
          {countText ? <span className="shrink-0 text-xs font-normal tabular-nums text-text-muted">{countText}</span> : null}
        </h2>
        <ColorFilterChip className="ml-auto" />
        <button
          type="button"
          onClick={onClose}
          aria-label={t("tpl.close")}
          className="flex size-8 items-center justify-center rounded-md text-text-muted outline-none hover:bg-surface-sunken hover:text-text focus-visible:ring-[3px] focus-visible:ring-ring/50"
        >
          <X className="size-4" aria-hidden />
        </button>
      </div>
      <div className="scroll-in-padding space-y-3 overflow-y-auto overscroll-contain pb-4 pl-4 pr-2 pt-2">
        <PanelBody />
      </div>
    </div>
  );
}
