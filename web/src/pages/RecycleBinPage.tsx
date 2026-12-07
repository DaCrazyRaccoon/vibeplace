/**
 * `/moderation/recycle-bin` — the pixel recycle bin (moderator+).
 * Every staff deletion (user wipe, area clear, admin erase, automatic ban
 * wipe) lands here as a batch, restorable until its appeal window ends.
 * Server contract: GET /moderator/pixels/deletions[?userId=],
 * POST /moderator/pixels/restore {batchId},
 * POST /moderator/pixels/restore-user {userId}.
 */
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { ArchiveRestore, ArrowLeft, Clock3, MapPin, Search, Trash2 } from "lucide-react";
import { api } from "@/api";
import { tilePixelToLngLat } from "@/game/coords";
import { withPixelOpProgress } from "@/components/staff/pixel-op-progress";
import type { PixelDeletionsResponse } from "@/api/types";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { StatusBadge } from "@/components/ui/status-badge";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/state";
import { useT } from "@/i18n";
import { daysLeft } from "@/lib/moderation";
import { parsePositiveId } from "@/lib/parse";
import { useLatestRequest } from "@/lib/use-latest-request";

/** GET /moderator/pixels/deletions answers at most this many batches (backend default limit). */
const BIN_LIST_CAP = 50;

