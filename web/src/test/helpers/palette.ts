/**
 * Palette lists as GET /palette sends them, for tests that change the live
 * palette (`applyPalette`). The shared afterEach of setup.ts puts the
 * built-in colours back.
 */
import { DEFAULT_PALETTE, type ServerPaletteColor } from "@/game/palette";

/** The 63 built-in colours; `edits` changes some of them by id. */
export function builtInColors(edits: Record<number, Partial<ServerPaletteColor>> = {}): ServerPaletteColor[] {
  return DEFAULT_PALETTE.slice(1).map((color) => ({
    id: color.index,
    name: color.name,
    hex: color.hex,
    paid: color.access === "paid",
    price: color.price ?? 0,
    enabled: true,
    custom: false,
    ...edits[color.index],
  }));
}

/** A custom colour (id 64 and up): free and paintable unless said otherwise. */
export function customColor(id: number, overrides: Partial<ServerPaletteColor> = {}): ServerPaletteColor {
  return {
    id,
    name: `Custom ${id}`,
    hex: `#12${id.toString(16).toUpperCase().padStart(2, "0")}56`,
    paid: false,
    price: 0,
    enabled: true,
    custom: true,
    ...overrides,
  };
}

/** The built-in colours followed by `customs` (ids 64, 65, ... in order). */
export function paletteWith(
  customs: Array<Partial<ServerPaletteColor>> = [],
  edits: Record<number, Partial<ServerPaletteColor>> = {},
): ServerPaletteColor[] {
  return [...builtInColors(edits), ...customs.map((custom, at) => customColor(64 + at, custom))];
}
