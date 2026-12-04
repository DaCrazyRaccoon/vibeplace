/**
 * `/login/reset` — request a password reset. Server contract:
 * POST /auth/request-password-reset {email} → always {success:true} for
 * unknown or unverified addresses (no enumeration). The server sends the
 * link to the verified address when it can send email, otherwise by Discord
 * DM when a Discord account is linked (backend B-12).
 */
import { useState, type FormEvent } from "react";
import { Link } from "react-router";
import { KeyRound, MailCheck } from "lucide-react";
import { api, ApiError } from "@/api";
import { StatusScreen } from "@/components/StatusScreen";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ErrorState } from "@/components/ui/state";
import { useT } from "@/i18n";

export default function ResetPage() {
  const t = useT();
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.requestPasswordReset({ email: email.trim() });
      setSent(true);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t("common.error.title"));
    } finally {
      setBusy(false);
    }
  }

  if (sent) {
    return (
      <StatusScreen
        className="mx-auto max-w-md"
        tone="success"
        icon={<MailCheck className="size-7" aria-hidden />}
        title={t("auth.reset.sent.title")}
        body={t("auth.reset.sent.body")}
        action={
          <Button asChild variant="outline">
            <Link to="/login">{t("auth.reset.backToLogin")}</Link>
          </Button>
        }
      />
    );
  }

  return (
    <div className="mx-auto flex max-w-md flex-col gap-6">
      <Card>
        <CardHeader>
          <CardTitle>{t("auth.reset.title")}</CardTitle>
          <CardDescription>{t("auth.reset.body")}</CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={onSubmit} className="flex flex-col gap-4">
            <div className="flex flex-col gap-2">
              <Label htmlFor="reset-email">{t("common.email")}</Label>
              <Input
                id="reset-email"
                type="email"
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
              />
            </div>
            {error ? <ErrorState title={error} className="min-h-0 p-2" /> : null}
            <Button type="submit" disabled={busy}>
              <KeyRound className="mr-2 size-4" aria-hidden />
              {t("auth.reset.submit")}
            </Button>
            <div className="text-sm">
              <Link className="text-text-muted underline-offset-4 hover:underline" to="/login">
                {t("auth.reset.backToLogin")}
              </Link>
            </div>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
