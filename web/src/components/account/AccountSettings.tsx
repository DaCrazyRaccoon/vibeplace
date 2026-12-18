/**
 * The sign-in details and the account's own safety switches on `/account`:
 * display name, username and password, sign out everywhere, delete the
 * account. Username and password changes need a verified email or a linked
 * Discord account and the current password; the server checks both again.
 * Server contract: POST /me/update {name}, POST /me/username
 * {username, password}, POST /me/password {currentPassword, newPassword},
 * DELETE /me/sessions, DELETE /me {confirmText, password}.
 */
import { useState, type FormEvent, type ReactNode } from "react";
import { toast } from "sonner";
import { LogOut, UserRound } from "lucide-react";
import { api, ApiError } from "@/api";
import type { MeProfile } from "@/api/types";
import { useAuthStore } from "@/stores/auth";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useT } from "@/i18n";
import { NAME_MAX_LENGTH, NAME_PATTERN } from "@/lib/names";

const USERNAME_COOLDOWN_MS = 30 * 24 * 60 * 60 * 1000;
const PASSWORD_MIN = 8;

const errorText = (error: unknown, fallback: string) => (error instanceof ApiError ? error.message : fallback);

/** One labelled line of the sign-in card: the value, and its action on the right. */
function Row({ label, value, children, note }: { label: string; value?: ReactNode; children: ReactNode; note?: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
        <div className="min-w-0">
          <p className="text-sm font-medium">{label}</p>
          {value ? <p className="truncate text-sm text-text-muted">{value}</p> : null}
        </div>
        {children}
      </div>
      {note ? <p className="text-xs text-text-muted">{note}</p> : null}
    </div>
  );
}

