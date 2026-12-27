/** Account settings: what other players see of this account. */
import { useState } from "react";
import { toast } from "sonner";
import { Users } from "lucide-react";
import { api, ApiError, type MeProfile, type SocialSettings } from "@/api";
import { Card, CardContent } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { useT } from "@/i18n";
import { useAuthStore } from "@/stores/auth";

export function FriendsPrivacy({ user }: { user: MeProfile }) {
  const t = useT();
  const patchUser = useAuthStore((s) => s.patchUser);
  const [busy, setBusy] = useState(false);
  const social = user.social;
  if (!social) return null;

  // The switch shows the new state at once; a refused change puts it back.
  const change = (field: keyof SocialSettings, value: boolean) => {
    setBusy(true);
    patchUser({ social: { ...social, [field]: value } });
    api
      .setSocialSettings({ [field]: value })
      .then((result) => patchUser({ social: result.social }))
      .catch((e: unknown) => {
        patchUser({ social });
        toast.error(e instanceof ApiError ? e.message : t("common.error.title"));
      })
      .finally(() => setBusy(false));
  };

  const rows: Array<{ field: keyof SocialSettings; label: string; hint: string }> = [
    { field: "showOnline", label: t("friends.privacy.showOnline"), hint: t("friends.privacy.showOnline.hint") },
    { field: "allowFriendRequests", label: t("friends.privacy.allowRequests"), hint: t("friends.privacy.allowRequests.hint") },
    ...(user.discordUserId
      ? [{ field: "showDiscord" as const, label: t("friends.privacy.showDiscord"), hint: t("friends.privacy.showDiscord.hint") }]
      : []),
  ];

  return (
    <Card>
      <CardContent className="space-y-2">
        <h2 className="flex items-center gap-2 pb-2 text-base font-semibold leading-none">
          <Users className="size-4 text-primary" aria-hidden />
          {t("friends.privacy.title")}
        </h2>
        {rows.map((row) => (
          <div key={row.field}>
            <label htmlFor={`friends-privacy-${row.field}`} className="flex min-h-11 cursor-pointer items-center justify-between gap-3 text-sm">
              {row.label}
              <Switch
                id={`friends-privacy-${row.field}`}
                checked={social[row.field] !== false}
                disabled={busy}
                onCheckedChange={(value) => change(row.field, value)}
              />
            </label>
            <p className="text-sm text-text-muted">{row.hint}</p>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
