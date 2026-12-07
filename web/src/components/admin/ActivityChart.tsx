/**
 * One series over time as a hand-drawn SVG area chart (no chart library).
 * A pointer, a finger or the arrow keys pick a point; its text shows in the
 * line above the chart, which always holds one line so nothing moves.
 */
import { niceMax, nearestIndex, type ChartPoint } from "@/lib/activity";
import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";

const HEIGHT = 180;
const PAD = { top: 8, right: 8, bottom: 20, left: 40 };
const FALLBACK_WIDTH = 600;

const compact = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });

function useWidth(): [React.RefObject<HTMLDivElement | null>, number] {
  const ref = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(FALLBACK_WIDTH);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (el.clientWidth > 0) setWidth(el.clientWidth);
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (el.clientWidth > 0) setWidth(el.clientWidth);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return [ref, width];
}

export function ActivityChart({
  points,
  labelledBy,
  idleLabel,
  axisLabel,
}: {
  points: ChartPoint[];
  /** The id of the heading that names the chart. */
  labelledBy: string;
  /** The line above the chart while no point is picked. */
  idleLabel: string;
  /** Text for a time on the X axis. */
  axisLabel: (t: number) => string;
}) {
  const [ref, width] = useWidth();
  const [active, setActive] = useState<number | null>(null);
  const index = active !== null && active < points.length ? active : null;

  const geometry = useMemo(() => {
    const innerW = Math.max(1, width - PAD.left - PAD.right);
    const innerH = HEIGHT - PAD.top - PAD.bottom;
    const t0 = points[0]?.t ?? 0;
    const t1 = points.at(-1)?.t ?? 1;
    const span = Math.max(1, t1 - t0);
    const top = niceMax(points.reduce((max, p) => Math.max(max, p.value), 0));
    const x = (t: number) => (points.length < 2 ? PAD.left + innerW / 2 : PAD.left + ((t - t0) / span) * innerW);
    const y = (value: number) => PAD.top + innerH - (value / top) * innerH;
    const line = points.map((p, i) => `${i ? "L" : "M"}${x(p.t).toFixed(1)} ${y(p.value).toFixed(1)}`).join("");
    const area = points.length > 1 ? `${line}L${x(t1).toFixed(1)} ${y(0)}L${x(t0).toFixed(1)} ${y(0)}Z` : "";
    return { innerW, t0, span, top, x, y, line, area };
  }, [points, width]);

  const pick = (event: PointerEvent<SVGSVGElement>) => {
    if (!points.length) return;
    const box = event.currentTarget.getBoundingClientRect();
    const ratio = (event.clientX - box.left - PAD.left) / geometry.innerW;
    setActive(nearestIndex(points, geometry.t0 + Math.min(1, Math.max(0, ratio)) * geometry.span));
  };

  const onKeyDown = (event: KeyboardEvent<SVGSVGElement>) => {
    if (!points.length) return;
    const last = points.length - 1;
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

  const picked = index === null ? null : points[index]!;
  // The middle line only when it is a whole number (no "2.5 painters").
  const ticks = [0, geometry.top / 2, geometry.top].filter(Number.isInteger);
  const xLabels = points.length > 1 ? [points[0]!.t, points.at(-1)!.t] : points.map((p) => p.t);

  return (
    <div ref={ref} className="flex min-w-0 flex-col gap-1">
      <p className="line-clamp-2 h-10 text-sm tabular-nums text-text sm:line-clamp-1 sm:h-5">
        {picked ? picked.label : idleLabel}
      </p>
      <svg
        role="slider"
        aria-labelledby={labelledBy}
        aria-orientation="horizontal"
        aria-valuemin={0}
        aria-valuemax={Math.max(0, points.length - 1)}
        aria-valuenow={index ?? Math.max(0, points.length - 1)}
        aria-valuetext={picked ? picked.label : idleLabel}
        tabIndex={0}
        width={width}
        height={HEIGHT}
        viewBox={`0 0 ${width} ${HEIGHT}`}
        className="block max-w-full touch-pan-y touch-pinch-zoom select-none rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring"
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
        {ticks.map((tick) => (
          <g key={tick}>
            <line
              x1={PAD.left}
              x2={width - PAD.right}
              y1={geometry.y(tick)}
              y2={geometry.y(tick)}
              className="stroke-border"
              strokeWidth={1}
            />
            <text
              x={PAD.left - 6}
              y={geometry.y(tick)}
              textAnchor="end"
              dominantBaseline="middle"
              className="fill-text-muted text-[11px] tabular-nums"
            >
              {compact.format(tick)}
            </text>
          </g>
        ))}
        {xLabels.map((t, i) => (
          <text
            key={t}
            x={points.length > 1 ? (i === 0 ? PAD.left : width - PAD.right) : geometry.x(t)}
            y={HEIGHT - 5}
            textAnchor={points.length > 1 ? (i === 0 ? "start" : "end") : "middle"}
            className="fill-text-muted text-[11px]"
          >
            {axisLabel(t)}
          </text>
        ))}
        {geometry.area ? <path d={geometry.area} className="fill-primary/15" /> : null}
        {points.length > 1 ? (
          <path
            d={geometry.line}
            fill="none"
            className="stroke-primary dark:stroke-focus"
            strokeWidth={1.5}
            strokeLinejoin="round"
          />
        ) : null}
        {points.length === 1 ? (
          <circle cx={geometry.x(points[0]!.t)} cy={geometry.y(points[0]!.value)} r={3.5} className="fill-primary dark:fill-focus" />
        ) : null}
        {picked ? (
          <g>
            <line
              x1={geometry.x(picked.t)}
              x2={geometry.x(picked.t)}
              y1={PAD.top}
              y2={geometry.y(0)}
              className="stroke-text-muted"
              strokeWidth={1}
            />
            <circle
              cx={geometry.x(picked.t)}
              cy={geometry.y(picked.value)}
              r={4}
              className="fill-primary stroke-surface dark:fill-focus"
              strokeWidth={2}
            />
          </g>
        ) : null}
      </svg>
    </div>
  );
}
