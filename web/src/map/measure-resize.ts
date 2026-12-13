/** Resizing a measured area by its eight handles: pure geometry, in global pixels. */
import { WORLD_PIXELS } from "@/game/coords";

export type ResizeHandle = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";
export const RESIZE_HANDLES: readonly ResizeHandle[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];

/** The first and last pixel of each side, inclusive. */
export interface PixelBox {
  west: number;
  north: number;
  east: number;
  south: number;
}

interface Pixel {
  globalX: number;
  globalY: number;
}

/**
 * The box between two corners. X takes the short way round the world, as the
 * measured rectangle does: across the edge of the world `east` runs past
 * WORLD_PIXELS, so `west <= east` always holds and `west` stays in the world.
 */
export function boxOf(a: Pixel, b: Pixel): PixelBox {
  const wraps = Math.abs(b.globalX - a.globalX) > WORLD_PIXELS / 2;
  return {
    west: wraps ? Math.max(a.globalX, b.globalX) : Math.min(a.globalX, b.globalX),
    east: wraps ? Math.min(a.globalX, b.globalX) + WORLD_PIXELS : Math.max(a.globalX, b.globalX),
    north: Math.min(a.globalY, b.globalY),
    south: Math.max(a.globalY, b.globalY),
  };
}

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

/** The widest a box may get: past half the world the two corners would read as the other way round. */
const MAX_SPAN = WORLD_PIXELS / 2 - 1;

/**
 * `box` with the sides of `handle` moved to the pixel under the pointer. A
 * side stops at the opposite one, so the area keeps at least one pixel and
 * the handle in the hand stays the same handle. The pointer's X is read on
 * the copy of the world nearest the box, so a side can be pulled across the
 * edge of the world.
 */
export function resizeBox(box: PixelBox, handle: ResizeHandle, pointer: Pixel): PixelBox {
  const next = { ...box };
  const middle = (box.west + box.east) / 2;
  const x = pointer.globalX + Math.round((middle - pointer.globalX) / WORLD_PIXELS) * WORLD_PIXELS;
  if (handle.includes("w")) next.west = clamp(x, box.east - MAX_SPAN, box.east);
  if (handle.includes("e")) next.east = clamp(x, box.west, box.west + MAX_SPAN);
  if (handle.includes("n")) next.north = clamp(pointer.globalY, 0, box.south);
  if (handle.includes("s")) next.south = clamp(pointer.globalY, box.north, WORLD_PIXELS - 1);
  // Keep west inside the world; east follows.
  const turn = Math.floor(next.west / WORLD_PIXELS) * WORLD_PIXELS;
  next.west -= turn;
  next.east -= turn;
  return next;
}

/** Where a handle sits: on the outer edge of the box, corners and side middles. */
export function handleSpot(box: PixelBox, handle: ResizeHandle): { gx: number; gy: number } {
  const midX = (box.west + box.east + 1) / 2;
  const midY = (box.north + box.south + 1) / 2;
  return {
    gx: handle.includes("w") ? box.west : handle.includes("e") ? box.east + 1 : midX,
    gy: handle.includes("n") ? box.north : handle.includes("s") ? box.south + 1 : midY,
  };
}

export const HANDLE_CURSOR: Record<ResizeHandle, string> = {
  nw: "nwse-resize",
  se: "nwse-resize",
  ne: "nesw-resize",
  sw: "nesw-resize",
  n: "ns-resize",
  s: "ns-resize",
  e: "ew-resize",
  w: "ew-resize",
};
