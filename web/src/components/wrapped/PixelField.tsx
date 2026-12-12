/**
 * The moving backdrop of a wrap-up slide, one kind per style of year
 * (styles.ts): loose pixels and one big slow block in a corner; a slow grid
 * with rings; or falling bars. Decoration only, in the slide's colours. With
 * `edge` (a slide that is full of text and charts from top to bottom) the
 * shapes keep to the left and right border and never reach the content.
 * Without motion the grid and the bars stand still.
 */
import { useMemo, type CSSProperties } from "react";
import { seeded, useMotionOk, type WrappedTheme } from "./motion";
import { useWrappedStyle } from "./styles";

const UNIT = 14;

interface FieldProps {
  seed: number;
  theme: WrappedTheme;
  dense?: boolean;
  calm?: boolean;
  edge?: boolean;
}

/** A fine grid that slides one square at a time, and rings that bob at the sides. */
function GridField({
  seed,
  theme,
  dense = false,
  calm = false,
  edge = false,
}: FieldProps) {
  const motion = useMotionOk();
  const rings = useMemo(() => {
    const random = seeded(seed + 7);
    return Array.from({ length: calm ? 4 : dense ? 9 : 6 }, (_, i) => {
      const size = 2.5 + Math.floor(random() * 4) * 1.25;
      const onLeft = random() < 0.5;
      const low = calm || edge || random() < 0.35;
      // Beside the text only a sliver of a ring shows, inside the slide's padding; above it, up to half.
      const shown = low ? 0.4 + random() * 0.8 : size * (0.2 + random() * 0.3);
      const outside = `${-(size - shown)}rem`;
      return {
        key: i,
        filled: random() < 0.3,
        style: {
          left: onLeft ? outside : undefined,
          right: onLeft ? undefined : outside,
          top: `${low ? 4 + random() * 90 : random() * 45}%`,
          width: `${size}rem`,
          height: `${size}rem`,
          color: random() < 0.6 ? theme.a1 : theme.a2,
          opacity: 0.35 + random() * 0.4,
          "--wt": `${4 + random() * 4}s`,
          "--wd": `${-random() * 6}s`,
        } as CSSProperties,
      };
    });
  }, [seed, theme, dense, calm, edge]);
  const line = `color-mix(in srgb, ${theme.ink} 9%, transparent)`;
  return (
    <div
      aria-hidden
      className="pointer-events-none absolute inset-0 overflow-hidden"
    >
      <div
        className={`absolute -inset-12 ${motion ? "wr-pan" : ""}`}
        style={{
          backgroundImage: `linear-gradient(${line} 1px, transparent 1px), linear-gradient(90deg, ${line} 1px, transparent 1px)`,
          backgroundSize: "3rem 3rem",
        }}
      />
      <div
        className="absolute size-[64cqw] rounded-full opacity-15"
        style={{
          background: theme.a1,
          ...(seed % 2 === 0
            ? { right: "-22cqw", top: "-22cqw" }
            : { left: "-24cqw", bottom: "-24cqw" }),
        }}
      />
      {rings.map((ring) => (
        <span
          key={ring.key}
          className={`absolute rounded-full ${ring.filled ? "bg-current" : "border-[3px] border-current"} ${motion ? "wr-float" : ""}`}
          style={ring.style}
        />
      ))}
    </div>
  );
}

/** Bars that fall down the two sides, and one slanted band behind everything. */
function FallField({
  seed,
  theme,
  dense = false,
  calm = false,
  edge = false,
}: FieldProps) {
  const motion = useMotionOk();
  const bars = useMemo(() => {
    const random = seeded(seed + 13);
    return Array.from({ length: calm ? 8 : dense ? 20 : 14 }, (_, i) => {
      const width = 6 + Math.floor(random() * 2) * 6;
      const onLeft = random() < 0.5;
      // The middle is for the text: a bar there is only for a slide with room, and faint.
      const middle = !edge && !calm && random() < 0.3;
      const x = middle ? 12 + random() * 76 : random() * 2.5;
      const at = random();
      return {
        key: i,
        style: {
          left: middle || onLeft ? `${x}%` : undefined,
          right: middle || onLeft ? undefined : `${x}%`,
          // Moving, a bar starts above the slide; standing still, it has a place on it.
          top: motion ? "-9rem" : `${at * 90}%`,
          width,
          height: `${2.5 + Math.floor(random() * 4) * 1.5}rem`,
          background:
            random() < 0.55 ? theme.a1 : random() < 0.6 ? theme.a2 : theme.ink,
          opacity: middle ? 0.12 + random() * 0.1 : 0.3 + random() * 0.4,
          "--wt": `${7 + random() * 8}s`,
          "--wd": `${-at * 15}s`,
        } as CSSProperties,
      };
    });
  }, [seed, theme, dense, calm, edge, motion]);
  return (
    <div
      aria-hidden
      className="pointer-events-none absolute inset-0 overflow-hidden"
    >
      <div
        className="absolute h-[60cqw] w-[220cqw] -rotate-[24deg] opacity-15"
        style={{
          background: theme.a1,
          left: "-60cqw",
          ...(seed % 2 === 0 ? { top: "-34cqw" } : { bottom: "-38cqw" }),
        }}
      />
      {bars.map((bar) => (
        <span
          key={bar.key}
          className={`absolute ${motion ? "wr-fall" : ""}`}
          style={bar.style}
        />
      ))}
    </div>
  );
}

