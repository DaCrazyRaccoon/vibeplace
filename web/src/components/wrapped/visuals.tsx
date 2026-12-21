/** The small charts and pictures of the wrap-up slides. Each is decoration around numbers the slide already says. */
import { useEffect, useState, type CSSProperties } from "react";
import type { WrappedYear } from "@/api";
import { flagUrl } from "@/game/countries";
import { regionPicture } from "@/lib/wrapped-picture";
import { cn } from "@/lib/utils";
import type { WrappedTheme } from "./motion";
import { useWrappedStyle } from "./styles";

const delay = (ms: number) => ({ "--wd": `${ms}ms` }) as CSSProperties;

/** Days painted as a share of the year. */
export function DaysRing({
  days,
  total,
  theme,
}: {
  days: number;
  total: number;
  theme: WrappedTheme;
}) {
  const r = 52;
  const full = 2 * Math.PI * r;
  const share = Math.min(1, days / total);
  return (
    <svg viewBox="0 0 120 120" width="112" height="112" className="size-28 shrink-0 -rotate-90" aria-hidden>
      <circle
        cx="60"
        cy="60"
        r={r}
        fill="none"
        stroke={theme.ink}
        strokeOpacity="0.18"
        strokeWidth="12"
      />
      <circle
        cx="60"
        cy="60"
        r={r}
        fill="none"
        stroke={theme.a2}
        strokeWidth="12"
        strokeLinecap="butt"
        strokeDasharray={full}
        strokeDashoffset={full * (1 - share)}
        className="wr-ring"
        style={{ "--ring-full": full, ...delay(200) } as CSSProperties}
      />
    </svg>
  );
}

/** Twelve bars, January first; the busiest month in the second accent. */
export function MonthBars({
  months,
  busiest,
  theme,
}: {
  months: number[];
  busiest: number;
  theme: WrappedTheme;
}) {
  const max = Math.max(1, ...months);
  return (
    <div aria-hidden className="flex h-28 w-full items-end gap-[2%]">
      {months.map((pixels, i) => (
        <div key={i} className="flex h-full flex-1 flex-col justify-end gap-1">
          <div
            className="wr-grow wr-bar w-full"
            style={{
              height: `${Math.max(3, (pixels / max) * 100)}%`,
              background: i + 1 === busiest ? theme.a2 : theme.a1,
              opacity: i + 1 === busiest ? 1 : 0.55,
              ...delay(150 + i * 55),
            }}
          />
          <span className="text-center text-[0.625rem] font-semibold opacity-70">
            {new Date(Date.UTC(2024, i, 1)).toLocaleDateString(undefined, {
              month: "narrow",
              timeZone: "UTC",
            })}
          </span>
        </div>
      ))}
    </div>
  );
}

function FlagImage({
  code,
  className,
}: {
  code: string | null;
  className: string;
}) {
  if (!code) return null;
  return (
    <img
      src={flagUrl(code)}
      alt=""
      className={className}
      onError={(event) => {
        event.currentTarget.style.visibility = "hidden";
      }}
    />
  );
}

/** The flags of the most painted countries. */
export function CountryFlags({
  countries,
}: {
  countries: WrappedYear["topCountries"];
}) {
  const shown = countries.filter((country) => country.code).slice(0, 5);
  if (shown.length === 0) return null;
  return (
    <ul className="flex flex-wrap gap-1.5">
      {shown.map((country, i) => (
        <li
          key={country.countryId}
          className="wr-pop"
          style={delay(250 + i * 110)}
          title={country.name}
        >
          <FlagImage
            code={country.code}
            className="h-5 w-7 object-cover shadow-sm"
          />
          <span className="sr-only">{country.name}</span>
        </li>
      ))}
    </ul>
  );
}

