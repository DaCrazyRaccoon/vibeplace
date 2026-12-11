/**
 * Favourite locations: list panel (side sheet desktop / bottom
 * sheet mobile). Rows fly the map to the saved spot; rename edits inline;
 * deletion syncs through the api + /me refresh. Server cap
 * (maxFavoriteLocations: 10 + 1 per 10 levels) is shown in the header.
 * Folders group the favourites: each is a collapsible section with its
 * count; a favourite is filed through its "Move to" menu (no dragging, so it
 * works by touch), a folder is renamed or deleted through its own menu.
 * Running events sit pinned above the list: they are not saved rows, so
 * they cannot be renamed or deleted and leave when the event ends.
 */
import { useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Check, ChevronDown, Folder, FolderInput, FolderPlus, Heart, Loader2, MapPin, MoreVertical, PartyPopper, Pencil, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/api";
import { ApiError, type ActiveGameEvent, type FavoriteFolder, type FavoriteLocation } from "@/api/types";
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
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { useMap } from "@/map";
import { useIsMobile } from "@/hooks/use-mobile";
import { useMapUi } from "./map-ui-store";
import { useT } from "@/i18n";

/** "2/5" for the events played one tile or stop at a time. */
function eventStep(event: ActiveGameEvent): { n: number; total: number } | null {
  const play = event.play;
  if ((event.type !== "tilebuild" && event.type !== "tour") || !play || !("stops" in play)) return null;
  return { n: Math.min(play.stop + 1, play.stops), total: play.stops };
}

const FOLDER_NAME_MAX = 24;
/** Which folders are closed, kept on this device. */
export const FAVORITE_FOLDERS_COLLAPSED_KEY = "openplace:favorites:collapsed";
// 16 px on a phone: a smaller field makes iOS zoom the page.
const FOLDER_INPUT =
  "h-7 min-w-0 flex-1 rounded-md border border-border bg-surface px-2 text-sm outline-none focus:border-primary max-sm:h-9 max-sm:text-base";

function readCollapsed(): Set<number> {
  try {
    const stored: unknown = JSON.parse(window.localStorage.getItem(FAVORITE_FOLDERS_COLLAPSED_KEY) ?? "[]");
    return new Set(Array.isArray(stored) ? stored.filter((id): id is number => typeof id === "number") : []);
  } catch {
    return new Set();
  }
}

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

  const [events, setEvents] = useState<ActiveGameEvent[]>([]);
  const eventsRead = useRef(false);

  // Read once before the first opening and again at each opening: the rows
  // are there when the panel shows, so the list below them does not jump.
  useEffect(() => {
    if (!open && eventsRead.current) return;
    eventsRead.current = true;
    let stale = false;
    api
      .getActiveGameEvents()
      // A treasure hunt has no place to fly to.
      .then((result) => {
        const running = (result?.events ?? []).filter((event) => event.type !== "treasure");
        // Same empty list: no update, so nothing re-renders.
        if (!stale) setEvents((shown) => (shown.length === 0 && running.length === 0 ? shown : running));
      })
      .catch(() => {});
    return () => {
      stale = true;
    };
  }, [open]);

  const favorites = user?.favoriteLocations ?? [];
  const max = user?.maxFavoriteLocations ?? 10;
  const folders = user?.favoriteFolders ?? [];
  const maxFolders = user?.maxFavoriteFolders ?? 20;
  const folderIds = new Set(folders.map((folder) => folder.id));
  /** Favourites in no folder (or in one that is gone). */
  const loose = favorites.filter((fav) => fav.folderId == null || !folderIds.has(fav.folderId));

  const [collapsed, setCollapsed] = useState(readCollapsed);
  const [folderBusy, setFolderBusy] = useState(false);
  /** The "New folder" field: null while closed. */
  const [newFolder, setNewFolder] = useState<string | null>(null);
  const [folderEditId, setFolderEditId] = useState<number | null>(null);
  const [folderDraft, setFolderDraft] = useState("");
  /** The folder whose rename was picked in its menu, until the menu closes. */
  const renameNext = useRef<number | null>(null);
  /** Set by Escape so the closing field's blur saves nothing. */
  const cancelled = useRef(false);
  const [deleteFolder, setDeleteFolder] = useState<FavoriteFolder | null>(null);

  const toggleCollapsed = (id: number) => {
    const next = new Set(collapsed);
    if (!next.delete(id)) next.add(id);
    setCollapsed(next);
    try {
      window.localStorage.setItem(FAVORITE_FOLDERS_COLLAPSED_KEY, JSON.stringify([...next]));
    } catch {
      // Not saved: the folders stay as they are for this visit.
    }
  };

  /** One folder change at a time; the list comes back with /me. */
  const folderWrite = (request: Promise<unknown>, done?: () => void) => {
    setFolderBusy(true);
    request
      .then(async () => {
        await refresh();
        done?.();
      })
      .catch((error: unknown) =>
        toast.error(error instanceof ApiError && error.status === 403 ? t("favs.folder.full", { max: maxFolders }) : t("favs.folder.error")),
      )
      .finally(() => setFolderBusy(false));
  };

  const createFolder = () => {
    const name = (newFolder ?? "").trim();
    if (!name) return setNewFolder(null);
    folderWrite(api.createFavoriteFolder(name), () => setNewFolder(null));
  };

  const commitFolderRename = (folder: FavoriteFolder) => {
    const name = folderDraft.trim();
    setFolderEditId(null);
    if (cancelled.current || !name || name === folder.name) return;
    folderWrite(api.renameFavoriteFolder(folder.id, name));
  };

  const removeFolder = (folder: FavoriteFolder) => folderWrite(api.deleteFavoriteFolder(folder.id), () => toast.success(t("favs.folder.deleted")));

  /** Swaps a folder with its neighbour above (-1) or below (1). */
  const shiftFolder = (index: number, by: -1 | 1) => {
    const ids = folders.map((folder) => folder.id);
    const other = index + by;
    if (other < 0 || other >= ids.length) return;
    [ids[index], ids[other]] = [ids[other]!, ids[index]!];
    folderWrite(api.reorderFavoriteFolders(ids));
  };

  /** Escape in a name field drops that edit and leaves the panel open. */
  const cancelEdits = (): boolean => {
    if (editingId === null && folderEditId === null && newFolder === null) return false;
    // The field may still blur as it leaves: that blur must not save.
    cancelled.current = true;
    setEditingId(null);
    setFolderEditId(null);
    setNewFolder(null);
    return true;
  };

  const move = (id: number, folderId: number | null) => {
    setBusyId(id);
    api
      .moveFavoriteLocation(id, folderId)
      .then(() => refresh())
      .catch(() => toast.error(t("favs.folder.error")))
      .finally(() => setBusyId(null));
  };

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
    cancelled.current = false;
    setEditingId(id);
    setDraftName(current);
  };

  const commitRename = (id: number) => {
    const name = draftName.trim();
    setEditingId(null);
    const fav = favorites.find((f) => f.id === id);
    if (cancelled.current || !fav || name === fav.name) return;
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

  const favoriteRow = (fav: FavoriteLocation) => {
    const name = fav.name || t("favs.unnamed");
    const editing = editingId === fav.id;
    return (
                  <li
                    key={fav.id}
                    className="flex items-center gap-1.5 rounded-lg border border-border bg-surface-sunken p-1.5"
                  >
                    {editing ? (
                      <div className="flex h-9 min-w-0 flex-1 items-center gap-2 px-2 max-sm:h-11">
                        <MapPin className="size-4 shrink-0 text-primary" aria-hidden />
                        <input
                          autoFocus
                          type="text"
                          enterKeyHint="done"
                          maxLength={64}
                          value={draftName}
                          placeholder={t("favs.name.placeholder")}
                          aria-label={t("favs.rename", { name })}
                          onChange={(e) => setDraftName(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") commitRename(fav.id);
                          }}
                          onBlur={() => commitRename(fav.id)}
                          className="h-7 min-w-0 flex-1 rounded-md border border-border bg-surface px-2 text-sm outline-none focus:border-primary max-sm:h-9 max-sm:text-base"
                        />
                      </div>
                    ) : (
                      <Button
                        variant="ghost"
                        className="h-9 min-w-0 flex-1 justify-start gap-2 px-2 max-sm:h-11"
                        onClick={() => {
                          flyTo({ lng: fav.longitude, lat: fav.latitude }, 13);
                          setOpen(false);
                        }}
                        aria-label={t("common.flyTo", { name })}
                      >
                        <MapPin className="size-4 shrink-0 text-primary" aria-hidden />
                        <span className="min-w-0 flex-1 truncate text-left text-sm" title={name}>{name}</span>
                        <span className="shrink-0 text-xs font-medium tabular-nums text-text-muted max-sm:hidden">
                          {fav.latitude.toFixed(3)}, {fav.longitude.toFixed(3)}
                        </span>
                      </Button>
                    )}
                    <Button
                      variant="ghost"
                      size="icon"
                      className="size-9 shrink-0 text-text-muted hover:text-text max-sm:size-11"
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
                    {folders.length > 0 ? (
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="size-9 shrink-0 text-text-muted hover:text-text max-sm:size-11"
                            disabled={busyId === fav.id}
                            aria-label={t("favs.move", { name })}
                          >
                            <FolderInput className="size-4" aria-hidden />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="max-h-[60dvh] min-w-44 max-w-64 overflow-y-auto">
                          <DropdownMenuLabel>{t("favs.move.title")}</DropdownMenuLabel>
                          <DropdownMenuRadioGroup
                            value={String(fav.folderId ?? 0)}
                            onValueChange={(value) => move(fav.id, Number(value) || null)}
                          >
                            <DropdownMenuRadioItem value="0" className="max-sm:min-h-11">
                              {t("favs.move.none")}
                            </DropdownMenuRadioItem>
                            {folders.map((folder) => (
                              <DropdownMenuRadioItem key={folder.id} value={String(folder.id)} className="max-sm:min-h-11">
                                <span className="min-w-0 break-words">{folder.name}</span>
                              </DropdownMenuRadioItem>
                            ))}
                          </DropdownMenuRadioGroup>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    ) : null}
                    <Button
                      variant="ghost"
                      size="icon"
                      className="size-9 shrink-0 text-text-muted hover:text-danger max-sm:size-11"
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
  };

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetContent
        side={isMobile ? "bottom" : "right"}
        className="flex w-full flex-col sm:max-w-md"
        onEscapeKeyDown={(event) => {
          if (cancelEdits()) event.preventDefault();
        }}
      >
        <SheetHeader>
          <SheetTitle className="flex items-center gap-2">
            <Heart className="size-4" aria-hidden />
            {t("favs.title")}
          </SheetTitle>
          <SheetDescription>{t("favs.count", { count: favorites.length, max })}</SheetDescription>
        </SheetHeader>

        {user ? (
          <div className="flex min-h-9 flex-wrap items-center gap-x-3 gap-y-1 px-4 pb-2">
            {newFolder === null ? (
              <>
              <Button
                variant="outline"
                size="sm"
                className="max-sm:h-11"
                disabled={folderBusy || folders.length >= maxFolders}
                title={folders.length >= maxFolders ? t("favs.folder.full", { max: maxFolders }) : undefined}
                onClick={() => setNewFolder("")}
              >
                <FolderPlus className="size-4" aria-hidden />
                {t("favs.folder.new")}
              </Button>
              {/* A disabled button says nothing to a finger: the reason sits beside it. */}
              {folders.length >= maxFolders ? <p className="min-w-0 text-xs text-text-muted">{t("favs.folder.full", { max: maxFolders })}</p> : null}
              </>
            ) : (
              <form
                className="flex min-w-0 flex-1 items-center gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  createFolder();
                }}
              >
                <input
                  autoFocus
                  type="text"
                  enterKeyHint="done"
                  maxLength={FOLDER_NAME_MAX}
                  value={newFolder}
                  placeholder={t("favs.folder.name")}
                  aria-label={t("favs.folder.name")}
                  onChange={(e) => setNewFolder(e.target.value)}
                  className={cn(FOLDER_INPUT, "h-9 max-sm:h-11")}
                />
                <Button type="submit" size="sm" className="shrink-0 max-sm:h-11" disabled={folderBusy || !newFolder.trim()}>
                  {t("favs.folder.create")}
                </Button>
                <Button type="button" variant="ghost" size="sm" className="shrink-0 max-sm:h-11" onClick={() => setNewFolder(null)}>
                  {t("common.cancel")}
                </Button>
              </form>
            )}
          </div>
        ) : null}

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
          {events.length > 0 ? (
            <ul className="space-y-1.5" aria-label={t("favs.events")}>
              {events.map((event) => {
                const step = eventStep(event);
                return (
                  <li key={event.id} className="rounded-lg border border-primary/40 bg-surface-sunken p-1.5">
                    <Button
                      variant="ghost"
                      className="h-9 w-full min-w-0 justify-start gap-2 px-2 max-sm:h-11"
                      onClick={() => {
                        flyTo({ lng: event.locationLng, lat: event.locationLat }, 12);
                        setOpen(false);
                      }}
                      aria-label={t("common.flyTo", { name: event.title })}
                    >
                      <PartyPopper className="size-4 shrink-0 text-primary" aria-hidden />
                      <span className="min-w-0 flex-1 truncate text-left text-sm" title={event.title}>
                        {event.title}
                      </span>
                      <span className="shrink-0 text-xs font-medium tabular-nums text-text-muted">
                        {step ? `${step.n}/${step.total}` : t("favs.event")}
                      </span>
                    </Button>
                  </li>
                );
              })}
            </ul>
          ) : null}
          {favorites.length === 0 && folders.length === 0 ? (
            events.length > 0 ? null : (
              <EmptyState
                icon={<Heart className="size-6" aria-hidden />}
                title={t("favs.empty")}
                description={t("favs.empty.body")}
              />
            )
          ) : (
            <>
              {loose.length > 0 ? (
                <ul className="space-y-1.5 py-2" aria-label={t("favs.title")}>
                  {loose.map(favoriteRow)}
                </ul>
              ) : null}
              {folders.map((folder, index) => {
                const inside = favorites.filter((fav) => fav.folderId === folder.id);
                const open = !collapsed.has(folder.id);
                const renaming = folderEditId === folder.id;
                return (
                  <section key={folder.id} className="py-1" aria-label={folder.name}>
                    <div className="flex items-center gap-1">
                      {renaming ? (
                        <div className="flex h-9 min-w-0 flex-1 items-center gap-2 px-2 max-sm:h-11">
                          <Folder className="size-4 shrink-0 text-text-muted" aria-hidden />
                          <input
                            autoFocus
                            type="text"
                            enterKeyHint="done"
                            maxLength={FOLDER_NAME_MAX}
                            value={folderDraft}
                            aria-label={t("favs.folder.name")}
                            onChange={(e) => setFolderDraft(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") commitFolderRename(folder);
                            }}
                            onBlur={() => commitFolderRename(folder)}
                            className={FOLDER_INPUT}
                          />
                        </div>
                      ) : (
                        <button
                          type="button"
                          aria-expanded={open}
                          onClick={() => toggleCollapsed(folder.id)}
                          className="flex h-9 min-w-0 flex-1 touch-manipulation select-none items-center gap-2 rounded-md px-2 text-left text-sm font-medium outline-none hover:bg-surface-sunken focus-visible:ring-[3px] focus-visible:ring-ring/50 max-sm:h-11"
                        >
                          <ChevronDown className={cn("size-4 shrink-0 text-text-muted transition-transform", open ? "" : "-rotate-90")} aria-hidden />
                          <Folder className="size-4 shrink-0 text-text-muted" aria-hidden />
                          <span className="min-w-0 flex-1 truncate" title={folder.name}>{folder.name}</span>
                          <span className="shrink-0 text-xs tabular-nums text-text-muted">{inside.length}</span>
                        </button>
                      )}
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="size-9 shrink-0 text-text-muted hover:text-text max-sm:size-11"
                            disabled={folderBusy}
                            aria-label={t("favs.folder.menu", { name: folder.name })}
                          >
                            <MoreVertical className="size-4" aria-hidden />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent
                          align="end"
                          // Rename starts once the menu has closed: the name field then
                          // takes the focus the menu would give back to its button.
                          onCloseAutoFocus={(event) => {
                            if (renameNext.current !== folder.id) return;
                            renameNext.current = null;
                            event.preventDefault();
                            cancelled.current = false;
                            setFolderDraft(folder.name);
                            setFolderEditId(folder.id);
                          }}
                        >
                          <DropdownMenuItem
                            className="max-sm:min-h-11"
                            onSelect={() => {
                              renameNext.current = folder.id;
                            }}
                          >
                            <Pencil className="size-4" aria-hidden />
                            {t("favs.folder.rename")}
                          </DropdownMenuItem>
                          <DropdownMenuItem className="max-sm:min-h-11" disabled={index === 0} onSelect={() => shiftFolder(index, -1)}>
                            <ArrowUp className="size-4" aria-hidden />
                            {t("favs.folder.up")}
                          </DropdownMenuItem>
                          <DropdownMenuItem className="max-sm:min-h-11" disabled={index === folders.length - 1} onSelect={() => shiftFolder(index, 1)}>
                            <ArrowDown className="size-4" aria-hidden />
                            {t("favs.folder.down")}
                          </DropdownMenuItem>
                          <DropdownMenuItem variant="destructive" className="max-sm:min-h-11" onSelect={() => setDeleteFolder(folder)}>
                            <Trash2 className="size-4" aria-hidden />
                            {t("favs.folder.delete")}
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                    {open ? (
                      inside.length > 0 ? (
                        <ul className="space-y-1.5 pb-1 pl-4 pt-1.5" aria-label={folder.name}>
                          {inside.map(favoriteRow)}
                        </ul>
                      ) : (
                        <p className="py-1.5 pl-8 text-xs text-text-muted">{t("favs.folder.empty")}</p>
                      )
                    ) : null}
                  </section>
                );
              })}
            </>
          )}
        </div>
        <ConfirmDialog
          open={deleteFolder !== null}
          onOpenChange={(next) => {
            if (!next) setDeleteFolder(null);
          }}
          title={t("favs.folder.delete.title", { name: deleteFolder?.name ?? "" })}
          description={t("favs.folder.delete.body")}
          confirmLabel={t("favs.folder.delete")}
          destructive
          onConfirm={() => {
            if (deleteFolder) removeFolder(deleteFolder);
            setDeleteFolder(null);
          }}
        />
      </SheetContent>
    </Sheet>
  );
}
