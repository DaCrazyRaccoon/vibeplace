/**
 * Map chrome UI state (feature Agent A) — which panel/dialog/sheet is open,
 * the inspected pixel selection, paint-mode and the measure-tool corners.
 *
 * Kept separate from src/map/paint-queue.ts (the paint pipeline) and from
 * MapProvider (the maplibre instance): this store only orchestrates chrome.
 */
import { create } from "zustand";
import type { PixelSelection } from "@/map";
import type { RegionInfo } from "@/api";
import type { MeProfile } from "@/api/types";

/** The region a regional ranking is about: `id` is the region's own id. */
export interface LeaderboardRegion {
  id: number;
  name: string;
  flagId: number;
}

/**
 * Banned, or timed out right now. Suspended players can look around, but
 * every game control answers with the appeal prompt instead of acting.
 */
export function isSuspended(user: Pick<MeProfile, "banned" | "timeoutUntil"> | null | undefined): boolean {
  return !!user && (user.banned || (user.timeoutUntil != null && new Date(user.timeoutUntil) > new Date()));
}

export interface MeasurePoint {
  globalX: number;
  globalY: number;
}

export interface ReportTarget {
  selection: PixelSelection;
  /** 0 = unpainted (report disabled), -1 = suspended painter. */
  painterId: number;
  painterName?: string;
}

/** The top-level sections of the alliance dialog. */
export type AllianceSection = "overview" | "chat" | "members" | "manage";

/** A chat message of another alliance member to report (ReportDialog). */
export interface ChatReportTarget {
  messageId: number;
  authorName: string;
  body: string;
  /** The report was filed, now or before. */
  onReported: () => void;
}

interface MapUiState {
  /** Paint mode: click/drag queues pixels. Off: click inspects pixels. */
  paintMode: boolean;
  /** True while the map is zoomed out past the paint zoom (kept in sync by MapChrome; audit P19). */
  belowPaintZoom: boolean;
  /** Last inspected pixel (drives PixelSelectionLayer highlight). */
  selection: PixelSelection | null;
  pixelInfoOpen: boolean;
  paletteOpen: boolean;
  favoritesOpen: boolean;
  notificationsOpen: boolean;
  leaderboardOpen: boolean;
  /** Set while the leaderboard shows one region's players and alliances. */
  leaderboardRegion: LeaderboardRegion | null;
  allianceOpen: boolean;
  /** The section the alliance dialog shows next; null: where it is, or its first one. */
  allianceSection: AllianceSection | null;
  aboutOpen: boolean;
  measureActive: boolean;
  measureA: MeasurePoint | null;
  measureB: MeasurePoint | null;
  /** A handle of the measured area is being dragged: the area is not settled yet. */
  measureResizing: boolean;
  reportTarget: ReportTarget | null;
  chatReportTarget: ChatReportTarget | null;
  /**
   * Region under the map centre (kept fresh by RegionReadout). The paint
   * queue uses its flagId for the 10% owned-flag charge discount.
   */
  centerRegion: RegionInfo | null;
  /** Region borders overlay (Voronoi lines; visible from zoom ~6 up). */
  regionLines: boolean;
  /** Region sites still loading after the toggle was switched on. */
  regionLinesBusy: boolean;
  /** Art opacity: true renders the pixel-art layer at 20% so the basemap
   *  shows through (legacy frontend's "Toggle art opacity", not persisted). */
  pixelsDimmed: boolean;
  /** Tile edges overlay: the 1000 x 1000 pixel tile borders (not persisted). */
  tileGrid: boolean;
  /** Eyedropper: the next map click picks that pixel's palette colour. */
  colorPickerActive: boolean;
  /** The appeal prompt a suspended player gets instead of a game action (clicks and hotkeys). */
  suspendedPrompt: boolean;

