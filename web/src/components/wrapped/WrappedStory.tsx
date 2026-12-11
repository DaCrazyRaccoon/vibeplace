/**
 * The yearly wrap-up as a story: one full slide per number, a progress bar
 * per slide, and a backdrop of moving pixels. A tap on the right goes on, a
 * tap on the left goes back, a swipe does the same, holding pauses. With
 * motion allowed the slides advance on their own; the summary stays.
 */
import {
  useEffect,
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
import type { StatCard } from "@/lib/wrapped-cards";
import type { WrappedSummary } from "@/lib/wrapped-image";
import { cn } from "@/lib/utils";
import { CountUp } from "./CountUp";
import { PixelField } from "./PixelField";
import { useMotionOk, WRAPPED_THEMES, type WrappedTheme } from "./motion";
import {
  CountryFlags,
  DaysRing,
  MonthBars,
  PixelGlyph,
  RegionList,
  StreakBlocks,
  type GlyphName,
} from "./visuals";

/** How long a slide stays before the next one, and how long a press is a hold (pause) and not a tap. */
const SLIDE_MS = 6500;
const HOLD_MS = 220;
const SWIPE_PX = 40;

/** As tall as the screen allows, never shorter than the summary needs. */
export const STAGE_HEIGHT = "h-[min(44rem,max(33rem,calc(100dvh-15rem)))]";

const delay = (ms: number) => ({ "--wd": `${ms}ms` }) as CSSProperties;

function daysIn(year: number): number {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 366 : 365;
}

/** Letters as large as the slide's width allows: a number is never cut in two. */
function fitted(length: number, maxRem: number): CSSProperties {
  return {
    fontSize: `min(${maxRem}rem, calc(84cqw / ${Math.max(length, 2)} / 0.6))`,
  };
}

/** The number each card counts up to; a card whose value is a name has none. */
function cardNumber(
  key: string,
  data: WrappedYear,
): { value: number; prefix?: string } | null {
  switch (key) {
    case "pixels":
      return { value: data.pixels };
    case "days":
      return { value: data.activeDays };
    case "bestDay":
      return data.bestDay ? { value: data.bestDay.pixels } : null;
    case "streak":
      return { value: data.longestStreak };
    case "countries":
      return { value: data.countries };
    case "rank":
      return data.rank ? { value: data.rank, prefix: "#" } : null;
    case "events":
      return { value: data.events.joined };
    case "friends":
      return { value: data.friendsMade };
    case "donated":
      return { value: data.donated };
    default:
      return null;
  }
}

/** The emblem of a slide that has no chart of its own. */
const CARD_GLYPH: Partial<Record<string, GlyphName>> = {
  pixels: "pixels",
  bestDay: "sun",
  rank: "crown",
  events: "flag",
  friends: "heart",
  donated: "droplet",
};

function StatSlide({
  card,
  data,
  theme,
}: {
  card: StatCard;
  data: WrappedYear;
  theme: WrappedTheme;
}) {
  const t = useT();
  const number = cardNumber(card.key, data);
  const isName = number === null;
  let visual: ReactNode = null;
  let detail: string | null = null;
  if (card.key === "days") {
    visual = (
      <DaysRing
        days={data.activeDays}
        total={daysIn(data.year)}
        theme={theme}
      />
    );
    detail = t("wrapped.detail.days", { total: daysIn(data.year) });
  } else if (card.key === "streak") {
    visual = <StreakBlocks days={data.longestStreak} theme={theme} />;
  } else if (card.key === "month" && data.busiestMonth) {
    visual = (
      <MonthBars
        months={data.months}
        busiest={data.busiestMonth.month}
        theme={theme}
      />
    );
  } else if (card.key === "region" && data.topRegions.length > 1) {
    visual = <RegionList regions={data.topRegions} theme={theme} />;
  } else if (card.key === "countries") {
    visual = <CountryFlags countries={data.topCountries} />;
  } else if (card.key === "events" && data.events.droplets > 0) {
    detail = t("wrapped.detail.droplets", {
      count: data.events.droplets,
      amount: data.events.droplets.toLocaleString(),
    });
  }
  const glyph = CARD_GLYPH[card.key];
  if (!visual && glyph) visual = <PixelGlyph name={glyph} theme={theme} />;
  return (
    <>
      {visual ? <div className="w-full">{visual}</div> : null}
      <div className="flex w-full flex-col gap-2">
        <p
          className={cn(
            "relative w-fit max-w-full font-black leading-[0.95] tracking-tight",
            isName
              ? "wr-rise line-clamp-3 break-words"
              : card.key === "rank"
                ? "wr-stamp origin-left"
                : "wr-rise whitespace-nowrap",
          )}
          style={{
            ...(isName
              ? fitted(Math.min(card.value.length, 14), 4.5)
              : fitted(card.value.length, 7)),
            color: theme.a2,
          }}
          title={isName ? card.value : undefined}
        >
          {number ? (
            <CountUp value={number.value} prefix={number.prefix} />
          ) : (
            <bdi>{card.value}</bdi>
          )}
        </p>
        <p
          className="wr-rise max-w-full break-words text-2xl font-bold leading-tight"
          style={delay(180)}
        >
          {card.caption}
        </p>
        {detail ? (
          <p
            className="wr-rise text-base font-semibold opacity-80"
            style={delay(320)}
          >
            {detail}
          </p>
        ) : null}
      </div>
    </>
  );
}

function IntroSlide({ data }: { data: WrappedYear }) {
  const t = useT();
  const theme = WRAPPED_THEMES[0]!;
  return (
    <div className="flex w-full flex-col gap-6">
      <PixelGlyph name="sparkle" theme={theme} />
      <div className="flex w-full flex-col gap-3">
        <p
          className="flex font-black leading-none tracking-tighter"
          style={{ ...fitted(4, 9), color: theme.a2 }}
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
          className="wr-rise max-w-full break-words text-2xl font-bold leading-tight"
          style={delay(520)}
        >
          {t("wrapped.intro", { name: data.name, brand: BRAND_NAME })}
        </p>
      </div>
    </div>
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
  return (
    <div className="flex w-full flex-col gap-3">
      <div>
        <h2
          className="wr-rise text-4xl font-black tracking-tight"
          style={{ color: theme.a2 }}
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
      <dl className="grid w-full grid-cols-2 gap-2">
        {summary.lines.map((line, i) => (
          <div
            key={line.label}
            className={cn(
              "wr-pop flex min-w-0 flex-col px-3 py-2",
              i === 0 && "col-span-2",
            )}
            style={{
              background: `color-mix(in srgb, ${theme.ink} 12%, transparent)`,
              ...delay(180 + i * 70),
            }}
          >
            <dt className="text-xs font-semibold uppercase tracking-wide opacity-75">
              {line.label}
            </dt>
            {/* One line each, like the saved picture: a long place name is cut (its slide shows it whole). */}
            <dd
              className={cn(
                "min-w-0 truncate font-black tabular-nums",
                i === 0 ? "text-3xl" : "text-xl",
              )}
              title={line.value}
            >
              {line.value}
            </dd>
          </div>
        ))}
      </dl>
      <div className="wr-rise flex flex-wrap gap-2" style={delay(700)}>
        <Button
          variant="secondary"
          className="touch-manipulation select-none max-sm:h-11"
          disabled={saving}
          onClick={onSave}
        >
          <Download className="size-4" aria-hidden />
          <span className="ml-1.5">{t("wrapped.save")}</span>
        </Button>
        <Button
          variant="secondary"
          className="touch-manipulation select-none max-sm:h-11"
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
  cards,
  summary,
  index,
  onIndex,
  saving,
  onSave,
}: {
  data: WrappedYear;
  cards: StatCard[];
  summary: WrappedSummary;
  index: number;
  onIndex: (next: number) => void;
  saving: boolean;
  onSave: () => void;
}) {
  const t = useT();
  const motion = useMotionOk();
  // Intro, one slide per number, then the summary.
  const total = cards.length + 2;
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
  const theme = WRAPPED_THEMES[index % WRAPPED_THEMES.length]!;
  const card =
    index >= 1 && index <= cards.length ? cards[index - 1] : undefined;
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
    <div
      className={cn(
        "relative mx-auto flex w-full max-w-[26rem] cursor-pointer touch-pan-y select-none flex-col overflow-hidden rounded-3xl shadow-xl transition-colors duration-500 [container-type:inline-size]",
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
        dense={card?.key === "pixels"}
        calm={last}
      />

      <div className="relative z-10 flex items-center gap-2 px-4 pt-4">
        <div className="flex flex-1 gap-1" aria-hidden>
          {Array.from({ length: total }, (_, i) => (
            <span
              key={i}
              className="h-1 flex-1 overflow-hidden rounded-full"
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
        className="relative z-10 flex min-h-0 flex-1 flex-col items-start justify-end gap-6 p-6 pb-8 text-left"
      >
        {index === 0 ? (
          <IntroSlide data={data} />
        ) : card ? (
          <StatSlide card={card} data={data} theme={theme} />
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
  );
}
