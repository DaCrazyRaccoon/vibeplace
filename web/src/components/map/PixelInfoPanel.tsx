/**
 * Pixel inspection: selecting a pixel opens a compact info sheet —
 * desktop side panel / mobile bottom sheet. Shows tile+pixel coordinates
 * (copyable), region/country + flag, painter identity (avatar, level,
 * alliance, flag, verified), relative + exact paint time, an unpainted
 * empty state, favourite toggle and the report flow entry.
 */
import { AllianceCrest } from "@/components/map/AllianceCrest";
import { CopyValue } from "@/components/ui/copy-value";
import { DiscordAccount } from "@/components/social/DiscordAccount";
import {useEffect, useState } from "react";
import { BadgeCheck, Flag as FlagIcon, Heart, Loader2, X } from "lucide-react";
import { toast } from "sonner";
import { api, SEASON, type PixelInfo } from "@/api";
import { useAuthStore } from "@/stores/auth";
import { countryById } from "@/game/countries";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { ErrorState } from "@/components/ui/state";
import { useIsMobile } from "@/hooks/use-mobile";
import { useT } from "@/i18n";
import { PlayerBadges } from "@/components/PlayerBadges";
import { PlayerLink } from "@/components/social/PlayerLink";
import { formatDateTime, formatRelativeTime } from "@/lib/format-time";
import { cn } from "@/lib/utils";
import { useTemplates } from "@/templates/store";
import { useMapUi } from "./map-ui-store";
import { Flag } from "./Flag";

function CoordsRow({
  tileX,
  tileY,
  x,
  y,
}: {
  tileX: number;
  tileY: number;
  x: number;
  y: number;
}) {
  const t = useT();
  const text = `[${tileX}, ${tileY}] · ${x}, ${y}`;
  // Copies exactly what is displayed: search, the event composer and the
  // template overlay all accept this format for teleport/location fields.
  return (
    <CopyValue
      value={text}
      label={t("pixel.copy")}
      copiedMessage={t("pixel.copied")}
      spoken={t("pixel.coords", { tileX, tileY, x, y })}
      className="w-full rounded-lg px-3 py-2 text-sm font-semibold tabular-nums"
    />
  );
}

