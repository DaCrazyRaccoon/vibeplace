/** Pieces the past events list and one past event's page both show. */
import { useState } from "react";
import { ImageOff } from "lucide-react";
import type { PastGameEvent } from "@/api/types";
import { useT } from "@/i18n";
import { cn } from "@/lib/utils";

/** The final picture in a box of one shape, so a list of cards stays level; a placeholder without one. */
export function PastEventPicture({ event, className }: { event: PastGameEvent; className?: string }) {
  const t = useT();
  // The address that failed, so a new picture gets its own try.
  const [broken, setBroken] = useState<string | null>(null);
  return (
    <div className={cn("flex aspect-[4/3] w-full items-center justify-center overflow-hidden rounded-lg border border-border bg-surface-sunken", className)}>
      {event.imageUrl && broken !== event.imageUrl ? (
        <img
          src={event.imageUrl}
          alt={t("events.image.alt", { title: event.title })}
          width={event.imageWidth ?? undefined}
          height={event.imageHeight ?? undefined}
          loading="lazy"
          draggable={false}
          onError={() => setBroken(event.imageUrl)}
          className="max-h-full max-w-full object-contain [image-rendering:pixelated]"
        />
      ) : (
        <span className="flex flex-col items-center gap-1 text-xs text-text-muted">
          <ImageOff className="size-5" aria-hidden />
          {t("events.image.none")}
        </span>
      )}
    </div>
  );
}
