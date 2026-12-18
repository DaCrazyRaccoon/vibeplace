/**
 * The Events tab's type picker and the settings form of each event type
 * (everything below the fields all types share). Each form edits a plain
 * draft; `buildTypedEvent` checks a draft and turns it into the request.
 */
import { EVENT_TYPE_ICONS } from "@/components/map/event-icons";
import { useEffect, useId, useRef, useState } from "react";
import { ImageUp, Plus, TriangleAlert, X } from "lucide-react";
import { ApiError } from "@/api";
import type {
  CreateGameEventRequest,
  GameEventTile,
  GameEventType,
  TreasureSpotConfig,
} from "@/api/types";
import { GAME_EVENT_TYPES } from "@/api/types";
import { TILE_COUNT, TILE_SIZE, lngLatToTilePixel } from "@/game/coords";
import {
  orderTiles,
  readImageFile,
  sliceImage,
  usesPaidColors,
  type TemplateTile,
} from "@/game/event-template";
import { PALETTE, isPaidColor } from "@/game/palette";
import { CLASH_PRESETS } from "@/game/clash";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { parseWholeNumber } from "@/lib/parse";
import { cn } from "@/lib/utils";
import { useT, type TranslationKey } from "@/i18n";
import { SpotPreview, TemplatePreview } from "./TilePreview";
import { ShareCodeError, isShareCode, shareCodeFromText } from "@/templates/share";
import { readSharedEventTemplate } from "./share-import";

/* ------------------------------------------------------------------ */
/* Type picker                                                        */
/* ------------------------------------------------------------------ */

export { EVENT_TYPE_ICONS };

