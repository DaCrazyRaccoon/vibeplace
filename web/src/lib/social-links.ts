/** Paths of the Group D pages and of the places they link to. */
import { NATIVE_ZOOM } from "@/game/coords";

export const profilePath = (userId: number) => `/u/${userId}`;

export const alliancePath = (allianceId: number) => `/alliance/${allianceId}`;

/** The map at a place (the coordinate link MapView reads). */
export function mapPath(latitude: number, longitude: number, zoom: number = NATIVE_ZOOM + 1): string {
  return `/?lat=${latitude.toFixed(5)}&lng=${longitude.toFixed(5)}&zoom=${zoom}`;
}

/** The absolute link of a profile, for sharing. */
export function profileUrl(userId: number): string {
  return `${window.location.origin}${profilePath(userId)}`;
}