function PasswordField({
  id,
  label,
  value,
  onChange,
  autoComplete,
  hint,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  autoComplete: "current-password" | "new-password";
  hint?: string;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        type="password"
        required
        autoComplete={autoComplete}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-describedby={hint ? `${id}-hint` : undefined}
      />
      {hint ? (
        <p id={`${id}-hint`} className="text-xs text-text-muted">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

export function AccountSettings({ user }: { user: MeProfile }) {
  const t = useT();
  const refresh = useAuthStore((s) => s.refresh);
  const patchUser = useAuthStore((s) => s.patchUser);
  // Group F: a form link that staff approved counts like the two others.
  const verified = !!user.emailVerified || !!user.discordUserId || !!user.linkMethods?.form;
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<"username" | "password" | "sessions" | "delete" | "export" | null>(null);

  const [nameDraft, setNameDraft] = useState(user.name);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [repeat, setRepeat] = useState("");
  const [confirmText, setConfirmText] = useState("");
  const [problem, setProblem] = useState<string | null>(null);

  const close = () => {
    setOpen(null);
    setUsername("");
    setPassword("");
    setNewPassword("");
    setRepeat("");
    setConfirmText("");
    setProblem(null);
  };
  const show = (dialog: NonNullable<typeof open>) => {
    close();
    setOpen(dialog);
  };

  const nameTrimmed = nameDraft.trim();
  // A name from before the rule stays until the player types a new one.
  const nameChanged = nameTrimmed !== user.name;
  const nameInvalid = nameChanged && !NAME_PATTERN.test(nameTrimmed);
  const saveName = (event: FormEvent) => {
    event.preventDefault();
    if (!nameChanged || nameInvalid) return;
    setBusy(true);
    api
      .updateMe({ name: nameTrimmed })
      .then(() => {
        patchUser({ name: nameTrimmed });
        toast.success(t("account.name.saved"));
      })
      .catch((e: unknown) => toast.error(errorText(e, t("common.error.title"))))
      .finally(() => setBusy(false));
  };

  const nextUsernameChange = user.usernameChangedAt ? Date.parse(user.usernameChangedAt) + USERNAME_COOLDOWN_MS : 0;
  // Read once: the 30 days do not run out while the page is open.
  const [now] = useState(() => Date.now());
  const usernameWaits = nextUsernameChange > now;
  const usernameValid = NAME_PATTERN.test(username) && username !== user.username;
  const saveUsername = (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setProblem(null);
    api
      .changeUsername(username, password)
      .then(async () => {
        toast.success(t("account.username.saved", { username }));
        close();
        await refresh();
      })
      .catch((e: unknown) => setProblem(errorText(e, t("common.error.title"))))
      .finally(() => setBusy(false));
  };

  const passwordsMatch = newPassword === repeat;
  const passwordValid = newPassword.length >= PASSWORD_MIN && passwordsMatch && password.length > 0;
  const savePassword = (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setProblem(null);
    api
      .changePassword(password, newPassword)
      .then(() => {
        toast.success(t("account.password.saved"));
        close();
      })
      .catch((e: unknown) => setProblem(errorText(e, t("common.error.title"))))
      .finally(() => setBusy(false));
  };

  /** The session is gone on the server: forget it here, the guard shows the sign-in page. */
  const signedOut = () => useAuthStore.setState({ user: null, status: "unauthenticated" });

  const signOutEverywhere = () => {
    setBusy(true);
    api
      .deleteAllSessions()
      .then(() => {
        toast.success(t("account.sessions.done"));
        signedOut();
      })
      .catch((e: unknown) => toast.error(errorText(e, t("common.error.title"))))
      .finally(() => setBusy(false));
  };

  const deleteAccount = (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setProblem(null);
    api
      .deleteMe(confirmText, password)
      .then((result) => {
        if (result.deletesAt) {
          toast.success(t("account.delete.scheduled"), {
            description: t("account.delete.scheduledBody", { date: new Date(result.deletesAt).toLocaleDateString() }),
          });
        } else {
          toast.success(t("account.delete.done"));
        }
        signedOut();
      })
      .catch((e: unknown) => setProblem(errorText(e, t("common.error.title"))))
      .finally(() => setBusy(false));
  };

  const exportData = (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setProblem(null);
    api
      .exportMyData(password)
      .then((data) => {
        const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = `account-${user.id}.json`;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        toast.success(t("account.export.done"));
        close();
      })
      .catch((e: unknown) => setProblem(errorText(e, t("common.error.title"))))
      .finally(() => setBusy(false));
  };

  const gateNote = verified ? null : t("account.signin.needsVerified");

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <UserRound className="size-4 text-primary" aria-hidden />
            {t("account.signin.title")}
          </CardTitle>
          {gateNote ? <CardDescription>{gateNote}</CardDescription> : null}
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <form onSubmit={saveName} className="flex flex-wrap items-end gap-2">
            <div className="flex min-w-56 flex-1 flex-col gap-1.5">
              <Label htmlFor="account-name">{t("account.name.label")}</Label>
              <Input
                id="account-name"
                required
                maxLength={NAME_MAX_LENGTH}
                autoComplete="nickname"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                disabled={user.banned}
                value={nameDraft}
                onChange={(e) => setNameDraft(e.target.value)}
                aria-invalid={nameInvalid}
                aria-describedby="account-name-hint"
              />
            </div>
            <Button type="submit" disabled={busy || user.banned || !nameChanged || nameInvalid}>
              {t("common.save")}
            </Button>
            <p id="account-name-hint" className={`basis-full text-xs ${nameInvalid ? "text-danger" : "text-text-muted"}`}>
              {t(user.banned ? "account.name.suspended" : "account.name.hint")}
            </p>
          </form>

          {user.username ? (
            <Row
              label={t("common.username")}
              value={user.username}
              note={
                usernameWaits
                  ? t("account.username.waits", { date: new Date(nextUsernameChange).toLocaleDateString() })
                  : t("account.username.hint")
              }
            >
              <Button variant="outline" size="sm" className="max-sm:h-11" disabled={!verified || user.banned || usernameWaits} onClick={() => show("username")}>
                {t("account.username.change")}
              </Button>
            </Row>
          ) : null}

          <Row label={t("common.password")}>
            <Button variant="outline" size="sm" className="max-sm:h-11" disabled={!verified} onClick={() => show("password")}>
              {t("account.password.change")}
            </Button>
          </Row>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <LogOut className="size-4 text-primary" aria-hidden />
            {t("account.danger.title")}
          </CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <Row label={t("account.sessions.label")} note={t("account.sessions.hint")}>
            <Button variant="outline" size="sm" className="max-sm:h-11" onClick={() => show("sessions")}>
              {t("account.sessions.action")}
            </Button>
          </Row>
          <Row label={t("account.export.label")} note={t("account.export.hint")}>
            <Button variant="outline" size="sm" className="max-sm:h-11" onClick={() => show("export")}>
              {t("account.export.action")}
            </Button>
          </Row>
          <Row label={t("account.delete.label")} note={t("account.delete.hint")}>
            <Button variant="destructive" size="sm" className="max-sm:h-11" onClick={() => show("delete")}>
              {t("account.delete.action")}
            </Button>
          </Row>
        </CardContent>
      </Card>

      <Dialog open={open === "username"} onOpenChange={(next) => (next ? undefined : close())}>
        <DialogContent>
          <form onSubmit={saveUsername} className="flex flex-col gap-4">
            <DialogHeader>
              <DialogTitle>{t("account.username.title")}</DialogTitle>
              <DialogDescription>{t("account.username.body")}</DialogDescription>
            </DialogHeader>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="account-username">{t("account.username.new")}</Label>
              <Input
                id="account-username"
                required
                maxLength={NAME_MAX_LENGTH}
                autoComplete="username"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                aria-describedby="account-username-hint"
              />
              <p id="account-username-hint" className="text-xs text-text-muted">
                {t("account.username.rules")}
              </p>
            </div>
            <PasswordField id="account-username-password" label={t("account.currentPassword")} value={password} onChange={setPassword} autoComplete="current-password" />
            {problem ? (
              <p role="alert" className="text-sm text-danger">
                {problem}
              </p>
            ) : null}
            <DialogFooter>
              <Button type="button" variant="outline" className="max-sm:h-11" disabled={busy} onClick={close}>
                {t("common.cancel")}
              </Button>
              <Button type="submit" className="max-sm:h-11" disabled={busy || !usernameValid || password.length === 0}>
                {t("account.username.change")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={open === "password"} onOpenChange={(next) => (next ? undefined : close())}>
        <DialogContent>
          <form onSubmit={savePassword} className="flex flex-col gap-4">
            <DialogHeader>
              <DialogTitle>{t("account.password.change")}</DialogTitle>
              <DialogDescription>{t("account.password.body")}</DialogDescription>
            </DialogHeader>
            <PasswordField id="account-password-current" label={t("account.currentPassword")} value={password} onChange={setPassword} autoComplete="current-password" />
            <PasswordField
              id="account-password-new"
              label={t("account.password.new")}
              value={newPassword}
              onChange={setNewPassword}
              autoComplete="new-password"
              hint={t("auth.register.passwordHint")}
            />
            <PasswordField id="account-password-repeat" label={t("account.password.repeat")} value={repeat} onChange={setRepeat} autoComplete="new-password" />
            {problem || (repeat.length > 0 && !passwordsMatch) ? (
              <p role="alert" className="text-sm text-danger">
                {problem ?? t("account.password.mismatch")}
              </p>
            ) : null}
            <DialogFooter>
              <Button type="button" variant="outline" className="max-sm:h-11" disabled={busy} onClick={close}>
                {t("common.cancel")}
              </Button>
              <Button type="submit" className="max-sm:h-11" disabled={busy || !passwordValid}>
                {t("account.password.change")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={open === "sessions"}
        onOpenChange={(next) => (next ? undefined : close())}
        title={t("account.sessions.confirm")}
        description={t("account.sessions.confirmBody")}
        confirmLabel={t("account.sessions.action")}
        destructive
        busy={busy}
        onConfirm={signOutEverywhere}
      />

      <Dialog open={open === "delete"} onOpenChange={(next) => (next ? undefined : close())}>
        <DialogContent>
          <form onSubmit={deleteAccount} className="flex flex-col gap-4">
            <DialogHeader>
              <DialogTitle>{t("account.delete.confirm")}</DialogTitle>
              <DialogDescription>{t("account.delete.confirmBody")}</DialogDescription>
            </DialogHeader>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="account-delete-name">{t("account.delete.type", { name: user.name })}</Label>
              <Input
                id="account-delete-name"
                required
                autoComplete="off"
                spellCheck={false}
                value={confirmText}
                onChange={(e) => setConfirmText(e.target.value)}
              />
            </div>
            <PasswordField id="account-delete-password" label={t("account.currentPassword")} value={password} onChange={setPassword} autoComplete="current-password" />
            {problem ? (
              <p role="alert" className="text-sm text-danger">
                {problem}
              </p>
            ) : null}
            <DialogFooter>
              <Button type="button" variant="outline" className="max-sm:h-11" disabled={busy} onClick={close}>
                {t("common.cancel")}
              </Button>
              <Button type="submit" variant="destructive" className="max-sm:h-11" disabled={busy || confirmText !== user.name || password.length === 0}>
                {t("account.delete.action")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={open === "export"} onOpenChange={(next) => (next ? undefined : close())}>
        <DialogContent>
          <form onSubmit={exportData} className="flex flex-col gap-4">
            <DialogHeader>
              <DialogTitle>{t("account.export.confirm")}</DialogTitle>
              <DialogDescription>{t("account.export.confirmBody")}</DialogDescription>
            </DialogHeader>
            <PasswordField id="account-export-password" label={t("account.currentPassword")} value={password} onChange={setPassword} autoComplete="current-password" />
            {problem ? (
              <p role="alert" className="text-sm text-danger">
                {problem}
              </p>
            ) : null}
            <DialogFooter>
              <Button type="button" variant="outline" className="max-sm:h-11" disabled={busy} onClick={close}>
                {t("common.cancel")}
              </Button>
              <Button type="submit" className="max-sm:h-11" disabled={busy || password.length === 0}>
                {t("account.export.action")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
