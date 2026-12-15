/**
 * EventOutlineLayer — gold boundary around running site events' tiles.
 *
 * The outline is the MERGED border of the event's tile set: every tile
 * contributes its four edges and edges shared by two selected tiles cancel
 * out, leaving only the outer boundary (no interior grid lines). Like the
 * region borders, the line fades away as the camera zooms out.
 *
 * Events with a template (mosaic, tour, tile build) also get the tiles to
 * paint now filled lightly, and the template drawn over them as a
 * see-through image the player can switch off in the event panel.
 */
import { useEffect } from "react";
import type * as maplibregl from "maplibre-gl";
import { useMap } from "./MapProvider";
import { isMapUsable } from "./map-utils";
import { removeStyleLayers, watchStyleLayers } from "./style-layers";
import { api } from "@/api";
import type { ActiveGameEvent } from "@/api/types";
import { TILE_SIZE, edgeLat, edgeLng } from "@/game/coords";
import { eventGhostShown, useEventGhost } from "./event-ghost";
import { useEventTargets } from "./event-targets";

const SOURCE_ID = "openplace-event-outline";
const LAYER_ID = "openplace-event-outline-line";
const ACTIVE_SOURCE_ID = "openplace-event-active";
const ACTIVE_LAYER_ID = "openplace-event-active-fill";
const GHOST_PREFIX = "openplace-event-ghost-";
const REFRESH_MS = 60_000;
/** Other parts of the page (the event panel) ask for a refresh with this window event. */
export const EVENTS_CHANGED = "openplace:events-changed";

type Corners = [[number, number], [number, number], [number, number], [number, number]];

function tileCorners(x: number, y: number): Corners {
  const west = edgeLng(x * TILE_SIZE);
  const east = edgeLng((x + 1) * TILE_SIZE);
  const north = edgeLat(y * TILE_SIZE);
  const south = edgeLat((y + 1) * TILE_SIZE);
  return [
    [west, north],
    [east, north],
    [east, south],
    [west, south],
  ];
}

function activeToGeoJSON(events: ActiveGameEvent[]): GeoJSON.FeatureCollection {
  return {
    type: "FeatureCollection",
    features: events.flatMap((event) =>
      (event.activeTiles ?? []).map((tile) => {
        const corners = tileCorners(tile.x, tile.y);
        return {
          type: "Feature" as const,
          properties: {},
          geometry: { type: "Polygon" as const, coordinates: [[...corners, corners[0]]] },
        };
      }),
    ),
  };
}

/** The stop whose template is on the map now. */
function openStop(event: ActiveGameEvent): number {
  return event.play && "stop" in event.play ? event.play.stop : 0;
}

/** Outer boundary segments of a tile set (shared edges cancel out). */
function outlineSegments(tiles: Array<{ x: number; y: number }>): GeoJSON.Position[][] {
  const edges = new Map<string, [number, number, number, number]>();
  const addEdge = (x1: number, y1: number, x2: number, y2: number) => {
    // Normalised key: shared edges from neighbouring tiles produce the
    // same key and annihilate.
    const key = x1 < x2 || (x1 === x2 && y1 < y2) ? `${x1},${y1},${x2},${y2}` : `${x2},${y2},${x1},${y1}`;
    if (edges.has(key)) edges.delete(key);
    else edges.set(key, [x1, y1, x2, y2]);
  };
  for (const t of tiles) {
    addEdge(t.x, t.y, t.x + 1, t.y);
    addEdge(t.x + 1, t.y, t.x + 1, t.y + 1);
    addEdge(t.x, t.y + 1, t.x + 1, t.y + 1);
    addEdge(t.x, t.y, t.x, t.y + 1);
  }
  const segments: GeoJSON.Position[][] = [];
  for (const [x1, y1, x2, y2] of edges.values()) {
    segments.push([
      [edgeLng(x1 * TILE_SIZE), edgeLat(y1 * TILE_SIZE)],
      [edgeLng(x2 * TILE_SIZE), edgeLat(y2 * TILE_SIZE)],
    ]);
  }
  return segments;
}

function eventsToGeoJSON(events: ActiveGameEvent[]): GeoJSON.FeatureCollection {
  return {
    type: "FeatureCollection",
    features: events.map((event) => ({
      type: "Feature",
      properties: { title: event.title },
      geometry: { type: "MultiLineString", coordinates: outlineSegments(event.tiles) },
    })),
  };
}

/** One template image of a running event, and the event it belongs to. */
type Ghost = { url: string; coordinates: Corners; eventId: number; tileX: number; tileY: number };

