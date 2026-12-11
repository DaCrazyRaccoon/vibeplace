/**
 * `/join?invite=…` (also accepts `?code=…`) — accept an alliance invite.
 * Server contract: POST /alliance/join/:invite (auth required; the GET form
 * stays for legacy clients).
 */
import { useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { toast } from "sonner";
import { UsersRound } from "lucide-react";
import { api, ApiError } from "@/api";
import { useAuthStore, useAuthReady } from "@/stores/auth";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ErrorState, LoadingState } from "@/components/ui/state";
import { useT } from "@/i18n";

export default function JoinPage() {
  const t = useT();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const invite = searchParams.get("invite") ?? searchParams.get("code") ?? "";
  const ready = useAuthReady();
  const user = useAuthStore((s) => s.user);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const accept = () => {
    setBusy(true);
    setError(null);
    api
      .joinAlliance(invite)
      .then(() => {
        toast.success(t("join.success"));
        navigate("/", { replace: true });
      })
      .catch((e: unknown) => {
        // 410: the link ran out (its date or its uses); the server text says which.
        if (e instanceof ApiError && e.status === 410) setError(t(/expired/i.test(e.message) ? "join.error.expired" : "join.error.used"));
        else setError(e instanceof ApiError ? e.message : t("join.error"));
      })
      .finally(() => setBusy(false));
  };

  if (!ready) {
    return <LoadingState label={t("join.title")} />;
  }

  return (
    <div className="mx-auto flex max-w-md flex-col gap-6">
      <Card>
        <CardHeader>
          <div className="flex items-center gap-3">
            <div className="flex size-10 items-center justify-center rounded-lg bg-info-bg text-primary">
              <UsersRound className="size-5" aria-hidden />
            </div>
            <div>
              <CardTitle>{t("join.title")}</CardTitle>
              <CardDescription>
                {invite ? t("join.body") : t("join.missingInvite")}
              </CardDescription>
            </div>
          </div>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {error ? <ErrorState title={error} className="min-h-0 p-2" /> : null}
          {!invite ? (
            <Button asChild variant="outline">
              <Link to="/">{t("common.backToMap")}</Link>
            </Button>
          ) : !user ? (
            <>
              <p className="text-sm text-text-muted">{t("join.signedOut")}</p>
              <Button asChild>
                {/* The invite is encoded inside the return path too: "&" or "#"
                    in it must survive the sign-in (audit B-72). */}
                <Link to={`/login?r=${encodeURIComponent(`/join?invite=${encodeURIComponent(invite)}`)}`}>
                  {t("join.signIn")}
                </Link>
              </Button>
            </>
          ) : (
            <Button onClick={accept} disabled={busy}>
              {t("join.accept")}
            </Button>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
