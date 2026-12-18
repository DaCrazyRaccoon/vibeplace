/**
 * Leaderboard dialog: country / region / player / alliance tabs,
 * time-period filter, country filter for the region tab, and fly-to for
 * location rows (regions expose last painted coordinates).
 */
import { AllianceCrest } from "@/components/map/AllianceCrest";
import {useEffect, useState } from "react";
import { ArrowLeft, Crown, MapPin } from "lucide-react";
import { api, type LeaderboardEntry, type LeaderboardMode } from "@/api";
import { countryById, COUNTRIES } from "@/game/countries";
import { useMap } from "@/map";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { EmptyState, ErrorState } from "@/components/ui/state";
import { useT, type TranslationKey } from "@/i18n";
import { PlayerBadges } from "@/components/PlayerBadges";
import { PlayerLink } from "@/components/social/PlayerLink";
import { AllianceLink } from "./AllianceLink";
import { useMapUi } from "./map-ui-store";
import type { RegionClaim } from "@/api/types";
import { Flag } from "./Flag";

type Tab = "country" | "region" | "player" | "alliance";
/** The two boards one region has. */
type RegionTab = "player" | "alliance";

const PERIODS: LeaderboardMode[] = ["today", "week", "month", "all-time"];
const PERIOD_KEYS: Record<LeaderboardMode, TranslationKey> = {
  today: "lb.period.today",
  week: "lb.period.week",
  month: "lb.period.month",
  "all-time": "lb.period.all-time",
};