/** Pixel-art emblems, 8 by 8: "#" is the first accent, "o" the second. */
const GLYPHS = {
  sparkle: [
    "...#....",
    "...#....",
    "..###...",
    "#######.",
    "..###...",
    "...#....",
    "...#..o.",
    ".....ooo",
  ],
  pixels: [
    "##..oo..",
    "##..oo..",
    "..##..oo",
    "..##..oo",
    "oo..##..",
    "oo..##..",
    "..oo..##",
    "..oo..##",
  ],
  sun: [
    "#..##..#",
    ".#....#.",
    "..oooo..",
    "#.oooo.#",
    "#.oooo.#",
    "..oooo..",
    ".#....#.",
    "#..##..#",
  ],
  crown: [
    "........",
    "#..##..#",
    "#.####.#",
    "########",
    "########",
    "########",
    ".oooooo.",
    "........",
  ],
  flag: [
    "#######.",
    "#oooooo.",
    "#oooooo.",
    "#######.",
    "#.......",
    "#.......",
    "#.......",
    "#.......",
  ],
  heart: [
    ".##..##.",
    "########",
    "########",
    "########",
    ".######.",
    "..####..",
    "...##...",
    "........",
  ],
  droplet: [
    "...#....",
    "..###...",
    "..###...",
    ".#####..",
    ".#####..",
    "#######.",
    "#####o#.",
    ".#####..",
  ],
  globe: [
    "..####..",
    ".#o##oo.",
    "#oo###o#",
    "#o####o#",
    "#oo##oo#",
    "#ooo#oo#",
    ".#oo#o#.",
    "..####..",
  ],
  pin: [
    "..####..",
    ".######.",
    ".##oo##.",
    ".##oo##.",
    ".######.",
    "..####..",
    "...##...",
    "...##...",
  ],
} as const;

export type GlyphName = keyof typeof GLYPHS;

/** A pixel-art emblem that builds itself block by block. */
export function PixelGlyph({
  name,
  theme,
  className = "w-[34cqw]",
}: {
  name: GlyphName;
  theme: WrappedTheme;
  /** The width; the emblem is square. */
  className?: string;
}) {
  const rows = GLYPHS[name];
  const { emblemDelay } = useWrappedStyle();
  return (
    <div aria-hidden className={cn("grid shrink-0 grid-cols-8 gap-[3%]", className)}>
      {rows.flatMap((row, y) =>
        row
          .split("")
          .map((cell, x) => (
            <span
              key={`${x}-${y}`}
              className={
                cell === "." ? "aspect-square" : "wr-pop wr-cell aspect-square"
              }
              style={
                cell === "."
                  ? undefined
                  : {
                      background: cell === "#" ? theme.a1 : theme.a2,
                      ...delay(emblemDelay(x, y)),
                    }
              }
            />
          )),
      )}
    </div>
  );
}

/** Cell colours of the calendars: an empty day, then four steps up to the best days. */
function heatStyle(level: number, theme: WrappedTheme): CSSProperties | undefined {
  if (level < 0) return undefined;
  if (level === 0) return { background: `color-mix(in srgb, ${theme.ink} 14%, transparent)` };
  if (level === 4) return { background: theme.a2 };
  return { background: theme.a1, opacity: [0.45, 0.7, 1][level - 1] };
}

/**
 * The year day by day: a row per month, a cell per day, brighter the more
 * was painted. `grid` is lib/wrapped-facts.ts monthGrid.
 */
export function YearHeatmap({
  grid,
  theme,
}: {
  grid: number[][];
  theme: WrappedTheme;
}) {
  return (
    <div aria-hidden className="flex w-full flex-col gap-[2px]">
      {grid.map((row, month) => (
        <div
          key={month}
          className="wr-rise grid items-center gap-[2px]"
          style={{
            gridTemplateColumns: "0.875rem repeat(31, minmax(0, 1fr))",
            ...delay(120 + month * 45),
          }}
        >
          <span className="text-[0.5625rem] font-semibold leading-none opacity-70">
            {new Date(Date.UTC(2024, month, 1)).toLocaleDateString(undefined, {
              month: "narrow",
              timeZone: "UTC",
            })}
          </span>
          {row.map((level, day) => (
            <span
              key={day}
              className="wr-cell aspect-square w-full"
              style={heatStyle(level, theme)}
            />
          ))}
        </div>
      ))}
    </div>
  );
}

