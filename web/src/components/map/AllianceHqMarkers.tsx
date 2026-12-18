/**
 * Alliance headquarters shown on everyone's map (GET /alliances/hq): one
 * small marker each, the alliance avatar or a shield (also when the avatar
 * does not load). The name shows on hover and keyboard focus; a click flies
 * to the headquarters and opens its pixel, like a favourite. Zoomed out, the
 * markers shrink so they do not cover the world. The list is read when the
 * map opens and every few minutes while the page is visible.
 */
import { useEffect, useState } from "react";
import * as maplibregl from "maplibre-gl";
import { api, type AllianceHqMarker } from "@/api";
import { useMap } from "@/map";
import { prefersReducedMotion } from "@/map/map-utils";
import { globalPixelToTilePixel, lngLatToPixelIndex, tilePixelToLngLat } from "@/game/coords";
import { useT } from "@/i18n";
import { FAVORITE_ZOOM } from "./FavoritesMarkers";
import { useMapUi } from "./map-ui-store";

export const HQ_REFRESH_MS = 5 * 60_000;
/** Below this zoom the markers are small: the world view stays readable. */
export const HQ_FAR_ZOOM = 7;

/**
 * Pointer events that stay on the marker (as for the favourite markers): a
 * tap on it must not also select or paint the pixel under the cursor.
 */
const MARKER_ONLY_EVENTS = ["click", "dblclick", "mousedown", "pointerdown", "touchstart"] as const;

const SHIELD =
  '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2 4 5v7c0 5 3.4 8.3 8 10 4.6-1.7 8-5 8-10V5z"/></svg>';

const fingerprintOf = (rows: AllianceHqMarker[]) =>
  rows.map((row) => `${row.id}:${row.latitude}:${row.longitude}:${row.avatarHash ?? ""}:${row.name}`).join("|");

export function AllianceHqMarkers() {
  const { map } = useMap();
  const t = useT();
  const [rows, setRows] = useState<AllianceHqMarker[]>([]);

  useEffect(() => {
    let stale = false;
    const load = () => {
      api
        .getAllianceHqs()
        .then((next) => {
          // The same list keeps its markers (and an open name label).
          if (!stale) setRows((current) => (fingerprintOf(current) === fingerprintOf(next) ? current : next));
        })
        // The markers are an extra: a failed read keeps what is shown.
        .catch(() => {});
    };
    load();
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") load();
    }, HQ_REFRESH_MS);
    return () => {
      stale = true;
      window.clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    if (!map || rows.length === 0) return;
    const markers: maplibregl.Marker[] = [];
    const buttons: HTMLButtonElement[] = [];
    for (const row of rows) {
      // Near: a 44 px target around the 28 px picture. Far: 20 px around 16 px
      // with a mouse; a finger keeps the 44 px target.
      const button = document.createElement("button");
      button.type = "button";
      // Hovered or focused: above its neighbours, so they do not cover its name.
      button.className =
        "openplace-hq-marker group relative flex size-11 touch-manipulation select-none items-center justify-center rounded-full outline-none hover:!z-10 focus-visible:!z-10 [@media(pointer:fine)]:data-[far]:size-5";
      button.setAttribute("aria-label", t("alliance.hq.marker", { name: row.name }));
      // Solid brand colour and a white ring: it reads on the dark and on the light map.
      const face = document.createElement("span");
      face.className =
        "flex size-7 items-center justify-center overflow-hidden rounded-md bg-primary text-primary-foreground shadow-md ring-2 ring-white transition-transform duration-150 ease-out group-active:scale-95 group-focus-visible:outline group-focus-visible:outline-2 group-focus-visible:outline-offset-2 group-focus-visible:outline-focus group-data-[far]:size-4 group-data-[far]:rounded-sm group-data-[far]:ring-1 group-data-[far]:[&_svg]:size-2.5";
      if (row.avatarHash) {
        const image = document.createElement("img");
        image.src = api.allianceImageUrl(row.avatarHash);
        image.alt = "";
        image.draggable = false;
        image.className = "size-full object-cover";
        // A picture that does not load (deleted, offline) gives way to the shield.
        image.addEventListener("error", () => {
          face.innerHTML = SHIELD;
        });
        face.append(image);
      } else {
        face.innerHTML = SHIELD;
      }
      button.append(face);
      const name = document.createElement("span");
      name.textContent = t("alliance.hq.marker.label", { name: row.name });
      name.dir = "auto";
      name.setAttribute("aria-hidden", "true");
      // As wide as the name, up to two lines: the longest name (32 characters) is not cut.
      // It grows from the marker it belongs to (origin: top centre).
      name.className =
        "pointer-events-none invisible absolute left-1/2 top-[calc(50%+1.25rem)] z-10 w-max max-w-44 origin-top -translate-x-1/2 scale-95 rounded-md border border-border bg-surface-raised px-1.5 py-0.5 text-center text-xs font-medium text-text opacity-0 shadow-md transition-[opacity,transform,visibility] duration-150 ease-out [overflow-wrap:anywhere] group-focus-visible:visible group-focus-visible:scale-100 group-focus-visible:opacity-100 group-hover:visible group-hover:scale-100 group-hover:opacity-100 group-data-[far]:top-[calc(50%+0.75rem)]";
      button.append(name);
      for (const type of MARKER_ONLY_EVENTS) {
        button.addEventListener(type, (event) => event.stopPropagation());
      }
      // As a favourite: fly there and open the headquarters' pixel.
      button.addEventListener("click", () => {
        map.flyTo({
          center: [row.longitude, row.latitude],
          zoom: Math.max(map.getZoom(), FAVORITE_ZOOM),
          essential: true,
          ...(prefersReducedMotion() ? { duration: 0 } : {}),
        });
        const { globalX, globalY } = lngLatToPixelIndex(row.longitude, row.latitude);
        const tile = globalPixelToTilePixel(globalX, globalY);
        useMapUi.getState().selectPixel({
          ...tile,
          globalX,
          globalY,
          lngLat: tilePixelToLngLat(tile.tileX, tile.tileY, tile.x, tile.y),
        });
      });
      buttons.push(button);
      markers.push(
        new maplibregl.Marker({ element: button, anchor: "center" }).setLngLat([row.longitude, row.latitude]).addTo(map),
      );
    }
    const sizeForZoom = () => {
      const far = map.getZoom() < HQ_FAR_ZOOM;
      for (const button of buttons) button.toggleAttribute("data-far", far);
    };
    sizeForZoom();
    map.on("zoom", sizeForZoom);
    return () => {
      map.off("zoom", sizeForZoom);
      for (const marker of markers) marker.remove();
    };
  }, [map, rows, t]);

  return null;
}
