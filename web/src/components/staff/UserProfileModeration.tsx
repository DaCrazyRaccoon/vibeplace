/**
 * Staff profile-moderation panel (moderator+): a user's saved profile
 * pictures — including soft-deleted ones — with delete/restore, reset the
 * current pfp or display name to defaults (no droplet refund), and direct
 * timeout/ban for inappropriate profiles. Server contract:
 * GET /moderator/users/profile, POST /moderator/users/pfp/delete|restore,
 * POST /moderator/users/reset-pfp|reset-name, POST /moderator/users/punish.
 *
 * Staff rules (server `mayActOn`, audit B-68): administrators can never be
 * timed out or banned; any action on a staff account needs an admin viewer.
 */
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { ArchiveRestore, Ban, Clock3, ImageOff, Trash2, UserRoundX } from "lucide-react";
import { api, ApiError } from "@/api";
import { trackPixelOpProgress } from "@/components/staff/pixel-op-progress";
import { BAN_REASON_MESSAGES, type BanReason, type StaffUserProfile } from "@/api/types";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { UserReportsList } from "@/components/staff/UserReportsList";
import { StatusBadge } from "@/components/ui/status-badge";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/state";
import { cn } from "@/lib/utils";
import { PROFILE_BAN_REASONS } from "@/lib/moderation";
import { isAdminRole, mayActOn } from "@/lib/roles";
import { useLatestRequest } from "@/lib/use-latest-request";
import { useAuthStore } from "@/stores/auth";
import { useT } from "@/i18n";

type PanelAction =
  | { type: "pfp-delete"; pictureId: number }
  | { type: "pfp-restore"; pictureId: number }
  | { type: "reset-pfp" }
  | { type: "reset-name" }
  | { type: "timeout" }
  | { type: "ban" };

