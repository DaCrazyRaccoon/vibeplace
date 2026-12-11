/** Which measured areas fit a showcase slot (server services/profile.ts setShowcase). */
import { WORLD_PIXELS } from "@/game/coords";

export const SHOWCASE_MIN_SIDE = 16;
export const SHOWCASE_MAX_SIDE = 512;

export interface MeasuredRect {
  x0: number;
  y0: number;
  width: number;
  height: number;
}

export function fitsShowcase(rect: MeasuredRect): boolean {
  const side = (n: number) => n >= SHOWCASE_MIN_SIDE && n <= SHOWCASE_MAX_SIDE;
  return side(rect.width) && side(rect.height) && rect.x0 >= 0 && rect.y0 >= 0 && rect.x0 + rect.width <= WORLD_PIXELS && rect.y0 + rect.height <= WORLD_PIXELS;
}