function PixelInfoBody() {
  const t = useT();
  const selection = useMapUi((s) => s.selection);
  const setReportTarget = useMapUi((s) => s.setReportTarget);
  const user = useAuthStore((s) => s.user);
  const refresh = useAuthStore((s) => s.refresh);
  // The loaded info is keyed by its pixel: a new selection shows the loading
  // state until its own answer arrives; a late answer for a previous pixel is
  // ignored (audit F3-8).
  const [loaded, setLoaded] = useState<{ key: string; info: PixelInfo } | null>(null);
  const [failedKey, setFailedKey] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [favBusy, setFavBusy] = useState(false);

  const tileX = selection?.tileX ?? 0;
  const tileY = selection?.tileY ?? 0;
  const x = selection?.x ?? 0;
  const y = selection?.y ?? 0;

  const pixelKey = `${tileX},${tileY},${x},${y}`;
  const hasSelection = selection !== null;
  useEffect(() => {
    if (!hasSelection) return;
    let stale = false;
    api
      .getPixelInfo(SEASON, tileX, tileY, x, y)
      .then((result) => {
        if (stale) return;
        setLoaded({ key: pixelKey, info: result });
        setFailedKey(null);
      })
      .catch(() => {
        if (!stale) setFailedKey(pixelKey);
      });
    return () => {
      stale = true;
    };
  }, [hasSelection, tileX, tileY, x, y, pixelKey, attempt]);
  const load = () => setAttempt((n) => n + 1);
  const info = loaded?.key === pixelKey ? loaded.info : null;
  const status: "loading" | "error" | "ok" = info ? "ok" : failedKey === pixelKey ? "error" : "loading";

  if (!selection) return null;

  const region = info?.region;
  const country = region ? countryById(region.countryId) : undefined;
  const painter = info?.paintedBy;
  const painted = !!painter && painter.id !== 0;
  /** No account behind it: a banned painter (-1) or a staff restore (-2). */
  const namelessPainter = painter?.id === -1 || painter?.id === -2;

  const favorite = user?.favoriteLocations.find(
    (fav) =>
      Math.abs(fav.latitude - selection.lngLat.lat) < 1e-4 &&
      Math.abs(fav.longitude - selection.lngLat.lng) < 1e-4,
  );

  const toggleFavorite = () => {
    setFavBusy(true);
    const done = (message: string) => {
      toast.success(message);
      void refresh();
    };
    const fail = (error: unknown) => {
      toast.error(t("pixel.favorite.error", { max: user?.maxFavoriteLocations ?? 10 }));
      void error;
    };
    const settle = () => setFavBusy(false);
    if (favorite) {
      api
        .deleteFavoriteLocation(favorite.id)
        .then(() => done(t("favs.deleted")))
        .catch(fail)
        .finally(settle);
    } else {
      api
        .addFavoriteLocation({
          latitude: selection.lngLat.lat,
          longitude: selection.lngLat.lng,
          name: region?.name ?? "",
        })
        .then(() => done(t("pixel.favorite.added")))
        .catch(fail)
        .finally(settle);
    }
  };

  return (
    <div className="space-y-3">
      <CoordsRow tileX={tileX} tileY={tileY} x={x} y={y} />

      {status === "loading" ? (
        <div className="space-y-2" aria-label={t("pixel.loading")}>
          <Skeleton className="h-4 w-2/3" />
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-4 w-1/2" />
        </div>
      ) : status === "error" ? (
        <ErrorState description={t("pixel.error")} onRetry={load} retryLabel={t("common.retry")} />
      ) : info && region ? (
        <>
          {/* Region / country: opens the leaderboard of that region */}
          <button
            type="button"
            onClick={() => useMapUi.getState().openRegionLeaderboard({ id: region.id, name: region.name, flagId: region.flagId })}
            title={t("lb.region.open", { name: region.name })}
            className="relative -mx-1 flex min-w-0 max-w-full touch-manipulation select-none items-center gap-2 self-start rounded-md px-1 text-left text-sm outline-none after:absolute after:-inset-x-2 after:-inset-y-2.5 focus-visible:ring-[3px] focus-visible:ring-ring/50"
          >
            <Flag id={region.flagId} />
            <span className="min-w-0 break-words font-medium underline decoration-text-muted decoration-dotted underline-offset-4">
              {region.name}
              {country ? ` · ${country.name}` : ""}
            </span>
          </button>

          <Separator />

          {/* Painter */}
          {!painted ? (
            <div className="rounded-lg bg-surface-sunken px-3 py-2.5" role="status">
              <p className="text-sm font-medium">{t("pixel.unpainted")}</p>
              <p className="text-xs text-text-muted">{t("pixel.unpainted.body")}</p>
            </div>
          ) : namelessPainter ? (
            <div className="space-y-1">
              <p className="text-sm font-medium">
                {t(painter?.id === -2 ? "pixel.adminPainter" : "pixel.suspendedPainter")}
              </p>
              {painter?.paintedAt ? (
                <PaintTime iso={painter.paintedAt} />
              ) : null}
            </div>
          ) : painter ? (
            <div className="space-y-2">
              <div className="flex items-center gap-2.5">
                <Avatar className="size-9">
                  {painter.picture ? <AvatarImage src={painter.picture} alt="" /> : null}
                  <AvatarFallback className="bg-primary text-xs text-primary-foreground">
                    {(painter.name ?? "?").slice(0, 2).toUpperCase()}
                  </AvatarFallback>
                </Avatar>
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-1 text-sm font-medium">
                    <PlayerLink id={painter.id} name={painter.name ?? ""} />
                    <PlayerBadges milestone={painter.milestone} topPainter={painter.topPainter} />
                    {painter.verified ? (
                      <Badge className="gap-0.5 px-1.5 py-0 text-[10px]">
                        <BadgeCheck className="size-3" aria-hidden />
                        {t("pixel.verified")}
                      </Badge>
                    ) : null}
                  </p>
                  {painter.allianceName ? (
                    <p className="truncate text-xs text-text-muted">
                      {t("pixel.alliance", { name: painter.allianceName })}
                      <AllianceCrest name={painter.allianceName} className="ml-1" />
                    </p>
                  ) : null}
                </div>
                {painter.equippedFlag ? <Flag id={painter.equippedFlag} /> : null}
              </div>
              {painter.discordUserId ? <DiscordAccount name={painter.discord} /> : null}
              {painter.paintedAt ? <PaintTime iso={painter.paintedAt} /> : null}
            </div>
          ) : null}

          <Separator />

          {/* Actions */}
          <div className="flex items-center gap-2">
            {user ? (
              <Button
                variant="outline"
                size="sm"
                onClick={toggleFavorite}
                disabled={favBusy}
                aria-pressed={!!favorite}
                // min-w-0 + truncate: long labels must shrink, never push the
                // report button out of the panel (horizontal overflow bug).
                className="min-w-0 flex-1"
              >
                {favBusy ? (
                  <Loader2 className="size-4 shrink-0 animate-spin" aria-hidden />
                ) : (
                  <Heart
                    className={favorite ? "size-4 shrink-0 fill-danger text-danger" : "size-4 shrink-0"}
                    aria-hidden
                  />
                )}
                <span className="ml-1.5 truncate">
                  {favorite ? t("pixel.favorite.remove") : t("pixel.favorite.add")}
                </span>
              </Button>
            ) : null}
            <Button
              variant="outline"
              size="sm"
              disabled={!painted || namelessPainter || !user}
              title={!painted ? t("pixel.report.disabled") : undefined}
              onClick={() =>
                setReportTarget({
                  selection,
                  painterId: painter?.id ?? 0,
                  painterName: painter?.name,
                })
              }
              className="min-w-0 flex-1"
            >
              <FlagIcon className="size-4 shrink-0" aria-hidden />
              <span className="ml-1.5 truncate">{t("pixel.report")}</span>
            </Button>
          </div>
        </>
      ) : null}
    </div>
  );
}