export default function RecycleBinPage() {
  const t = useT();
  const [bin, setBin] = useState<PixelDeletionsResponse | null>(null);
  /** The filter the shown `bin` was loaded for (audit B-39). */
  const [binFilter, setBinFilter] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  const [userQuery, setUserQuery] = useState("");
  const [userFilter, setUserFilter] = useState<number | null>(null);
  /** Bumped after a restore: the reload always uses the CURRENT filter (audit B-39). */
  const [reloadKey, setReloadKey] = useState(0);
  const [action, setAction] = useState<
    { type: "restore-batch"; batchId: string } | { type: "restore-user"; userId: number } | null
  >(null);

  // A filter change refetches in place and a stale answer is ignored (audit BUG-40/F4-1).
  const latest = useLatestRequest();
  const load = useCallback(
    (userId: number | null) => {
      latest.run(
        api.getPixelDeletions(userId ?? undefined),
        (result) => {
          setBin(result);
          setBinFilter(userId);
          setFailed(false);
        },
        () => setFailed(true),
      );
    },
    [latest],
  );

  useEffect(() => {
    load(userFilter);
  }, [load, userFilter, reloadKey]);

  const onFilter = (event: FormEvent) => {
    event.preventDefault();
    // "12abc" is not user 12 (audit T-7).
    setUserFilter(parsePositiveId(userQuery));
  };

  // "Restore all" acts on the filtered user: it waits until the list shows
  // that user's batches, not the previous filter's (audit B-39).
  const binIsForFilter = bin !== null && binFilter === userFilter;

  const runAction = () => {
    if (!action) return;
    const current = action;
    // The dialog closes right away — progress lives in a bottom-right toast.
    setAction(null);
    void withPixelOpProgress(
      t("pixelops.restore.label"),
      (opId) =>
        current.type === "restore-batch"
          ? api.restorePixelBatch(current.batchId, opId)
          : api.restoreUserPixels(current.userId, opId),
      ({ restored, skipped }) => t("pixelbin.restore.success", { count: restored, skipped }),
    ).finally(() => setReloadKey((key) => key + 1));
  };

  const causeLabel = (cause: string): string => {
    switch (cause) {
      case "user-wipe":
        return t("pixelbin.cause.user-wipe");
      case "area-wipe":
        return t("pixelbin.cause.area-wipe");
      case "ban":
        return t("pixelbin.cause.ban");
      case "erase":
        return t("pixelbin.cause.erase");
      case "template-restore":
        return t("pixelbin.cause.template-restore");
      default:
        return cause;
    }
  };

  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Button asChild variant="ghost" size="icon" aria-label={t("common.back")}>
            <Link to="/moderation">
              <ArrowLeft className="size-4" aria-hidden />
            </Link>
          </Button>
          <h1 className="flex items-center gap-2 text-2xl font-semibold">
            <Trash2 className="size-6 text-danger" aria-hidden />
            {t("pixelbin.title")}
          </h1>
        </div>
      </div>

      <Card>
        <CardContent className="pt-6">
          <form onSubmit={onFilter} className="flex flex-wrap items-end gap-3">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="bin-user">{t("pixelbin.filter.label")}</Label>
              <Input
                id="bin-user"
                inputMode="numeric"
                placeholder={t("pixelbin.filter.placeholder")}
                value={userQuery}
                onChange={(e) => setUserQuery(e.target.value)}
                className="w-44"
              />
            </div>
            <Button type="submit" variant="outline">
              <Search className="mr-2 size-4" aria-hidden />
              {t("common.filter")}
            </Button>
            {userFilter !== null ? (
              <>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    setUserQuery("");
                    setUserFilter(null);
                  }}
                >
                  {t("pixelbin.filter.clear")}
                </Button>
                <Button
                  type="button"
                  disabled={!binIsForFilter || bin.batches.length === 0}
                  onClick={() => setAction({ type: "restore-user", userId: userFilter })}
                >
                  <ArchiveRestore className="mr-2 size-4" aria-hidden />
                  {t("pixelbin.restoreAll")}
                </Button>
              </>
            ) : null}
            <p className="basis-full text-xs text-text-muted">
              {t("pixelbin.description", { days: bin?.appealDays ?? 90 })}
            </p>
          </form>
        </CardContent>
      </Card>

      {failed ? (
        <ErrorState onRetry={() => load(userFilter)} />
      ) : bin === null ? (
        <LoadingState />
      ) : bin.batches.length === 0 ? (
        <EmptyState title={t("pixelbin.empty")} />
      ) : (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">
              {t("pixelbin.batches.title", { count: bin.batches.length })}
            </CardTitle>
            {/* The server sends at most 50 batches: a full list is not the total (audit B-67). */}
            {bin.batches.length >= BIN_LIST_CAP ? (
              <p className="text-xs text-text-muted">{t("common.showingNewest", { count: bin.batches.length })}</p>
            ) : null}
          </CardHeader>
          <CardContent>
            <ul className="flex flex-col gap-1.5">
              {bin.batches.map((batch) => {
                const left = daysLeft(batch.expiresAt);
                const owners = batch.owners ?? [];
                const extraOwners = (batch.ownerCount ?? owners.length) - owners.length;
                const isArea = batch.cause === "area-wipe" || batch.cause === "erase";
                const center = batch.bbox
                  ? tilePixelToLngLat(
                      Math.floor((batch.bbox.minX + batch.bbox.maxX) / 2 / 1000),
                      Math.floor((batch.bbox.minY + batch.bbox.maxY) / 2 / 1000),
                      Math.floor((batch.bbox.minX + batch.bbox.maxX) / 2) % 1000,
                      Math.floor((batch.bbox.minY + batch.bbox.maxY) / 2) % 1000,
                    )
                  : null;
                return (
                  <li
                    key={batch.batchId}
                    className="flex flex-col gap-2 rounded-lg border border-border px-3 py-2 text-sm"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="flex min-w-0 flex-wrap items-center gap-2">
                        <StatusBadge kind={batch.cause === "ban" ? "danger" : "warning"}>
                          {causeLabel(batch.cause)}
                        </StatusBadge>
                        <span className="font-medium tabular-nums">
                          {t("common.pixelCount", { count: batch.count.toLocaleString() })}
                        </span>
                        {owners.length > 0 ? (
                          <span className="text-xs text-text-muted">
                            {t("pixelbin.owners", {
                              names: owners.map((o) => o.name ?? `#${o.id}`).join(", "),
                            })}
                            {extraOwners > 0 ? ` +${extraOwners}` : ""}
                          </span>
                        ) : null}
                        <span className="text-xs text-text-muted">
                          {batch.deletedBy > 0
                            ? t("pixelbin.deletedBy", { name: batch.deletedByName ?? `#${batch.deletedBy}` })
                            : t("pixelbin.deletedBySystem")}
                          {" · "}
                          {new Date(batch.deletedAt).toLocaleString()}
                        </span>
                        <span
                          className={
                            left <= 5
                              ? "flex items-center gap-1 text-xs font-medium text-danger"
                              : "flex items-center gap-1 text-xs text-text-muted"
                          }
                        >
                          <Clock3 className="size-3.5" aria-hidden />
                          {t("common.daysLeft", { days: Math.max(0, left) })}
                        </span>
                      </span>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => setAction({ type: "restore-batch", batchId: batch.batchId })}
                      >
                        <ArchiveRestore className="mr-1.5 size-4" aria-hidden />
                        {t("pixelbin.restore")}
                      </Button>
                    </div>
                    {isArea ? (
                      <div className="flex items-center gap-3">
                        <img
                          src={api.batchPreviewUrl(batch.batchId)}
                          alt={t("pixelbin.preview.alt")}
                          loading="lazy"
                          className="max-h-20 max-w-32 rounded-md border border-border bg-surface-sunken [image-rendering:pixelated]"
                          onError={(e) => {
                            (e.target as HTMLImageElement).style.display = "none";
                          }}
                        />
                        {center ? (
                          <a
                            className="flex items-center gap-1 text-xs text-primary underline-offset-2 hover:underline"
                            href={`/?lat=${center.lat}&lng=${center.lng}&zoom=14`}
                            target="_blank"
                            rel="noreferrer"
                          >
                            <MapPin className="size-3.5" aria-hidden />
                            {t("common.openLocation")}
                          </a>
                        ) : null}
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </CardContent>
        </Card>
      )}

      <ConfirmDialog
        open={action !== null}
        onOpenChange={(open) => !open && setAction(null)}
        title={
          action?.type === "restore-user"
            ? t("pixelbin.restoreAll.confirm.title")
            : t("pixelbin.restore.confirm.title")
        }
        description={
          action?.type === "restore-user"
            ? t("pixelbin.restoreAll.confirm.body")
            : t("pixelbin.restore.confirm.body")
        }
        confirmLabel={t("pixelbin.restore")}
        onConfirm={runAction}
      />
    </div>
  );
}