  setPaintMode: (on: boolean) => void;
  toggleRegionLines: () => void;
  setRegionLines: (on: boolean) => void;
  setRegionLinesBusy: (busy: boolean) => void;
  togglePixelsDimmed: () => void;
  toggleTileGrid: () => void;
  setColorPickerActive: (on: boolean) => void;
  togglePaintMode: () => void;
  setBelowPaintZoom: (below: boolean) => void;
  /** Select (and inspect) a pixel; null clears selection + closes the sheet. */
  selectPixel: (selection: PixelSelection | null) => void;
  closePixelInfo: () => void;
  setPaletteOpen: (open: boolean) => void;
  setFavoritesOpen: (open: boolean) => void;
  setNotificationsOpen: (open: boolean) => void;
  /** Opening this way shows the world boards. */
  setLeaderboardOpen: (open: boolean) => void;
  setLeaderboardRegion: (region: LeaderboardRegion | null) => void;
  openRegionLeaderboard: (region: LeaderboardRegion) => void;
  /** Opens or closes the alliance dialog; `section` opens it there. */
  setAllianceOpen: (open: boolean, section?: AllianceSection) => void;
  setAboutOpen: (open: boolean) => void;
  /** Toggle measure mode; entering clears any previous corners. */
  setMeasureActive: (active: boolean) => void;
  /** First call sets corner A, second sets corner B, third restarts at A. */
  placeMeasureCorner: (point: MeasurePoint) => void;
  clearMeasure: () => void;
  /** Both corners at once: a handle of the area was dragged. */
  setMeasureCorners: (a: MeasurePoint, b: MeasurePoint) => void;
  setMeasureResizing: (resizing: boolean) => void;
  setReportTarget: (target: ReportTarget | null) => void;
  setChatReportTarget: (target: ChatReportTarget | null) => void;
  setCenterRegion: (region: RegionInfo | null) => void;
  setSuspendedPrompt: (open: boolean) => void;
}

export const useMapUi = create<MapUiState>((set) => ({
  paintMode: false,
  belowPaintZoom: false,
  selection: null,
  pixelInfoOpen: false,
  paletteOpen: false,
  favoritesOpen: false,
  notificationsOpen: false,
  leaderboardOpen: false,
  leaderboardRegion: null,
  allianceOpen: false,
  allianceSection: null,
  aboutOpen: false,
  measureActive: false,
  measureA: null,
  measureB: null,
  measureResizing: false,
  reportTarget: null,
  chatReportTarget: null,
  centerRegion: null,
  regionLines: false,
  regionLinesBusy: false,
  pixelsDimmed: false,
  tileGrid: false,
  colorPickerActive: false,
  suspendedPrompt: false,

  setPaintMode: (on) => set({ paintMode: on, colorPickerActive: false }),
  toggleRegionLines: () => set((s) => ({ regionLines: !s.regionLines, regionLinesBusy: false })),
  setRegionLines: (regionLines) => set({ regionLines }),
  setRegionLinesBusy: (regionLinesBusy) => set({ regionLinesBusy }),
  togglePixelsDimmed: () => set((s) => ({ pixelsDimmed: !s.pixelsDimmed })),
  toggleTileGrid: () => set((s) => ({ tileGrid: !s.tileGrid })),
  // Picking is modal like measuring: paint/measure pause while it's armed.
  setColorPickerActive: (on) =>
    set(
      on
        ? { colorPickerActive: true, paintMode: false, measureActive: false, measureA: null, measureB: null }
        : { colorPickerActive: false },
    ),
  togglePaintMode: () => set((s) => ({ paintMode: !s.paintMode, colorPickerActive: false })),
  setBelowPaintZoom: (belowPaintZoom) => set({ belowPaintZoom }),
  selectPixel: (selection) =>
    set(selection ? { selection, pixelInfoOpen: true } : { selection: null, pixelInfoOpen: false }),
  closePixelInfo: () => set({ pixelInfoOpen: false }),
  setPaletteOpen: (open) => set({ paletteOpen: open }),
  setFavoritesOpen: (open) => set({ favoritesOpen: open }),
  setNotificationsOpen: (open) => set({ notificationsOpen: open }),
  setLeaderboardOpen: (open) => set(open ? { leaderboardOpen: true, leaderboardRegion: null } : { leaderboardOpen: false }),
  setLeaderboardRegion: (region) => set({ leaderboardRegion: region }),
  openRegionLeaderboard: (region) => set({ leaderboardOpen: true, leaderboardRegion: region }),
  setAllianceOpen: (open, section) => set({ allianceOpen: open, allianceSection: open ? (section ?? null) : null }),
  setAboutOpen: (open) => set({ aboutOpen: open }),
  setMeasureActive: (active) =>
    set(
      active
        ? { measureActive: true, measureA: null, measureB: null, paintMode: false }
        : { measureActive: false, measureA: null, measureB: null, measureResizing: false },
    ),
  placeMeasureCorner: (point) =>
    set((s) =>
      s.measureA == null || s.measureB != null
        ? { measureA: point, measureB: null }
        : { measureB: point },
    ),
  clearMeasure: () => set({ measureA: null, measureB: null, measureResizing: false }),
  setMeasureCorners: (a, b) => set((s) => (s.measureActive ? { measureA: a, measureB: b } : s)),
  setMeasureResizing: (resizing) => set({ measureResizing: resizing }),
  setReportTarget: (target) => set({ reportTarget: target }),
  setChatReportTarget: (target) => set({ chatReportTarget: target }),
  setCenterRegion: (region) => set({ centerRegion: region }),
  setSuspendedPrompt: (open) => set({ suspendedPrompt: open }),
}));
