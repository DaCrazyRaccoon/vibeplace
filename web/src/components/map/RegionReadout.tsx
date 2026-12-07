/**
 * Region readout: a small chip showing region + country + flag for the
 * current map centre.
 * Uses the region-only endpoint (public) on moveend, debounced (audit
 * P20: the full pixel-info lookup joined pixel, user and alliance after
 * every pan); hidden at continental zooms where a single region is
 * meaningless.
 */
import { useEffect, useRef, useState } from "react";
import { useMap } from "@/map";
import { api, SEASON, type RegionInfo } from "@/api";
import { lngLatToTilePixel } from "@/game/coords";
import { countryById } from "@/game/countries";
import { Flag } from "./Flag";
import { useMapUi } from "./map-ui-store";
import { useT } from "@/i18n";

const MIN_ZOOM = 9;

export function RegionReadout() {
  const t = useT();
  const { map } = useMap();
  const [region, setRegion] = useState<RegionInfo | null>(null);
  const [error, setError] = useState(false);
  const [tooFar, setTooFar] = useState(false);
  const seqRef = useRef(0);

  useEffect(() => {
    if (!map) return;
    let timer: number | undefined;

    const lookup = () => {
      if (map.getZoom() < MIN_ZOOM) {
        setTooFar(true);
        setRegion(null);
        setError(false);
        useMapUi.getState().setCenterRegion(null);
        return;
      }
      setTooFar(false);
      const center = map.getCenter();
      const { tileX, tileY, x, y } = lngLatToTilePixel(center.lng, center.lat);
      const seq = ++seqRef.current;
      api
        .getRegionAt(SEASON, tileX, tileY, x, y)
        .then((info) => {
          if (seq !== seqRef.current) return;
          setRegion(info.region);
          setError(false);
          // Share with the paint queue (owned-flag charge discount).
          useMapUi.getState().setCenterRegion(info.region);
        })
        .catch(() => {
          if (seq !== seqRef.current) return;
          setError(true);
          useMapUi.getState().setCenterRegion(null);
        });
    };

    const onMoveEnd = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(lookup, 500);
    };

    lookup();
    map.on("moveend", onMoveEnd);
    return () => {
      window.clearTimeout(timer);
      map.off("moveend", onMoveEnd);
    };
  }, [map]);

  const country = region ? countryById(region.countryId) : undefined;

  return (
    <div
      className="pointer-events-auto inline-flex max-w-64 items-center gap-2 rounded-xl border border-border bg-map-control-bg px-3 py-1.5 text-xs text-map-control-text shadow-panel"
      role="status"
      aria-live="polite"
      aria-label={t("region.center")}
    >
      {tooFar ? (
        <span className="text-text-muted">{t("region.none")}</span>
      ) : error ? (
        <span className="text-danger">{t("region.error")}</span>
      ) : region ? (
        <button
          type="button"
          onClick={() => useMapUi.getState().openRegionLeaderboard({ id: region.id, name: region.name, flagId: region.flagId })}
          title={t("lb.region.open", { name: region.name })}
          className="relative -mx-1 flex min-w-0 items-center gap-2 rounded-md px-1 outline-none after:absolute after:-inset-x-2 after:-inset-y-3 focus-visible:ring-[3px] focus-visible:ring-ring/50"
        >
          <Flag id={region.flagId} />
          <span className="truncate font-medium underline decoration-text-muted decoration-dotted underline-offset-4">
            {region.name}
            {country ? ` · ${country.name}` : ""}
          </span>
        </button>
      ) : (
        <span className="text-text-muted">{t("region.loading")}</span>
      )}
    </div>
  );
}
