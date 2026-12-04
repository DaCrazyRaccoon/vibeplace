/**
 * `/login/discord` — where the backend's Discord OAuth callback lands
 * (backend `src/routes/discord.ts`: a redirect to `/login/discord`, with
 * `?error=…` when the link failed). The page refreshes /me so the account
 * page shows the new link at once, reports the result in a toast and moves
 * on to /account (audit B-37). The path stays as it is for legacy clients.
 */
import { useEffect, useRef } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { toast } from "sonner";
import { LoadingState } from "@/components/ui/state";
import { useAuthStore } from "@/stores/auth";
import { useT } from "@/i18n";

/** The server's error text is shown after our own prefix, never longer than this. */
const MAX_ERROR_LENGTH = 200;

export default function DiscordLinkPage() {
  const t = useT();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const refresh = useAuthStore((s) => s.refresh);
  const error = searchParams.get("error");
  // One OAuth return is handled once, even if the page re-renders.
  const handled = useRef(false);

  useEffect(() => {
    if (handled.current) return;
    handled.current = true;
    void refresh()
      .catch(() => null)
      .then((user) => {
        if (error) {
          toast.error(t("account.discord.linkFailed", { error: error.slice(0, MAX_ERROR_LENGTH) }));
        } else if (user?.discordUserId) {
          // Only a profile that really shows the link earns the success toast
          // (the legacy GET /discord/unlink also redirects here).
          toast.success(t("account.discord.linked"));
        }
        navigate("/account", { replace: true });
      });
  }, [error, navigate, refresh, t]);

  return <LoadingState label={t("account.discord.finishing")} />;
}