/** The same year as a strip of weeks (lib/wrapped-facts.ts weekGrid), for the summary. */
export function WeekStrip({
  grid,
  theme,
}: {
  grid: number[][];
  theme: WrappedTheme;
}) {
  return (
    <div
      aria-hidden
      className="grid w-full grid-flow-col grid-rows-7 gap-px"
      style={{ gridTemplateColumns: `repeat(${grid.length}, minmax(0, 1fr))` }}
    >
      {grid.flatMap((week, x) =>
        week.map((level, y) => (
          <span
            key={`${x}-${y}`}
            className="wr-cell aspect-square w-full"
            style={heatStyle(level, theme)}
          />
        )),
      )}
    </div>
  );
}

/**
 * The canvas at the top region, as it is painted now. The box has its size
 * from the start and shows an emblem; the picture fades in over it when (and
 * if) it arrives, so a slow or failed read changes nothing else.
 */
export function RegionPicture({
  region,
  theme,
  label,
}: {
  region: WrappedYear["topRegions"][number];
  theme: WrappedTheme;
  /** Says what the picture is, once it is there. */
  label: string;
}) {
  const { latitude, longitude } = region;
  const [loaded, setLoaded] = useState<{ key: string; url: string } | null>(null);
  const key = `${latitude},${longitude}`;
  useEffect(() => {
    let live = true;
    void regionPicture(latitude, longitude).then((url) => {
      if (live && url) setLoaded({ key, url });
    });
    return () => {
      live = false;
    };
  }, [latitude, longitude, key]);
  const url = loaded?.key === key ? loaded.url : null;
  return (
    <div
      className="wr-pop relative h-[min(44cqw,10.5rem)] w-full overflow-hidden rounded-xl"
      style={{
        background: `color-mix(in srgb, ${theme.ink} 12%, transparent)`,
        ...delay(120),
      }}
    >
      <div
        className={cn(
          "absolute inset-0 flex items-center justify-center transition-opacity duration-500 ease-out",
          url && "opacity-0",
        )}
      >
        <PixelGlyph name="pin" theme={theme} className="w-[22cqw]" />
      </div>
      {url ? (
        <>
          <img
            src={url}
            alt={label}
            draggable={false}
            className="wr-fade absolute inset-0 size-full object-cover [image-rendering:pixelated]"
          />
          <span className="wr-fade absolute bottom-1.5 left-1.5 max-w-[calc(100%-0.75rem)] truncate rounded bg-black/65 px-1.5 py-0.5 text-[0.6875rem] font-semibold text-white">
            {label}
          </span>
        </>
      ) : null}
    </div>
  );
}

/** Where the rank stands among all players: the best on the right, a marker at the player's place. */
export function StandingBar({
  rank,
  total,
  theme,
}: {
  rank: number;
  total: number;
  theme: WrappedTheme;
}) {
  // The share of players at or behind this rank, kept inside the bar.
  const place = Math.min(97, Math.max(3, (1 - (rank - 1) / Math.max(1, total - 1)) * 100));
  return (
    <div aria-hidden className="wr-rise relative h-7 w-full" style={delay(250)}>
      <div
        className="absolute inset-x-0 top-2.5 h-2"
        style={{ background: `color-mix(in srgb, ${theme.ink} 18%, transparent)` }}
      >
        <div
          className="wr-widen h-full"
          style={{ width: `${place}%`, background: theme.a1, ...delay(350) }}
        />
      </div>
      <span
        className="wr-pop absolute top-1.5 size-4 -translate-x-1/2 rotate-45"
        style={{ left: `${place}%`, background: theme.a2, ...delay(900) }}
      />
    </div>
  );
}
