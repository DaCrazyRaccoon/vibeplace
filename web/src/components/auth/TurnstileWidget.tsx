/**
 * Cloudflare Turnstile human check. Most visitors pass without a click;
 * Cloudflare shows a checkbox only when it is unsure. `resetKey` changes
 * after a failed submit: a token is single-use, so the widget runs again.
 */
import { useEffect, useRef, useState } from "react";
import { loadTurnstile } from "@/lib/antibot";
import { useT } from "@/i18n";
import { useResolvedThemeOptional } from "@/lib/theme-context";

interface Props {
  siteKey: string;
  /** The current token, or null while there is none (expired, failed, reset). */
  onToken: (token: string | null) => void;
  /** Change it to run the check again (after a failed submit). */
  resetKey?: number;
  action?: string;
}

export function TurnstileWidget({ siteKey, onToken, resetKey = 0, action }: Props) {
  const t = useT();
  const container = useRef<HTMLDivElement>(null);
  const widgetId = useRef<string | null>(null);
  const onTokenRef = useRef(onToken);
  useEffect(() => {
    onTokenRef.current = onToken;
  });
  const [failed, setFailed] = useState(false);
  const resolvedTheme = useResolvedThemeOptional();

  useEffect(() => {
    let cancelled = false;
    loadTurnstile()
      .then((turnstile) => {
        if (cancelled || !container.current) return;
        setFailed(false);
        widgetId.current = turnstile.render(container.current, {
          sitekey: siteKey,
          theme: resolvedTheme === "dark" ? "dark" : "light",
          size: "flexible",
          ...(action ? { action } : {}),
          callback: (token) => onTokenRef.current(token),
          "expired-callback": () => onTokenRef.current(null),
          "error-callback": () => {
            onTokenRef.current(null);
            setFailed(true);
          },
        });
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
      if (widgetId.current && window.turnstile) window.turnstile.remove(widgetId.current);
      widgetId.current = null;
    };
  }, [siteKey, action, resolvedTheme]);

  useEffect(() => {
    if (resetKey === 0 || !widgetId.current || !window.turnstile) return;
    onTokenRef.current(null);
    window.turnstile.reset(widgetId.current);
  }, [resetKey]);

  return (
    <div className="flex flex-col gap-1">
      <div ref={container} data-testid="turnstile" className="min-h-[65px]" />
      {failed ? (
        <p role="alert" className="text-xs text-danger">
          {t("antibot.widgetFailed")}
        </p>
      ) : null}
    </div>
  );
}
