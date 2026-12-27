/**
 * `/login/register` — account creation. Server contract: POST /register
 * {username, password}; username 3–16 chars [\w-], password ≥ 8 chars.
 * Success signs the user in (cookie session), shows the ONE-TIME account
 * recovery code (the server only stores its hash — losing it can make
 * recovery impossible), then continues to the rules page.
 */
import { useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router";
import { KeyRound, ShieldAlert, UserRoundPlus } from "lucide-react";
import { CopyValue } from "@/components/ui/copy-value";
import { ApiError } from "@/api";
import { useAuthStore } from "@/stores/auth";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ErrorState, LoadingState } from "@/components/ui/state";
import { useT } from "@/i18n";
import { TurnstileWidget } from "@/components/auth/TurnstileWidget";
import { useSiteConfig } from "@/lib/site-config";
import { useTurnstileSiteKey } from "@/hooks/use-turnstile-site-key";
import { NAME_PATTERN } from "@/lib/names";


export default function RegisterPage() {
  const t = useT();
  const navigate = useNavigate();
  const register = useAuthStore((s) => s.register);
  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  // A server without email asks for none.
  const asksEmail = useSiteConfig((s) => s.config.signupEmail);
  const configPending = useSiteConfig((s) => s.pending);
  const [agreed, setAgreed] = useState(false);
  const [ofAge, setOfAge] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [recoveryCode, setRecoveryCode] = useState<string | null>(null);
  // Human check (Turnstile) when the server has one; a token is single-use.
  const siteKey = useTurnstileSiteKey();
  const [humanToken, setHumanToken] = useState<string | null>(null);
  const [checkRun, setCheckRun] = useState(0);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (!NAME_PATTERN.test(username)) {
      setError(t("auth.register.invalidUsername"));
      return;
    }
    if (asksEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      setError(t("auth.register.invalidEmail"));
      return;
    }
    if (password.length < 8) {
      setError(t("auth.register.shortPassword"));
      return;
    }
    if (password !== confirm) {
      setError(t("auth.register.mismatch"));
      return;
    }
    if (!agreed) {
      setError(t("auth.register.agree.required"));
      return;
    }
    if (!ofAge) {
      setError(t("auth.register.age.required"));
      return;
    }
    if (siteKey && !humanToken) {
      setError(t("antibot.completeCheck"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const { recoveryCode: code } = await (humanToken
        ? register(username, password, email.trim(), { rulesAccepted: agreed, ageConfirmed: ofAge }, humanToken)
        : register(username, password, email.trim(), { rulesAccepted: agreed, ageConfirmed: ofAge }));
      if (code) {
        // Show the one-time recovery code before moving on — it is never
        // retrievable again (the server only stores a hash).
        setRecoveryCode(code);
      } else {
        navigate("/login/rules", { replace: true });
      }
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t("common.error.title"));
      if (siteKey) setCheckRun((run) => run + 1);
    } finally {
      setBusy(false);
    }
  }


  /* One-time recovery-code screen (replaces the form after signup). */
  if (recoveryCode) {
    return (
      <div className="mx-auto flex max-w-md flex-col gap-6">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <KeyRound className="size-5 text-primary" aria-hidden />
              {t("auth.register.recovery.title")}
            </CardTitle>
            <CardDescription>{t("auth.register.recovery.subtitle")}</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <CopyValue
              value={recoveryCode}
              label={t("auth.register.recovery.copy")}
              copiedMessage={t("auth.register.recovery.copied")}
              className="w-full rounded-lg border-border px-3 py-2.5 text-center font-mono text-lg font-semibold tracking-wider [&>span]:text-center"
            />
            <p className="flex items-start gap-2 rounded-lg bg-warning-bg px-3 py-2.5 text-sm">
              <ShieldAlert className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
              {t("auth.register.recovery.warning")}
            </p>
            <Button onClick={() => navigate("/login/rules", { replace: true })}>
              {t("auth.register.recovery.continue")}
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  if (configPending) return <LoadingState label={t("common.loading")} />;

  return (
    <div className="mx-auto flex max-w-md flex-col gap-6">
      <Card>
        <CardHeader>
          <CardTitle>{t("auth.register.title")}</CardTitle>
          <CardDescription>{t("app.tagline")}</CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={onSubmit} className="flex flex-col gap-4">
            <div className="flex flex-col gap-2">
              <Label htmlFor="username">{t("common.username")}</Label>
              <Input
                id="username"
                autoComplete="username"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                required
              />
              <p className="text-xs text-text-muted">{t("auth.register.usernameHint")}</p>
            </div>
            {asksEmail ? (
              <div className="flex flex-col gap-2">
                <Label htmlFor="email">{t("common.email")}</Label>
                <Input
                  id="email"
                  type="email"
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                />
                <p className="text-xs text-text-muted">{t("auth.register.emailHint")}</p>
              </div>
            ) : null}
            <div className="flex flex-col gap-2">
              <Label htmlFor="password">{t("common.password")}</Label>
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
              <Label htmlFor="confirm">{t("auth.register.confirm")}</Label>
              <Input
                id="confirm"
                type="password"
                autoComplete="new-password"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                required
              />
            </div>
            {/* Agreement wording from the original frontend; the rules link
                opens in a new tab so the filled form isn't lost. */}
            <div className="flex items-start gap-2">
              <Checkbox
                id="agree-rules"
                checked={agreed}
                onCheckedChange={(next) => setAgreed(next === true)}
                className="mt-0.5"
              />
              <Label htmlFor="agree-rules" className="inline-block text-sm font-normal leading-snug">
                <span>
                  {t("auth.register.agree.pre")}
                  <a
                    href="/login/rules"
                    target="_blank"
                    rel="noreferrer"
                    className="text-primary underline-offset-4 hover:underline"
                  >
                    {t("auth.register.agree.link")}
                  </a>
                  {t("auth.register.agree.post")}
                </span>
              </Label>
            </div>
            <div className="flex items-start gap-2">
              <Checkbox id="confirm-age" checked={ofAge} onCheckedChange={(next) => setOfAge(next === true)} className="mt-0.5" />
              <Label htmlFor="confirm-age" className="inline-block text-sm font-normal leading-snug">
                {t("auth.register.age")}
              </Label>
            </div>
            {siteKey ? (
              <TurnstileWidget siteKey={siteKey} onToken={setHumanToken} resetKey={checkRun} action="signup" />
            ) : null}
            {error ? <ErrorState title={error} className="min-h-0 p-2" /> : null}
            <Button type="submit" disabled={busy || !agreed || !ofAge}>
              <UserRoundPlus className="mr-2 size-4" aria-hidden />
              {t("auth.register.submit")}
            </Button>
            <div className="text-sm">
              <Link className="text-primary underline-offset-4 hover:underline" to="/login">
                {t("auth.register.haveAccount")}
              </Link>
            </div>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
