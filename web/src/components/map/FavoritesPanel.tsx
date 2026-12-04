/**
 * Favourite locations: list panel (side sheet desktop / bottom
 * sheet mobile). Rows fly the map to the saved spot; rename edits inline;
 * deletion syncs through the api + /me refresh. Server cap
 * (maxFavoriteLocations: 10 + 1 per 10 levels) is shown in the header.
 */
import { useState } from "react";
import { Check, Heart, Loader2, MapPin, Pencil, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/api";
import { useAuthStore } from "@/stores/auth";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { EmptyState } from "@/components/ui/state";
import { useMap } from "@/map";
import { useIsMobile } from "@/hooks/use-mobile";
import { useMapUi } from "./map-ui-store";
import { useT } from "@/i18n";

export function FavoritesPanel() {
  const t = useT();
  const isMobile = useIsMobile();
  const { flyTo } = useMap();
  const user = useAuthStore((s) => s.user);
  const refresh = useAuthStore((s) => s.refresh);
  const open = useMapUi((s) => s.favoritesOpen);
  const setOpen = useMapUi((s) => s.setFavoritesOpen);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [draftName, setDraftName] = useState("");

  const favorites = user?.favoriteLocations ?? [];
  const max = user?.maxFavoriteLocations ?? 10;

  const remove = (id: number) => {
    setBusyId(id);
    api
      .deleteFavoriteLocation(id)
      .then(() => {
        toast.success(t("favs.deleted"));
        void refresh();
      })
      .catch(() => toast.error(t("favs.error")))
      .finally(() => setBusyId(null));
  };

  const startRename = (id: number, current: string) => {
    setEditingId(id);
    setDraftName(current);
  };

  const commitRename = (id: number) => {
    const name = draftName.trim();
    setEditingId(null);
    const fav = favorites.find((f) => f.id === id);
    if (!fav || name === fav.name) return;
    setBusyId(id);
    api
      .renameFavoriteLocation(id, name)
      .then(() => {
        toast.success(t("favs.renamed"));
        void refresh();
      })
      .catch(() => toast.error(t("favs.error")))
      .finally(() => setBusyId(null));
  };

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetContent side={isMobile ? "bottom" : "right"} className="flex w-full flex-col sm:max-w-md">
        <SheetHeader>
          <SheetTitle className="flex items-center gap-2">
            <Heart className="size-4" aria-hidden />
            {t("favs.title")}
          </SheetTitle>
          <SheetDescription>{t("favs.count", { count: favorites.length, max })}</SheetDescription>
        </SheetHeader>

        <div className="flex-1 overflow-y-auto">
          {favorites.length === 0 ? (
            <EmptyState
              icon={<Heart className="size-6" aria-hidden />}
              title={t("favs.empty")}
              description={t("favs.empty.body")}
            />
          ) : (
            <ul className="space-y-1.5 py-2" aria-label={t("favs.title")}>
              {favorites.map((fav) => {
                const name = fav.name || t("favs.unnamed");
                const editing = editingId === fav.id;
                return (
                  <li
                    key={fav.id}
                    className="flex items-center gap-1.5 rounded-lg border border-border bg-surface-sunken p-1.5"
                  >
                    {editing ? (
                      <div className="flex h-9 min-w-0 flex-1 items-center gap-2 px-2">
                        <MapPin className="size-4 shrink-0 text-primary" aria-hidden />
                        <input
                          autoFocus
                          type="text"
                          maxLength={64}
                          value={draftName}
                          placeholder={t("favs.name.placeholder")}
                          aria-label={t("favs.rename", { name })}
                          onChange={(e) => setDraftName(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") commitRename(fav.id);
                            else if (e.key === "Escape") setEditingId(null);
                          }}
                          onBlur={() => commitRename(fav.id)}
                          className="h-7 min-w-0 flex-1 rounded-md border border-border bg-surface px-2 text-sm outline-none focus:border-primary"
                        />
                      </div>
                    ) : (
                      <Button
                        variant="ghost"
                        className="h-9 min-w-0 flex-1 justify-start gap-2 px-2"
                        onClick={() => {
                          flyTo({ lng: fav.longitude, lat: fav.latitude }, 13);
                          setOpen(false);
                        }}
                        aria-label={t("common.flyTo", { name })}
                      >
                        <MapPin className="size-4 shrink-0 text-primary" aria-hidden />
                        <span className="min-w-0 flex-1 truncate text-left text-sm" title={name}>{name}</span>
                        <span className="shrink-0 text-xs font-medium tabular-nums text-text-muted">
                          {fav.latitude.toFixed(3)}, {fav.longitude.toFixed(3)}
                        </span>
                      </Button>
                    )}
                    <Button
                      variant="ghost"
                      size="icon"
                      className="size-9 shrink-0 text-text-muted hover:text-text"
                      disabled={busyId === fav.id}
                      // preventDefault keeps the inline input from blurring
                      // (and committing) before this click lands.
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => (editing ? commitRename(fav.id) : startRename(fav.id, fav.name))}
                      aria-label={t("favs.rename", { name })}
                    >
                      {editing ? (
                        <Check className="size-4" aria-hidden />
                      ) : (
                        <Pencil className="size-4" aria-hidden />
                      )}
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="size-9 shrink-0 text-text-muted hover:text-danger"
                      disabled={busyId === fav.id}
                      onClick={() => remove(fav.id)}
                      aria-label={t("favs.delete", { name })}
                    >
                      {busyId === fav.id ? (
                        <Loader2 className="size-4 animate-spin" aria-hidden />
                      ) : (
                        <Trash2 className="size-4" aria-hidden />
                      )}
                    </Button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
