/**
 * BlindOverlayLayer — a painter's own pixels inside a running blind canvas.
 *
 * The server never draws a blind box's pixels into the map tiles (server
 * services/blind-canvas.ts), so after painting there the player would see
 * nothing. This layer lays the player's own pixels over the box, as one
 * image per event from GET /event/:id/blind/mine.png, refreshed after each
 * paint. Nobody else's pixels are in it.
 */
import { useEffect } from "react";
import type * as maplibregl from "maplibre-gl";
import { useMap } from "./MapProvider";
import { isMapUsable } from "./map-utils";
import { removeStyleLayers, watchStyleLayers } from "./style-layers";
import { onPaintEvent } from "./paint-queue";
import { PAINT_PREVIEW_LAYER_ID } from "./paint-preview-layer";
import { api } from "@/api";
import type { ActiveGameEvent, BlindPlay } from "@/api/types";
import { TILE_SIZE, edgeLat, edgeLng } from "@/game/coords";
import { useAuthStore } from "@/stores/auth";
import { EVENTS_CHANGED } from "./EventOutlineLayer";

const PREFIX = "openplace-blind-own-";
const REFRESH_MS = 60_000;
/** Paints close together fetch the overlay once, this long after the last (the server allows 30 a minute). */
const PAINT_SETTLE_MS = 4_000;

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

interface Overlay {
  eventId: number;
  url: string;
  coordinates: Corners;
}

export function BlindOverlayLayer() {
  const { map } = useMap();
  const userId = useAuthStore((state) => state.user?.id ?? null);

  useEffect(() => {
    if (!map || userId === null) return;
    let disposed = false;
    let overlays = new Map<string, Overlay>();

    const ensure = () => {
      const before = map.getLayer(PAINT_PREVIEW_LAYER_ID) ? PAINT_PREVIEW_LAYER_ID : undefined;
      for (const [id, overlay] of overlays) {
        if (!map.getSource(id)) map.addSource(id, { type: "image", url: overlay.url, coordinates: overlay.coordinates } as never);
        if (!map.getLayer(id)) {
          map.addLayer(
            { id, type: "raster", source: id, paint: { "raster-opacity": 1, "raster-resampling": "nearest", "raster-fade-duration": 0 } },
            before,
          );
        }
      }
    };

    /** Loads a fresh image of every running blind event the player can paint in. */
    const sync = async (events: ActiveGameEvent[]) => {
      const blind = events.filter((event) => event.type === "blind" && event.play);
      const next = new Map<string, Overlay>();
      for (const event of blind) {
        const box = (event.play as BlindPlay).box;
        const url = await api.getBlindOwnImage(event.id).catch(() => null);
        if (url) next.set(`${PREFIX}${event.id}`, { eventId: event.id, url, coordinates: tileCorners(box.tileX, box.tileY) });
      }
      if (disposed || !isMapUsable(map)) return;
      const gone = [...overlays.keys()].filter((id) => !next.has(id));
      removeStyleLayers(map, gone, gone);
      for (const [id, overlay] of next) {
        const source = map.getSource(id) as maplibregl.ImageSource | undefined;
        if (source && overlays.get(id)?.url !== overlay.url) source.updateImage({ url: overlay.url, coordinates: overlay.coordinates });
      }
      overlays = next;
      ensure();
    };

    let events: ActiveGameEvent[] = [];
    const refresh = () => {
      api
        .getActiveGameEvents()
        .then((answer) => {
          if (disposed) return;
          events = answer.events;
          void sync(events);
        })
        .catch(() => {});
    };

    const unwatchStyle = watchStyleLayers(map, ensure);
    refresh();
    const timer = window.setInterval(() => {
      if (document.visibilityState !== "hidden") refresh();
    }, REFRESH_MS);
    window.addEventListener(EVENTS_CHANGED, refresh);
    // After paints land, the player's own pixels are fetched again, once.
    let settle: number | undefined;
    const unwatchPaint = onPaintEvent((event, { committedTiles }) => {
      if (event !== "committed" && committedTiles === 0) return;
      if (!events.some((e) => e.type === "blind")) return;
      window.clearTimeout(settle);
      settle = window.setTimeout(() => void sync(events), PAINT_SETTLE_MS);
    });

    return () => {
      disposed = true;
      window.clearInterval(timer);
      window.clearTimeout(settle);
      window.removeEventListener(EVENTS_CHANGED, refresh);
      unwatchPaint();
      unwatchStyle();
      removeStyleLayers(map, [...overlays.keys()], [...overlays.keys()]);
    };
  }, [map, userId]);

  return null;
}
