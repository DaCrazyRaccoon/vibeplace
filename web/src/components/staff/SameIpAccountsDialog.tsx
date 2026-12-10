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
import { AccountRow } from "./AccountRow";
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
                  <AccountRow account={account} detail={t(`admin.users.sameIp.match.${account.match}`)} onOpen={onOpenUser} />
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
