/**
 * Country flag chip — SVG flag asset (/flags/{ISO2}.svg) with a neutral
 * fallback when the id/asset is unknown. Decorative img + text label next
 * to it carries the meaning (WCAG: never flag-only without accessible name).
 */
import { useState } from "react";
import { Globe } from "lucide-react";
import { countryById, flagUrlForId } from "@/game/countries";
import { cn } from "@/lib/utils";

export function Flag({
  id,
  label,
  className,
}: {
  /** country/flag id 1..251 (0/undefined renders the fallback globe). */
  id: number | undefined;
  /** Accessible name; defaults to the country name. */
  label?: string;
  className?: string;
}) {
  // Keyed by id: a new country's asset is attempted even after a failure.
  const [brokenId, setBrokenId] = useState<number | null>(null);
  const broken = brokenId !== null && brokenId === id;
  const country = id ? countryById(id) : undefined;
  const url = id ? flagUrlForId(id) : undefined;
  const alt = label ?? country?.name ?? "";
  if (!url || broken) {
    return (
      <Globe
        className={cn("inline-block size-4 shrink-0 text-text-muted", className)}
        role={alt ? "img" : undefined}
        aria-label={alt || undefined}
        aria-hidden={alt ? undefined : true}
      />
    );
  }
  return (
    <img
      src={url}
      alt={alt}
      onError={() => setBrokenId(id ?? null)}
      className={cn("inline-block h-3.5 w-5 shrink-0 rounded-[2px] object-cover", className)}
      loading="lazy"
    />
  );
}