export function EventTypePicker({
  value,
  onChange,
  locked,
}: {
  value: GameEventType;
  onChange: (type: GameEventType) => void;
  /** Types that cannot be started on this server yet, with the reason shown. */
  locked?: Partial<Record<GameEventType, string>>;
}) {
  const t = useT();
  const labelId = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <Label id={labelId}>{t("admin.events.type.label")}</Label>
      <div role="radiogroup" aria-labelledby={labelId} className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {GAME_EVENT_TYPES.map((type) => {
          const Icon = EVENT_TYPE_ICONS[type];
          const selected = type === value;
          const reason = locked?.[type];
          return (
            <button
              key={type}
              type="button"
              role="radio"
              aria-checked={selected}
              disabled={!!reason}
              onClick={() => onChange(type)}
              className={cn(
                "flex min-h-16 flex-col items-start gap-0.5 rounded-lg border px-3 py-2 text-left transition-colors",
                selected ? "border-primary bg-primary/10 ring-1 ring-primary" : "border-border hover:bg-surface-sunken",
                reason && "cursor-not-allowed opacity-60",
              )}
            >
              <span className="flex items-center gap-1.5 text-sm font-medium">
                <Icon className={cn("size-4 shrink-0", selected ? "text-primary" : "text-text-muted")} aria-hidden />
                {t(`event.type.${type}`)}
              </span>
              <span className="text-xs text-text-muted">{reason ?? t(`admin.events.type.${type}.hint`)}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Positions                                                          */
/* ------------------------------------------------------------------ */

export interface PixelPosition {
  tileX: number;
  tileY: number;
  x: number;
  y: number;
}

/** "[1463, 854] · 214, 55", "tile X,Y pixel X,Y", a map link, or "lat, lng". */
export function parsePixelInput(text: string): PixelPosition | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const tilePixel = trimmed.match(
    /^(?:tile\s*)?\[?\s*(\d+)\s*[,\s]\s*(\d+)\s*\]?\s*(?:[·•]\s*|pixel\s+)?(\d+)\s*[,\s]\s*(\d+)\s*$/i,
  );
  if (tilePixel) {
    const [tileX, tileY, x, y] = tilePixel.slice(1).map(Number);
    return tileX < TILE_COUNT && tileY < TILE_COUNT && x < TILE_SIZE && y < TILE_SIZE ? { tileX, tileY, x, y } : null;
  }
  let lat = Number.NaN;
  let lng = Number.NaN;
  try {
    const url = new URL(trimmed);
    const latParam = url.searchParams.get("lat")?.trim() ?? "";
    const lngParam = url.searchParams.get("lng")?.trim() ?? "";
    if (latParam !== "" && lngParam !== "") {
      lat = Number(latParam);
      lng = Number(lngParam);
    }
  } catch {
    const match = trimmed.match(/^(-?\d+(?:\.\d+)?)\s*[,;\s]\s*(-?\d+(?:\.\d+)?)$/);
    if (match) {
      lat = Number(match[1]);
      lng = Number(match[2]);
    }
  }
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -86 || lat > 86) return null;
  const pixel = lngLatToTilePixel(lng, lat);
  return { tileX: pixel.tileX, tileY: pixel.tileY, x: pixel.x, y: pixel.y };
}

const POSITION_PLACEHOLDER = "[1463, 854] · 214, 55";

/* ------------------------------------------------------------------ */
/* Template image                                                     */
/* ------------------------------------------------------------------ */

export interface TemplateDraft {
  files: File[];
  position: string;
  usePaid: boolean;
  /** The image cut into tile grids; null until it is read, or when it cannot be. */
  tiles: TemplateTile[] | null;
  problem: TranslationKey | null;
}

export const emptyTemplate = (): TemplateDraft => ({ files: [], position: "", usePaid: false, tiles: null, problem: null });

const byName = (a: File, b: File) => a.name.localeCompare(b.name, undefined, { numeric: true });

/**
 * Reads the chosen image(s) into tile grids. One file is placed with its
 * top-left pixel at the position. Several files are one game tile each,
 * laid out in rows of `columns` from the position's tile, in name order.
 */
async function readTemplate(
  files: File[],
  position: PixelPosition,
  usePaid: boolean,
  columns: number,
  snapToTile: boolean,
): Promise<TemplateTile[]> {
  const originX = position.tileX * TILE_SIZE + (snapToTile ? 0 : position.x);
  const originY = position.tileY * TILE_SIZE + (snapToTile ? 0 : position.y);
  if (files.length === 1) return sliceImage(await readImageFile(files[0]), originX, originY, usePaid);
  const tiles: TemplateTile[] = [];
  for (const [index, file] of [...files].sort(byName).entries()) {
    const image = await readImageFile(file);
    if (image.width > TILE_SIZE || image.height > TILE_SIZE) throw new Error("tile-too-large");
    tiles.push(
      ...sliceImage(
        image,
        (position.tileX + (index % columns)) * TILE_SIZE,
        (position.tileY + Math.floor(index / columns)) * TILE_SIZE,
        usePaid,
      ),
    );
  }
  return tiles;
}

export function TemplateInput({
  value,
  onChange,
  idPrefix,
  multiple = false,
  columns = 1,
  snapToTile = false,
  order,
}: {
  value: TemplateDraft;
  onChange: (next: TemplateDraft) => void;
  idPrefix: string;
  /** Tile build: several files, one per tile. */
  multiple?: boolean;
  columns?: number;
  /** Tile build: the image starts at the corner of the position's tile. */
  snapToTile?: boolean;
  /** Tile build: the preview numbers the tiles in this building order. */
  order?: "rows" | "columns";
}) {
  const t = useT();
  const [reading, setReading] = useState(false);
  const latest = useRef({ value, onChange });
  useEffect(() => {
    latest.current = { value, onChange };
  });
  const { files, position, usePaid } = value;

  // A share code in place of a file: its image becomes the file and its
  // place fills the position.
  const [code, setCode] = useState("");
  const [codeState, setCodeState] = useState<
    { kind: "idle" } | { kind: "reading" } | { kind: "done"; placed: boolean } | { kind: "error"; key: TranslationKey }
  >({ kind: "idle" });
  const shareCode = shareCodeFromText(code);
  useEffect(() => {
    if (!isShareCode(shareCode)) return;
    let stale = false;
    Promise.resolve()
      .then(() => {
        if (!stale) setCodeState({ kind: "reading" });
        return readSharedEventTemplate(shareCode);
      })
      .then((shared) => {
        if (stale) return;
        const current = latest.current.value;
        latest.current.onChange({
          ...current,
          files: [shared.file],
          position: shared.position ?? current.position,
          tiles: null,
          problem: null,
        });
        setCodeState({ kind: "done", placed: shared.position !== null });
      })
      .catch((error: unknown) => {
        if (stale) return;
        const reason = error instanceof ShareCodeError ? error.reason : "image";
        setCodeState({ kind: "error", key: `tpl.import.error.${reason}` });
      });
    return () => {
      stale = true;
    };
  }, [shareCode]);
  const codeNote =
    code.trim() === ""
      ? null
      : !isShareCode(shareCode)
        ? t("tpl.import.error.invalid")
        : codeState.kind === "reading"
          ? t("tpl.import.reading")
          : codeState.kind === "error"
            ? t(codeState.key)
            : codeState.kind === "done"
              ? t(codeState.placed ? "admin.events.template.code.placed" : "admin.events.template.code.noPlace")
              : null;
  const codeFailed = code.trim() !== "" && (!isShareCode(shareCode) || codeState.kind === "error");

  // Re-cut the image whenever a file, the position or the colour set changes.
  useEffect(() => {
    let stale = false;
    const report = (tiles: TemplateTile[] | null, problem: TranslationKey | null) => {
      if (!stale) latest.current.onChange({ ...latest.current.value, tiles, problem });
    };
    if (files.length === 0) {
      report(null, null);
      return;
    }
    const place = parsePixelInput(position);
    if (!place) {
      report(null, position.trim() === "" ? null : "admin.events.template.badPosition");
      return;
    }
    Promise.resolve()
      .then(() => {
        if (!stale) setReading(true);
        return readTemplate(files, place, usePaid, Math.max(1, columns), snapToTile);
      })
      .then((tiles) => report(tiles, tiles.length === 0 ? "admin.events.template.empty" : tiles.length > 100 ? "admin.events.template.tooManyTiles" : null))
      .catch((error: unknown) =>
        report(
          null,
          error instanceof Error && error.message === "tile-too-large"
            ? "admin.events.template.tileTooLarge"
            : error instanceof Error && error.message === "too-large"
              ? "admin.events.template.tooLarge"
              : "admin.events.template.unreadable",
        ),
      )
      .finally(() => {
        if (!stale) setReading(false);
      });
    return () => {
      stale = true;
    };
  }, [files, position, usePaid, columns, snapToTile]);

  const pixels = value.tiles?.reduce((sum, tile) => sum + tile.total, 0) ?? 0;
  return (
    <div className="flex flex-col gap-2">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${idPrefix}-file`}>
            {t(multiple ? "admin.events.template.files" : "admin.events.template.file")}
          </Label>
          <Input
            id={`${idPrefix}-file`}
            type="file"
            accept="image/png,image/webp,image/gif,image/jpeg"
            multiple={multiple}
            onChange={(e) => {
              // A picked file replaces the image of a share code.
              setCode("");
              setCodeState({ kind: "idle" });
              onChange({ ...value, files: [...(e.target.files ?? [])], tiles: null, problem: null });
            }}
          />
        </div>
        {multiple ? null : (
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${idPrefix}-code`}>{t("admin.events.template.code")}</Label>
            <Input
              id={`${idPrefix}-code`}
              placeholder={t("tpl.import.field")}
              value={code}
              autoComplete="off"
              spellCheck={false}
              aria-invalid={codeFailed}
              aria-describedby={codeNote ? `${idPrefix}-code-note` : undefined}
              onChange={(e) => {
                setCode(e.target.value);
                setCodeState({ kind: "idle" });
              }}
            />
            {codeNote ? (
              <p id={`${idPrefix}-code-note`} role="status" className={cn("text-xs", codeFailed ? "text-danger" : "text-text-muted")}>
                {codeNote}
              </p>
            ) : null}
          </div>
        )}
        <div className={cn("flex flex-col gap-1.5", !multiple && "sm:col-span-2")}>
          <Label htmlFor={`${idPrefix}-position`}>
            {t(snapToTile ? "admin.events.template.firstTile" : "admin.events.template.position")}
          </Label>
          <Input
            id={`${idPrefix}-position`}
            placeholder={POSITION_PLACEHOLDER}
            value={position}
            onChange={(e) => onChange({ ...value, position: e.target.value })}
          />
        </div>
      </div>
      <div className="flex w-fit items-center gap-2">
        <Checkbox
          id={`${idPrefix}-paid`}
          checked={usePaid}
          onCheckedChange={(checked) => onChange({ ...value, usePaid: checked === true })}
        />
        <Label htmlFor={`${idPrefix}-paid`} className="cursor-pointer font-normal">
          {t("admin.events.template.usePaid")}
        </Label>
      </div>
      <p className="flex items-center gap-1.5 text-xs text-text-muted" aria-live="polite">
        <ImageUp className="size-3.5 shrink-0" aria-hidden />
        {reading
          ? t("admin.events.template.reading")
          : value.problem
            ? t(value.problem)
            : value.tiles
              ? t("admin.events.template.summary", { tiles: value.tiles.length, pixels: pixels.toLocaleString() })
              : t("admin.events.template.hint")}
      </p>
      {value.tiles && !value.problem && !reading ? (
        <TemplatePreview tiles={order ? orderTiles(value.tiles, order) : value.tiles} ordered={order !== undefined} />
      ) : null}
      {value.tiles && usePaid && usesPaidColors(value.tiles) ? (
        <PaidWarning text={t("admin.events.template.paidWarning")} />
      ) : null}
    </div>
  );
}

