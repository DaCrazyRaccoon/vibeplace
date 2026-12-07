/**
 * Favourite locations as map markers: one accessible marker per
 * saved location; one click on a marker flies to it AND selects the pixel the
 * pin sits on (opens pixel info), wherever on the icon the click lands. Synced with the favoriteLocations embedded in
 * /me (auth store).
 */
import { useEffect, useMemo } from "react";
import * as maplibregl from "maplibre-gl";
import { useMap } from "@/map";
import { prefersReducedMotion } from "@/map/map-utils";
import { useAuthStore } from "@/stores/auth";
import { globalPixelToTilePixel, lngLatToPixelIndex, tilePixelToLngLat } from "@/game/coords";
import { useMapUi } from "./map-ui-store";
import { useT } from "@/i18n";

/** A marker click zooms at least this far: one game pixel is 16 screen pixels. */
export const FAVORITE_ZOOM = 15;

/**
 * Pointer events that must stay on the marker. A marker sits inside the
 * map's own container, so a click on it also reached the map as a click on
 * the pixel UNDER THE CURSOR: that selection replaced the favourite's pixel
 * with a neighbour (and in paint mode the tap painted there).
 */
const MARKER_ONLY_EVENTS = ["click", "dblclick", "mousedown", "pointerdown", "touchstart"] as const;

export function FavoritesMarkers() {
  const { map } = useMap();
  const user = useAuthStore((s) => s.user);
  const t = useT();

  // Markers are rebuilt only when a favourite actually changes (audit
  // P18/F3-2): every /me refresh used to hand over a new array and tear
  // every marker down.
  const fingerprint = user?.favoriteLocations
    ?.map((fav) => `${fav.id}:${fav.latitude}:${fav.longitude}:${fav.name}`)
    .join("|");
  const favoritesRaw = user?.favoriteLocations;
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the fingerprint stands in for the array identity
  const favorites = useMemo(() => favoritesRaw, [fingerprint]);

  useEffect(() => {
    if (!map || !favorites || favorites.length === 0) return;
    const markers: maplibregl.Marker[] = [];
    for (const fav of favorites) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "openplace-fav-marker";
      button.setAttribute("aria-label", t("common.flyTo", { name: fav.name || t("favs.unnamed") }));
      button.title = fav.name || t("favs.unnamed");
      button.innerHTML =
        '<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="hsl(var(--primary))" stroke="hsl(var(--surface-raised))" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0"/><circle cx="12" cy="10" r="3" fill="hsl(var(--surface-raised))"/></svg>';
      for (const type of MARKER_ONLY_EVENTS) {
        button.addEventListener(type, (event) => event.stopPropagation());
      }
      button.addEventListener("click", () => {
        map.flyTo({
          center: [fav.longitude, fav.latitude],
          zoom: Math.max(map.getZoom(), FAVORITE_ZOOM),
          essential: true,
          // Reduced motion jumps instead (audit B-63).
          ...(prefersReducedMotion() ? { duration: 0 } : {}),
        });
        // Select the pixel the pin sits on so its info opens right away.
        const { globalX, globalY } = lngLatToPixelIndex(fav.longitude, fav.latitude);
        const tile = globalPixelToTilePixel(globalX, globalY);
        useMapUi.getState().selectPixel({
          ...tile,
          globalX,
          globalY,
          lngLat: tilePixelToLngLat(tile.tileX, tile.tileY, tile.x, tile.y),
        });
      });
      markers.push(
        new maplibregl.Marker({ element: button, anchor: "bottom" })
          .setLngLat([fav.longitude, fav.latitude])
          .addTo(map),
      );
    }
    return () => {
      for (const marker of markers) marker.remove();
    };
  }, [map, favorites, t]);

  return null;
}
