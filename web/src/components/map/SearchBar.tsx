/**
 * Search + random-location controls.
 * Accessible combobox: keyboard-navigable autocomplete results (ArrowUp/
 * Down/Enter/Escape), debounced calls to /v1/autocomplete, loading/empty/
 * error states, and a random-painted-pixel button via the random-tile API.
 */
import { useEffect, useId, useRef, useState } from "react";
import { Dices, Loader2, MapPin, Search, X } from "lucide-react";
import { toast } from "sonner";
import { useMap } from "@/map";
import { api, SEASON, type AutocompleteFeatureCollection } from "@/api";
import { TILE_COUNT, TILE_SIZE, tilePixelToLngLat } from "@/game/coords";
import { cn } from "@/lib/utils";
import { useT } from "@/i18n";

type Feature = AutocompleteFeatureCollection["features"][number];

/**
 * The pixel panel's copy button produces "[1463, 854] · 214, 55"
 * (tile · pixel). Typed or pasted into search — with or without the
 * brackets/dot — it teleports instead of place-searching.
 */
function parsePixelCopy(text: string): { lng: number; lat: number; label: string } | null {
  const match = text
    .trim()
    .match(/^(?:tile\s*)?\[?\s*(\d+)\s*[,\s]\s*(\d+)\s*\]?\s*(?:[·•]\s*|pixel\s+)?(\d+)\s*[,\s]\s*(\d+)\s*$/i);
  if (!match) return null;
  const [tileX, tileY, x, y] = match.slice(1).map(Number);
  if (tileX >= TILE_COUNT || tileY >= TILE_COUNT || x >= TILE_SIZE || y >= TILE_SIZE) return null;
  const { lng, lat } = tilePixelToLngLat(tileX, tileY, x, y);
  return { lng, lat, label: `[${tileX}, ${tileY}] · ${x}, ${y}` };
}

const CONTROL_BG =
  "rounded-xl border border-border bg-map-control-bg text-map-control-text shadow-panel";

