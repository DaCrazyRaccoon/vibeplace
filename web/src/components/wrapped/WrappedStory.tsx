/**
 * The yearly wrap-up as a story: an intro, a few slides that each group
 * related numbers (a sentence, one big number, smaller ones, one fact and a
 * chart or picture), then the summary. A progress bar per slide and a
 * backdrop of moving pixels, in the colours of the year
 * (lib/wrapped-palettes.ts). A tap on the right goes on, a tap on the left
 * goes back, a swipe does the same, holding pauses. With motion allowed the
 * slides advance on their own; the summary stays.
 */
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
  type ReactNode,
} from "react";
import { Download, Pause, Play, RotateCcw } from "lucide-react";
import type { WrappedYear } from "@/api";
import { BRAND_NAME } from "@/brand";
import { Button } from "@/components/ui/button";
import { useT } from "@/i18n";
import type { WrappedSlide } from "@/lib/wrapped-cards";
import { daysIn, monthGrid } from "@/lib/wrapped-facts";
import type { WrappedSummary } from "@/lib/wrapped-image";
import { wrappedPalette, wrappedSlideTheme } from "@/lib/wrapped-palettes";
import { regionPicture } from "@/lib/wrapped-picture";
import { cn } from "@/lib/utils";
import { useAuthStore } from "@/stores/auth";
import { CountUp } from "./CountUp";
import { PixelField } from "./PixelField";
import { useMotionOk, type WrappedTheme } from "./motion";
import { useWrappedStyle, WrappedStyleProvider, wrappedStyle } from "./styles";
import {
  CountryFlags,
  DaysRing,
  MonthBars,
  PixelGlyph,
  RegionPicture,
  StandingBar,
  WeekStrip,
  YearHeatmap,
} from "./visuals";

/** How long a slide stays before the next one, and how long a press is a hold (pause) and not a tap. */
const SLIDE_MS = 6500;
const HOLD_MS = 220;
const SWIPE_PX = 40;

/** As tall as the screen allows, never shorter than the fullest slide needs. */
export const STAGE_HEIGHT = "h-[min(44rem,max(35rem,calc(100dvh-15rem)))]";

const delay = (ms: number) => ({ "--wd": `${ms}ms` }) as CSSProperties;

/** Letters as large as the slide's width allows: a number is never cut in two. */
function fitted(length: number, maxRem: number): CSSProperties {
  return {
    fontSize: `min(${maxRem}rem, calc(84cqw / ${Math.max(length, 2)} / 0.6))`,
  };
}

/** The chart or picture of a slide. */
function SlideVisual({
  slide,
  data,
  theme,
}: {
  slide: WrappedSlide;
  data: WrappedYear;
  theme: WrappedTheme;
}) {
  const t = useT();
  const days = data.days;
  const grid = useMemo(
    () =>
      slide.key === "days" && days && days.length > 0
        ? monthGrid(days, data.year)
        : null,
    [slide.key, days, data.year],
  );
  switch (slide.key) {
    case "pixels":
      return <PixelGlyph name="pixels" theme={theme} />;
    case "days":
      return grid ? (
        <YearHeatmap grid={grid} theme={theme} />
      ) : (
        <DaysRing
          days={data.activeDays}
          total={daysIn(data.year)}
          theme={theme}
        />
      );
    case "month":
      return (
        <MonthBars
          months={data.months}
          busiest={data.busiestMonth?.month ?? 0}
          theme={theme}
        />
      );
    case "region": {
      const region = data.topRegions[0];
      if (!region) return null;
      return (
        <div className="flex w-full flex-col gap-2">
          <RegionPicture
            region={region}
            theme={theme}
            label={t("wrapped.region.picture")}
          />
          {data.countries > 1 ? (
            <CountryFlags countries={data.topCountries} />
          ) : null}
        </div>
      );
    }
    case "rank":
      return (
        <div className="flex w-full flex-col gap-4">
          <PixelGlyph name="crown" theme={theme} className="w-[28cqw]" />
          {data.rank && data.rankedPlayers && data.rankedPlayers > 1 ? (
            <StandingBar
              rank={data.rank}
              total={data.rankedPlayers}
              theme={theme}
            />
          ) : null}
        </div>
      );
    case "world":
      return <PixelGlyph name="globe" theme={theme} />;
    case "community":
      return (
        <PixelGlyph
          name={
            data.friendsMade > 0
              ? "heart"
              : data.events.joined > 0
                ? "flag"
                : "droplet"
          }
          theme={theme}
        />
      );
  }
}

