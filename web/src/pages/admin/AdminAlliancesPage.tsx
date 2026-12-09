/**
 * `/admin/alliances` — alliance search + detail.
 * Server contract: GET /admin/alliances/search?q → {results}, GET
 * /admin/alliances/:id/full → AdminAllianceFull (description, HQ, members,
 * bannedUsers when present). Members are the server's safe projection
 * (login `name` + `nickname`), shown by display name (audit B-64).
 */
import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { Crown, ImageOff, Pencil, Search, ShieldOff, UsersRound } from "lucide-react";
import { api, ApiError } from "@/api";
import type { AdminAllianceFull, AdminAllianceSummary, AllianceImageKind } from "@/api/types";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/state";
import { useLatestRequest } from "@/lib/use-latest-request";
import { useT } from "@/i18n";

const IMAGE_KINDS: AllianceImageKind[] = ["avatar", "banner"];

export default function AdminAlliancesPage() {
  const t = useT();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<AdminAllianceSummary[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [detail, setDetail] = useState<AdminAllianceFull | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [renameDraft, setRenameDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmAction, setConfirmAction] = useState<
    | { type: "ban-all" }
    | { type: "set-owner"; userId: number; name: string }
    | { type: "image"; kind: AllianceImageKind }
    | null
  >(null);

  // The last search and the last clicked alliance win: a slower, older
  // answer never replaces them (audit B-39).
  const latestSearch = useLatestRequest();
  const latestDetail = useLatestRequest();

  const onSearch = (event: FormEvent) => {
    event.preventDefault();
    setLoading(true);
    setFailed(false);
    latestDetail.cancel();
    setDetail(null);
    setDetailLoading(false);
    // The previous result list goes away before the new one loads (audit F5-R-3/BUG-50d).
    setResults(null);
    latestSearch.run(
      api.searchAdminAlliances(query.trim()),
      ({ results }) => {
        setResults(results);
        setLoading(false);
      },
      () => {
        setFailed(true);
        setLoading(false);
      },
    );
  };

  const openDetail = (id: number, refresh = false) => {
    // Re-clicking the alliance that's already open used to re-fetch and
    // flash the member list closed/open — only actions refresh on purpose.
    if (!refresh && detail?.id === id) return;
    setDetailLoading(true);
    setRenameDraft("");
    latestDetail.run(
      api.getAdminAllianceFull(id),
      (full) => {
        setDetail(full);
        setDetailLoading(false);
      },
      (e: unknown) => {
        // Surface the failure instead of a vanishing panel (audit F5-14).
        setDetail(null);
        setDetailLoading(false);
        toast.error(e instanceof ApiError ? e.message : t("common.error.title"));
      },
    );
  };

  const fail = (e: unknown) =>
    toast.error(e instanceof ApiError ? e.message : t("common.error.title"));

  const rename = () => {
    if (!detail || renameDraft.trim().length === 0) return;
    setBusy(true);
    api
      .renameAlliance(detail.id, renameDraft.trim())
      .then(({ name }) => {
        toast.success(t("admin.alliances.rename.success", { name }));
        setRenameDraft("");
        openDetail(detail.id, true);
      })
      .catch(fail)
      .finally(() => setBusy(false));
  };

  const runConfirm = () => {
    if (!detail || !confirmAction) return;
    const action = confirmAction;
    setConfirmAction(null);
    setBusy(true);
    const call =
      action.type === "ban-all"
        ? api.banAllianceMembers(detail.id).then(({ banned, failed }) => {
            toast.success(t("admin.alliances.banAll.success", { count: banned }));
            // The server bans one member at a time and reports the ones that
            // failed instead of stopping (audit B-64): say so.
            if (failed && failed.length > 0) {
              toast.warning(
                t("admin.alliances.banAll.failed", { count: failed.length, ids: failed.map((id) => `#${id}`).join(", ") }),
              );
            }
          })
        : action.type === "image"
          ? api.deleteAllianceImage(detail.id, action.kind).then(() => {
              toast.success(t(`admin.alliances.image.success.${action.kind}`));
            })
          : api.setAllianceOwner(detail.id, action.userId).then(() => {
              toast.success(t("admin.alliances.setOwner.success", { name: action.name }));
            });
    call
      .then(() => openDetail(detail.id, true))
      .catch(fail)
      .finally(() => setBusy(false));
  };

  return (
    <div className="flex flex-col gap-6">
      <Card>
        <CardContent className="pt-6">
          <form onSubmit={onSearch} className="flex flex-wrap items-end gap-3">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="alliance-q">{t("admin.alliances.searchLabel")}</Label>
              <Input
                id="alliance-q"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                className="w-64"
                required
              />
            </div>
            <Button type="submit" disabled={loading}>
              <Search className="mr-2 size-4" aria-hidden />
              {t("common.lookUp")}
            </Button>
            <p className="basis-full text-xs text-text-muted">{t("admin.alliances.searchHint")}</p>
          </form>
        </CardContent>
      </Card>

      {loading ? <LoadingState /> : null}
      {failed ? <ErrorState /> : null}
      {results !== null && !loading && results.length === 0 ? (
        <EmptyState title={t("admin.alliances.empty")} />
      ) : null}

      {results && results.length > 0 ? (
        <ul className="flex flex-col gap-2">
          {results.map((alliance) => (
            <li key={alliance.id}>
              <button
                type="button"
                onClick={() => openDetail(alliance.id)}
                className="flex w-full flex-wrap items-center gap-3 rounded-lg border border-border bg-surface-raised p-3 text-left transition-colors hover:bg-surface-sunken"
              >
                <UsersRound className="size-5 text-text-muted" aria-hidden />
                <span className="font-medium">{alliance.name}</span>
                <span className="text-xs text-text-muted">#{alliance.id}</span>
                <span className="ml-auto flex gap-3 text-sm text-text-muted">
                  {/* The search endpoint omits membersCount — only show it
                      when present (the detail view always has it). */}
                  {typeof alliance.membersCount === "number" ? (
                    <span>{t("admin.alliances.members", { count: alliance.membersCount })}</span>
                  ) : null}
                  <span>{t("common.pixelCount", { count: alliance.pixelsPainted.toLocaleString() })}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}

      {detailLoading ? <LoadingState /> : null}

      {detail ? (
        <Card>
          <CardHeader>
            <CardTitle className="flex flex-wrap items-center gap-2 text-base">
              {detail.name}
              <span className="text-xs font-normal text-text-muted">#{detail.id}</span>
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <div className="rounded-lg border border-border p-2.5">
                <p className="text-xs text-text-muted">{t("admin.alliances.memberList")}</p>
                <p className="text-sm font-medium">{detail.membersCount}</p>
              </div>
              <div className="rounded-lg border border-border p-2.5">
                <p className="text-xs text-text-muted">{t("admin.alliances.pixelsLabel")}</p>
                <p className="text-sm font-medium">{detail.pixelsPainted.toLocaleString()}</p>
              </div>
              <div className="rounded-lg border border-border p-2.5">
                <p className="text-xs text-text-muted">{t("admin.alliances.owner")}</p>
                <p className="text-sm font-medium">{detail.ownerName ?? (detail.ownerId ? `#${detail.ownerId}` : "-")}</p>
              </div>
              <div className="rounded-lg border border-border p-2.5">
                <p className="text-xs text-text-muted">{t("admin.alliances.created")}</p>
                <p className="text-sm font-medium">
                  {detail.createdAt ? new Date(detail.createdAt).toLocaleDateString() : "-"}
                </p>
              </div>
            </div>
            <div>
              <h3 className="mb-1 text-sm font-semibold">{t("admin.alliances.description")}</h3>
              <p className="whitespace-pre-wrap text-sm text-text-muted">
                {detail.description || t("admin.alliances.noDescription")}
              </p>
            </div>
            {detail.hqLatitude != null && detail.hqLongitude != null ? (
              <p className="text-sm">
                <span className="font-semibold">{t("admin.alliances.hq")}: </span>
                <span className="tabular-nums">
                  {detail.hqLatitude.toFixed(5)}, {detail.hqLongitude.toFixed(5)}
                </span>
              </p>
            ) : null}
            {/* Admin tools: rename + ban-all (confirmed); owner transfer
                lives on each member row below. */}
            <div className="flex flex-wrap items-end gap-3 rounded-lg border border-border p-3">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="alliance-rename">{t("admin.alliances.rename")}</Label>
                <div className="flex items-center gap-2">
                  <Input
                    id="alliance-rename"
                    className="w-52 min-w-0 max-sm:h-11"
                    autoComplete="off"
                    enterKeyHint="done"
                    maxLength={32}
                    placeholder={detail.name}
                    value={renameDraft}
                    onChange={(e) => setRenameDraft(e.target.value)}
                    disabled={busy}
                  />
                  <Button
                    variant="outline"
                    className="max-sm:h-11"
                    disabled={busy || renameDraft.trim().length === 0}
                    onClick={rename}
                  >
                    <Pencil className="mr-1.5 size-4" aria-hidden />
                    {t("admin.alliances.rename.apply")}
                  </Button>
                </div>
              </div>
              <Button
                variant="destructive"
                className="max-sm:h-11"
                disabled={busy}
                onClick={() => setConfirmAction({ type: "ban-all" })}
              >
                <ShieldOff className="mr-1.5 size-4" aria-hidden />
                {t("admin.alliances.banAll")}
              </Button>
              {/* Both buttons are always there. An image the server says is not
                  set has nothing to delete: its button is switched off. It does
                  not go away, so deleting the avatar does not slide "Delete
                  banner" under the pointer. */}
              {IMAGE_KINDS.map((kind) => (
                <Button
                  key={kind}
                  variant="outline"
                  className="max-sm:h-11"
                  disabled={busy || detail[`${kind}Hash`] === null}
                  onClick={() => setConfirmAction({ type: "image", kind })}
                >
                  <ImageOff className="mr-1.5 size-4" aria-hidden />
                  {t(`admin.alliances.image.${kind}`)}
                </Button>
              ))}
            </div>
            {detail.members && detail.members.length > 0 ? (
              <div>
                <h3 className="mb-1.5 text-sm font-semibold">{t("admin.alliances.memberList")}</h3>
                <ul className="flex flex-col gap-1">
                  {detail.members.map((member) => {
                    const memberId = member.id;
                    // The display name, as everywhere else in the game (audit B-64).
                    const displayName = member.nickname || member.name;
                    const isOwner = member.allianceRole === "admin";
                    return (
                      <li
                        key={memberId}
                        className="flex items-center justify-between gap-2 rounded-md border border-border px-2.5 py-1.5 text-sm"
                      >
                        <span className="flex items-center gap-1.5">
                          {isOwner ? (
                            <Crown
                              className="size-4 shrink-0 text-warning"
                              aria-label={t("admin.alliances.owner")}
                            />
                          ) : null}
                          {displayName} <span className="text-xs text-text-muted">#{memberId}</span>
                        </span>
                        <span className="flex items-center gap-2">
                          <span className="text-xs text-text-muted">{member.role}</span>
                          {!isOwner ? (
                            <Button
                              variant="ghost"
                              size="sm"
                              className="h-7 px-2 text-xs"
                              disabled={busy}
                              onClick={() =>
                                setConfirmAction({
                                  type: "set-owner",
                                  userId: memberId,
                                  name: displayName,
                                })
                              }
                            >
                              <Crown className="mr-1 size-3.5" aria-hidden />
                              {t("admin.alliances.makeOwner")}
                            </Button>
                          ) : null}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ) : null}
          </CardContent>
        </Card>
      ) : null}

      <ConfirmDialog
        open={confirmAction !== null}
        onOpenChange={(open) => !open && setConfirmAction(null)}
        destructive={confirmAction?.type === "ban-all" || confirmAction?.type === "image"}
        title={
          confirmAction?.type === "ban-all"
            ? t("admin.alliances.banAll.confirm.title", { name: detail?.name ?? "" })
            : confirmAction?.type === "image"
              ? t(`admin.alliances.image.confirm.title.${confirmAction.kind}`, { name: detail?.name ?? "" })
              : t("admin.alliances.setOwner.confirm.title", {
                name: confirmAction?.type === "set-owner" ? confirmAction.name : "",
              })
        }
        description={
          confirmAction?.type === "ban-all"
            ? t("admin.alliances.banAll.confirm.body")
            : confirmAction?.type === "image"
              ? t("admin.alliances.image.confirm.body")
              : t("admin.alliances.setOwner.confirm.body")
        }
        confirmLabel={
          confirmAction?.type === "ban-all"
            ? t("admin.alliances.banAll")
            : confirmAction?.type === "image"
              ? t(`admin.alliances.image.${confirmAction.kind}`)
              : t("admin.alliances.makeOwner")
        }
        onConfirm={runConfirm}
      />
    </div>
  );
}