function LeaderboardRows({
  tab,
  mode,
  country,
  regionId = null,
}: {
  tab: Tab;
  mode: LeaderboardMode;
  country: number;
  /** With a region, the player and alliance boards count that region only. */
  regionId?: number | null;
}) {
  const t = useT();
  const { flyTo } = useMap();
  const setLeaderboardOpen = useMapUi((s) => s.setLeaderboardOpen);
  const setLeaderboardRegion = useMapUi((s) => s.setLeaderboardRegion);
  // Rows are keyed by the board they belong to: a board change shows the
  // skeleton until its own rows arrive, and a late answer for a board the
  // user already left is ignored (audit BUG-40/F3-R-1).
  const boardKey = `${tab}|${mode}|${country}|${regionId ?? ""}`;
  const [loaded, setLoaded] = useState<{ key: string; entries: LeaderboardEntry[] } | null>(null);
  const [failedKey, setFailedKey] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const entries = loaded?.key === boardKey ? loaded.entries : null;
  const error = failedKey === boardKey;

  useEffect(() => {
    let stale = false;
    const request =
      regionId != null
        ? tab === "alliance"
          ? api.getRegionAlliancesLeaderboard(regionId, mode)
          : api.getRegionPlayersLeaderboard(regionId, mode)
        : tab === "country"
        ? api.getCountryLeaderboard(mode)
        : tab === "region"
          ? api.getRegionLeaderboard(mode, country, 50)
          : tab === "player"
            ? api.getPlayerLeaderboard(mode)
            : api.getAllianceLeaderboardTop(mode);
    request
      .then((rows) => {
        if (stale) return;
        setLoaded({ key: boardKey, entries: rows });
        setFailedKey(null);
      })
      .catch(() => {
        if (!stale) setFailedKey(boardKey);
      });
    return () => {
      stale = true;
    };
  }, [tab, mode, country, regionId, boardKey, attempt]);
  const load = () => setAttempt((n) => n + 1);

  if (error) {
    return (
      <ErrorState description={t("lb.error")} onRetry={load} retryLabel={t("common.retry")} />
    );
  }
  if (entries == null) {
    return (
      <div className="space-y-2" aria-label={t("lb.loading")}>
        {Array.from({ length: 8 }, (_, i) => (
          <Skeleton key={i} className="h-10 w-full" />
        ))}
      </div>
    );
  }
  if (entries.length === 0) {
    return <EmptyState title={t("lb.empty")} />;
  }

  return (
    <ol className="space-y-1">
      {entries.map((entry, i) => {
        const name =
          tab === "country"
            ? (countryById(entry.id)?.name ?? `#${entry.id}`)
            : (entry.name ?? `#${entry.id}`);
        const canFly = entry.lastLatitude != null && entry.lastLongitude != null;
        const flagId = tab === "country" ? entry.id : (entry.countryId ?? entry.equippedFlag);
        return (
          <li
            key={`${entry.id}-${i}`}
            className="flex items-center gap-2.5 rounded-lg border border-border bg-surface-sunken px-3 py-2"
          >
            <span
              className="w-7 shrink-0 text-center text-sm font-semibold tabular-nums text-text-muted"
              aria-label={t("lb.rank", { rank: i + 1 })}
            >
              {i + 1}
            </span>
            {flagId ? <Flag id={flagId} /> : null}
            <span className="flex min-w-0 flex-1 items-center gap-1.5 text-sm font-medium">
              <span className="min-w-0 truncate">
                {tab === "region" ? (
                  <button
                    type="button"
                    onClick={() => setLeaderboardRegion({ id: entry.id, name, flagId: entry.countryId ?? 0 })}
                    title={t("lb.region.open", { name })}
                    className="max-w-full truncate rounded-sm text-left underline decoration-text-muted decoration-dotted underline-offset-4 outline-none max-sm:py-3 focus-visible:ring-[3px] focus-visible:ring-inset focus-visible:ring-ring/50 [@media(hover:hover)_and_(pointer:fine)]:hover:decoration-solid"
                  >
                    <bdi>{name}</bdi>
                  </button>
                ) : tab === "player" ? (
                  <PlayerLink id={entry.id} name={name} className="max-sm:py-3" onNavigate={() => setLeaderboardOpen(false)} />
                ) : tab === "alliance" ? (
                  <AllianceLink id={entry.id} name={name} className="max-sm:py-3" onNavigate={() => setLeaderboardOpen(false)} />
                ) : (
                  <bdi>{name}</bdi>
                )}
                {entry.allianceName && tab === "player" ? (
                  <span className="ml-1.5 text-xs font-normal text-text-muted">
                    [{entry.allianceName}]
                    <AllianceCrest name={entry.allianceName} className="ml-0.5" />
                  </span>
                ) : null}
              </span>
              {/* On the all-time player board the first row's rank crown says it already. */}
              <PlayerBadges
                milestone={entry.milestone}
                topPainter={entry.topPainter && !(tab === "player" && mode === "all-time" && i === 0)}
                compact
              />
            </span>
            {/* On the period player boards a crown would look like the top painter badge. */}
            {i === 0 && !(tab === "player" && mode !== "all-time") ? <Crown className="size-4 shrink-0 text-warning" aria-hidden /> : null}
            <span className="shrink-0 text-sm font-semibold tabular-nums">
              {t("common.pixelCount", { count: entry.pixelsPainted.toLocaleString() })}
            </span>
            {canFly ? (
              <button
                type="button"
                onClick={() => {
                  flyTo({ lng: entry.lastLongitude!, lat: entry.lastLatitude! }, 12);
                  setLeaderboardOpen(false);
                }}
                aria-label={t("common.flyTo", { name })}
                title={t("common.flyTo", { name })}
                className="flex size-8 shrink-0 items-center justify-center rounded-md text-primary hover:bg-surface-raised"
              >
                <MapPin className="size-4" aria-hidden />
              </button>
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}

export function LeaderboardDialog() {
  const t = useT();
  const open = useMapUi((s) => s.leaderboardOpen);
  const setOpen = useMapUi((s) => s.setLeaderboardOpen);
  const [tab, setTab] = useState<Tab>("player");
  const [mode, setMode] = useState<LeaderboardMode>("all-time");
  const [country, setCountry] = useState(0);
  const region = useMapUi((s) => s.leaderboardRegion);
  const setRegion = useMapUi((s) => s.setLeaderboardRegion);
  const [regionTab, setRegionTab] = useState<RegionTab>("player");

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="flex max-h-[85dvh] max-w-lg flex-col">
        <DialogHeader>
          <DialogTitle className="flex min-h-8 min-w-0 items-center gap-2 pr-8 max-sm:min-h-11">
            {region ? (
              <>
                <button
                  type="button"
                  onClick={() => setRegion(null)}
                  aria-label={t("lb.region.back")}
                  title={t("lb.region.back")}
                  className="-ml-1.5 flex size-8 shrink-0 items-center justify-center rounded-md text-text-muted outline-none hover:bg-surface-sunken hover:text-text focus-visible:ring-[3px] focus-visible:ring-ring/50 max-sm:size-11"
                >
                  <ArrowLeft className="size-4" aria-hidden />
                </button>
                {region.flagId ? <Flag id={region.flagId} /> : null}
                <span className="min-w-0 truncate" title={region.name}>
                  <bdi>{region.name}</bdi>
                </span>
              </>
            ) : (
              t("lb.title")
            )}
          </DialogTitle>
          <DialogDescription className="sr-only">{t("lb.title")}</DialogDescription>
          {region ? <RegionHolder regionId={region.id} /> : null}
        </DialogHeader>

        <Tabs
          value={region ? regionTab : tab}
          onValueChange={(value) => (region ? setRegionTab(value as RegionTab) : setTab(value as Tab))}
          className="flex min-h-0 flex-1 flex-col"
        >
          {region ? (
            <TabsList className="grid w-full grid-cols-2">
              <TabsTrigger value="player">{t("lb.tab.player")}</TabsTrigger>
              <TabsTrigger value="alliance">{t("lb.tab.alliance")}</TabsTrigger>
            </TabsList>
          ) : (
            <TabsList className="grid w-full grid-cols-4">
              <TabsTrigger value="country">{t("lb.tab.country")}</TabsTrigger>
              <TabsTrigger value="region">{t("lb.tab.region")}</TabsTrigger>
              <TabsTrigger value="player">{t("lb.tab.player")}</TabsTrigger>
              <TabsTrigger value="alliance">{t("lb.tab.alliance")}</TabsTrigger>
            </TabsList>
          )}

          <div className="flex flex-wrap items-center gap-2 py-3">
            <ToggleGroup
              type="single"
              value={mode}
              onValueChange={(value) => value && setMode(value as LeaderboardMode)}
              aria-label={t("lb.period")}
              variant="outline"
              size="sm"
              className="grid w-full grid-cols-4 sm:flex sm:w-fit"
            >
              {PERIODS.map((period) => (
                <ToggleGroupItem key={period} value={period} className="px-1 text-xs sm:px-2.5 sm:text-sm">
                  {t(PERIOD_KEYS[period])}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
            {tab === "region" && !region ? (
              <Select value={String(country)} onValueChange={(value) => setCountry(Number(value))}>
                <SelectTrigger className="h-8 w-full sm:w-44" aria-label={t("lb.countryFilter")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="0">{t("lb.countryFilter.all")}</SelectItem>
                  {COUNTRIES.map((c) => (
                    <SelectItem key={c.id} value={String(c.id)}>
                      {c.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : null}
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto pb-1">
            {/* Radix mounts only the active content, so no tab guard is needed (audit F3-11). */}
            <TabsContent value="country" className="mt-0">
              <LeaderboardRows tab="country" mode={mode} country={country} />
            </TabsContent>
            <TabsContent value="region" className="mt-0">
              <LeaderboardRows tab="region" mode={mode} country={country} />
            </TabsContent>
            <TabsContent value="player" className="mt-0">
              <LeaderboardRows tab="player" mode={mode} country={country} regionId={region?.id} />
            </TabsContent>
            <TabsContent value="alliance" className="mt-0">
              <LeaderboardRows tab="alliance" mode={mode} country={country} regionId={region?.id} />
            </TabsContent>
          </div>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}

/** "Held by" line of a region: the alliance holding the city (services/region-claims.ts). */
function RegionHolder({ regionId }: { regionId: number }) {
  const t = useT();
  const [claim, setClaim] = useState<{ id: number; value: RegionClaim | null } | null>(null);
  useEffect(() => {
    let live = true;
    api
      .getRegionClaim(regionId)
      .then((value) => live && setClaim({ id: regionId, value }))
      .catch(() => live && setClaim({ id: regionId, value: null }));
    return () => {
      live = false;
    };
  }, [regionId]);
  const holder = claim?.id === regionId ? claim.value?.holder : undefined;
  // Fixed height: the tabs below do not move when the line arrives.
  return (
    <p className="min-h-5 text-sm text-text-muted">
      {holder ? (
        <>
          {t("region.heldBy")} <AllianceLink id={holder.id} name={holder.name} />
          <span className="tabular-nums">{` · ${t("region.share", { share: holder.share })}`}</span>
        </>
      ) : holder === null ? (
        t("region.unheld")
      ) : null}
    </p>
  );
}
