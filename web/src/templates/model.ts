/**
 * The template data model: a reference image pinned on the canvas at a world
 * pixel, with a size and a look. One record serves the player's own list, the
 * account copy on the server and a share code; later features (an alliance
 * template with shared progress, a moderator restoring a template's area)
 * reuse the same fields.
 *
 * Every record that comes from storage, the server, a share code or the old
 * template tool goes through `normalizeTemplate`: fields are checked and
 * repaired, unknown fields are dropped.
 */
import { WORLD_PIXELS, wrapGlobalX } from "@/game/coords";
import { isPaletteIndex } from "@/game/palette";

/** Limits the account storage enforces; the app applies them to every new template. */
export const TEMPLATE_LIMITS = {
  maxTemplates: 30,
  /** Decoded image bytes. */
  maxImageBytes: 2 * 1024 * 1024,
  /** Pixels of the image and of the placed size. */
  maxPixels: 4_000_000,
  maxSide: 4000,
  nameMax: 200,
} as const;

export interface Template {
  /** Local id, made in this browser. */
  id: string;
  /** Id of the account copy; null while the template lives on this device only. */
  remoteId: number | null;
  /** Account that owns the copy; null: not tied to an account. */
  owner: number | null;
  name: string;
  /** The image as a data URL, never rewritten: a share code is found by it. */
  image: string;
  naturalW: number;
  naturalH: number;
  /** World pixel of the top-left corner. */
  gx: number;
  gy: number;
  /** Placed size in world pixels. */
  w: number;
  h: number;
  opacity: number;
  visible: boolean;
  /** Locked templates cannot be moved or resized. */
  locked: boolean;
  aspectLock: boolean;
  /** Easy paint: strokes select only this template's pixels of the selected colour. */
  easyPaint: boolean;
  /** Palette colours left out of the template. */
  disabled: number[];
  /** Place in the list, lowest first; the account keeps it too. */
  sortOrder: number;
  /** Local change time, ms. */
  updatedAt: number;
  /** The server's `updatedAt` of the copy this record was last in step with. */
  remoteUpdatedAt: string | null;
  /** The server's hash of the image this record holds; null when it was never uploaded. */
  remoteImageHash: string | null;
  /** Local changes the account copy does not have yet. */
  dirty: boolean;
  /** The image itself changed since the last upload. */
  imageDirty: boolean;
}

/** The fields a player or a share code sets; the rest is bookkeeping. */
export type TemplateFields = Pick<
  Template,
  "name" | "image" | "naturalW" | "naturalH" | "gx" | "gy" | "w" | "h" | "opacity" | "visible" | "locked" | "aspectLock" | "easyPaint" | "disabled"
>;

export { isPaletteIndex };

/** Unique valid palette indices, ascending. */
export function paletteIndices(list: unknown): number[] {
  if (!Array.isArray(list)) return [];
  return [...new Set(list.filter(isPaletteIndex))].sort((a, b) => a - b);
}

/** Text without control characters, trimmed and capped. */
export function cleanName(value: unknown, fallback = "", max: number = TEMPLATE_LIMITS.nameMax): string {
  let out = "";
  for (const ch of String(value ?? "")) {
    const c = ch.codePointAt(0)!;
    out += c < 32 || (c >= 127 && c < 160) || c === 0x2028 || c === 0x2029 ? " " : ch;
  }
  out = [...out.trim()].slice(0, max).join("").trim();
  return out || fallback;
}

const finite = (value: unknown): number | null => {
  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
  return Number.isFinite(n) ? n : null;
};

const size = (value: unknown): number | null => {
  const n = finite(value);
  return n != null && n > 0 ? Math.max(1, Math.round(n)) : null;
};

export const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export const isImageDataUrl = (value: unknown): value is string =>
  typeof value === "string" && /^data:image\/[a-z0-9.+-]+;base64,/i.test(value);

/** A placed size that fits the limits, keeping the shape. */
export function fitSize(w: number, h: number): { w: number; h: number } {
  const scale = Math.min(1, TEMPLATE_LIMITS.maxSide / w, TEMPLATE_LIMITS.maxSide / h, Math.sqrt(TEMPLATE_LIMITS.maxPixels / (w * h)));
  return { w: Math.max(1, Math.floor(w * scale)), h: Math.max(1, Math.floor(h * scale)) };
}

/** A position on the world: X wraps, Y keeps the whole template on the map. */
export function clampPosition(gx: number, gy: number, h: number): { gx: number; gy: number } {
  return { gx: wrapGlobalX(Math.round(gx)), gy: clamp(Math.round(gy), 0, Math.max(0, WORLD_PIXELS - h)) };
}

