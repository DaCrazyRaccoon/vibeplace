/**
 * Group F: "Remove form link" on the admin Users page. Shown only for an
 * account that staff linked from its link form (AdminUserDetail.form_linked).
 * Server contract: POST /admin/users/unlink-form { userId }.
 */
import { useState } from "react";
import { toast } from "sonner";
import { Unlink } from "lucide-react";
import { api, ApiError } from "@/api";
import type { AdminUserDetail } from "@/api/types";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useT } from "@/i18n";

export function FormLinkAction({
  user,
  disabled,
  onRemoved,
}: {
  user: Pick<AdminUserDetail, "id" | "name" | "form_linked">;
  disabled?: boolean;
  onRemoved: () => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!user.form_linked) return null;

  const remove = () => {
    setBusy(true);
    api
      .removeFormLink(user.id)
      .then(() => {
        toast.success(t("admin.users.formLink.removed"));
        setOpen(false);
        onRemoved();
      })
      .catch((e: unknown) => toast.error(e instanceof ApiError ? e.message : t("common.error.title")))
      .finally(() => setBusy(false));
  };

  return (
    <>
      <Button variant="outline" className="touch-manipulation select-none" onClick={() => setOpen(true)} disabled={disabled || busy}>
        <Unlink className="mr-2 size-4" aria-hidden />
        {t("admin.users.formLink.remove")}
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={(next) => !busy && setOpen(next)}
        destructive
        busy={busy}
        title={t("admin.users.formLink.confirm.title", { name: user.name })}
        description={t("admin.users.formLink.confirm.body")}
        confirmLabel={t("admin.users.formLink.remove")}
        onConfirm={remove}
      />
    </>
  );
}