export function EventOutlineLayer() {
  const { map } = useMap();

  useEffect(() => {
    if (!map) return;
    let disposed = false;
    let latest: GeoJSON.FeatureCollection = { type: "FeatureCollection", features: [] };
    /** The events behind `latest`: a poll with the same events uploads nothing (audit P-52i). */
    let latestKey = "[]";
    let latestActive: GeoJSON.FeatureCollection = { type: "FeatureCollection", features: [] };
    /** Template images wanted on the map: source id to image and place. */
    let ghosts = new Map<string, Ghost>();
    let ghostKey = "";

    // A (re-)added source starts with `latest`; an existing one already
    // holds it, so style events need no upload.
    const ensure = () => {
      if (!map.getSource(SOURCE_ID)) {
        map.addSource(SOURCE_ID, { type: "geojson", data: latest });
      }
      if (!map.getLayer(LAYER_ID)) {
        map.addLayer({
          id: LAYER_ID,
          type: "line",
          source: SOURCE_ID,
          paint: {
            "line-color": "#f59e0b",
            "line-width": 2.5,
            // Fade the outline away the further out the camera goes.
            "line-opacity": ["interpolate", ["linear"], ["zoom"], 5, 0, 7, 0.9],
          },
        });
      }
      if (!map.getSource(ACTIVE_SOURCE_ID)) {
        map.addSource(ACTIVE_SOURCE_ID, { type: "geojson", data: latestActive });
      }
      if (!map.getLayer(ACTIVE_LAYER_ID)) {
        map.addLayer(
          {
            id: ACTIVE_LAYER_ID,
            type: "fill",
            source: ACTIVE_SOURCE_ID,
            paint: {
              "fill-color": "#f59e0b",
              // A hint from far away; gone once the pixels are readable.
              "fill-opacity": ["interpolate", ["linear"], ["zoom"], 5, 0, 7, 0.18, 10, 0.18, 12, 0],
            },
          },
          LAYER_ID,
        );
      }
      const hidden = useEventGhost.getState().hidden;
      for (const [id, ghost] of ghosts) {
        const shown = eventGhostShown(hidden, ghost.eventId);
        if (!map.getSource(id)) {
          map.addSource(id, { type: "image", url: ghost.url, coordinates: ghost.coordinates } as never);
        }
        if (!map.getLayer(id)) {
          map.addLayer(
            {
              id,
              type: "raster",
              source: id,
              layout: { visibility: shown ? "visible" : "none" },
              paint: { "raster-opacity": 0.4, "raster-resampling": "nearest", "raster-fade-duration": 0 },
            },
            LAYER_ID,
          );
        }
      }
    };

    /** Brings the template images in line with the running events. */
    const syncGhosts = async (events: ActiveGameEvent[]) => {
      const wanted = events.flatMap((event) =>
        (event.activeTiles ?? []).map((tile) => ({ event, stop: openStop(event), tile })),
      );
      const key = JSON.stringify(wanted.map((w) => [w.event.id, w.stop, w.tile.x, w.tile.y]));
      if (key === ghostKey) return;
      const next = new Map<string, Ghost>();
      for (const { event, stop, tile } of wanted) {
        const url = await api.getGameEventTemplateImage(event.id, stop, tile.x, tile.y).catch(() => null);
        if (url) next.set(`${GHOST_PREFIX}${event.id}-${stop}-${tile.x}-${tile.y}`, { url, coordinates: tileCorners(tile.x, tile.y), eventId: event.id, tileX: tile.x, tileY: tile.y });
      }
      if (disposed || !isMapUsable(map)) return;
      removeStyleLayers(
        map,
        [...ghosts.keys()].filter((id) => !next.has(id)),
        [...ghosts.keys()].filter((id) => !next.has(id)),
      );
      ghosts = next;
      ghostKey = key;
      // Easy paint reads the same images (event-targets.ts).
      useEventTargets.getState().setTiles([...next.values()].map(({ eventId, tileX, tileY, url }) => ({ eventId, tileX, tileY, url })));
      ensure();
    };

    const refresh = () => {
      api
        .getActiveGameEvents()
        .then(({ events }) => {
          if (disposed || !isMapUsable(map)) return;
          const key = JSON.stringify(events.map((event) => [event.title, event.tiles]));
          if (key !== latestKey) {
            latestKey = key;
            latest = eventsToGeoJSON(events);
            (map.getSource(SOURCE_ID) as maplibregl.GeoJSONSource | undefined)?.setData(latest);
          }
          const active = activeToGeoJSON(events);
          if (JSON.stringify(active) !== JSON.stringify(latestActive)) {
            latestActive = active;
            (map.getSource(ACTIVE_SOURCE_ID) as maplibregl.GeoJSONSource | undefined)?.setData(latestActive);
          }
          ensure();
          void syncGhosts(events);
        })
        .catch(() => {});
    };

    // Source/layer now and after every style swap (audit S-20).
    const unwatchStyle = watchStyleLayers(map, ensure);
    refresh();
    // Hidden tabs skip the poll and catch up once on return (audit P22).
    const timer = window.setInterval(() => {
      if (document.visibilityState === "hidden") return;
      refresh();
    }, REFRESH_MS);
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") refresh();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener(EVENTS_CHANGED, refresh);
    const unwatchGhost = useEventGhost.subscribe((state) => {
      if (!isMapUsable(map)) return;
      for (const [id, ghost] of ghosts) {
        if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", eventGhostShown(state.hidden, ghost.eventId) ? "visible" : "none");
      }
    });

    return () => {
      disposed = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener(EVENTS_CHANGED, refresh);
      unwatchGhost();
      unwatchStyle();
      useEventTargets.getState().setTiles([]);
      removeStyleLayers(map, [LAYER_ID, ACTIVE_LAYER_ID, ...ghosts.keys()], [SOURCE_ID, ACTIVE_SOURCE_ID, ...ghosts.keys()]);
    };
  }, [map]);

  return null;
}