export function newTemplateId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return `t-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** One record, repaired; null when it cannot be used (no image, no size). */
export function normalizeTemplate(raw: unknown): Template | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (!isImageDataUrl(r.image)) return null;
  const naturalW = size(r.naturalW);
  const naturalH = size(r.naturalH);
  let w = size(r.w) ?? naturalW;
  let h = size(r.h) ?? naturalH;
  if (w == null || h == null) return null;
  ({ w, h } = fitSize(w, h));
  const position = clampPosition(finite(r.gx) ?? 0, finite(r.gy) ?? 0, h);
  const bool = (value: unknown, fallback: boolean) => (typeof value === "boolean" ? value : fallback);
  const opacity = finite(r.opacity);
  const remoteId = finite(r.remoteId);
  const owner = finite(r.owner);
  return {
    id: typeof r.id === "string" && r.id ? r.id.slice(0, 64) : newTemplateId(),
    remoteId: remoteId != null && Number.isInteger(remoteId) && remoteId > 0 ? remoteId : null,
    owner: owner != null && Number.isInteger(owner) ? owner : null,
    name: cleanName(r.name, "Template"),
    image: r.image,
    naturalW: naturalW ?? w,
    naturalH: naturalH ?? h,
    ...position,
    w,
    h,
    opacity: opacity == null ? 0.7 : clamp(opacity, 0, 1),
    visible: bool(r.visible, true),
    locked: bool(r.locked, false),
    aspectLock: bool(r.aspectLock, true),
    easyPaint: bool(r.easyPaint, false),
    disabled: paletteIndices(r.disabled),
    sortOrder: clamp(Math.round(finite(r.sortOrder) ?? 0), 0, 1_000_000),
    updatedAt: finite(r.updatedAt) ?? Date.now(),
    remoteUpdatedAt: typeof r.remoteUpdatedAt === "string" ? r.remoteUpdatedAt : null,
    remoteImageHash: typeof r.remoteImageHash === "string" ? r.remoteImageHash : null,
    dirty: bool(r.dirty, false),
    imageDirty: bool(r.imageDirty, false),
  };
}

/** Decoded size of a base64 data URL's image, in bytes. */
export function dataUrlBytes(image: string): number {
  const at = image.indexOf(",");
  const base64 = at < 0 ? "" : image.slice(at + 1);
  const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((base64.length * 3) / 4) - padding);
}

/** Why a template cannot be saved to the account, or null when it can. */
export function accountBlocker(t: Pick<Template, "image" | "naturalW" | "naturalH" | "w" | "h">): "format" | "bytes" | "pixels" | null {
  if (!/^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+=*$/.test(t.image)) return "format";
  if (dataUrlBytes(t.image) > TEMPLATE_LIMITS.maxImageBytes) return "bytes";
  const { maxSide, maxPixels } = TEMPLATE_LIMITS;
  if (t.naturalW > maxSide || t.naturalH > maxSide || t.naturalW * t.naturalH > maxPixels) return "pixels";
  if (t.w > maxSide || t.h > maxSide || t.w * t.h > maxPixels) return "pixels";
  return null;
}

/** "[tx, ty] · x, y" of the top-left corner: the format the search box and pixel panel use. */
export function positionText(gx: number, gy: number): string {
  const x = wrapGlobalX(gx);
  return `[${Math.floor(x / 1000)}, ${Math.floor(gy / 1000)}] · ${x % 1000}, ${gy % 1000}`;
}

/** Reads "[tx, ty] · x, y", "tx ty x y" or "gx, gy" back into a world pixel. */
export function parsePosition(text: string): { gx: number; gy: number } | null {
  const numbers = (text.match(/-?\d+/g) ?? []).map(Number);
  if (numbers.some((n) => !Number.isFinite(n))) return null;
  if (numbers.length === 4) {
    const [tx, ty, x, y] = numbers as [number, number, number, number];
    if (tx < 0 || tx > 2047 || ty < 0 || ty > 2047 || x < 0 || x > 999 || y < 0 || y > 999) return null;
    return { gx: tx * 1000 + x, gy: ty * 1000 + y };
  }
  if (numbers.length === 2) {
    const [gx, gy] = numbers as [number, number];
    if (gx < 0 || gx >= WORLD_PIXELS || gy < 0 || gy >= WORLD_PIXELS) return null;
    return { gx, gy };
  }
  return null;
}

export type Corner = "nw" | "ne" | "sw" | "se";
export interface Rect {
  gx: number;
  gy: number;
  w: number;
  h: number;
}

/** The new rectangle when `corner` is dragged by (dx, dy) world pixels; the opposite corner stays put. */
export function resizeFromCorner(
  start: Rect,
  corner: Corner,
  dx: number,
  dy: number,
  keepShape: boolean,
): Rect {
  const west = corner === "nw" || corner === "sw";
  const north = corner === "nw" || corner === "ne";
  let w = Math.max(1, Math.round(start.w + (west ? -dx : dx)));
  let h = Math.max(1, Math.round(start.h + (north ? -dy : dy)));
  if (keepShape) {
    // The side that moved more, relative to its length, leads.
    const ratio = start.w / start.h;
    if (Math.abs(w - start.w) / start.w >= Math.abs(h - start.h) / start.h) h = Math.max(1, Math.round(w / ratio));
    else w = Math.max(1, Math.round(h * ratio));
  }
  // The size limit applies here, before the position: cut down afterwards, a
  // west or north corner would drag the whole image along past the limit.
  ({ w, h } = fitSize(w, h));
  return { w, h, gx: west ? start.gx + start.w - w : start.gx, gy: north ? start.gy + start.h - h : start.gy };
}

/** Which template pixels are drawn: every one, the edges of each colour area, or only the outer edge. */
export type OutlineMode = "off" | "all" | "outer";
export const OUTLINE_MODES: readonly OutlineMode[] = ["off", "all", "outer"];
