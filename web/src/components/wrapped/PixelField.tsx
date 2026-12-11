/**
 * The moving backdrop of a wrap-up slide: loose pixels in the slide's two
 * accent colours, kept to the edges so the text stays readable, and one big
 * slow block in a corner. Decoration only.
 */
import { useMemo, type CSSProperties } from "react";
import { seeded, type WrappedTheme } from "./motion";

const UNIT = 14;

export function PixelField({
  seed,
  theme,
  dense = false,
  calm = false,
}: {
  seed: number;
  theme: WrappedTheme;
  dense?: boolean;
  calm?: boolean;
}) {
  const pixels = useMemo(() => {
    const random = seeded(seed + 1);
    const count = calm ? 12 : dense ? 44 : 26;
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
  }, [seed, theme, dense, calm]);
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
