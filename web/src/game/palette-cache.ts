/**
 * The last palette the server sent, kept on the device: the next visit starts
 * with the owner's colours instead of the built-in ones, before any request.
 * Imported first by main.tsx, so every module sees the restored list.
 */
import { applyPalette, paletteFromServer, type ServerPaletteColor } from "./palette";

const KEY = "openplace:palette:v1";

export function restoreCachedPalette(): void {
  try {
    const raw = window.localStorage.getItem(KEY);
    if (raw) applyPalette(JSON.parse(raw) as ServerPaletteColor[]);
  } catch {
    /* no storage, or an unreadable copy: the built-in colours stay */
  }
}

/** Applies the server's list and keeps it for the next visit. */
export function receivePalette(colors: readonly ServerPaletteColor[]): boolean {
  // A list the palette refuses never replaces the good stored copy.
  if (paletteFromServer(colors) === null) return false;
  const changed = applyPalette(colors);
  try {
    window.localStorage.setItem(KEY, JSON.stringify(colors));
  } catch {
    /* storage full or blocked */
  }
  return changed;
}

if (typeof window !== "undefined") restoreCachedPalette();