function PaidWarning({ text }: { text: string }) {
  return (
    <p className="flex items-start gap-1.5 rounded-md border border-warning/40 bg-warning/10 px-2.5 py-1.5 text-xs">
      <TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-warning" aria-hidden />
      {text}
    </p>
  );
}

/* ------------------------------------------------------------------ */
/* Small field helpers                                                */
/* ------------------------------------------------------------------ */

function NumberField({
  id,
  label,
  value,
  onChange,
  placeholder,
  className,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      <Label htmlFor={id}>{label}</Label>
      <Input id={id} inputMode="numeric" placeholder={placeholder} value={value} onChange={(e) => onChange(e.target.value)} />
    </div>
  );
}

function RemoveButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <Button type="button" variant="ghost" size="icon-lg" aria-label={label} title={label} onClick={onClick}>
      <X className="size-4" aria-hidden />
    </Button>
  );
}

function AddButton({ label, onClick, disabled }: { label: string; onClick: () => void; disabled?: boolean }) {
  return (
    <Button type="button" variant="outline" size="sm" className="w-fit" disabled={disabled} onClick={onClick}>
      <Plus className="mr-1.5 size-4" aria-hidden />
      {label}
    </Button>
  );
}

/* ------------------------------------------------------------------ */
/* Mosaic                                                             */
/* ------------------------------------------------------------------ */

export interface MosaicDraft {
  template: TemplateDraft;
  milestones: Array<{ percent: string; droplets: string }>;
  minPixels: string;
}

export const emptyMosaic = (): MosaicDraft => ({
  template: emptyTemplate(),
  milestones: [
    { percent: "25", droplets: "" },
    { percent: "50", droplets: "" },
    { percent: "100", droplets: "" },
  ],
  minPixels: "50",
});

/** Even steps up to 100 for `count` milestones: 5 gives 20, 40, 60, 80, 100. */
export function evenPercents(count: number): number[] {
  return Array.from({ length: count }, (_, index) => Math.round(((index + 1) * 100) / count));
}

