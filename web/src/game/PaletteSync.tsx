/**
 * Keeps the palette in step with the server: once when the app opens, then
 * every five minutes while the tab is visible. A server without the route
 * (or a failed request) leaves the colours as they are.
 */
import { useEffect } from "react";
import { api } from "@/api";
import { receivePalette } from "./palette-cache";

const REFRESH_MS = 5 * 60_000;

let inFlight: Promise<void> | null = null;

/** Reads the palette now. Also called by the owner's page after a change. */
export function refreshPalette(): Promise<void> {
  inFlight ??= api
    .getPalette()
    .then((palette) => {
      receivePalette(palette.colors);
    })
    .catch(() => undefined)
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}

export function PaletteSync() {
  useEffect(() => {
    void refreshPalette();
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void refreshPalette();
    }, REFRESH_MS);
    return () => window.clearInterval(timer);
  }, []);
  return null;
}