export function SearchBar({ className }: { className?: string }) {
  const t = useT();
  const { flyTo } = useMap();
  const listboxId = useId();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Feature[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  // "empty" keeps the dropdown open to say "No places found" (the branch was unreachable before).
  const [status, setStatus] = useState<"idle" | "loading" | "error" | "empty">("idle");
  const abortRef = useRef<AbortController | null>(null);
  const [randomBusy, setRandomBusy] = useState(false);
  const seqRef = useRef(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  /** The label a chosen result wrote into the field: it is not looked up again. */
  const chosenRef = useRef<string | null>(null);

  const coordTarget = parsePixelCopy(query);

  // Debounced autocomplete.
  useEffect(() => {
    const text = query.trim();
    const seq = ++seqRef.current;
    // A superseded lookup is aborted, not just ignored.
    abortRef.current?.abort();
    abortRef.current = null;
    // Looking the chosen place up again re-opened the list over the map.
    if (text.length > 0 && query === chosenRef.current) return;
    chosenRef.current = null;
    const timer = window.setTimeout(
      () => {
        if (text.length === 0) {
          setResults([]);
          setOpen(false);
          setStatus("idle");
          return;
        }
        // Pixel coordinates aren't a place query — offer the jump instead.
        if (parsePixelCopy(text)) {
          setResults([]);
          setActive(-1);
          setOpen(true);
          setStatus("idle");
          return;
        }
        setStatus("loading");
        const controller = new AbortController();
        abortRef.current = controller;
        api
          .autocomplete(text, controller.signal)
          .then((fc) => {
            if (seq !== seqRef.current) return;
            setResults(fc.features);
            setActive(fc.features.length > 0 ? 0 : -1);
            setOpen(true);
            setStatus(fc.features.length > 0 ? "idle" : "empty");
          })
          .catch(() => {
            if (seq !== seqRef.current) return;
            setResults([]);
            setOpen(true);
            setStatus("error");
          });
      },
      text.length === 0 ? 0 : 300,
    );
    return () => {
      window.clearTimeout(timer);
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, [query]);

  const choose = (feature: Feature) => {
    const [lng, lat] = feature.geometry.coordinates;
    flyTo({ lng, lat }, 12);
    chosenRef.current = feature.properties.label;
    setQuery(feature.properties.label);
    setResults([]);
    setStatus("idle");
    setOpen(false);
    inputRef.current?.blur();
  };

  const jumpToCoords = () => {
    if (!coordTarget) return;
    flyTo({ lng: coordTarget.lng, lat: coordTarget.lat }, 14);
    setOpen(false);
    inputRef.current?.blur();
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown" && results.length > 0) {
      event.preventDefault();
      setOpen(true);
      setActive((i) => Math.min(i + 1, results.length - 1));
    } else if (event.key === "ArrowUp" && results.length > 0) {
      event.preventDefault();
      setActive((i) => Math.max(i - 1, 0));
    } else if (event.key === "Enter") {
      if (coordTarget) {
        event.preventDefault();
        jumpToCoords();
      } else if (open && active >= 0 && results[active]) {
        event.preventDefault();
        choose(results[active]);
      }
    } else if (event.key === "Escape") {
      if (open) {
        event.preventDefault();
        setOpen(false);
      }
    }
  };

  const goRandom = () => {
    setRandomBusy(true);
    api
      .getRandomTile(SEASON)
      .then(({ tile, pixel }) => {
        const center = tilePixelToLngLat(tile.x, tile.y, pixel.x, pixel.y);
        flyTo(center, 13);
      })
      .catch(() => toast.error(t("mapx.random.error")))
      .finally(() => setRandomBusy(false));
  };

  const expanded = open && (coordTarget != null || results.length > 0 || status !== "idle");

  return (
    <div className={cn("pointer-events-auto flex items-center gap-2", className)}>
      <div className={cn("relative flex-1 sm:max-w-96", CONTROL_BG)}>
        <Search
          className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-text-muted"
          aria-hidden
        />
        <input
          ref={inputRef}
          type="text"
          role="combobox"
          aria-expanded={expanded}
          aria-controls={listboxId}
          aria-activedescendant={active >= 0 ? `${listboxId}-${active}` : undefined}
          aria-autocomplete="list"
          aria-label={t("mapx.search.label")}
          placeholder={t("mapx.search.placeholder")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={onKeyDown}
          onFocus={() => results.length > 0 && setOpen(true)}
          onBlur={() => window.setTimeout(() => setOpen(false), 150)}
          className="h-10 w-full rounded-xl bg-transparent pl-9 pr-8 text-sm outline-none placeholder:text-text-muted"
        />
        {status === "loading" ? (
          <Loader2
            className="absolute right-2.5 top-1/2 size-4 -translate-y-1/2 animate-spin text-text-muted"
            aria-hidden
          />
        ) : query ? (
          <button
            type="button"
            aria-label={t("mapx.search.clear")}
            onClick={() => {
              setQuery("");
              setResults([]);
              setOpen(false);
              inputRef.current?.focus();
            }}
            className="absolute right-2 top-1/2 flex size-6 -translate-y-1/2 items-center justify-center rounded-md text-text-muted hover:bg-surface-sunken hover:text-text"
          >
            <X className="size-4" aria-hidden />
          </button>
        ) : null}

        {expanded ? (
          <div className="absolute left-0 right-0 top-full z-20 mt-1.5 overflow-hidden rounded-xl border border-border bg-surface-raised shadow-panel">
            {coordTarget ? (
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={jumpToCoords}
                className="flex w-full items-center gap-2 px-3 py-2.5 text-left text-sm hover:bg-table-row-hover"
              >
                <MapPin className="size-3.5 shrink-0 text-primary" aria-hidden />
                <span className="truncate">
                  {t("mapx.search.goToPixel", { coords: coordTarget.label })}
                </span>
              </button>
            ) : status === "error" ? (
              <p role="alert" className="px-3 py-2.5 text-sm text-danger">
                {t("mapx.search.error")}
              </p>
            ) : results.length === 0 ? (
              <p className="px-3 py-2.5 text-sm text-text-muted">{t("mapx.search.noResults")}</p>
            ) : (
              <ul role="listbox" id={listboxId} aria-label={t("mapx.search.results")} className="max-h-72 overflow-y-auto py-1">
                {results.map((feature, i) => (
                  <li
                    key={feature.properties.id}
                    id={`${listboxId}-${i}`}
                    role="option"
                    aria-selected={i === active}
                  >
                    <button
                      type="button"
                      tabIndex={-1}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => choose(feature)}
                      onMouseEnter={() => setActive(i)}
                      className={cn(
                        "flex w-full items-center gap-2 px-3 py-2 text-left text-sm",
                        i === active ? "bg-surface-sunken" : "hover:bg-table-row-hover",
                      )}
                    >
                      <Search className="size-3.5 shrink-0 text-text-muted" aria-hidden />
                      <span className="truncate">{feature.properties.label}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : null}
      </div>

      <button
        type="button"
        onClick={goRandom}
        disabled={randomBusy}
        aria-label={t("mapx.random")}
        title={t("mapx.random")}
        className={cn(
          "flex h-10 w-10 shrink-0 items-center justify-center transition-colors hover:bg-surface-sunken disabled:opacity-60",
          CONTROL_BG,
        )}
      >
        {randomBusy ? (
          <Loader2 className="size-5 animate-spin" aria-hidden />
        ) : (
          <Dices className="size-5" aria-hidden />
        )}
      </button>
    </div>
  );
}