export function UserProfileModeration({
  userId,
  onChanged,
}: {
  userId: number;
  /** Runs after every successful action, e.g. to refresh a page header (audit B-68). */
  onChanged?: () => void;
}) {
  const t = useT();
  const viewerRole = useAuthStore((s) => s.user?.role);
  // The loaded profile and the load failure belong to one user id: a new id
  // never shows the previous user next to buttons that act on the new one
  // (audit B-39).
  const [loaded, setLoaded] = useState<{ userId: number; profile: StaffUserProfile } | null>(null);
  const [failedFor, setFailedFor] = useState<number | null>(null);
  const profile = loaded?.userId === userId ? loaded.profile : null;
  const failed = failedFor === userId;
  const [busy, setBusy] = useState(false);
  const [action, setAction] = useState<PanelAction | null>(null);
  const [reason, setReason] = useState<BanReason>("inappropriate-content");

  const latest = useLatestRequest();
  const load = useCallback(() => {
    // State moves only in the promise callbacks; a stale answer is ignored.
    latest.run(
      api.getStaffUserProfile(userId),
      (result) => {
        setLoaded({ userId, profile: result });
        setFailedFor(null);
      },
      () => setFailedFor(userId),
    );
  }, [userId, latest]);

  useEffect(() => {
    load();
  }, [load]);

  const run = () => {
    if (!action) return;
    setBusy(true);
    // Bans wipe the target's pixels in the background — track it with the
    // bottom-right progress toast so the dialog never sits "stuck".
    const banOpId = action.type === "ban" ? crypto.randomUUID() : undefined;
    const request =
      action.type === "pfp-delete"
        ? api.staffDeletePicture(action.pictureId)
        : action.type === "pfp-restore"
          ? api.staffRestorePicture(action.pictureId)
          : action.type === "reset-pfp"
            ? api.staffResetPicture(userId)
            : action.type === "reset-name"
              ? api.staffResetName(userId)
              : api.staffPunish(userId, action.type, reason, banOpId);
    request
      .then(() => {
        toast.success(t("common.done"));
        setAction(null);
        load();
        onChanged?.();
        if (banOpId) {
          trackPixelOpProgress(t("pixelops.wipe.label"), banOpId, t("pixelops.wipe.banDone"));
        }
      })
      .catch((e: unknown) => toast.error(e instanceof ApiError ? e.message : t("common.error.title")))
      .finally(() => setBusy(false));
  };

  if (failed) return <ErrorState onRetry={load} />;
  if (profile === null) return <LoadingState className="min-h-80" />;

  // Mirrors the server (audit B-68): a staff account needs an admin viewer
  // for every action; the owner needs the owner; an administrator or the
  // owner is never timed out or banned.
  const staffLocked = !mayActOn(viewerRole, profile.role);
  const adminTarget = isAdminRole(profile.role);
  const lockedNote =
    staffLocked && profile.role === "owner"
      ? t("staffProfile.ownerProtected")
      : adminTarget
        ? t("staffProfile.adminProtected")
        : staffLocked
          ? t("staffProfile.staffProtected")
          : undefined;
  const punishLockedTitle = lockedNote;

  const confirmCopy: Record<PanelAction["type"], { title: string; body: string }> = {
    "pfp-delete": { title: t("staffProfile.pfpDelete.title"), body: t("staffProfile.pfpDelete.body") },
    "pfp-restore": { title: t("staffProfile.pfpRestore.title"), body: t("staffProfile.pfpRestore.body") },
    "reset-pfp": { title: t("staffProfile.resetPfp.title", { name: profile.displayName }), body: t("staffProfile.resetPfp.body") },
    "reset-name": { title: t("staffProfile.resetName.title", { name: profile.displayName }), body: t("staffProfile.resetName.body") },
    timeout: { title: t("moderation.resolve.confirm.timeout.title", { name: profile.displayName }), body: t("moderation.resolve.confirm.timeout.body") },
    ban: { title: t("moderation.resolve.confirm.ban.title", { name: profile.displayName }), body: t("moderation.resolve.confirm.ban.body") },
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <Avatar className="size-12">
          {profile.picture ? <AvatarImage src={profile.picture} alt="" /> : null}
          <AvatarFallback className="bg-primary text-sm text-primary-foreground">
            {profile.displayName.slice(0, 2).toUpperCase()}
          </AvatarFallback>
        </Avatar>
        <div className="min-w-0">
          <p className="truncate text-sm font-medium">
            {profile.displayName} <span className="text-text-muted">#{profile.userId}</span>
          </p>
          <p className="truncate text-xs text-text-muted">
            {t("staffProfile.loginName", { name: profile.loginName })}
          </p>
        </div>
        <div className="ml-auto flex flex-wrap gap-1.5">
          {profile.banned ? <StatusBadge kind="banned">{t("tickets.user.banned")}</StatusBadge> : null}
          {profile.timedOut ? <StatusBadge kind="timeout">{t("tickets.user.timedOut")}</StatusBadge> : null}
        </div>
      </div>

      <div className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          size="sm" className="max-sm:h-11"
          disabled={busy || staffLocked || !profile.picture}
          onClick={() => setAction({ type: "reset-pfp" })}
        >
          <ImageOff className="mr-1.5 size-4" aria-hidden />
          {t("staffProfile.resetPfp")}
        </Button>
        <Button variant="outline" size="sm" className="max-sm:h-11" disabled={busy || staffLocked} onClick={() => setAction({ type: "reset-name" })}>
          <UserRoundX className="mr-1.5 size-4" aria-hidden />
          {t("staffProfile.resetName")}
        </Button>
        <Button
          variant="secondary"
          size="sm" className="max-sm:h-11"
          disabled={busy || profile.timedOut || adminTarget || staffLocked}
          title={punishLockedTitle}
          onClick={() => setAction({ type: "timeout" })}
        >
          <Clock3 className="mr-1.5 size-4" aria-hidden />
          {t("moderation.resolve.timeout")}
        </Button>
        <Button
          variant="destructive"
          size="sm" className="max-sm:h-11"
          disabled={busy || profile.banned || adminTarget || staffLocked}
          title={punishLockedTitle}
          onClick={() => setAction({ type: "ban" })}
        >
          <Ban className="mr-1.5 size-4" aria-hidden />
          {t("moderation.resolve.ban")}
        </Button>
      </div>
      {lockedNote ? <p className="text-sm text-text-muted">{lockedNote}</p> : null}

      <div>
        <p className="mb-2 text-xs font-medium text-text-muted">
          {t("staffProfile.pictures", { count: profile.pictures.length })}
        </p>
        {profile.pictures.length === 0 ? (
          <EmptyState title={t("staffProfile.noPictures")} className="min-h-16" />
        ) : (
          <ul className="grid grid-cols-3 gap-3 sm:grid-cols-5">
            {profile.pictures.map((picture) => (
              <li key={picture.id} className="flex flex-col items-center gap-1.5">
                <div className="relative">
                  <img
                    src={picture.url}
                    alt=""
                    className={cn(
                      "size-16 rounded-full border border-border object-cover",
                      picture.deleted && "opacity-40 grayscale",
                    )}
                    style={{ imageRendering: "pixelated" }}
                  />
                  {profile.picture === picture.url ? (
                    <span className="absolute -right-1 -top-1 rounded-full bg-primary px-1.5 text-[10px] font-medium text-primary-foreground">
                      {t("staffProfile.inUse")}
                    </span>
                  ) : null}
                </div>
                {picture.deleted ? (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy || staffLocked}
                    onClick={() => setAction({ type: "pfp-restore", pictureId: picture.id })}
                  >
                    <ArchiveRestore className="mr-1 size-3.5" aria-hidden />
                    {t("pixelbin.restore")}
                  </Button>
                ) : (
                  <Button
                    variant="outline"
                    size="sm"
                    className="text-danger hover:text-danger"
                    disabled={busy || staffLocked}
                    onClick={() => setAction({ type: "pfp-delete", pictureId: picture.id })}
                  >
                    <Trash2 className="mr-1 size-3.5" aria-hidden />
                    {t("common.delete")}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      <UserReportsList userId={userId} />

      <ConfirmDialog
        open={action !== null}
        onOpenChange={(next) => !next && setAction(null)}
        destructive={action?.type !== "pfp-restore"}
        busy={busy}
        title={action ? confirmCopy[action.type].title : ""}
        description={
          action?.type === "ban" || action?.type === "timeout" ? (
            <span className="flex flex-col gap-3">
              <span>{action ? confirmCopy[action.type].body : ""}</span>
              <span className="flex flex-col gap-1.5">
                <Label htmlFor="staff-punish-reason">{t("moderation.resolve.banReason")}</Label>
                <Select value={reason} onValueChange={(value) => setReason(value as BanReason)}>
                  <SelectTrigger id="staff-punish-reason">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {PROFILE_BAN_REASONS.map((value) => (
                      <SelectItem key={value} value={value}>
                        {BAN_REASON_MESSAGES[value]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </span>
            </span>
          ) : action ? (
            confirmCopy[action.type].body
          ) : (
            ""
          )
        }
        onConfirm={run}
      />
    </div>
  );
}
