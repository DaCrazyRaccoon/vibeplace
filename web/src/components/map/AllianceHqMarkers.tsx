/**
 * Alliance headquarters shown on everyone's map (GET /alliances/hq): one
 * small marker each, the alliance avatar or a shield. The name shows on
 * hover, and under the marker after a tap (until a tap elsewhere or a map
 * move). The list is read when the map
 * opens and every few minutes while the page is visible.
 */
import { useEffect, useState } from "react";
import * as maplibregl from "maplibre-gl";
import { api, type AllianceHqMarker } from "@/api";
import { useMap } from "@/map";
import { useT } from "@/i18n";

export const HQ_REFRESH_MS = 5 * 60_000;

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
    const closeAll = (except?: HTMLButtonElement) => {
      for (const button of buttons) {
        if (button !== except) button.setAttribute("aria-expanded", "false");
      }
    };
    for (const row of rows) {
      // A 44 px target around the 28 px picture: a finger hits it.
      const button = document.createElement("button");
      button.type = "button";
      button.className =
        "openplace-hq-marker group relative flex size-11 touch-manipulation select-none items-center justify-center rounded-full outline-none";
      button.setAttribute("aria-label", t("alliance.hq.marker", { name: row.name }));
      button.setAttribute("aria-expanded", "false");
      // Solid brand colour and a white ring: it reads on the dark and on the light map.
      const face = document.createElement("span");
      face.className =
        "flex size-7 items-center justify-center overflow-hidden rounded-md bg-primary text-primary-foreground shadow-md ring-2 ring-white group-focus-visible:outline group-focus-visible:outline-2 group-focus-visible:outline-offset-2 group-focus-visible:outline-focus";
      if (row.avatarHash) {
        const image = document.createElement("img");
        image.src = api.allianceImageUrl(row.avatarHash);
        image.alt = "";
        image.draggable = false;
        image.className = "size-full object-cover";
        face.append(image);
      } else {
        face.innerHTML = SHIELD;
      }
      button.append(face);
      const name = document.createElement("span");
      name.textContent = t("alliance.hq.marker.label", { name: row.name });
      name.dir = "auto";
      name.setAttribute("aria-hidden", "true");
      name.className =
        "pointer-events-none absolute left-1/2 top-[calc(50%+1.25rem)] z-10 hidden max-w-40 -translate-x-1/2 truncate rounded-md border border-border bg-surface-raised px-1.5 py-0.5 text-xs font-medium text-text shadow-md group-aria-expanded:block [@media(hover:hover)_and_(pointer:fine)]:group-hover:block";
      button.append(name);
      for (const type of MARKER_ONLY_EVENTS) {
        button.addEventListener(type, (event) => event.stopPropagation());
      }
      button.addEventListener("click", () => {
        closeAll(button);
        button.setAttribute("aria-expanded", button.getAttribute("aria-expanded") === "true" ? "false" : "true");
      });
      button.addEventListener("blur", () => button.setAttribute("aria-expanded", "false"));
      buttons.push(button);
      markers.push(
        new maplibregl.Marker({ element: button, anchor: "center" }).setLngLat([row.longitude, row.latitude]).addTo(map),
      );
    }
    // A tap anywhere else or a map move closes the label (a tap on a marker
    // never gets here: the marker keeps its own pointer events).
    const closeOnOutside = () => closeAll();
    document.addEventListener("pointerdown", closeOnOutside);
    map.on("movestart", closeOnOutside);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutside);
      map.off("movestart", closeOnOutside);
      for (const marker of markers) marker.remove();
    };
  }, [map, rows, t]);

  return null;
}