function PaintTime({ iso }: { iso: string }) {
  const t = useT();
  const date = new Date(iso);
  const relative = formatRelativeTime(date);
  const exact = formatDateTime(date);
  return (
    <p className="text-xs text-text-muted" title={t("pixel.paintedAt.exact", { exact })}>
      {t("pixel.paintedAt", { relative })} ·{" "}
      <time dateTime={iso} className="tabular-nums">
        {exact}
      </time>
    </p>
  );
}

export function PixelInfoPanel() {
  const t = useT();
  const isMobile = useIsMobile();
  const open = useMapUi((s) => s.pixelInfoOpen);
  const templatesOpen = useTemplates((s) => s.panelOpen);
  const closePixelInfo = useMapUi((s) => s.closePixelInfo);

  if (isMobile) {
    return (
      <Sheet open={open} onOpenChange={(next) => !next && closePixelInfo()}>
        <SheetContent side="bottom" className="max-h-[75dvh]">
          <SheetHeader>
            <SheetTitle>{t("pixel.title")}</SheetTitle>
            <SheetDescription className="sr-only">{t("pixel.title")}</SheetDescription>
          </SheetHeader>
          <div className="min-h-0 overflow-y-auto overscroll-contain px-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
            <PixelInfoBody />
          </div>
        </SheetContent>
      </Sheet>
    );
  }

  if (!open) return null;
  return (
    <div
      role="dialog"
      // Non-modal side panel: map shortcuts keep working inside it (hotkeys.ts).
      data-map-panel=""
      aria-label={t("pixel.title")}
      className={cn(
        "pointer-events-auto absolute top-20 z-20 w-80 max-w-[calc(100vw-2rem)] overflow-y-auto rounded-xl border border-border bg-surface-raised p-4 shadow-panel",
        // The templates panel takes the corner; this one sits beside it.
        templatesOpen ? "right-[26.75rem]" : "right-3",
      )}
      style={{ maxHeight: "calc(100dvh - 8rem)" }}
    >
      <div className="mb-2 flex items-center justify-between">
        <h2 className="text-sm font-semibold">{t("pixel.title")}</h2>
        <button
          type="button"
          onClick={closePixelInfo}
          aria-label={t("pixel.close")}
          className="flex size-8 items-center justify-center rounded-md text-text-muted hover:bg-surface-sunken hover:text-text"
        >
          <X className="size-4" aria-hidden />
        </button>
      </div>
      <PixelInfoBody />
    </div>
  );
}
