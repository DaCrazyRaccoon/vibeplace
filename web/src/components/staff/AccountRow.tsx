/**
 * One account in a staff list (name search, same-IP accounts): the whole row
 * opens the account.
 */
import { AccountStandingBadge } from "@/components/ui/status-badge";
import { useT } from "@/i18n";

export function AccountRow({
  account,
  detail,
  onOpen,
}: {
  account: { id: number; name: string; login_name: string; banned: boolean; timeout_until: string | null; pixels_painted: number };
  /** Extra text between the login name and the pixel count. */
  detail?: string;
  onOpen: (id: number) => void;
}) {
  const t = useT();
  return (
    <button
      type="button"
      aria-label={t("admin.users.sameIp.open", { name: account.name })}
      onClick={() => onOpen(account.id)}
      className="flex min-h-[3.75rem] w-full touch-manipulation select-none items-center gap-3 rounded-lg border border-border p-2.5 text-left transition-colors duration-150 hover:bg-table-row-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary active:bg-table-row-hover"
    >
      <span className="min-w-0 flex-1">
        <span className="block break-words text-sm font-medium">
          {account.name} <span className="font-normal text-text-muted">#{account.id}</span>
        </span>
        <span className="block break-words text-xs text-text-muted">
          {account.login_name !== account.name ? `${account.login_name} · ` : ""}
          {detail ? `${detail} · ` : ""}
          <span className="tabular-nums">{t("admin.users.sameIp.pixels", { count: account.pixels_painted.toLocaleString() })}</span>
        </span>
      </span>
      <span className="shrink-0">
        <AccountStandingBadge banned={account.banned} timeoutUntil={account.timeout_until} />
      </span>
    </button>
  );
}