export function PixelField(props: FieldProps) {
  const { backdrop } = useWrappedStyle();
  if (backdrop === "grid") return <GridField {...props} />;
  if (backdrop === "fall") return <FallField {...props} />;
  return <SquareField {...props} />;
}

function SquareField({
  seed,
  theme,
  dense = false,
  calm = false,
  edge = false,
}: FieldProps) {
  const pixels = useMemo(() => {
    const random = seeded(seed + 1);
    const count = calm ? 12 : dense ? 44 : 26;
    if (edge) {
      return Array.from({ length: dense ? 22 : 16 }, (_, i) => {
        const size = UNIT * (1 + Math.floor(random() * 2));
        // Between a fifth and four fifths of the pixel is outside the slide: what shows stays inside the padding.
        const outside = `${-Math.round((0.2 + random() * 0.6) * size)}px`;
        const onLeft = random() < 0.5;
        return {
          key: i,
          blink: random() < 0.35,
          style: {
            left: onLeft ? outside : undefined,
            right: onLeft ? undefined : outside,
            top: `${4 + random() * 92}%`,
            width: size,
            height: size,
            background:
              random() < 0.55
                ? theme.a1
                : random() < 0.6
                  ? theme.a2
                  : theme.ink,
            opacity: 0.3 + random() * 0.4,
            "--wx": "0px",
            "--wy": `${-UNIT * (1 + Math.floor(random() * 4))}px`,
            "--wt": `${4 + random() * 6}s`,
            "--wd": `${-random() * 6}s`,
          } as CSSProperties,
        };
      });
    }
    return Array.from({ length: count }, (_, i) => {
      // Most pixels live in the upper half; under the text they keep to the very edge and stay faint.
      const low = calm || random() < 0.3;
      const y = low ? 50 + random() * 50 : random() * 50;
      const edge = low || random() < 0.5;
      const side = low ? 7 : 22;
      const x = edge
        ? random() < 0.5
          ? random() * side
          : 100 - side + random() * side
        : random() * 100;
      const size = UNIT * (1 + Math.floor(random() * 3));
      return {
        key: i,
        blink: random() < 0.35,
        style: {
          left: `${x}%`,
          top: `${y}%`,
          width: size,
          height: size,
          background:
            random() < 0.55 ? theme.a1 : random() < 0.6 ? theme.a2 : theme.ink,
          opacity: (0.25 + random() * 0.45) * (low ? 0.55 : 1),
          "--wx": `${Math.round((random() - 0.5) * 2) * UNIT}px`,
          "--wy": `${-UNIT * (1 + Math.floor(random() * 4))}px`,
          "--wt": `${4 + random() * 6}s`,
          "--wd": `${-random() * 6}s`,
        } as CSSProperties,
      };
    });
  }, [seed, theme, dense, calm, edge]);
  const corner = seed % 2 === 0;
  return (
    <div
      aria-hidden
      className="pointer-events-none absolute inset-0 overflow-hidden"
    >
      <div
        className="wr-spin absolute size-[70cqw] rounded-[18%] opacity-20"
        style={{
          background: theme.a1,
          ...(corner
            ? { right: "-28cqw", top: "-24cqw" }
            : { left: "-30cqw", bottom: "-26cqw" }),
        }}
      />
      {pixels.map((pixel) => (
        <span
          key={pixel.key}
          className={`absolute ${pixel.blink ? "wr-blink" : "wr-drift"}`}
          style={pixel.style}
        />
      ))}
    </div>
  );
}
