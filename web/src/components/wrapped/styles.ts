/**
 * The styles of the recap story. A year names its style in
 * lib/wrapped-palettes.ts; a style says how that year moves and what its
 * shapes are, so two years next to each other share little but the data.
 *
 * The entrances and the shapes of a style are CSS, under
 * `[data-wr-style="name"]` in index.css (transform and opacity only). What
 * needs markup is here: the backdrop, the order an emblem builds in, the
 * progress bar, the corners and the big number.
 */
import { createContext, useContext, type CSSProperties } from "react";
import {
  wrappedPalette,
  type WrappedStyleName,
  type WrappedTheme,
} from "@/lib/wrapped-palettes";

export interface WrappedStyle {
  name: WrappedStyleName;
  /** The moving backdrop (PixelField.tsx). */
  backdrop: "pixels" | "grid" | "fall";
  /** The corners of the slide. */
  stage: string;
  /** One segment of the progress bar, and the row that holds them. */
  progress: { row: string; segment: string };
  /** The big number or name of a slide, the year of the intro and the title of the summary. */
  hero: string;
  heroStyle: (theme: WrappedTheme) => CSSProperties;
  /** The mark before a slide's fact. */
  bullet: string;
  /** A tile of the summary. */
  tile: (theme: WrappedTheme) => { className: string; style: CSSProperties };
  /** When cell (x, y) of an 8 by 8 emblem appears, in ms. */
  emblemDelay: (x: number, y: number) => number;
}

const mix = (colour: string, percent: number) =>
  `color-mix(in srgb, ${colour} ${percent}%, transparent)`;

export const WRAPPED_STYLES: Record<WrappedStyleName, WrappedStyle> = {
  // Loose square pixels, things rise into place, an emblem builds corner to corner.
  arcade: {
    name: "arcade",
    backdrop: "pixels",
    stage: "rounded-3xl",
    progress: { row: "gap-1", segment: "h-1 flex-1 rounded-full" },
    hero: "font-black tracking-tight",
    heroStyle: () => ({}),
    bullet: "size-2.5",
    tile: (theme) => ({
      className: "",
      style: { background: mix(theme.ink, 12) },
    }),
    emblemDelay: (x, y) => 100 + (x + y) * 45,
  },
  // A slow grid and rings, round shapes, things slide in from the side, thin numbers.
  blueprint: {
    name: "blueprint",
    backdrop: "grid",
    stage: "rounded-[2.5rem]",
    progress: { row: "gap-1.5", segment: "size-2.5 flex-none rounded-full" },
    hero: "font-light tracking-tighter",
    heroStyle: () => ({}),
    bullet: "size-2.5 rounded-full",
    tile: (theme) => ({
      className: "rounded-2xl border",
      style: { borderColor: mix(theme.ink, 40) },
    }),
    emblemDelay: (x, y) => 100 + Math.round(Math.hypot(x - 3.5, y - 3.5) * 90),
  },
  // Falling bars, hard corners, things drop from above, capitals with a hard shadow.
  cascade: {
    name: "cascade",
    backdrop: "fall",
    stage: "rounded-md",
    progress: { row: "gap-1", segment: "h-2 flex-1 -skew-x-[20deg]" },
    hero: "font-black uppercase tracking-normal",
    heroStyle: (theme) => ({
      textShadow: `0.05em 0.05em 0 ${mix(theme.ink, 25)}`,
    }),
    bullet: "h-4 w-1",
    tile: (theme) => ({
      className: "border-l-4",
      style: { background: mix(theme.ink, 12), borderColor: theme.a1 },
    }),
    emblemDelay: (x, y) => 100 + x * 60 + (7 - y) * 35,
  },
};

/** The style of a year: decided by the year alone, like its colours. */
export function wrappedStyle(year: number): WrappedStyle {
  return WRAPPED_STYLES[wrappedPalette(year).style];
}

const StyleContext = createContext<WrappedStyle>(WRAPPED_STYLES.arcade);
export const WrappedStyleProvider = StyleContext.Provider;

export function useWrappedStyle(): WrappedStyle {
  return useContext(StyleContext);
}
