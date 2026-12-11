/**
 * Map style choice: which vector base style the map draws, apart from the UI
 * theme. "auto" follows the theme (liberty in light, fiord in dark), as the
 * map always did; the others pin one OpenFreeMap style. The choice is kept
 * per device in localStorage, like the theme.
 *
 * `look` says whether a style is light or dark, so overlays drawn on the map
 * (region borders and their labels) pick colours that stay readable on it,
 * whatever the UI theme is.
 */
import { create } from "zustand";
import { MAP_STYLE_DARK, MAP_STYLE_LIGHT } from "./constants";

export type MapStyleId = "light" | "dark" | "bright" | "positron" | "night";
export type MapStyleChoice = "auto" | MapStyleId;
export type MapLook = "light" | "dark";

/** The styles of tiles.openfreemap.org (each answers a style JSON). */
export const MAP_STYLES: Record<MapStyleId, { url: string; look: MapLook }> = {
  light: { url: MAP_STYLE_LIGHT, look: "light" },
  dark: { url: MAP_STYLE_DARK, look: "dark" },
  bright: { url: "https://tiles.openfreemap.org/styles/bright", look: "light" },
  positron: { url: "https://tiles.openfreemap.org/styles/positron", look: "light" },
  night: { url: "https://tiles.openfreemap.org/styles/dark", look: "dark" },
};

/** The choices in the order the picker lists them. */
export const MAP_STYLE_CHOICES: readonly MapStyleChoice[] = ["auto", "light", "dark", "bright", "positron", "night"];

export const MAP_STYLE_STORAGE_KEY = "openplace:map:style";

function isChoice(value: unknown): value is MapStyleChoice {
  return typeof value === "string" && (MAP_STYLE_CHOICES as readonly string[]).includes(value);
}

/** The choice saved by an earlier visit ("auto" when none is usable). */
export function readStoredMapStyle(): MapStyleChoice {
  try {
    const stored = window.localStorage.getItem(MAP_STYLE_STORAGE_KEY);
    return isChoice(stored) ? stored : "auto";
  } catch {
    return "auto";
  }
}

/** The style a choice means under a UI theme. */
export function resolveMapStyle(choice: MapStyleChoice, theme: "light" | "dark"): { id: MapStyleId; url: string; look: MapLook } {
  const id = choice === "auto" ? theme : choice;
  return { id, ...MAP_STYLES[id] };
}

interface MapStyleState {
  choice: MapStyleChoice;
  setChoice: (choice: MapStyleChoice) => void;
}

export const useMapStyle = create<MapStyleState>((set) => ({
  choice: readStoredMapStyle(),
  setChoice: (choice) => {
    try {
      window.localStorage.setItem(MAP_STYLE_STORAGE_KEY, choice);
    } catch {
      // Private mode: the choice lasts until the page closes.
    }
    set({ choice });
  },
}));

/** Whether the map's base style is light or dark under this UI theme. */
export function useMapLook(theme: "light" | "dark"): MapLook {
  return useMapStyle((s) => resolveMapStyle(s.choice, theme).look);
}
