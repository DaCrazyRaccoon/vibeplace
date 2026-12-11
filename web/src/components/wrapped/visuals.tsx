/** The small charts of the wrap-up slides. Each is decoration around a number the slide already says. */
import type { CSSProperties } from "react";
import type { WrappedYear } from "@/api";
import { flagUrl } from "@/game/countries";
import type { WrappedTheme } from "./motion";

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
    <svg viewBox="0 0 120 120" width="128" height="128" className="size-32 shrink-0 -rotate-90" aria-hidden>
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
    <div aria-hidden className="flex h-32 w-full items-end gap-[2%]">
      {months.map((pixels, i) => (
        <div key={i} className="flex h-full flex-1 flex-col justify-end gap-1">
          <div
            className="wr-grow w-full"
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

/** One lit block per day of the streak, up to three weeks of them. */
export function StreakBlocks({
  days,
  theme,
}: {
  days: number;
  theme: WrappedTheme;
}) {
  const shown = Math.min(days, 21);
  return (
    <div aria-hidden className="grid w-full grid-cols-7 gap-1.5">
      {Array.from({ length: shown }, (_, i) => (
        <span
          key={i}
          className="wr-pop aspect-square w-full"
          style={{
            background: i === shown - 1 ? theme.a2 : theme.a1,
            ...delay(150 + i * 45),
          }}
        />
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

/** The top regions with their share of the first. The first is the slide's own headline, so the list starts at two. */
export function RegionList({
  regions,
  theme,
}: {
  regions: WrappedYear["topRegions"];
  theme: WrappedTheme;
}) {
  const top = regions[0]?.pixels ?? 1;
  return (
    <ol className="flex w-full flex-col gap-2">
      {regions.slice(0, 3).map((region, i) => (
        <li
          key={region.cityId}
          className="wr-rise flex flex-col gap-1"
          style={delay(350 + i * 120)}
        >
          <div className="flex items-center gap-2 text-sm font-semibold">
            <span className="w-4 tabular-nums opacity-70">{i + 1}</span>
            <FlagImage
              code={region.countryCode}
              className="h-3.5 w-5 shrink-0 object-cover"
            />
            <bdi className="min-w-0 flex-1 truncate" title={region.name}>
              {region.name}
            </bdi>
            <span className="shrink-0 tabular-nums opacity-80">
              {region.pixels.toLocaleString()}
            </span>
          </div>
          <div
            className="h-2 w-full"
            style={{
              background: `color-mix(in srgb, ${theme.ink} 16%, transparent)`,
            }}
          >
            <div
              className="wr-widen h-full"
              style={{
                width: `${Math.max(2, (region.pixels / top) * 100)}%`,
                background: i === 0 ? theme.a2 : theme.a1,
                ...delay(450 + i * 120),
              }}
            />
          </div>
        </li>
      ))}
    </ol>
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
    <ul className="flex flex-wrap gap-2">
      {shown.map((country, i) => (
        <li
          key={country.countryId}
          className="wr-pop"
          style={delay(250 + i * 110)}
          title={country.name}
        >
          <FlagImage
            code={country.code}
            className="h-10 w-14 object-cover shadow-md"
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
} as const;

export type GlyphName = keyof typeof GLYPHS;

/** A pixel-art emblem that builds itself block by block. */
export function PixelGlyph({
  name,
  theme,
}: {
  name: GlyphName;
  theme: WrappedTheme;
}) {
  const rows = GLYPHS[name];
  return (
    <div aria-hidden className="grid w-[46cqw] grid-cols-8 gap-[3%]">
      {rows.flatMap((row, y) =>
        row
          .split("")
          .map((cell, x) => (
            <span
              key={`${x}-${y}`}
              className={
                cell === "." ? "aspect-square" : "wr-pop aspect-square"
              }
              style={
                cell === "."
                  ? undefined
                  : {
                      background: cell === "#" ? theme.a1 : theme.a2,
                      ...delay(100 + (x + y) * 45),
                    }
              }
            />
          )),
      )}
    </div>
  );
}
