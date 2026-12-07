/**
 * One bar per day, hand-drawn in SVG (no chart library). The height tells the
 * states apart without colour: full height = every check there, shorter = some
 * missing, a stub = none there, a line on the floor = no data. A pointer, a
 * finger or the arrow keys pick a day; its text shows in the line above, which
 * always holds its room so nothing moves.
 */
import { useState, type KeyboardEvent, type PointerEvent } from "react";
import type { StatusSummary } from "@/api/types";

type Day = StatusSummary["days"][number];

/** viewBox units: the SVG stretches to the width it gets. */
const STEP = 4;
const HEIGHT = 44;

function barHeight(day: Day): number {
  if (day.expected === 0) return 2;
  if (day.seen >= day.expected) return HEIGHT;
  if (day.seen === 0) return 6;
  return 12 + 20 * (day.seen / day.expected);
}

function barClass(day: Day): string {
  if (day.expected === 0) return "fill-text-muted/50";
  if (day.seen >= day.expected) return "fill-success";
  return day.seen === 0 ? "fill-danger" : "fill-warning";
}

export function UptimeBars({
  days,
  labelledBy,
  idleLabel,
  dayLabel,
}: {
  days: Day[];
  /** The id of the heading that names the strip. */
  labelledBy: string;
  /** The line above the strip while no day is picked. */
  idleLabel: string;
  dayLabel: (day: Day) => string;
}) {
  const [active, setActive] = useState<number | null>(null);
  const index = active !== null && active < days.length ? active : null;
  const last = days.length - 1;

  const pick = (event: PointerEvent<SVGSVGElement>) => {
    if (!days.length) return;
    const box = event.currentTarget.getBoundingClientRect();
    const ratio = box.width > 0 ? (event.clientX - box.left) / box.width : 1;
    setActive(Math.min(last, Math.max(0, Math.floor(ratio * days.length))));
  };

  const onKeyDown = (event: KeyboardEvent<SVGSVGElement>) => {
    if (!days.length) return;
    const next =
      event.key === "ArrowLeft" ? (index === null ? last : Math.max(0, index - 1))
      : event.key === "ArrowRight" ? (index === null ? last : Math.min(last, index + 1))
      : event.key === "Home" ? 0
      : event.key === "End" ? last
      : null;
    if (next === null) return;
    event.preventDefault();
    setActive(next);
  };

  const text = index === null ? idleLabel : dayLabel(days[index]!);

  return (
    <div className="flex min-w-0 flex-col gap-1">
      <p className="line-clamp-2 h-10 text-sm tabular-nums text-text sm:line-clamp-1 sm:h-5">{text}</p>
      <svg
        role="slider"
        aria-labelledby={labelledBy}
        aria-orientation="horizontal"
        aria-valuemin={0}
        aria-valuemax={Math.max(0, last)}
        aria-valuenow={index ?? Math.max(0, last)}
        aria-valuetext={text}
        tabIndex={0}
        viewBox={`0 0 ${Math.max(1, days.length) * STEP} ${HEIGHT}`}
        preserveAspectRatio="none"
        className="block h-11 w-full touch-pan-y touch-pinch-zoom select-none rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
        onPointerMove={pick}
        onPointerDown={pick}
        onPointerLeave={(event) => {
          if (event.pointerType === "mouse") setActive(null);
        }}
        // The browser cancels the pointer when a touch becomes a page scroll.
        onPointerCancel={() => setActive(null)}
        onBlur={() => setActive(null)}
        onKeyDown={onKeyDown}
      >
        {index !== null ? <rect x={index * STEP} y={0} width={STEP} height={HEIGHT} className="fill-text/15" /> : null}
        {days.map((day, i) => {
          const height = barHeight(day);
          return (
            <rect
              key={day.date}
              data-date={day.date}
              x={i * STEP + 0.5}
              y={HEIGHT - height}
              width={STEP - 1}
              height={height}
              className={barClass(day)}
            />
          );
        })}
      </svg>
    </div>
  );
}
