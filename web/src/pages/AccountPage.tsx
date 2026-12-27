/**
 * `/account` — account & security. Link an email address (stored encrypted
 * at rest server-side) or a Discord account so the password can be recovered;
 * Discord can be unlinked here (the server refuses email unlink for players).
 * Where the server has no Discord OAuth but runs the Discord bot, Discord is
 * linked with a code the player types after /link in Discord; that link gives
 * a Discord role and is not a recovery method.
 * Server contract: POST /me/email {email}, GET /discord/configured,
 * POST /discord/auth-url, POST /discord/unlink, GET /discord/bot-link,
 * POST /discord/bot-link/code, POST /me/charges-full-dm.
 */
import { useEffect, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { CheckCircle2, ExternalLink, Mail, MailWarning, MessageCircle, ShieldCheck, Unlink } from "lucide-react";
import { discordInvite } from "@/brand";
import { api, ApiError } from "@/api";
import type { DiscordLinkCode } from "@/api/types";
import { useSiteConfig } from "@/lib/site-config";
import { useAuthStore } from "@/stores/auth";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { CopyValue } from "@/components/ui/copy-value";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { StatusBadge } from "@/components/ui/status-badge";
import { Switch } from "@/components/ui/switch";
import { useT } from "@/i18n";
import { cn } from "@/lib/utils";
import { AccountSettings } from "@/components/account/AccountSettings";
import { LinkAccountCard } from "@/components/account/LinkAccountCard";
import { FriendsPrivacy } from "@/components/social/FriendsPrivacy";

/** While a link code is shown, the profile is read again this often to see the link arrive. */
export const LINK_POLL_MS = 4000;

export default function AccountPage() {
  const t = useT();
  const user = useAuthStore((s) => s.user);
  const refresh = useAuthStore((s) => s.refresh);
  const patchUser = useAuthStore((s) => s.patchUser);
  const siteEmail = useSiteConfig((s) => s.config.email);
  const [emailDraft, setEmailDraft] = useState("");
  const [busy, setBusy] = useState(false);
  // null = not known yet: no "not configured" flash before the answer (audit B-72).
  const [discordAvailable, setDiscordAvailable] = useState<boolean | null>(null);
  // Link codes for the Discord bot; only used where OAuth is not available.
  const [botLink, setBotLink] = useState<boolean | null>(null);
  const [linkCode, setLinkCode] = useState<DiscordLinkCode | null>(null);
  const [unlinkTarget, setUnlinkTarget] = useState<"discord" | null>(null);
  const [dmBusy, setDmBusy] = useState(false);
  const linked = !!user?.discordUserId;

  useEffect(() => {
    api
      .getDiscordConfigured()
      .then(({ configured }) => setDiscordAvailable(configured))
      .catch(() => setDiscordAvailable(false));
    api
      .getDiscordBotLink()
      .then(({ enabled }) => setBotLink(enabled))
      .catch(() => setBotLink(false));
  }, []);

  // While a code is shown: read the profile every few seconds and when the
  // player comes back from Discord, and drop the code when it expires. Once
  // the bot has linked the account the code has done its job.
  useEffect(() => {
    if (!linkCode) return;
    let done = false;
    const check = () => {
      if (document.visibilityState !== "visible") return;
      void refresh()
        .then((me) => {
          if (done || !me?.discordUserId) return;
          done = true;
          setLinkCode(null);
          toast.success(t("account.discord.linked"));
        })
        .catch(() => {});
    };
    const poll = window.setInterval(check, LINK_POLL_MS);
    const expiry = window.setTimeout(() => setLinkCode(null), Math.max(0, Date.parse(linkCode.expiresAt) - Date.now()));
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      done = true;
      window.clearInterval(poll);
      window.clearTimeout(expiry);
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [linkCode, refresh, t]);

  if (!user) return null;

  // No OAuth but the Discord bot: Discord is linked with a code and gives a
  // role. Password-reset DMs come from the built-in OAuth bot only.
  const botMode = discordAvailable === false && botLink === true;
  const invite = discordInvite();
  // Players who are not in the server yet need a way in: /link only works there.
  const serverLink = invite ? (
    <a
      href={invite}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex min-h-11 items-center gap-1.5 text-sm font-medium text-primary underline-offset-4 hover:underline sm:min-h-0"
    >
      {t("account.discord.openServer")}
      <ExternalLink className="size-3.5" aria-hidden />
    </a>
  ) : null;
  // Reset links only go to verified addresses (audit BUG-42/F4-11). A linked
  // Discord counts only where OAuth is available; until the probe answers it
  // counts, so the warning does not flash.
  const hasRecovery = (!!user.email && user.emailVerified) || (linked && discordAvailable !== false);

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

  // The switch shows the new state at once; a refused change puts it back.
  const setChargesFullDm = (enabled: boolean) => {
    setDmBusy(true);
    patchUser({ chargesFullDm: enabled });
    api
      .setChargesFullDm(enabled)
      .catch((e: unknown) => {
        patchUser({ chargesFullDm: !enabled });
        toast.error(e instanceof ApiError ? e.message : t("common.error.title"));
      })
      .finally(() => setDmBusy(false));
  };

  const getLinkCode = () => {
    setBusy(true);
    api
      .createDiscordLinkCode()
      .then(setLinkCode)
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

      {!hasRecovery && (siteEmail || discordAvailable) ? (
        <p className="rounded-lg border border-warning/50 bg-warning-bg px-3 py-2 text-sm">
          {t(!siteEmail ? "account.noRecoveryDiscord" : discordAvailable ? "account.noRecovery" : "account.noRecoveryEmail")}
        </p>
      ) : null}

      {/* Not linked yet: what linking gives comes first, right above the email and Discord cards that do it. */}
      {user.linked === false ? <LinkAccountCard user={user} /> : null}

      {/* Email — chosen once, verified by clicking the emailed link;
          changes afterwards go through staff. */}
      {siteEmail || user.email ? (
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
      ) : null}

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
          <CardDescription>
            {discordAvailable === null || (!discordAvailable && botLink === null) ? (
              // Not known yet which text applies: hold the line, show neither.
              <span aria-hidden>&nbsp;</span>
            ) : botMode ? (
              linked ? t("account.discord.bodyBotLinked") : t("account.discord.bodyBot")
            ) : (
              t("account.discord.body")
            )}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap items-center gap-3">
          {user.discordUserId ? (
            <>
              <span className="text-sm">{user.discord || t("account.discord.linkedAccount")}</span>
              <Button
                variant="outline"
                size="sm"
                className="max-sm:h-11"
                disabled={busy}
                onClick={() => setUnlinkTarget("discord")}
              >
                <Unlink className="mr-1.5 size-4" aria-hidden />
                {t("account.unlink")}
              </Button>
            </>
          ) : discordAvailable === null || (!discordAvailable && botLink === null) ? (
            <span className="text-sm text-text-muted">{t("common.loading")}</span>
          ) : discordAvailable ? (
            <Button disabled={busy} onClick={linkDiscord}>
              {t("account.discord.link")}
            </Button>
          ) : botLink && linkCode ? (
            <div className="flex min-w-0 flex-col items-start gap-2">
              <CopyValue
                value={linkCode.code}
                label={t("account.discord.copyCode")}
                copiedMessage={t("account.discord.codeCopied")}
                spoken={linkCode.code.replace("-", "").split("").join(" ")}
                className="min-h-11 px-3 font-mono text-xl font-semibold tracking-widest"
              />
              <p className="text-sm text-text-muted">{t("account.discord.codeHint")}</p>
              {serverLink}
            </div>
          ) : botLink ? (
            <>
              <Button className="max-sm:h-11" disabled={busy} onClick={getLinkCode}>
                {t("account.discord.getCode")}
              </Button>
              {serverLink}
            </>
          ) : (
            <p className="text-sm text-text-muted">{t("account.discord.unavailable")}</p>
          )}
          {botLink ? (
            <div className="w-full border-t border-border pt-2">
              <label
                htmlFor="account-charges-full-dm"
                className={cn(
                  "flex min-h-11 items-center justify-between gap-3 text-sm",
                  linked ? "cursor-pointer" : "text-text-muted",
                )}
              >
                {t("account.discord.chargesFullDm")}
                <Switch
                  id="account-charges-full-dm"
                  checked={linked && !!user.chargesFullDm}
                  disabled={!linked || dmBusy}
                  onCheckedChange={setChargesFullDm}
                />
              </label>
              <p className="text-sm text-text-muted">
                {t(linked ? "account.discord.chargesFullDmPrivacy" : "account.discord.chargesFullDmHint")}
              </p>
            </div>
          ) : null}
        </CardContent>
      </Card>

      {user.linked === false ? null : <LinkAccountCard user={user} />}

      <AccountSettings key={user.id} user={user} />

      <FriendsPrivacy user={user} />

      <ConfirmDialog
        open={unlinkTarget !== null}
        onOpenChange={(next) => !next && setUnlinkTarget(null)}
        destructive
        busy={busy}
        title={t("account.discord.unlink.confirm")}
        description={botMode ? t("account.discord.unlink.bodyBot") : t("account.unlink.body")}
        confirmLabel={t("account.unlink")}
        onConfirm={runUnlink}
      />
    </div>
  );
}
