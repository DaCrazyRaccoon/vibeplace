/**
 * Lets one account paint through a VPN, for players whose provider blocks the
 * site. Server contract: POST /admin/users/set-vpn-allowed { userId, allowed }.
 */
import { useId, useState } from "react";
import { toast } from "sonner";
import { api, ApiError } from "@/api";
import type { AdminUserDetail } from "@/api/types";
import { Switch } from "@/components/ui/switch";
import { useT } from "@/i18n";

export function VpnAllowSwitch({
  user,
  disabled,
  onChanged,
}: {
  user: Pick<AdminUserDetail, "id" | "vpn_allowed">;
  disabled?: boolean;
  onChanged: () => void;
}) {
  const t = useT();
  const id = useId();
  const [pending, setPending] = useState<boolean | null>(null);

  const change = (allowed: boolean) => {
    setPending(allowed);
    api
      .setAdminUserVpnAllowed(user.id, allowed)
      .then(() => {
        toast.success(t(allowed ? "admin.users.vpn.on" : "admin.users.vpn.off"));
        onChanged();
      })
      .catch((e: unknown) => {
        setPending(null);
        toast.error(e instanceof ApiError ? e.message : t("common.error.title"));
      });
  };

  // The choice stays shown until the account is read again.
  const checked = pending ?? user.vpn_allowed ?? false;
  const saving = pending !== null && pending !== (user.vpn_allowed ?? false);

  return (
    <label htmlFor={id} className="flex min-h-11 cursor-pointer items-center justify-between gap-4 border-t border-border pt-4">
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="text-sm font-medium">{t("admin.users.vpn.label")}</span>
        <span id={`${id}-hint`} className="text-xs text-text-muted">{t("admin.users.vpn.hint")}</span>
      </span>
      <Switch id={id} aria-describedby={`${id}-hint`} checked={checked} disabled={disabled || saving} onCheckedChange={change} />
    </label>
  );
}
