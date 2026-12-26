/**
 * "Highlight missing pixels": the missing pixels of the selected colour in
 * bright pink, everything else of the template dark, so what is left to paint
 * stands out on any map style and at any zoom. A pixel already placed in the
 * paint queue goes dark too.
 */
import { PALETTE } from "@/game/palette";

/** Bright pink: far from every palette colour once the rest is dark. */
export const HIGHLIGHT_RGB = [255, 0, 200] as const;
/** The highlight is drawn further out than a template is. */
export const MIN_HIGHLIGHT_ZOOM = 5;
/** Below this many screen pixels a game pixel, a missing pixel is drawn larger. */
export const GROW_BELOW = 5;

/** What to draw for a template pixel. */
export const NONE = 0;
/** The template's colour, darkened. */
export const DIM = 1;
export const MISSING = 2;
/** Only a dark veil over the canvas: painted already, or left out of what the template shows. */
export const VEIL = 3;

export interface HighlightInput {
  /** Every pixel of the template's image; -1: none. */
  image: Int16Array;
  /** The same with only the wanted pixels (no left-out colours, outline mode applied). */
  wanted: Int16Array;
  /** 1 where the canvas is right already; null: not measured yet. */
  correct: Uint8Array | null;
  color: number;
}

export function kindOf({ image, wanted, correct, color }: HighlightInput, p: number, placed: boolean): number {
  if (image[p]! < 0) return NONE;
  if (wanted[p]! < 0 || correct?.[p] === 1) return VEIL;
  return correct && !placed && wanted[p] === color ? MISSING : DIM;
}

export function highlightKinds(input: HighlightInput, placed: ReadonlySet<number>): Uint8Array {
  const kinds = new Uint8Array(input.image.length);
  for (let p = 0; p < kinds.length; p++) kinds[p] = kindOf(input, p, placed.has(p));
  return kinds;
}

/** The template pixels that are in one of the sets but not in both. */
export function changedPixels(before: ReadonlySet<number>, after: ReadonlySet<number>): number[] {
  const changed: number[] = [];
  for (const p of after) if (!before.has(p)) changed.push(p);
  for (const p of before) if (!after.has(p)) changed.push(p);
  return changed;
}

const rgba = (r: number, g: number, b: number, a: number) => ((a << 24) | (b << 16) | (g << 8) | r) >>> 0;

export interface HighlightPiece {
  /** The part of the template, in its pixels. */
  x: number;
  y: number;
  w: number;
  h: number;
  /** The canvas it is drawn on. */
  cw: number;
  ch: number;
  /** Screen pixels a game pixel. */
  scale: number;
}

/** Draw one part of the template, as RGBA bytes of its canvas. */
export function highlightRgba(kinds: Uint8Array, wanted: Int16Array, width: number, piece: HighlightPiece): Uint8ClampedArray {
  const { x: left, y: top, w, h, cw, ch, scale } = piece;
  const out = new Uint32Array(cw * ch);
  const dim = PALETTE.map((color) => rgba(Math.round(color.rgba[0] * 0.35), Math.round(color.rgba[1] * 0.35), Math.round(color.rgba[2] * 0.35), 240));
  const veil = rgba(0, 0, 0, 190);
  for (let cy = 0; cy < ch; cy++) {
    const row = (top + Math.floor(((cy + 0.5) * h) / ch)) * width + left;
    for (let cx = 0; cx < cw; cx++) {
      const p = row + Math.floor(((cx + 0.5) * w) / cw);
      const kind = kinds[p]!;
      if (kind === VEIL) out[cy * cw + cx] = veil;
      else if (kind !== NONE) out[cy * cw + cx] = dim[wanted[p]!]!;
    }
  }
  const [r, g, b] = HIGHLIGHT_RGB;
  const pink = rgba(r, g, b, 255);
  // Small on screen: at least 3 screen pixels wide. Once game pixels can be
  // told apart the extra part is see-through, so the real pixel still shows.
  const growX = scale < GROW_BELOW ? Math.ceil(cw / (w * scale)) : 0;
  const growY = scale < GROW_BELOW ? Math.ceil(ch / (h * scale)) : 0;
  const around = scale < 1 ? pink : rgba(r, g, b, 150);
  const fill = (px: number, py: number, gx: number, gy: number, value: number) => {
    const x0 = Math.max(0, Math.floor((px * cw) / w) - gx);
    const x1 = Math.min(cw, Math.max(Math.floor((px * cw) / w) + 1, Math.floor(((px + 1) * cw) / w)) + gx);
    const y1 = Math.min(ch, Math.max(Math.floor((py * ch) / h) + 1, Math.floor(((py + 1) * ch) / h)) + gy);
    for (let y = Math.max(0, Math.floor((py * ch) / h) - gy); y < y1; y++) out.fill(value, y * cw + x0, y * cw + x1);
  };
  for (const solid of growX > 0 ? [false, true] : [true]) {
    for (let py = 0; py < h; py++) {
      for (let px = 0; px < w; px++) {
        if (kinds[(top + py) * width + left + px] !== MISSING) continue;
        if (solid) fill(px, py, 0, 0, pink);
        else fill(px, py, growX, growY, around);
      }
    }
  }
  return new Uint8ClampedArray(out.buffer);
}
