/**
 * The owner's switches that change what the pages show (GET /site/config):
 * a server without email, and the area open for painting. Until it is read,
 * and on an older server without the route, everything is on.
 */
import { create } from "zustand";
import { api } from "@/api";
import type { PaintArea, SiteConfig } from "@/api/types";
import { TILE_SIZE } from "@/game/coords";

const DEFAULTS: SiteConfig = { signupEmail: true, email: true, paintArea: null };

export const useSiteConfig = create<{
  config: SiteConfig;
  /** Goes up each time pixels outside the paint area were left out (map/PaintAreaLayer.tsx says so). */
  outside: number;
}>(() => ({ config: DEFAULTS, outside: 0 }));

export function loadSiteConfig(): void {
  void (async () => {
    try {
      useSiteConfig.setState({ config: { ...DEFAULTS, ...(await api.getSiteConfig()) } });
    } catch {
      /* an older server, or offline: the defaults stay, and the server still checks */
    }
  })();
}

export function tileInArea(area: PaintArea, tileX: number, tileY: number): boolean {
  if (tileY < area.y0 || tileY > area.y1) return false;
  return area.x0 <= area.x1 ? tileX >= area.x0 && tileX <= area.x1 : tileX >= area.x0 || tileX <= area.x1;
}

/** The pixels of the list that lie in the area. */
export function pixelsInArea<T extends { globalX: number; globalY: number }>(area: PaintArea, pixels: T[]): T[] {
  return pixels.filter((p) => tileInArea(area, Math.floor(p.globalX / TILE_SIZE), Math.floor(p.globalY / TILE_SIZE)));
}
