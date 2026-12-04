/**
 * `/login` — sign-in landing. Functional against the api adapter:
 * real backend via cookie session; mock adapter ships seeded dev accounts
 * (the switcher below) for the demo.
 */
import { useState, type FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { LogIn, UserRound } from "lucide-react";
import { API_MODE, ApiError } from "@/api";
import { useAuthStore } from "@/stores/auth";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ErrorState } from "@/components/ui/state";
import { useT } from "@/i18n";
import { TurnstileWidget } from "@/components/auth/TurnstileWidget";
import { useTurnstileSiteKey } from "@/hooks/use-turnstile-site-key";

/**
 * Only a same-origin path may be a return target (audit BUG-6). The URL
 * parser decides (audit B-70): a regex let "/<tab>/evil.example" through,
 * and the navigation then threw after a successful sign-in.
 */
function safeReturnTo(requested: string | null): string {
  if (!requested || !requested.startsWith("/")) return "/";
  try {
    const origin = window.location.origin;
    const url = new URL(requested, origin);
    if (url.origin !== origin) return "/";
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return "/";
  }
}

const DEV_ACCOUNTS = [
  { username: "demo", note: "player · droplets/colors/flags/Owls" },
  { username: "moderator", note: "moderation workspace" },
  { username: "admin", note: "admin area" },
  { username: "timeout", note: "active timeout (paint → 451)" },
  // The mock follows the server: banned players sign in and can appeal (T-18).
  { username: "griefer", note: "banned (can sign in; paint → 451)" },
] as const;

export default function LoginPage() {
  const t = useT();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const login = useAuthStore((s) => s.login);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Human check (Turnstile) when the server has one; a token is single-use.
  const siteKey = useTurnstileSiteKey();
  const [humanToken, setHumanToken] = useState<string | null>(null);
  const [checkRun, setCheckRun] = useState(0);

  // "//host", "/\host", "/<tab>/host" and absolute URLs fall back to the map.
  const returnTo = safeReturnTo(searchParams.get("r"));

  async function doLogin(name: string, pass: string) {
    if (siteKey && !humanToken) {
      setError(t("antibot.completeCheck"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await (humanToken ? login(name, pass, humanToken) : login(name, pass));
      navigate(returnTo, { replace: true });
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t("common.error.title"));
      if (siteKey) setCheckRun((run) => run + 1);
    } finally {
      setBusy(false);
    }
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    void doLogin(username, password);
  }

  return (
    <div className="mx-auto flex max-w-md flex-col gap-6">
      <Card>
        <CardHeader>
          <CardTitle>{t("auth.login.title")}</CardTitle>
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
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="password">{t("common.password")}</Label>
              <Input
                id="password"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
              />
            </div>
            {siteKey ? (
              <TurnstileWidget siteKey={siteKey} onToken={setHumanToken} resetKey={checkRun} action="login" />
            ) : null}
            {error ? <ErrorState title={error} className="min-h-0 p-2" /> : null}
            <Button type="submit" disabled={busy}>
              <LogIn className="mr-2 size-4" aria-hidden />
              {t("auth.login.title")}
            </Button>
            <div className="flex justify-between text-sm">
              <Link className="text-primary underline-offset-4 hover:underline" to="/login/register">
                {t("auth.register.title")}
              </Link>
              <Link className="text-text-muted underline-offset-4 hover:underline" to="/login/reset">
                {t("auth.login.forgot")}
              </Link>
            </div>
          </form>
        </CardContent>
      </Card>

      {API_MODE === "mock" ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Dev accounts (mock adapter)</CardTitle>
            <CardDescription>One-click sign-in. Any password works in mock mode.</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-2">
            {DEV_ACCOUNTS.map((account) => (
              <button
                key={account.username}
                type="button"
                disabled={busy}
                onClick={() => void doLogin(account.username, "dev")}
                className="flex items-center gap-3 rounded-lg border border-border bg-surface-raised p-3 text-left transition-colors hover:bg-surface-sunken disabled:opacity-50"
              >
                <UserRound className="size-5 text-text-muted" aria-hidden />
                <span className="flex flex-col">
                  <span className="text-sm font-medium">{account.username}</span>
                  <span className="text-xs text-text-muted">{account.note}</span>
                </span>
              </button>
            ))}
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