export function MosaicForm({ value, onChange }: { value: MosaicDraft; onChange: (next: MosaicDraft) => void }) {
  const t = useT();
  const setMilestone = (index: number, patch: Partial<MosaicDraft["milestones"][number]>) =>
    onChange({ ...value, milestones: value.milestones.map((m, i) => (i === index ? { ...m, ...patch } : m)) });
  return (
    <>
      <TemplateInput idPrefix="event-mosaic" value={value.template} onChange={(template) => onChange({ ...value, template })} />
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1.5 text-sm font-medium">{t("admin.events.milestones.title")}</legend>
        {value.milestones.map((milestone, index) => (
          <div key={index} className="flex items-end gap-2">
            <NumberField
              id={`event-milestone-percent-${index}`}
              label={t("admin.events.milestones.percent")}
              value={milestone.percent}
              onChange={(percent) => setMilestone(index, { percent })}
              className="w-24"
            />
            <NumberField
              id={`event-milestone-droplets-${index}`}
              label={t("admin.events.milestones.droplets")}
              value={milestone.droplets}
              onChange={(droplets) => setMilestone(index, { droplets })}
              placeholder="500"
              className="min-w-0 flex-1"
            />
            <RemoveButton
              label={t("admin.events.milestones.remove", { n: index + 1 })}
              onClick={() => onChange({ ...value, milestones: value.milestones.filter((_, i) => i !== index) })}
            />
          </div>
        ))}
        <div className="flex flex-wrap gap-2">
          <AddButton
            label={t("admin.events.milestones.add")}
            disabled={value.milestones.length >= 10}
            onClick={() => onChange({ ...value, milestones: [...value.milestones, { percent: "", droplets: "" }] })}
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="w-fit"
            disabled={value.milestones.length === 0}
            title={t("admin.events.milestones.auto.title")}
            onClick={() => {
              const percents = evenPercents(value.milestones.length);
              onChange({ ...value, milestones: value.milestones.map((m, i) => ({ ...m, percent: String(percents[i]) })) });
            }}
          >
            {t("admin.events.milestones.auto")}
          </Button>
        </div>
      </fieldset>
      <NumberField
        id="event-mosaic-min"
        label={t("admin.events.field.minPixels")}
        value={value.minPixels}
        onChange={(minPixels) => onChange({ ...value, minPixels })}
        className="sm:w-1/2"
      />
    </>
  );
}

/* ------------------------------------------------------------------ */
/* World tour                                                         */
/* ------------------------------------------------------------------ */

export interface TourStopDraft {
  title: string;
  reward: string;
  template: TemplateDraft;
}

export interface TourDraft {
  stops: TourStopDraft[];
  completePercent: string;
}

const emptyStop = (): TourStopDraft => ({ title: "", reward: "", template: emptyTemplate() });

export const emptyTour = (): TourDraft => ({ stops: [emptyStop(), emptyStop()], completePercent: "95" });

