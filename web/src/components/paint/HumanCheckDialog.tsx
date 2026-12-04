/**
 * The paint step-up (anti-bot): the server asked this account for a human
 * check before more paints. A passed check lets the account paint for a
 * while; the queued pixels stay and are sent again by `onVerified`.
 */
import { useState } from "react";
import { Loader2, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { api, ApiError } from "@/api";
import { TurnstileWidget } from "@/components/auth/TurnstileWidget";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useT } from "@/i18n";

interface Props {
  /** The Turnstile site key; null = closed. */
  siteKey: string | null;
  onClose: () => void;
  onVerified: () => void;
}

export function HumanCheckDialog({ siteKey, onClose, onVerified }: Props) {
  const t = useT();
  const [checkRun, setCheckRun] = useState(0);
  const [busy, setBusy] = useState(false);

  const onToken = (token: string | null) => {
    if (!token || busy) return;
    setBusy(true);
    api
      .verifyHuman(token)
      // No toast here: the resent paint shows its own ("Painted N px!").
      .then(() => onVerified())
      .catch((error: unknown) => {
        toast.error(error instanceof ApiError ? error.message : t("common.error.title"));
        setCheckRun((run) => run + 1);
      })
      .finally(() => setBusy(false));
  };

  return (
    <Dialog open={siteKey != null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ShieldCheck className="size-5 text-primary" aria-hidden />
            {t("antibot.stepUp.title")}
          </DialogTitle>
          <DialogDescription>{t("antibot.stepUp.body")}</DialogDescription>
        </DialogHeader>
        <p className="text-sm text-text-muted">{t("antibot.stepUp.keep")}</p>
        {siteKey ? (
          <TurnstileWidget siteKey={siteKey} onToken={onToken} resetKey={checkRun} action="paint" />
        ) : null}
        {busy ? (
          <p role="status" className="flex items-center gap-2 text-sm text-text-muted">
            <Loader2 className="size-4 animate-spin" aria-hidden />
            {t("antibot.stepUp.checking")}
          </p>
        ) : null}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {t("common.cancel")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
