/**
 * The confirmation of Ignore, Timeout and Ban for a ticket, shared by the
 * moderation queue and the ticket browser. The button names what happens and
 * to how many, since other open reports can get the same decision.
 */
import { useState } from "react";
import { BAN_REASON_MESSAGES, type BanReason, type TicketResolution } from "@/api/types";
import { AlsoClose } from "@/components/staff/AlsoClose";
import { TicketCloseMessage } from "@/components/staff/TicketConversation";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useT } from "@/i18n";
import { BAN_REASONS, submitTicketResolution } from "@/lib/moderation";

export interface TicketDecision {
  ticketId: string;
  /** The reported player. */
  name: string;
  status: TicketResolution;
}

export function ResolveTicketDialog({ decision, onClose, onResolved }: { decision: TicketDecision | null; onClose: () => void; onResolved: () => void }) {
  const t = useT();
  // The last decision stays on screen while the dialog fades out.
  const [last, setLast] = useState<{ decision: TicketDecision; opened: number } | null>(null);
  const [message, setMessage] = useState("");
  const [banReason, setBanReason] = useState<BanReason>("griefing");
  const [also, setAlso] = useState<{ ids: string[]; players: number }>({ ids: [], players: 0 });
  const [busy, setBusy] = useState(false);
  if (decision && decision !== last?.decision) {
    setLast({ decision, opened: (last?.opened ?? 0) + 1 });
    setMessage("");
    setAlso({ ids: [], players: 0 });
  }
  if (!last) return null;
  const { ticketId, name, status } = last.decision;
  const count = 1 + (status === "ignore" ? also.ids.length : also.players);

  const confirm = () => {
    setBusy(true);
    void submitTicketResolution({
      ticketId,
      status,
      banReason,
      message,
      alsoClose: also.ids,
      t,
      onSuccess: () => {
        onClose();
        onResolved();
      },
    }).finally(() => setBusy(false));
  };

  return (
    <ConfirmDialog
      open={decision !== null}
      onOpenChange={(open) => !open && onClose()}
      destructive={status !== "ignore"}
      busy={busy}
      title={t(`moderation.resolve.confirm.${status}.title`, { name })}
      description={t(`moderation.resolve.confirm.${status}.body`)}
      confirmLabel={t(count > 1 ? `moderation.resolve.confirm.${status}.several` : `moderation.resolve.confirm.${status}.action`, { count })}
      onConfirm={confirm}
    >
      {status === "ban" ? (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="ban-reason">{t("moderation.resolve.banReason")}</Label>
          <Select value={banReason} onValueChange={(value) => setBanReason(value as BanReason)}>
            <SelectTrigger id="ban-reason" className="max-sm:!h-11">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {BAN_REASONS.map((value) => (
                <SelectItem key={value} value={value}>
                  {BAN_REASON_MESSAGES[value]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      ) : null}
      <AlsoClose key={last.opened} ticketId={ticketId} decision={status} value={also.ids} onChange={setAlso} />
      <TicketCloseMessage value={message} onChange={setMessage} />
    </ConfirmDialog>
  );
}