function StatSlide({
  slide,
  data,
  theme,
}: {
  slide: WrappedSlide;
  data: WrappedYear;
  theme: WrappedTheme;
}) {
  const isName = !slide.number;
  const look = useWrappedStyle();
  const line = `color-mix(in srgb, ${theme.ink} 22%, transparent)`;
  let visual: ReactNode = (
    <SlideVisual slide={slide} data={data} theme={theme} />
  );
  if (slide.key === "region" && !data.topRegions[0]) visual = null;
  return (
    <>
      <p className="wr-rise w-full text-balance text-xl font-bold leading-snug">
        {slide.headline}
      </p>
      <div className="flex min-h-0 w-full flex-1 items-center">{visual}</div>
      <div className="flex w-full flex-col gap-1">
        <p
          className={cn(
            "relative w-fit max-w-full tabular-nums",
            look.hero,
            isName
              ? "wr-rise line-clamp-2 break-words leading-[1.1]"
              : slide.key === "rank"
                ? "wr-stamp origin-left leading-[0.95]"
                : "wr-rise whitespace-nowrap leading-[0.95]",
          )}
          style={{
            ...(isName
              ? fitted(Math.min(slide.hero.length, 16), 3.25)
              : fitted(slide.hero.length, 5)),
            color: theme.a2,
            ...look.heroStyle(theme),
            ...delay(120),
          }}
          title={isName ? slide.hero : undefined}
        >
          {slide.number ? (
            <CountUp value={slide.number.value} prefix={slide.number.prefix} />
          ) : (
            <bdi>{slide.hero}</bdi>
          )}
        </p>
        <p
          className="wr-rise max-w-full break-words text-lg font-bold leading-tight"
          style={delay(240)}
        >
          {slide.caption}
        </p>
      </div>
      {slide.stats.length > 0 ? (
        <dl className="wr-rise flex w-full flex-col" style={delay(360)}>
          {slide.stats.map((stat) => (
            <div
              key={stat.label}
              className="flex items-baseline justify-between gap-3 border-t py-1.5 text-sm"
              style={{ borderColor: line }}
            >
              <dt className="shrink-0 font-semibold opacity-80">
                {stat.label}
              </dt>
              <dd
                className="min-w-0 truncate text-right font-black tabular-nums"
                title={stat.value}
              >
                <bdi>{stat.value}</bdi>
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
      {slide.fact ? (
        <p
          className="wr-rise flex w-full items-start gap-2 text-[0.9375rem] font-semibold leading-snug"
          style={delay(520)}
        >
          <span
            aria-hidden
            className={cn("mt-[0.3em] shrink-0", look.bullet)}
            style={{ background: theme.a2 }}
          />
          <span className="min-w-0 text-pretty">{slide.fact}</span>
        </p>
      ) : null}
    </>
  );
}

function IntroSlide({
  data,
  theme,
}: {
  data: WrappedYear;
  theme: WrappedTheme;
}) {
  const t = useT();
  const look = useWrappedStyle();
  const picture = useAuthStore((state) => state.user?.picture);
  const [broken, setBroken] = useState(false);
  const initial = Array.from(data.name.trim())[0]?.toUpperCase() ?? "";
  return (
    <>
      <div className="flex min-h-0 w-full flex-1 items-center">
        <PixelGlyph name="sparkle" theme={theme} className="w-[40cqw]" />
      </div>
      <div className="flex w-full flex-col gap-3">
        {/* The player's picture, or their initial: the box is the same either way. */}
        <div
          className="wr-pop flex size-14 shrink-0 items-center justify-center overflow-hidden rounded-full text-2xl font-black"
          style={{ background: theme.a1, color: theme.bg }}
          aria-hidden
        >
          {picture && !broken ? (
            <img
              src={picture}
              alt=""
              draggable={false}
              className="size-full object-cover"
              onError={() => setBroken(true)}
            />
          ) : (
            initial
          )}
        </div>
        <p
          className={cn("flex leading-none", look.hero, "tracking-tighter")}
          style={{ ...fitted(4, 8), color: theme.a2, ...look.heroStyle(theme) }}
          aria-label={String(data.year)}
        >
          {String(data.year)
            .split("")
            .map((digit, i) => (
              <span
                key={i}
                aria-hidden
                className="wr-rise inline-block"
                style={delay(i * 110)}
              >
                {digit}
              </span>
            ))}
        </p>
        <p
          className="wr-rise line-clamp-3 max-w-full break-words text-2xl font-bold leading-tight"
          style={delay(520)}
        >
          {t("wrapped.intro", { name: data.name, brand: BRAND_NAME })}
        </p>
        <p
          className="wr-rise text-base font-semibold opacity-85"
          style={delay(680)}
        >
          {t("wrapped.intro.body")}
        </p>
      </div>
    </>
  );
}

function SummarySlide({
  data,
  summary,
  theme,
  saving,
  onSave,
  onReplay,
}: {
  data: WrappedYear;
  summary: WrappedSummary;
  theme: WrappedTheme;
  saving: boolean;
  onSave: () => void;
  onReplay: () => void;
}) {
  const t = useT();
  const look = useWrappedStyle();
  const tile = look.tile(theme);
  return (
    <div className="flex w-full flex-col gap-3">
      <div>
        <h2
          className={cn("wr-rise whitespace-nowrap", look.hero)}
          style={{
            ...fitted(summary.title.length, 2.25),
            color: theme.a2,
            ...look.heroStyle(theme),
          }}
        >
          {summary.title}
        </h2>
        <p
          className="wr-rise max-w-full truncate text-lg font-semibold"
          style={delay(100)}
          title={data.name}
        >
          <bdi>{data.name}</bdi>
        </p>
      </div>
      {summary.calendar ? (
        <div className="wr-rise w-full" style={delay(140)}>
          <WeekStrip grid={summary.calendar} theme={theme} />
        </div>
      ) : null}
      <dl className="grid w-full grid-cols-2 gap-2">
        {summary.lines.map((line, i) => (
          <div
            key={line.label}
            className={cn(
              "wr-pop flex min-w-0 flex-col px-3 py-1.5",
              tile.className,
              i === 0 && "col-span-2",
            )}
            style={{ ...tile.style, ...delay(180 + i * 70) }}
          >
            <dt className="truncate text-xs font-semibold uppercase tracking-wide opacity-75">
              {line.label}
            </dt>
            {/* One line each, like the saved picture: a long place name is cut (its slide shows it whole). */}
            <dd
              className={cn(
                "min-w-0 truncate font-black tabular-nums",
                // A long number in a half tile gets smaller letters before it is cut.
                i === 0
                  ? "text-3xl"
                  : line.value.length > 9
                    ? "text-sm leading-7"
                    : line.value.length > 7
                      ? "text-base leading-7"
                      : "text-xl",
              )}
              title={line.value}
            >
              {line.value}
            </dd>
          </div>
        ))}
      </dl>
      <div className="wr-rise flex gap-2" style={delay(700)}>
        <Button
          variant="secondary"
          className="min-w-0 touch-manipulation select-none has-[>svg]:px-2 max-sm:h-11"
          disabled={saving}
          onClick={onSave}
        >
          <Download className="size-4" aria-hidden />
          <span className="ml-1.5">{t("wrapped.save")}</span>
        </Button>
        <Button
          variant="secondary"
          className="min-w-0 touch-manipulation select-none has-[>svg]:px-2 max-sm:h-11"
          onClick={onReplay}
        >
          <RotateCcw className="size-4" aria-hidden />
          <span className="ml-1.5">{t("wrapped.replay")}</span>
        </Button>
      </div>
    </div>
  );
}

export function WrappedStory({
  data,
  slides,
  summary,
  index,
  onIndex,
  saving,
  onSave,
}: {
  data: WrappedYear;
  slides: WrappedSlide[];
  summary: WrappedSummary;
  index: number;
  onIndex: (next: number) => void;
  saving: boolean;
  onSave: () => void;
}) {
  const t = useT();
  const motion = useMotionOk();
  // Intro, the slides, then the summary.
  const total = slides.length + 2;
  const last = index >= total - 1;
  const [paused, setPaused] = useState(false);
  const [held, setHeld] = useState(false);
  const [hidden, setHidden] = useState(false);
  const press = useRef<{ x: number; at: number; timer: number } | null>(null);

  useEffect(() => {
    const onVisibility = () => setHidden(document.hidden);
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  const go = (step: number) =>
    onIndex(Math.min(total - 1, Math.max(0, index + step)));
  // Each year has its own colours; the intro and the summary share the year's cover.
  const theme = wrappedSlideTheme(wrappedPalette(data.year), index, total);
  const look = wrappedStyle(data.year);
  const slide =
    index >= 1 && index <= slides.length ? slides[index - 1] : undefined;

  // The canvas picture is asked for when the story opens, so it is usually there before its slide.
  const top = data.topRegions[0];
  useEffect(() => {
    if (top) void regionPicture(top.latitude, top.longitude);
  }, [top]);
  const autoplay = motion && !last;
  const stopped = paused || held || hidden;

  const fromControl = (target: EventTarget | null) =>
    target instanceof Element && target.closest("button, a") !== null;

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (
      fromControl(event.target) ||
      (event.pointerType === "mouse" && event.button !== 0)
    )
      return;
    const timer = window.setTimeout(() => setHeld(true), HOLD_MS);
    press.current = { x: event.clientX, at: performance.now(), timer };
  };
  const endPress = (event: PointerEvent<HTMLDivElement>, act: boolean) => {
    const start = press.current;
    press.current = null;
    if (!start) return;
    window.clearTimeout(start.timer);
    setHeld(false);
    if (!act) return;
    const dx = event.clientX - start.x;
    if (Math.abs(dx) >= SWIPE_PX) return go(dx < 0 ? 1 : -1);
    // A hold was a pause: letting go only resumes.
    if (performance.now() - start.at >= HOLD_MS) return;
    const box = event.currentTarget.getBoundingClientRect();
    go(event.clientX - box.left < box.width * 0.3 ? -1 : 1);
  };

  return (
    <WrappedStyleProvider value={look}>
      <div
        data-wr-style={look.name}
        className={cn(
          "relative mx-auto flex w-full max-w-[26rem] cursor-pointer touch-pan-y select-none flex-col overflow-hidden shadow-xl transition-colors duration-500 [container-type:inline-size]",
          look.stage,
          STAGE_HEIGHT,
          stopped && "wr-paused",
        )}
        style={{ background: theme.bg, color: theme.ink }}
        onPointerDown={onPointerDown}
        onPointerUp={(event) => endPress(event, true)}
        onPointerCancel={(event) => endPress(event, false)}
        onPointerLeave={(event) => endPress(event, false)}
      >
        <PixelField
          key={`field-${index}`}
          seed={index + data.year}
          theme={theme}
          dense={slide?.key === "pixels"}
          calm={last}
          edge={slide !== undefined}
        />

        <div className="relative z-10 flex items-center gap-2 px-4 pt-4">
          <div className={cn("flex flex-1", look.progress.row)} aria-hidden>
            {Array.from({ length: total }, (_, i) => (
              <span
                key={i}
                className={cn("overflow-hidden", look.progress.segment)}
                style={{
                  background: `color-mix(in srgb, ${theme.ink} 28%, transparent)`,
                }}
              >
                {i < index || (i === index && !autoplay) ? (
                  <span
                    className="block size-full"
                    style={{ background: theme.ink }}
                  />
                ) : i === index ? (
                  <span
                    key={index}
                    className="wr-progress block size-full"
                    style={
                      {
                        background: theme.ink,
                        "--wt": `${SLIDE_MS}ms`,
                      } as CSSProperties
                    }
                    onAnimationEnd={() => go(1)}
                  />
                ) : null}
              </span>
            ))}
          </div>
          {autoplay ? (
            <button
              type="button"
              className="-my-2 -mr-2 flex size-10 shrink-0 touch-manipulation items-center justify-center rounded-full outline-none transition-transform duration-150 ease-out focus-visible:ring-[3px] focus-visible:ring-current active:scale-95"
              aria-label={paused ? t("wrapped.play") : t("wrapped.pause")}
              title={paused ? t("wrapped.play") : t("wrapped.pause")}
              onClick={() => setPaused((value) => !value)}
            >
              {paused ? (
                <Play className="size-4" aria-hidden />
              ) : (
                <Pause className="size-4" aria-hidden />
              )}
            </button>
          ) : (
            <span className="size-6 shrink-0" aria-hidden />
          )}
        </div>

        <section
          key={index}
          aria-roledescription="slide"
          aria-label={t("wrapped.position", { index: index + 1, total })}
          className="relative z-10 flex min-h-0 flex-1 flex-col items-start justify-end gap-3.5 p-6 pb-7 pt-4 text-left"
        >
          {index === 0 ? (
            <IntroSlide data={data} theme={theme} />
          ) : slide ? (
            <StatSlide slide={slide} data={data} theme={theme} />
          ) : (
            <SummarySlide
              data={data}
              summary={summary}
              theme={theme}
              saving={saving}
              onSave={onSave}
              onReplay={() => onIndex(0)}
            />
          )}
        </section>
      </div>
    </WrappedStyleProvider>
  );
}
