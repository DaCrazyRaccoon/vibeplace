/**
 * `/verify-email?token=…` — the landing page of the verification link sent
 * to a newly linked email address. Redeems the token (no sign-in required;
 * the token is the secret) and reports the result.
 */
import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { CheckCircle2, MailX } from "lucide-react";
import { api, ApiError } from "@/api";
import { StatusScreen } from "@/components/StatusScreen";
import { Button } from "@/components/ui/button";
import { LoadingState } from "@/components/ui/state";
import { useAuthStore } from "@/stores/auth";
import { useT } from "@/i18n";

export default function VerifyEmailPage() {
  const t = useT();
  const [params] = useSearchParams();
  const refresh = useAuthStore((s) => s.refresh);
  const token = params.get("token") ?? "";
  const [state, setState] = useState<"working" | "done" | "failed">(() => (token ? "working" : "failed"));
  const [message, setMessage] = useState(() => (token ? "" : t("verifyEmail.missingToken")));
  const started = useRef(false);

  useEffect(() => {
    // Strict-mode double-mount must not redeem (and then invalidate) twice.
    if (started.current || !token) return;
    started.current = true;
    api
      .verifyEmail(token)
      .then(async () => {
        setState("done");
        await refresh().catch(() => {});
      })
      .catch((e: unknown) => {
        setState("failed");
        setMessage(e instanceof ApiError ? e.message : t("common.error.title"));
      });
  }, [token, refresh, t]);

  if (state === "working") {
    return (
      <div className="flex min-h-[60dvh] items-center justify-center">
        <LoadingState label={t("verifyEmail.working")} />
      </div>
    );
  }

  return (
    <StatusScreen
      className="min-h-[60dvh] justify-center"
      tone={state === "done" ? "success" : "danger"}
      icon={state === "done" ? <CheckCircle2 className="size-7" aria-hidden /> : <MailX className="size-7" aria-hidden />}
      title={state === "done" ? t("verifyEmail.done.title") : t("verifyEmail.failed.title")}
      body={state === "done" ? t("verifyEmail.done.body") : message}
      action={
        <Button asChild>
          <Link to={state === "done" ? "/" : "/account"}>
            {state === "done" ? t("common.backToMap") : t("account.title")}
          </Link>
        </Button>
      }
    />
  );
}
