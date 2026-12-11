/**
 * The showcase of a profile: up to three areas of the canvas, drawn as they
 * are now. Every box has the same shape so nothing moves while a picture
 * loads; the owner can remove an artwork.
 */
import { useState } from "react";
import { Link } from "react-router";
import { ImageOff, MapPin, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { api, ApiError, type ShowcaseEntry } from "@/api";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { mapPath } from "@/lib/social-links";
import { useT } from "@/i18n";

export const SHOWCASE_SLOTS = 3;

function Picture({ userId, entry }: { userId: number; entry: ShowcaseEntry }) {
  const [failed, setFailed] = useState(false);
  const src = api.showcaseImageUrl(userId, entry.slot, entry.version);
  return (
    <div className="flex aspect-square w-full items-center justify-center overflow-hidden rounded-md border border-border bg-surface-sunken">
      {failed || !src ? (
        <ImageOff className="size-6 text-text-muted" aria-hidden />
      ) : (
        <img
          src={src}
          alt={entry.title}
          width={entry.w}
          height={entry.h}
          loading="lazy"
          onError={() => setFailed(true)}
          className="size-full object-contain [image-rendering:pixelated]"
        />
      )}
    </div>
  );
}

export function ShowcaseGrid({
  userId,
  entries,
  own,
  onChanged,
}: {
  userId: number;
  entries: ShowcaseEntry[];
  own: boolean;
  onChanged: () => void;
}) {
  const t = useT();
  const [removing, setRemoving] = useState<ShowcaseEntry | null>(null);
  const [busy, setBusy] = useState(false);

  const remove = () => {
    if (!removing) return;
    setBusy(true);
    api
      .removeShowcase(removing.slot)
      .then(() => {
        toast.success(t("showcase.removed"));
        setRemoving(null);
        onChanged();
      })
      .catch((e: unknown) => toast.error(e instanceof ApiError ? e.message : t("common.error.title")))
      .finally(() => setBusy(false));
  };

  if (entries.length === 0) {
    return <p className="text-sm text-text-muted">{t(own ? "showcase.empty.own" : "showcase.empty")}</p>;
  }

  return (
    <>
      <ul className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        {entries.map((entry) => (
          <li key={entry.slot} className="flex min-w-0 flex-col gap-2">
            <Picture userId={userId} entry={entry} />
            <p className="min-w-0 break-words text-sm font-medium">{entry.title}</p>
            <p className="text-xs tabular-nums text-text-muted">{t("showcase.size", { width: entry.w, height: entry.h })}</p>
            <div className="flex flex-wrap gap-2">
              <Button asChild variant="outline" size="sm" className="touch-manipulation select-none max-sm:h-11">
                <Link to={mapPath(entry.latitude, entry.longitude)}>
                  <MapPin className="size-4" aria-hidden />
                  <span className="ml-1.5">{t("showcase.showOnMap")}</span>
                </Link>
              </Button>
              {own ? (
                <Button
                  variant="outline"
                  size="sm"
                  className="touch-manipulation select-none max-sm:h-11"
                  onClick={() => setRemoving(entry)}
                  aria-label={t("showcase.remove.label", { title: entry.title })}
                >
                  <Trash2 className="size-4" aria-hidden />
                  <span className="ml-1.5">{t("showcase.remove")}</span>
                </Button>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
      {own && entries.length < SHOWCASE_SLOTS ? <p className="text-sm text-text-muted">{t("showcase.empty.own")}</p> : null}
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(next) => !next && setRemoving(null)}
        destructive
        busy={busy}
        title={t("showcase.remove.title")}
        description={removing ? t("showcase.remove.body", { title: removing.title }) : undefined}
        confirmLabel={t("showcase.remove")}
        onConfirm={remove}
      />
    </>
  );
}
