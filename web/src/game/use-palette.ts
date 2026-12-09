import { useSyncExternalStore } from "react";
import { onPaletteChange, paletteVersion } from "./palette";

/** Re-renders the component when the palette changes; the value only keys memos. */
export function usePaletteVersion(): number {
  return useSyncExternalStore(onPaletteChange, paletteVersion, paletteVersion);
}