export function TourForm({ value, onChange }: { value: TourDraft; onChange: (next: TourDraft) => void }) {
  const t = useT();
  const setStop = (index: number, patch: Partial<TourStopDraft>) =>
    onChange({ ...value, stops: value.stops.map((stop, i) => (i === index ? { ...stop, ...patch } : stop)) });
  return (
    <>
      {value.stops.map((stop, index) => (
        <fieldset key={index} className="flex flex-col gap-3 rounded-lg border border-border p-3">
          <legend className="flex items-center gap-1 px-1 text-sm font-medium">
            {t("admin.events.tour.stop", { n: index + 1 })}
            {value.stops.length > 1 ? (
              <RemoveButton
                label={t("admin.events.tour.removeStop", { n: index + 1 })}
                onClick={() => onChange({ ...value, stops: value.stops.filter((_, i) => i !== index) })}
              />
            ) : null}
          </legend>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`event-stop-title-${index}`}>{t("admin.events.tour.stopTitle")}</Label>
              <Input
                id={`event-stop-title-${index}`}
                maxLength={80}
                value={stop.title}
                onChange={(e) => setStop(index, { title: e.target.value })}
              />
            </div>
            <NumberField
              id={`event-stop-reward-${index}`}
              label={t("admin.events.tour.stopReward")}
              value={stop.reward}
              onChange={(reward) => setStop(index, { reward })}
              placeholder="10000"
            />
          </div>
          <TemplateInput idPrefix={`event-stop-${index}`} value={stop.template} onChange={(template) => setStop(index, { template })} />
        </fieldset>
      ))}
      <AddButton
        label={t("admin.events.tour.addStop")}
        disabled={value.stops.length >= 100}
        onClick={() => onChange({ ...value, stops: [...value.stops, emptyStop()] })}
      />
      <NumberField
        id="event-tour-complete"
        label={t("admin.events.field.completePercent")}
        value={value.completePercent}
        onChange={(completePercent) => onChange({ ...value, completePercent })}
        className="sm:w-1/2"
      />
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Tile build                                                         */
/* ------------------------------------------------------------------ */

export interface TileBuildDraft {
  template: TemplateDraft;
  /** Several files: how many tiles per row. */
  columns: string;
  order: "rows" | "columns";
  /** Droplet pool of each tile. */
  reward: string;
  completePercent: string;
}

export const emptyTileBuild = (): TileBuildDraft => ({
  template: emptyTemplate(),
  columns: "4",
  order: "rows",
  reward: "",
  completePercent: "95",
});

export function TileBuildForm({ value, onChange }: { value: TileBuildDraft; onChange: (next: TileBuildDraft) => void }) {
  const t = useT();
  const several = value.template.files.length > 1;
  return (
    <>
      <TemplateInput
        idPrefix="event-build"
        multiple
        snapToTile
        order={value.order}
        columns={parseWholeNumber(value.columns) ?? 1}
        value={value.template}
        onChange={(template) => onChange({ ...value, template })}
      />
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {several ? (
          <NumberField
            id="event-build-columns"
            label={t("admin.events.build.columns")}
            value={value.columns}
            onChange={(columns) => onChange({ ...value, columns })}
          />
        ) : null}
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="event-build-order">{t("admin.events.build.order")}</Label>
          <Select value={value.order} onValueChange={(order) => onChange({ ...value, order: order as TileBuildDraft["order"] })}>
            <SelectTrigger id="event-build-order">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="rows">{t("admin.events.build.order.rows")}</SelectItem>
              <SelectItem value="columns">{t("admin.events.build.order.columns")}</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <NumberField
          id="event-build-reward"
          label={t("admin.events.build.reward")}
          value={value.reward}
          onChange={(reward) => onChange({ ...value, reward })}
          placeholder="10000"
        />
        <NumberField
          id="event-build-complete"
          label={t("admin.events.field.completePercent")}
          value={value.completePercent}
          onChange={(completePercent) => onChange({ ...value, completePercent })}
        />
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Colour clash                                                       */
/* ------------------------------------------------------------------ */

export interface ClashDraft {
  /** Keys of the picked team palettes (game/clash.ts CLASH_PRESETS), in pick order. */
  presets: string[];
  prize: string;
  participation: string;
  minPixels: string;
}

export const emptyClash = (): ClashDraft => ({ presets: [], prize: "", participation: "", minPixels: "25" });

export const MAX_CLASH_TEAMS = 8;

export function ClashForm({ value, onChange }: { value: ClashDraft; onChange: (next: ClashDraft) => void }) {
  const t = useT();
  const labelId = useId();
  const toggle = (key: string) =>
    onChange({
      ...value,
      presets: value.presets.includes(key)
        ? value.presets.filter((k) => k !== key)
        : value.presets.length < MAX_CLASH_TEAMS
          ? [...value.presets, key]
          : value.presets,
    });
  const paidPicked = CLASH_PRESETS.filter((preset) => value.presets.includes(preset.key)).flatMap((preset) =>
    preset.colors.filter((c) => isPaidColor(c)),
  );
  return (
    <>
      <div className="flex flex-col gap-1.5">
        <Label id={labelId}>{t("admin.events.clash.colors", { count: value.presets.length, max: MAX_CLASH_TEAMS })}</Label>
        {/* One button per team palette: its three colours and its name. */}
        <div role="group" aria-labelledby={labelId} className="grid grid-cols-2 gap-1.5 sm:grid-cols-5">
          {CLASH_PRESETS.map((preset) => {
            const picked = value.presets.includes(preset.key);
            const paid = preset.colors.some((c) => isPaidColor(c));
            const colorNames = preset.colors.map((c) => PALETTE[c]?.name ?? String(c)).join(", ");
            return (
              <button
                key={preset.key}
                type="button"
                aria-pressed={picked}
                aria-label={paid ? t("admin.events.clash.premiumColor", { name: preset.name }) : preset.name}
                title={colorNames}
                onClick={() => toggle(preset.key)}
                className={cn(
                  "relative flex h-11 items-center gap-2 rounded-md border px-2 text-sm transition-shadow sm:h-10",
                  picked ? "border-primary ring-2 ring-primary ring-offset-1 ring-offset-surface" : "border-border",
                )}
              >
                <span className="flex shrink-0 gap-0.5" aria-hidden>
                  {preset.colors.map((c) => (
                    <span key={c} className="size-4 rounded-sm border border-text/20" style={{ backgroundColor: PALETTE[c]?.hex }} />
                  ))}
                </span>
                <span className="min-w-0 truncate">{preset.name}</span>
                {paid ? (
                  <span className="absolute -right-1 -top-1 size-2.5 rounded-full border border-surface bg-warning" aria-hidden />
                ) : null}
              </button>
            );
          })}
        </div>
      </div>
      <p className="flex items-center gap-1.5 text-xs text-text-muted">
        <span className="size-2.5 rounded-full border border-surface bg-warning" aria-hidden />
        {t("admin.events.clash.premiumLegend")}
      </p>
      {paidPicked.length > 0 ? (
        <PaidWarning
          text={t("admin.events.clash.paidWarning", {
            names: paidPicked.map((index) => PALETTE[index]?.name ?? String(index)).join(", "),
          })}
        />
      ) : null}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <NumberField
          id="event-clash-prize"
          label={t("admin.events.clash.prize")}
          value={value.prize}
          onChange={(prize) => onChange({ ...value, prize })}
          placeholder="5000"
        />
        <NumberField
          id="event-clash-participation"
          label={t("admin.events.clash.participation")}
          value={value.participation}
          onChange={(participation) => onChange({ ...value, participation })}
          placeholder="500"
        />
        <NumberField
          id="event-clash-min"
          label={t("admin.events.field.minPixels")}
          value={value.minPixels}
          onChange={(minPixels) => onChange({ ...value, minPixels })}
        />
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Treasure hunt                                                      */
/* ------------------------------------------------------------------ */

export interface TreasureSpotDraft {
  position: string;
  radius: string;
  clue: string;
  winners: string;
  droplets: string;
}

export interface TreasureDraft {
  spots: TreasureSpotDraft[];
}

const emptySpot = (): TreasureSpotDraft => ({ position: "", radius: "3", clue: "", winners: "3", droplets: "" });

export const emptyTreasure = (): TreasureDraft => ({ spots: [emptySpot()] });

export function TreasureForm({ value, onChange }: { value: TreasureDraft; onChange: (next: TreasureDraft) => void }) {
  const t = useT();
  const setSpot = (index: number, patch: Partial<TreasureSpotDraft>) =>
    onChange({ spots: value.spots.map((spot, i) => (i === index ? { ...spot, ...patch } : spot)) });
  return (
    <>
      {value.spots.map((spot, index) => {
        const place = parsePixelInput(spot.position);
        return (
        <fieldset key={index} className="flex flex-col gap-3 rounded-lg border border-border p-3">
          <legend className="flex items-center gap-1 px-1 text-sm font-medium">
            {t("admin.events.treasure.spot", { n: index + 1 })}
            {value.spots.length > 1 ? (
              <RemoveButton
                label={t("admin.events.treasure.removeSpot", { n: index + 1 })}
                onClick={() => onChange({ spots: value.spots.filter((_, i) => i !== index) })}
              />
            ) : null}
          </legend>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`event-spot-clue-${index}`}>{t("admin.events.treasure.clue")}</Label>
            <Textarea
              id={`event-spot-clue-${index}`}
              rows={2}
              maxLength={500}
              value={spot.clue}
              onChange={(e) => setSpot(index, { clue: e.target.value })}
            />
          </div>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="col-span-2 flex flex-col gap-1.5 sm:col-span-1">
              <Label htmlFor={`event-spot-position-${index}`}>{t("admin.events.treasure.position")}</Label>
              <Input
                id={`event-spot-position-${index}`}
                placeholder={POSITION_PLACEHOLDER}
                value={spot.position}
                onChange={(e) => setSpot(index, { position: e.target.value })}
              />
            </div>
            <NumberField
              id={`event-spot-radius-${index}`}
              label={t("admin.events.treasure.radius")}
              value={spot.radius}
              onChange={(radius) => setSpot(index, { radius })}
            />
            <NumberField
              id={`event-spot-winners-${index}`}
              label={t("admin.events.treasure.winners")}
              value={spot.winners}
              onChange={(winners) => setSpot(index, { winners })}
            />
            <NumberField
              id={`event-spot-droplets-${index}`}
              label={t("admin.events.treasure.droplets")}
              value={spot.droplets}
              onChange={(droplets) => setSpot(index, { droplets })}
              placeholder="5000"
            />
          </div>
          {place ? <SpotPreview tileX={place.tileX} tileY={place.tileY} x={place.x} y={place.y} /> : null}
        </fieldset>
        );
      })}
      <AddButton
        label={t("admin.events.treasure.addSpot")}
        disabled={value.spots.length >= 20}
        onClick={() => onChange({ spots: [...value.spots, emptySpot()] })}
      />
    </>
  );
}

export interface HillDraft {
  /** The square's top-left pixel, as for a treasure spot. */
  corner: string;
  size: string;
  prize: string;
  minPixels: string;
}

export const emptyHill = (): HillDraft => ({ corner: "", size: "20", prize: "", minPixels: "10" });

export function HillForm({ value, onChange }: { value: HillDraft; onChange: (next: HillDraft) => void }) {
  const t = useT();
  const place = parsePixelInput(value.corner);
  const set = (patch: Partial<HillDraft>) => onChange({ ...value, ...patch });
  return (
    <fieldset className="flex flex-col gap-3 rounded-lg border border-border p-3">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="col-span-2 flex flex-col gap-1.5 sm:col-span-1">
          <Label htmlFor="event-hill-corner">{t("admin.events.hill.corner")}</Label>
          <Input id="event-hill-corner" placeholder={POSITION_PLACEHOLDER} value={value.corner} onChange={(e) => set({ corner: e.target.value })} />
        </div>
        <NumberField id="event-hill-size" label={t("admin.events.hill.size")} value={value.size} onChange={(size) => set({ size })} />
        <NumberField id="event-hill-prize" label={t("admin.events.hill.prize")} value={value.prize} onChange={(prize) => set({ prize })} placeholder="5000" />
        <NumberField id="event-hill-min" label={t("admin.events.hill.minPixels")} value={value.minPixels} onChange={(minPixels) => set({ minPixels })} />
      </div>
      {place ? <SpotPreview tileX={place.tileX} tileY={place.tileY} x={place.x} y={place.y} /> : null}
    </fieldset>
  );
}

export interface BlindDraft {
  /** The box's top-left pixel, as for a treasure spot. */
  corner: string;
  width: string;
  height: string;
  prize: string;
  minPixels: string;
}

export const emptyBlind = (): BlindDraft => ({ corner: "", width: "100", height: "100", prize: "", minPixels: "20" });

export function BlindForm({ value, onChange }: { value: BlindDraft; onChange: (next: BlindDraft) => void }) {
  const t = useT();
  const place = parsePixelInput(value.corner);
  const set = (patch: Partial<BlindDraft>) => onChange({ ...value, ...patch });
  return (
    <fieldset className="flex flex-col gap-3 rounded-lg border border-border p-3">
      <p className="text-xs text-text-muted">{t("admin.events.blind.hint")}</p>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        <div className="col-span-2 flex flex-col gap-1.5 sm:col-span-1">
          <Label htmlFor="event-blind-corner">{t("admin.events.blind.corner")}</Label>
          <Input id="event-blind-corner" placeholder={POSITION_PLACEHOLDER} value={value.corner} onChange={(e) => set({ corner: e.target.value })} />
        </div>
        <NumberField id="event-blind-width" label={t("admin.events.blind.width")} value={value.width} onChange={(width) => set({ width })} />
        <NumberField id="event-blind-height" label={t("admin.events.blind.height")} value={value.height} onChange={(height) => set({ height })} />
        <NumberField id="event-blind-prize" label={t("admin.events.blind.prize")} value={value.prize} onChange={(prize) => set({ prize })} placeholder="500" />
        <NumberField id="event-blind-min" label={t("admin.events.hill.minPixels")} value={value.minPixels} onChange={(minPixels) => set({ minPixels })} />
      </div>
      {place ? <SpotPreview tileX={place.tileX} tileY={place.tileY} x={place.x} y={place.y} /> : null}
    </fieldset>
  );
}

/* ------------------------------------------------------------------ */
/* Draft to request                                                   */
/* ------------------------------------------------------------------ */

export interface TypedDrafts {
  mosaic: MosaicDraft;
  tour: TourDraft;
  tilebuild: TileBuildDraft;
  clash: ClashDraft;
  treasure: TreasureDraft;
  hill: HillDraft;
  blind: BlindDraft;
}

export const emptyDrafts = (): TypedDrafts => ({
  mosaic: emptyMosaic(),
  tour: emptyTour(),
  tilebuild: emptyTileBuild(),
  clash: emptyClash(),
  treasure: emptyTreasure(),
  hill: emptyHill(),
  blind: emptyBlind(),
});

export interface TemplateUpload {
  stop: number;
  tile: TemplateTile;
}

/** One uploaded image that gets a share code when the event starts. */
export interface TemplateShare {
  tiles: TemplateTile[];
  /** Added to the event title in the share's name. */
  label: string | null;
  /** Stops whose notices carry the code; null puts it on the event itself. */
  stops: number[] | null;
}

export type BuiltEvent =
  | {
      ok: true;
      request: Pick<CreateGameEventRequest, "config" | "tiles">;
      /** Template tiles to upload before the event is created. */
      uploads: TemplateUpload[];
      shares: TemplateShare[];
    }
  | { ok: false; problem: TranslationKey };

const fail = (problem: TranslationKey): BuiltEvent => ({ ok: false, problem });

/** A whole number in range; "" counts as `empty` when given. */
function amount(text: string, min: number, max: number, empty?: number): number | null {
  if (text.trim() === "" && empty !== undefined) return empty;
  const value = parseWholeNumber(text);
  return value !== null && value >= min && value <= max ? value : null;
}

const MAX_DROPLETS = 100_000_000;

function templateTiles(template: TemplateDraft): TemplateTile[] | TranslationKey {
  if (template.problem) return template.problem;
  if (!template.tiles || template.tiles.length === 0) return "admin.events.template.missing";
  return template.tiles;
}

/** Checks the draft of `type` and builds the type's part of the request. */
export function buildTypedEvent(type: Exclude<GameEventType, "classic">, drafts: TypedDrafts, pickedTiles: GameEventTile[]): BuiltEvent {
  if (type === "mosaic") {
    const draft = drafts.mosaic;
    const tiles = templateTiles(draft.template);
    if (typeof tiles === "string") return fail(tiles);
    const milestones: { percent: number; droplets: number }[] = [];
    for (const row of draft.milestones) {
      // A row without an amount is no milestone (the form starts with three such rows).
      if (row.droplets.trim() === "") continue;
      const percent = amount(row.percent, 1, 100);
      const droplets = amount(row.droplets, 1, MAX_DROPLETS);
      if (percent === null || droplets === null) return fail("admin.events.problem.milestone");
      if (milestones.some((m) => m.percent === percent)) return fail("admin.events.problem.milestoneTwice");
      milestones.push({ percent, droplets });
    }
    const minPixels = amount(draft.minPixels, 1, 1_000_000, 1);
    if (minPixels === null) return fail("admin.events.problem.minPixels");
    return { ok: true, request: { config: { milestones, minPixels } }, uploads: tiles.map((tile) => ({ stop: 0, tile })), shares: [{ tiles, label: null, stops: null }] };
  }
  if (type === "tour") {
    const draft = drafts.tour;
    const uploads: TemplateUpload[] = [];
    const shares: TemplateShare[] = [];
    const stops = [];
    for (const [index, stop] of draft.stops.entries()) {
      const tiles = templateTiles(stop.template);
      if (typeof tiles === "string") return fail(tiles);
      const reward = amount(stop.reward, 0, MAX_DROPLETS, 0);
      if (reward === null) return fail("admin.events.problem.reward");
      stops.push({ title: stop.title.trim() || null, reward });
      uploads.push(...tiles.map((tile) => ({ stop: index, tile })));
      shares.push({ tiles, label: stop.title.trim() || String(index + 1), stops: [index] });
    }
    if (uploads.length > 100) return fail("admin.events.template.tooManyTiles");
    const completePercent = amount(draft.completePercent, 1, 100, 95);
    if (completePercent === null) return fail("admin.events.problem.completePercent");
    return { ok: true, request: { config: { stops, completePercent } }, uploads, shares };
  }
  if (type === "tilebuild") {
    const draft = drafts.tilebuild;
    const tiles = templateTiles(draft.template);
    if (typeof tiles === "string") return fail(tiles);
    const reward = amount(draft.reward, 0, MAX_DROPLETS, 0);
    if (reward === null) return fail("admin.events.problem.reward");
    const completePercent = amount(draft.completePercent, 1, 100, 95);
    if (completePercent === null) return fail("admin.events.problem.completePercent");
    const ordered = orderTiles(tiles, draft.order);
    return {
      ok: true,
      request: { config: { stops: ordered.map(() => ({ reward })), completePercent } },
      uploads: ordered.map((tile, stop) => ({ stop, tile })),
      // One code per tile: the notice of the open tile carries that tile's template.
      shares: ordered.map((tile, stop) => ({ tiles: [tile], label: String(stop + 1), stops: [stop] })),
    };
  }
  if (type === "clash") {
    const draft = drafts.clash;
    if (pickedTiles.length === 0) return fail("admin.events.problem.tiles");
    if (draft.presets.length < 2) return fail("admin.events.problem.teams");
    const prize = amount(draft.prize, 0, MAX_DROPLETS);
    const participation = amount(draft.participation, 0, MAX_DROPLETS, 0);
    if (prize === null || participation === null) return fail("admin.events.problem.reward");
    const minPixels = amount(draft.minPixels, 1, 1_000_000, 1);
    if (minPixels === null) return fail("admin.events.problem.minPixels");
    return {
      ok: true,
      request: { tiles: pickedTiles, config: { teams: CLASH_PRESETS.filter((preset) => draft.presets.includes(preset.key)).map((preset) => ({
            preset: preset.key,
            colorId: preset.colorId,
            colors: [...preset.colors],
          })), prize, participation, minPixels } },
      uploads: [],
      shares: [],
    };
  }
  if (type === "blind") {
    const draft = drafts.blind;
    const place = parsePixelInput(draft.corner);
    if (!place) return fail("admin.events.problem.blindCorner");
    const width = amount(draft.width, 10, 1000, 100);
    const height = amount(draft.height, 10, 1000, 100);
    if (width === null || height === null || place.x + width > 1000 || place.y + height > 1000) return fail("admin.events.problem.blindSize");
    const prize = amount(draft.prize, 0, MAX_DROPLETS);
    if (prize === null) return fail("admin.events.problem.reward");
    const minPixels = amount(draft.minPixels, 1, width * height, 1);
    if (minPixels === null) return fail("admin.events.problem.minPixels");
    return { ok: true, request: { config: { ...place, width, height, prize, minPixels } }, uploads: [], shares: [] };
  }
  if (type === "hill") {
    const draft = drafts.hill;
    const place = parsePixelInput(draft.corner);
    if (!place) return fail("admin.events.problem.hillCorner");
    const size = amount(draft.size, 5, 200, 20);
    if (size === null || place.x + size > 1000 || place.y + size > 1000) return fail("admin.events.problem.hillSize");
    const prize = amount(draft.prize, 0, MAX_DROPLETS);
    if (prize === null) return fail("admin.events.problem.reward");
    const minPixels = amount(draft.minPixels, 1, size * size, 1);
    if (minPixels === null) return fail("admin.events.problem.minPixels");
    return { ok: true, request: { config: { ...place, size, prize, minPixels } }, uploads: [], shares: [] };
  }
  const spots: TreasureSpotConfig[] = [];
  for (const spot of drafts.treasure.spots) {
    const place = parsePixelInput(spot.position);
    if (!place) return fail("admin.events.problem.spotPosition");
    const clue = spot.clue.trim();
    if (clue === "") return fail("admin.events.problem.clue");
    const radius = amount(spot.radius, 0, 50, 0);
    const winners = amount(spot.winners, 1, 100, 1);
    const droplets = amount(spot.droplets, 0, MAX_DROPLETS);
    if (radius === null) return fail("admin.events.problem.radius");
    if (winners === null) return fail("admin.events.problem.winners");
    if (droplets === null) return fail("admin.events.problem.reward");
    spots.push({ ...place, radius, clue, winners, droplets });
  }
  return { ok: true, request: { config: { spots } }, uploads: [], shares: [] };
}

/**
 * Droplets the stop or tile pools of a tour or tile build add up to, or null
 * for the other types. The completion bonus comes on top of it.
 */
export function poolsTotal(type: GameEventType, drafts: TypedDrafts): number | null {
  if (type === "tour") return drafts.tour.stops.reduce((sum, stop) => sum + (parseWholeNumber(stop.reward) ?? 0), 0);
  if (type === "tilebuild") {
    return (drafts.tilebuild.template.tiles?.length ?? 0) * (parseWholeNumber(drafts.tilebuild.reward) ?? 0);
  }
  return null;
}

/**
 * Sends one template tile, trying again when the server is briefly away
 * (a restart answers 502 to 504 for a few seconds, or drops the connection).
 * The upload replaces the same tile, so sending it twice is harmless.
 */
/** The request with the share codes put where their notices read them. */
export function withShareCodes(
  request: Pick<CreateGameEventRequest, "config" | "tiles">,
  shares: TemplateShare[],
  codes: (string | null)[],
): Pick<CreateGameEventRequest, "config" | "tiles" | "templateCode"> {
  let templateCode: string | undefined;
  const config = request.config as { stops?: object[] } | undefined;
  const stops = config?.stops?.map((stop) => ({ ...stop }));
  for (const [index, share] of shares.entries()) {
    const code = codes[index];
    if (!code) continue;
    if (share.stops === null) templateCode = code;
    else if (stops) for (const stop of share.stops) stops[stop] = { ...stops[stop], templateCode: code };
  }
  return {
    ...request,
    ...(stops ? { config: { ...config, stops } as CreateGameEventRequest["config"] } : {}),
    ...(templateCode ? { templateCode } : {}),
  };
}

export async function uploadWithRetry(send: () => Promise<unknown>, waits: number[] = [1500, 4000, 8000]): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await send();
      return;
    } catch (error) {
      const away = !(error instanceof ApiError) || error.status === 0 || (error.status >= 502 && error.status <= 504);
      if (!away || attempt >= waits.length) throw error;
      await new Promise((resolve) => setTimeout(resolve, waits[attempt]));
    }
  }
}
