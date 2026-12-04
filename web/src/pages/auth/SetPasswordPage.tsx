/**
 * `/login/set-password?token=…` — complete a password reset. Server contract:
 * POST /auth/reset-password {token, password ≥ 8 chars}. The token arrives in
 * the reset link (by email, by Discord DM, or shared by an admin).
 */
import { useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router";
import { CheckCircle2, KeyRound } from "lucide-react";
import { api, ApiError } from "@/api";
import { StatusScreen } from "@/components/StatusScreen";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ErrorState } from "@/components/ui/state";
import { useT } from "@/i18n";

export default function SetPasswordPage() {
  const t = useT();
  const [searchParams] = useSearchParams();
  const token = searchParams.get("token") ?? "";
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (password.length < 8) {
      setError(t("auth.register.shortPassword"));
      return;
    }
    if (password !== confirm) {
      setError(t("auth.register.mismatch"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api.resetPassword({ token, password });
      setDone(true);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t("common.error.title"));
    } finally {
      setBusy(false);
    }
  }

  if (!token) {
    return (
      <div className="mx-auto flex max-w-md flex-col items-center gap-4 text-center">
        <ErrorState title={t("auth.setPassword.missingToken")} />
        <Button asChild variant="outline">
          <Link to="/login/reset">{t("auth.reset.title")}</Link>
        </Button>
      </div>
    );
  }

  if (done) {
    return (
      <StatusScreen
        className="mx-auto max-w-md"
        tone="success"
        icon={<CheckCircle2 className="size-7" aria-hidden />}
        title={t("auth.setPassword.done.title")}
        body={t("auth.setPassword.done.body")}
        action={
          <Button asChild>
            <Link to="/login">{t("auth.login.title")}</Link>
          </Button>
        }
      />
    );
  }

  return (
    <div className="mx-auto flex max-w-md flex-col gap-6">
      <Card>
        <CardHeader>
          <CardTitle>{t("auth.setPassword.title")}</CardTitle>
        </CardHeader>
        <CardContent>
          <form onSubmit={onSubmit} className="flex flex-col gap-4">
            <div className="flex flex-col gap-2">
              <Label htmlFor="password">{t("auth.setPassword.password")}</Label>
              <Input
                id="password"
                type="password"
                autoComplete="new-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
              />
              <p className="text-xs text-text-muted">{t("auth.register.passwordHint")}</p>
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="confirm">{t("auth.setPassword.confirm")}</Label>
              <Input
                id="confirm"
                type="password"
                autoComplete="new-password"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                required
              />
            </div>
            {error ? <ErrorState title={error} className="min-h-0 p-2" /> : null}
            <Button type="submit" disabled={busy}>
              <KeyRound className="mr-2 size-4" aria-hidden />
              {t("auth.setPassword.submit")}
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
