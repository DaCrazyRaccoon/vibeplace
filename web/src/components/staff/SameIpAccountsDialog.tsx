/**
 * Administration > Users: the accounts behind the "Same-IP accounts" count.
 * Server contract: GET /admin/users/same-ip?userId= (admins and the owner).
 * Names and standing only: the address itself is never sent.
 */
import { useCallback, useEffect, useState } from "react";
import { api } from "@/api";
import type { SameIpAccounts } from "@/api/types";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { ErrorState } from "@/components/ui/state";
import { AccountStandingBadge } from "@/components/ui/status-badge";
import { useT } from "@/i18n";

export function SameIpAccountsDialog({
  userId,
  userName,
  count,
  onOpenUser,
  onClose,
}: {
  userId: number;
  userName: string;
  /** The count the page already shows: the loading rows take its room. */
  count: number;
  onOpenUser: (id: number) => void;
  onClose: () => void;
}) {
  const t = useT();
  const [result, setResult] = useState<SameIpAccounts | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(() => {
    let live = true;
    api
      .getSameIpAccounts(userId)
      .then((answer) => {
        if (!live) return;
        setFailed(false);
        setResult(answer);
      })
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [userId]);

  useEffect(load, [load]);

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="break-words px-7 sm:pl-0">{t("admin.users.sameIp.title", { name: userName })}</DialogTitle>
          <DialogDescription>{t("admin.users.sameIp.hint")}</DialogDescription>
        </DialogHeader>
        {failed ? (
          <ErrorState title={t("admin.users.sameIp.error")} className="min-h-24" onRetry={load} />
        ) : !result ? (
          <div className="flex flex-col gap-2" aria-busy>
            {Array.from({ length: Math.min(Math.max(count, 1), 6) }, (_, i) => (
              <Skeleton key={i} className="h-[3.75rem] w-full" />
            ))}
          </div>
        ) : (
          <>
            <ul className="flex max-h-[60dvh] flex-col gap-2 overflow-y-auto overscroll-contain">
              {result.accounts.map((account) => (
                <li key={account.id}>
                  <button
                    type="button"
                    aria-label={t("admin.users.sameIp.open", { name: account.name })}
                    onClick={() => onOpenUser(account.id)}
                    className="flex min-h-[3.75rem] w-full touch-manipulation select-none items-center gap-3 rounded-lg border border-border p-2.5 text-left transition-colors duration-150 hover:bg-table-row-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary active:bg-table-row-hover"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block break-words text-sm font-medium">
                        {account.name} <span className="font-normal text-text-muted">#{account.id}</span>
                      </span>
                      <span className="block break-words text-xs text-text-muted">
                        {account.login_name !== account.name ? `${account.login_name} · ` : ""}
                        {t(`admin.users.sameIp.match.${account.match}`)}
                        {" · "}
                        <span className="tabular-nums">
                          {t("admin.users.sameIp.pixels", { count: account.pixels_painted.toLocaleString() })}
                        </span>
                      </span>
                    </span>
                    <span className="shrink-0">
                      <AccountStandingBadge banned={account.banned} timeoutUntil={account.timeout_until} />
                    </span>
                  </button>
                </li>
              ))}
            </ul>
            {result.total > result.accounts.length ? (
              <p className="text-xs text-text-muted">
                {t("admin.users.sameIp.more", {
                  shown: result.accounts.length.toLocaleString(),
                  total: result.total.toLocaleString(),
                })}
              </p>
            ) : null}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
