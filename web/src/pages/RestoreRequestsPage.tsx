/**
 * `/moderation/restore-requests`: players' requests to paint a griefed area
 * back from a canvas archive picture (server services/restore-request.ts).
 * Staff see the picture, check what a restore would change, then restore or
 * leave the area as it is. The player gets a notification either way.
 */
import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router";
import { toast } from "sonner";
import { ArrowLeft, History, MapPin } from "lucide-react";
import { api, ApiError } from "@/api";
import type { RestoreRequest, RestoreRequestStatus, TemplateRestorePreview } from "@/api/types";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/state";
import { globalPixelToLngLat } from "@/game/coords";
import { useT } from "@/i18n";
import { mapPath } from "@/lib/social-links";
import { useLatestRequest } from "@/lib/use-latest-request";

/** The map at the middle of a request's area. */
export function restoreRequestMapPath(request: Pick<RestoreRequest, "x0" | "y0" | "x1" | "y1">): string {
  const { lat, lng } = globalPixelToLngLat(Math.round((request.x0 + request.x1) / 2), Math.round((request.y0 + request.y1) / 2));
  return mapPath(lat, lng);
}

function snapshotDay(id: string): string {
  // "YYYYMMDD-HHmm", UTC.
  const at = Date.UTC(Number(id.slice(0, 4)), Number(id.slice(4, 6)) - 1, Number(id.slice(6, 8)), Number(id.slice(9, 11)), Number(id.slice(11, 13)));
  return Number.isNaN(at) ? id : new Date(at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

export default function RestoreRequestsPage() {
  const t = useT();
  const [filter, setFilter] = useState<RestoreRequestStatus>("open");
  const [requests, setRequests] = useState<RestoreRequest[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [restoring, setRestoring] = useState<{ request: RestoreRequest; preview: TemplateRestorePreview } | null>(null);
  const [dismissing, setDismissing] = useState<RestoreRequest | null>(null);

  const latest = useLatestRequest();
  const load = useCallback(() => {
    latest.run(
      api.getRestoreRequests(filter),
      ({ requests: rows }) => {
        setRequests(rows);
        setFailed(false);
      },
      () => setFailed(true),
    );
  }, [filter, latest]);

  useEffect(() => {
    load();
  }, [load]);

  const fail = (e: unknown) => toast.error(e instanceof ApiError ? e.message : t("common.error.title"));

  const check = (request: RestoreRequest) => {
    setBusy(true);
    api
      .previewRestoreRequest(request.id)
      .then((preview) => setRestoring({ request, preview }))
      .catch(fail)
      .finally(() => setBusy(false));
  };

  const restore = () => {
    if (!restoring) return;
    setBusy(true);
    api
      .runRestoreRequest(restoring.request.id, restoring.preview.toRestore)
      .then((result) => {
        toast.success(t("restoreRequests.done", { count: result.restored }));
        setRestoring(null);
        load();
      })
      .catch(fail)
      .finally(() => setBusy(false));
  };

  const dismiss = () => {
    if (!dismissing) return;
    setBusy(true);
    api
      .dismissRestoreRequest(dismissing.id)
      .then(() => {
        toast.success(t("restoreRequests.dismissed"));
        setDismissing(null);
        load();
      })
      .catch(fail)
      .finally(() => setBusy(false));
  };

  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-6">
      <div className="flex flex-wrap items-center gap-3">
        <Button asChild variant="ghost" size="icon" aria-label={t("common.back")}>
          <Link to="/moderation">
            <ArrowLeft className="size-4" aria-hidden />
          </Link>
        </Button>
        <h1 className="flex items-center gap-2 text-2xl font-semibold">
          <History className="size-6 text-primary" aria-hidden />
          {t("restoreRequests.title")}
        </h1>
      </div>

      <Card>
        <CardContent className="flex flex-wrap items-end gap-4 pt-6">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="restore-request-status">{t("tickets.filter.status")}</Label>
            <Select value={filter} onValueChange={(value) => setFilter(value as RestoreRequestStatus)}>
              <SelectTrigger id="restore-request-status" className="w-40">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="open">{t("restoreRequests.filter.open")}</SelectItem>
                <SelectItem value="restored">{t("restoreRequests.filter.restored")}</SelectItem>
                <SelectItem value="dismissed">{t("restoreRequests.filter.dismissed")}</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </CardContent>
      </Card>

      {failed ? (
        <ErrorState onRetry={load} />
      ) : requests === null ? (
        <LoadingState />
      ) : requests.length === 0 ? (
        <EmptyState title={t("restoreRequests.empty")} />
      ) : (
        <div className="flex flex-col gap-3">
          {requests.map((request) => {
            const width = request.x1 - request.x0 + 1;
            const height = request.y1 - request.y0 + 1;
            const image = api.restoreRequestImageUrl(request.id);
            return (
              <Card key={request.id} data-testid="restore-request">
                <CardContent className="flex flex-col gap-3 pt-4 sm:flex-row">
                  {image ? (
                    <a href={image} target="_blank" rel="noreferrer" className="shrink-0 self-start">
                      <img
                        src={image}
                        alt={t("restoreRequests.picture", { day: snapshotDay(request.snapshotId) })}
                        width={160}
                        height={160}
                        className="size-40 rounded-lg border border-border bg-surface-sunken object-contain [image-rendering:pixelated]"
                      />
                    </a>
                  ) : null}
                  <div className="flex min-w-0 flex-1 flex-col gap-2">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="text-sm font-medium [overflow-wrap:anywhere]">{request.userName}</span>
                      <span className="text-xs text-text-muted">#{request.userId}</span>
                      <span className="ml-auto text-xs text-text-muted">{new Date(request.createdAt).toLocaleString()}</span>
                    </div>
                    <p className="text-sm text-text-muted">
                      {t("restoreRequests.area", { width, height, day: snapshotDay(request.snapshotId) })}
                    </p>
                    {request.notes ? (
                      <p className="whitespace-pre-line rounded-lg bg-surface-sunken px-3 py-2 text-sm [overflow-wrap:anywhere]">{request.notes}</p>
                    ) : null}
                    <div className="flex flex-wrap items-center gap-2">
                      <Button asChild variant="outline" size="sm" className="max-sm:h-11">
                        <Link to={restoreRequestMapPath(request)}>
                          <MapPin className="size-4" aria-hidden />
                          {t("common.openLocation")}
                        </Link>
                      </Button>
                      {request.status === "open" ? (
                        <div className="ml-auto flex gap-2">
                          <Button variant="outline" size="sm" className="max-sm:h-11" disabled={busy} onClick={() => setDismissing(request)}>
                            {t("restoreRequests.dismiss")}
                          </Button>
                          <Button size="sm" className="max-sm:h-11" disabled={busy} onClick={() => check(request)}>
                            {t("restoreRequests.restore")}
                          </Button>
                        </div>
                      ) : (
                        <span className="ml-auto text-xs text-text-muted">
                          {request.status === "restored"
                            ? t("restoreRequests.restoredBy", { name: request.resolvedByName ?? "-", count: request.restored ?? 0 })
                            : t("restoreRequests.dismissedBy", { name: request.resolvedByName ?? "-" })}
                        </span>
                      )}
                    </div>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      <ConfirmDialog
        open={restoring !== null}
        onOpenChange={(open) => {
          if (!open) setRestoring(null);
        }}
        title={t("restoreRequests.confirm.title")}
        description={
          restoring
            ? restoring.preview.overCap
              ? t("restoreRequests.confirm.overCap", { count: restoring.preview.toRestore, max: restoring.preview.cap })
              : restoring.preview.toRestore === 0
                ? t("restoreRequests.confirm.nothing")
                : t("restoreRequests.confirm.body", { count: restoring.preview.toRestore })
            : null
        }
        confirmLabel={t("restoreRequests.restore")}
        busy={busy || (restoring !== null && (restoring.preview.overCap || restoring.preview.toRestore === 0))}
        onConfirm={restore}
      />
      <ConfirmDialog
        open={dismissing !== null}
        onOpenChange={(open) => {
          if (!open) setDismissing(null);
        }}
        title={t("restoreRequests.dismiss.title")}
        description={t("restoreRequests.dismiss.body")}
        confirmLabel={t("restoreRequests.dismiss")}
        busy={busy}
        onConfirm={dismiss}
      />
    </div>
  );
}
