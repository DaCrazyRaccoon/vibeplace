/** A number that counts up to its value once (the final text at once without motion). */
import { useEffect, useState } from "react";
import { useMotionOk } from "./motion";

const DURATION = 1400;

export function CountUp({
  value,
  prefix = "",
}: {
  value: number;
  prefix?: string;
}) {
  const motion = useMotionOk();
  const [shown, setShown] = useState(motion ? 0 : value);

  useEffect(() => {
    if (!motion) return;
    let frame = 0;
    const start = performance.now();
    const tick = (now: number) => {
      const p = Math.min(1, (now - start) / DURATION);
      // Fast start, slow landing on the last digits.
      const eased = 1 - Math.pow(1 - p, 4);
      setShown(Math.round(value * eased));
      if (p < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [motion, value]);

  if (!motion) return <>{`${prefix}${value.toLocaleString()}`}</>;
  const text = `${prefix}${shown.toLocaleString()}`;
  return (
    <>
      {/* The final text holds the width, so nothing around the number moves while it counts. */}
      <span
        aria-hidden
        className="invisible"
      >{`${prefix}${value.toLocaleString()}`}</span>
      <span className="absolute inset-0">{text}</span>
    </>
  );
}
