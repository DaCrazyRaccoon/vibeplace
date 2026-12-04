/**
 * `/account` — account & security. Link an email address (stored encrypted
 * at rest server-side) or a Discord account so the password can be recovered;
 * Discord can be unlinked here (the server refuses email unlink for players).
 * Server contract: POST /me/email {email}, GET /discord/configured,
 * POST /discord/auth-url, POST /discord/unlink.
 */
import { useEffect, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { CheckCircle2, Mail, MailWarning, MessageCircle, ShieldCheck, Unlink } from "lucide-react";
import { api, ApiError } from "@/api";
import { useAuthStore } from "@/stores/auth";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { StatusBadge } from "@/components/ui/status-badge";
import { useT } from "@/i18n";

export default function AccountPage() {
  const t = useT();
  const user = useAuthStore((s) => s.user);
  const refresh = useAuthStore((s) => s.refresh);
  const [emailDraft, setEmailDraft] = useState("");
  const [busy, setBusy] = useState(false);
  // null = not known yet: no "not configured" flash before the answer (audit B-72).
  const [discordAvailable, setDiscordAvailable] = useState<boolean | null>(null);
  const [unlinkTarget, setUnlinkTarget] = useState<"discord" | null>(null);

  useEffect(() => {
    api
      .getDiscordConfigured()
      .then(({ configured }) => setDiscordAvailable(configured))
      .catch(() => setDiscordAvailable(false));
  }, []);

  if (!user) return null;

  // Reset links only go to verified addresses (audit BUG-42/F4-11).
  const hasRecovery = (!!user.email && user.emailVerified) || !!user.discordUserId;

  const linkEmail = (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    api
      .setMyEmail(emailDraft.trim())
      .then(async () => {
        toast.success(t("account.email.verificationSent"));
        setEmailDraft("");
        await refresh();
      })
      .catch((e: unknown) => toast.error(e instanceof ApiError ? e.message : t("common.error.title")))
      .finally(() => setBusy(false));
  };

  const resendVerification = () => {
    setBusy(true);
    api
      .resendEmailVerification()
      .then(() => toast.success(t("account.email.verificationSent")))
      .catch((e: unknown) => toast.error(e instanceof ApiError ? e.message : t("common.error.title")))
      .finally(() => setBusy(false));
  };

  const runUnlink = () => {
    if (!unlinkTarget) return;
    setBusy(true);
    api
      .unlinkDiscord()
      .then(async () => {
        toast.success(t("account.unlinked"));
        setUnlinkTarget(null);
        await refresh();
      })
      .catch((e: unknown) => toast.error(e instanceof ApiError ? e.message : t("common.error.title")))
      .finally(() => setBusy(false));
  };

  const linkDiscord = () => {
    setBusy(true);
    api
      .getDiscordAuthUrl()
      .then(({ url }) => {
        window.location.href = url;
      })
      .catch((e: unknown) => {
        toast.error(e instanceof ApiError ? e.message : t("common.error.title"));
        setBusy(false);
      });
  };

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-6">
      <div className="flex items-center gap-3">
        <ShieldCheck className="size-6 text-primary" aria-hidden />
        <h1 className="text-2xl font-semibold">{t("account.title")}</h1>
      </div>

      {!hasRecovery ? (
        <p className="rounded-lg border border-warning/50 bg-warning-bg px-3 py-2 text-sm">
          {t("account.noRecovery")}
        </p>
      ) : null}

      {/* Email — chosen once, verified by clicking the emailed link;
          changes afterwards go through staff. */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Mail className="size-4 text-primary" aria-hidden />
            {t("account.email.title")}
            {user.email ? (
              user.emailVerified ? (
                <StatusBadge kind="success">{t("account.email.verified")}</StatusBadge>
              ) : (
                <StatusBadge kind="warning">{t("account.email.unverified")}</StatusBadge>
              )
            ) : null}
          </CardTitle>
          <CardDescription>{t("account.email.body")}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {user.email ? (
            <>
              <div className="flex flex-wrap items-center gap-3">
                <span className="flex items-center gap-1.5 text-sm">
                  {user.emailVerified ? (
                    <CheckCircle2 className="size-4 text-success" aria-hidden />
                  ) : (
                    <MailWarning className="size-4 text-warning" aria-hidden />
                  )}
                  {user.email}
                </span>
                {!user.emailVerified ? (
                  <Button variant="outline" size="sm" disabled={busy} onClick={resendVerification}>
                    {t("account.email.resend")}
                  </Button>
                ) : null}
              </div>
              {!user.emailVerified ? (
                <p className="text-sm text-text-muted">{t("account.email.checkInbox")}</p>
              ) : null}
              <p className="text-xs text-text-muted">{t("account.email.staffOnly")}</p>
            </>
          ) : (
            <form onSubmit={linkEmail} className="flex flex-wrap items-end gap-2">
              <div className="flex min-w-56 flex-1 flex-col gap-1.5">
                <Label htmlFor="account-email">{t("common.email")}</Label>
                <Input
                  id="account-email"
                  type="email"
                  required
                  placeholder={t("account.email.placeholder")}
                  value={emailDraft}
                  onChange={(e) => setEmailDraft(e.target.value)}
                />
              </div>
              <Button type="submit" disabled={busy || emailDraft.trim().length === 0}>
                {t("account.email.link")}
              </Button>
              <p className="basis-full text-xs text-text-muted">{t("account.email.onceHint")}</p>
            </form>
          )}
        </CardContent>
      </Card>

      {/* Discord */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <MessageCircle className="size-4 text-primary" aria-hidden />
            {t("account.discord.title")}
            {user.discordUserId ? (
              <StatusBadge kind="success">{t("account.linked")}</StatusBadge>
            ) : null}
          </CardTitle>
          <CardDescription>{t("account.discord.body")}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap items-center gap-3">
          {user.discordUserId ? (
            <>
              <span className="text-sm">{user.discord || t("account.discord.linkedAccount")}</span>
              <Button
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => setUnlinkTarget("discord")}
              >
                <Unlink className="mr-1.5 size-4" aria-hidden />
                {t("account.unlink")}
              </Button>
            </>
          ) : discordAvailable === null ? (
            <span className="text-sm text-text-muted">{t("common.loading")}</span>
          ) : discordAvailable ? (
            <Button disabled={busy} onClick={linkDiscord}>
              {t("account.discord.link")}
            </Button>
          ) : (
            <p className="text-sm text-text-muted">{t("account.discord.unavailable")}</p>
          )}
        </CardContent>
      </Card>

      <ConfirmDialog
        open={unlinkTarget !== null}
        onOpenChange={(next) => !next && setUnlinkTarget(null)}
        destructive
        busy={busy}
        title={t("account.discord.unlink.confirm")}
        description={t("account.unlink.body")}
        confirmLabel={t("account.unlink")}
        onConfirm={runUnlink}
      />
    </div>
  );
}
