/**
 * The leaderboard of a running event, inside the event's panel: the first
 * ten, "Show all" for the rest (the server sends 50), and the signed-in
 * player's own row pinned under the list when it is not among those shown.
 * Mounted when the panel opens, so every opening shows fresh numbers.
 */
import { useCallback, useEffect, useState } from "react";
import { api } from "@/api";
import type { EventLeaderboard as Board, EventLeaderboardRow } from "@/api/types";
import { PlayerLink } from "@/components/social/PlayerLink";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useLatestRequest } from "@/lib/use-latest-request";
import { useHillUnit } from "@/map/hill-unit";
import { useT } from "@/i18n";
import { cn } from "@/lib/utils";

export const LEADERBOARD_SHORT = 10;

export function RankRow({
  row,
  own,
  value,
  onNavigate,
}: {
  row: { rank: number; userId: number; name: string };
  own: boolean;
  value: string;
  onNavigate?: () => void;
}) {
  return (
    <li className={cn("flex min-h-9 items-center gap-2 rounded-md px-1.5 text-sm max-sm:min-h-11", own && "bg-info-bg font-medium")}>
      <span className="w-7 shrink-0 text-right text-xs text-text-muted tabular-nums">{row.rank}</span>
      <span className="flex min-w-0 flex-1">
        <PlayerLink id={row.userId} name={row.name} onNavigate={onNavigate} className="max-sm:py-3" />
      </span>
      <span className="shrink-0 tabular-nums">{value}</span>
    </li>
  );
}

export function EventLeaderboard({ eventId, onNavigate }: { eventId: number; onNavigate?: () => void }) {
  const t = useT();
  const latest = useLatestRequest();
  const [board, setBoard] = useState<Board | null>(null);
  const [failed, setFailed] = useState(false);
  const [all, setAll] = useState(false);
  const hillUnit = useHillUnit((state) => state.unit);

  const load = useCallback(() => {
    latest.run(
      api.getEventLeaderboard(eventId),
      (result) => {
        setBoard(result);
        setFailed(false);
      },
      () => setFailed(true),
    );
  }, [eventId, latest]);

  useEffect(() => {
    load();
    return () => latest.cancel();
  }, [load, latest]);

  const retry = () => {
    setFailed(false);
    load();
  };

  const shown = board ? (all ? board.players : board.players.slice(0, LEADERBOARD_SHORT)) : [];
  const me: EventLeaderboardRow | null = board?.me ?? null;
  const pinned = me && !shown.some((row) => row.userId === me.userId) ? me : null;
  // King of the hill can show each player's pixels on the tile in place of the points (the toggle is in the panel above).
  const hill = board?.type === "hill";
  const asPixels = hill && hillUnit === "pixels";
  const valueOf = (row: EventLeaderboardRow) => (asPixels ? row.standing ?? 0 : row.pixels).toLocaleString();

  return (
    <section aria-label={t("eventx.board.title")} className="flex flex-col gap-1.5 border-t border-border pt-2.5">
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="text-sm font-semibold">{t("eventx.board.title")}</h3>
        {board ? (
          <span className="text-xs text-text-muted">{asPixels ? t("eventx.board.counts.standing") : t(`eventx.board.counts.${board.counts}`)}</span>
        ) : null}
      </div>
      {failed ? (
        <div role="alert" className="flex items-center justify-between gap-2 text-sm text-text-muted">
          <span>{t("eventx.board.error")}</span>
          <Button variant="outline" size="sm" className="touch-manipulation select-none max-sm:h-11" onClick={retry}>
            {t("common.retry")}
          </Button>
        </div>
      ) : board === null ? (
        <ul aria-busy="true" aria-label={t("common.loading")} className="flex flex-col">
          {[0, 1, 2].map((row) => (
            <li key={row} className="flex min-h-9 items-center gap-2 px-1.5 max-sm:min-h-11">
              <Skeleton className="h-4 w-5" />
              <Skeleton className="h-4 flex-1" />
              <Skeleton className="h-4 w-10" />
            </li>
          ))}
        </ul>
      ) : board.players.length === 0 ? (
        <p className="text-sm text-text-muted">{t("eventx.board.empty")}</p>
      ) : (
        <>
          <ol className="flex flex-col">
            {shown.map((row) => (
              <RankRow key={row.userId} row={row} own={row.userId === me?.userId} value={valueOf(row)} onNavigate={onNavigate} />
            ))}
          </ol>
          {pinned ? (
            <ol aria-label={t("eventx.board.you")} className="flex flex-col border-t border-dashed border-border pt-1">
              <RankRow row={pinned} own value={valueOf(pinned)} onNavigate={onNavigate} />
            </ol>
          ) : null}
          {!all && board.players.length > LEADERBOARD_SHORT ? (
            <Button variant="ghost" size="sm" className="touch-manipulation select-none self-start max-sm:h-11" onClick={() => setAll(true)}>
              {t("eventx.board.showAll", { count: board.players.length })}
            </Button>
          ) : null}
        </>
      )}
    </section>
  );
}
