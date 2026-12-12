/**
 * The look of the yearly recap, one entry per year: its colours and the name
 * of its style (motion and shapes, components/wrapped/styles.ts). A new year
 * is one more entry here. Plain data: the
 * Discord bot mirrors this file value for value (vibeplace-bot,
 * vibeplace_bot/recap_palettes.py, colours only, with a test that compares
 * the two), so
 * keep one theme per line, colours as six-digit hex, and change both.
 *
 * A theme is a background, the text colour on it, and two accents. Every
 * `ink` and `a2` passes 4.5:1 on its `bg`, every `a1` passes 3:1
 * (src/test/lib/wrapped-palettes.test.ts checks it).
 *
 * `cover` colours the intro slide, the summary slide and the saved picture.
 * `slides` colour the slides between them, in order.
 */
export interface WrappedTheme {
  bg: string;
  ink: string;
  a1: string;
  a2: string;
}

/** How a year moves and what its shapes are: components/wrapped/styles.ts has one entry per name. */
export type WrappedStyleName = "arcade" | "blueprint" | "cascade";

export interface WrappedPalette {
  name: string;
  /** The style of the story (not of the saved picture). */
  style: WrappedStyleName;
  cover: WrappedTheme;
  slides: readonly WrappedTheme[];
}

/** The year that gets the first palette; the list repeats after its last one. */
export const WRAPPED_PALETTE_FIRST_YEAR = 2025;

export const WRAPPED_PALETTES: readonly WrappedPalette[] = [
  {
    name: "neon",
    style: "arcade",
    cover: { bg: "#1e1b4b", ink: "#ffffff", a1: "#f472b6", a2: "#fde047" },
    slides: [
      { bg: "#581c87", ink: "#ffffff", a1: "#f0abfc", a2: "#fde047" },
      { bg: "#fde047", ink: "#1e1b4b", a1: "#be185d", a2: "#5b21b6" },
      { bg: "#831843", ink: "#ffffff", a1: "#f9a8d4", a2: "#fde047" },
      { bg: "#fbcfe8", ink: "#1e1b4b", a1: "#3730a3", a2: "#701a75" },
      { bg: "#312e81", ink: "#ffffff", a1: "#a5b4fc", a2: "#f9a8d4" },
      { bg: "#2e1065", ink: "#ffffff", a1: "#fde047", a2: "#f472b6" },
    ],
  },
  {
    name: "forest",
    style: "blueprint",
    cover: { bg: "#052e2b", ink: "#ecfdf5", a1: "#2dd4bf", a2: "#bef264" },
    slides: [
      { bg: "#14532d", ink: "#f0fdf4", a1: "#86efac", a2: "#fde047" },
      { bg: "#bef264", ink: "#052e16", a1: "#047857", a2: "#115e59" },
      { bg: "#134e4a", ink: "#f0fdfa", a1: "#5eead4", a2: "#d9f99d" },
      { bg: "#a7f3d0", ink: "#022c22", a1: "#047857", a2: "#14532d" },
      { bg: "#022c22", ink: "#ecfdf5", a1: "#34d399", a2: "#fbbf24" },
      { bg: "#365314", ink: "#f7fee7", a1: "#bef264", a2: "#5eead4" },
    ],
  },
  {
    name: "ember",
    style: "cascade",
    cover: { bg: "#450a0a", ink: "#fff7ed", a1: "#f87171", a2: "#fdba74" },
    slides: [
      { bg: "#7c2d12", ink: "#fff7ed", a1: "#fdba74", a2: "#fef08a" },
      { bg: "#fed7aa", ink: "#431407", a1: "#c2410c", a2: "#991b1b" },
      { bg: "#7f1d1d", ink: "#fef2f2", a1: "#fca5a5", a2: "#fcd34d" },
      { bg: "#fef3c7", ink: "#450a0a", a1: "#dc2626", a2: "#9a3412" },
      { bg: "#431407", ink: "#ffedd5", a1: "#f97316", a2: "#fca5a5" },
      { bg: "#fdba74", ink: "#431407", a1: "#9a3412", a2: "#7f1d1d" },
    ],
  },
  {
    name: "ocean",
    style: "arcade",
    cover: { bg: "#082f49", ink: "#f0f9ff", a1: "#38bdf8", a2: "#fdba74" },
    slides: [
      { bg: "#1e3a8a", ink: "#eff6ff", a1: "#93c5fd", a2: "#67e8f9" },
      { bg: "#a5f3fc", ink: "#082f49", a1: "#0369a1", a2: "#1e3a8a" },
      { bg: "#164e63", ink: "#ecfeff", a1: "#67e8f9", a2: "#fdba74" },
      { bg: "#0c4a6e", ink: "#f0f9ff", a1: "#7dd3fc", a2: "#fdba74" },
      { bg: "#bfdbfe", ink: "#172554", a1: "#1d4ed8", a2: "#9a3412" },
      { bg: "#172554", ink: "#eff6ff", a1: "#60a5fa", a2: "#fb923c" },
    ],
  },
  {
    name: "graphite",
    style: "blueprint",
    cover: { bg: "#18181b", ink: "#fafafa", a1: "#f43f5e", a2: "#facc15" },
    slides: [
      { bg: "#facc15", ink: "#18181b", a1: "#18181b", a2: "#9f1239" },
      { bg: "#27272a", ink: "#fafafa", a1: "#facc15", a2: "#fb7185" },
      { bg: "#f4f4f5", ink: "#18181b", a1: "#e11d48", a2: "#854d0e" },
      { bg: "#881337", ink: "#fff1f2", a1: "#fda4af", a2: "#fde047" },
      { bg: "#09090b", ink: "#fafafa", a1: "#a1a1aa", a2: "#facc15" },
      { bg: "#3f3f46", ink: "#fafafa", a1: "#fb7185", a2: "#fde047" },
    ],
  },
  {
    name: "orchid",
    style: "cascade",
    cover: { bg: "#4a044e", ink: "#fdf4ff", a1: "#e879f9", a2: "#5eead4" },
    slides: [
      { bg: "#701a75", ink: "#fdf4ff", a1: "#f5d0fe", a2: "#99f6e4" },
      { bg: "#f5d0fe", ink: "#3b0764", a1: "#a21caf", a2: "#115e59" },
      { bg: "#3b0764", ink: "#faf5ff", a1: "#c084fc", a2: "#5eead4" },
      { bg: "#99f6e4", ink: "#3b0764", a1: "#86198f", a2: "#581c87" },
      { bg: "#581c87", ink: "#faf5ff", a1: "#f0abfc", a2: "#ccfbf1" },
      { bg: "#2e1065", ink: "#faf5ff", a1: "#e879f9", a2: "#2dd4bf" },
    ],
  },
];

/** The palette of a year: the same year always gets the same one, the next year the next one. */
export function wrappedPalette(year: number): WrappedPalette {
  const count = WRAPPED_PALETTES.length;
  const step = Math.trunc(Number.isFinite(year) ? year : WRAPPED_PALETTE_FIRST_YEAR) - WRAPPED_PALETTE_FIRST_YEAR;
  return WRAPPED_PALETTES[((step % count) + count) % count]!;
}

/** The theme of slide `index` in a story of `total` slides: the cover for the first and the last. */
export function wrappedSlideTheme(palette: WrappedPalette, index: number, total: number): WrappedTheme {
  if (index <= 0 || index >= total - 1) return palette.cover;
  return palette.slides[(index - 1) % palette.slides.length]!;
}
