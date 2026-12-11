/** Paths of the Group D pages and of the places they link to. */
import { NATIVE_ZOOM } from "@/game/coords";

export const profilePath = (userId: number) => `/u/${userId}`;

export const alliancePath = (allianceId: number) => `/alliance/${allianceId}`;

/** The map at a place (the coordinate link MapView reads). */
export function mapPath(latitude: number, longitude: number, zoom: number = NATIVE_ZOOM + 1): string {
  return `/?lat=${latitude.toFixed(5)}&lng=${longitude.toFixed(5)}&zoom=${zoom}`;
}

/**
 * The two letters of an avatar without a picture. Counted in whole characters
 * (an emoji or an accented letter is one), so a name never shows half of one.
 */
export function initials(name: string): string {
  const text = name.trim();
  const parts =
    typeof Intl.Segmenter === "function"
      ? Array.from(new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text), (part) => part.segment)
      : Array.from(text);
  return parts.slice(0, 2).join("").toUpperCase();
}

/** The absolute link of a profile, for sharing. */
export function profileUrl(userId: number): string {
  return `${window.location.origin}${profilePath(userId)}`;
}
