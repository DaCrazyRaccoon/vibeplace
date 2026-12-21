/**
 * Select area: "Ask staff to restore" files a restore request (server
 * services/restore-request.ts). The player picks a recent day the area looked
 * right; staff see the area as that day's archive picture shows it and paint
 * it back, or leave it.
 */
import { useEffect, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { api, ApiError, type ArchiveSnapshot, RESTORE_REQUEST_MAX_DAYS } from "@/api";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import type { MeasuredRect } from "@/lib/showcase";
import { useT } from "@/i18n";

const NOTES_MAX = 500;
const FIELD =
  "h-9 w-full min-w-0 rounded-md border border-border bg-surface px-2 text-base text-text focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 max-sm:h-11";

/** Snapshots of the last RESTORE_REQUEST_MAX_DAYS days, newest first. */
export function recentSnapshots(snapshots: ArchiveSnapshot[], now = Date.now()): ArchiveSnapshot[] {
  const oldest = now - RESTORE_REQUEST_MAX_DAYS * 24 * 60 * 60_000;
  return snapshots.filter((s) => Date.parse(s.takenAt) >= oldest).sort((a, b) => b.takenAt.localeCompare(a.takenAt));
}

function RestoreRequestForm({ rect, onDone }: { rect: MeasuredRect; onDone: () => void }) {
  const t = useT();
  const [days, setDays] = useState<ArchiveSnapshot[] | null>(null);
  const [snapshotId, setSnapshotId] = useState("");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let stale = false;
    api
      .getArchiveSnapshots()
      .then(({ snapshots }) => {
        if (stale) return;
        const recent = recentSnapshots(snapshots);
        setDays(recent);
        // The day before the newest picture: griefing is usually the latest change.
        setSnapshotId(recent[1]?.id ?? recent[0]?.id ?? "");
      })
      .catch(() => {
        if (!stale) setDays([]);
      });
    return () => {
      stale = true;
    };
  }, []);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!snapshotId) return;
    setBusy(true);
    api
      .fileRestoreRequest({ x0: rect.x0, y0: rect.y0, x1: rect.x0 + rect.width - 1, y1: rect.y0 + rect.height - 1, snapshotId, notes })
      .then(() => {
        toast.success(t("restoreRequest.sent"));
        onDone();
      })
      .catch((e: unknown) => toast.error(e instanceof ApiError ? e.message : t("common.error.title")))
      .finally(() => setBusy(false));
  };

  const dayName = (s: ArchiveSnapshot) => new Date(s.takenAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

  return (
    <form onSubmit={submit} className="space-y-4">
      <DialogHeader>
        <DialogTitle>{t("restoreRequest.title")}</DialogTitle>
        <DialogDescription>{t("restoreRequest.body", { width: rect.width, height: rect.height })}</DialogDescription>
      </DialogHeader>
      <div className="space-y-1">
        <Label htmlFor="restore-request-day">{t("restoreRequest.day")}</Label>
        {days === null ? (
          <Skeleton className="h-9 w-full max-sm:h-11" />
        ) : days.length === 0 ? (
          <p className="text-sm text-text-muted">{t("restoreRequest.noDays")}</p>
        ) : (
          <select id="restore-request-day" className={FIELD} value={snapshotId} onChange={(e) => setSnapshotId(e.target.value)}>
            {days.map((s) => (
              <option key={s.id} value={s.id}>
                {dayName(s)}
              </option>
            ))}
          </select>
        )}
      </div>
      <div className="space-y-1">
        <Label htmlFor="restore-request-notes">{t("restoreRequest.notes")}</Label>
        <Textarea
          id="restore-request-notes"
          value={notes}
          maxLength={NOTES_MAX}
          rows={3}
          onChange={(e) => setNotes(e.target.value)}
          className="max-sm:text-base"
        />
      </div>
      <DialogFooter>
        <Button type="submit" className="touch-manipulation select-none max-sm:h-11" disabled={busy || !snapshotId}>
          {t("restoreRequest.send")}
        </Button>
      </DialogFooter>
    </form>
  );
}

/** The "Ask staff to restore" dialog; the "Use area" menu of the select area panel opens it. */
export function RestoreRequestDialog({
  rect,
  open,
  onOpenChange,
  onCloseAutoFocus,
}: {
  rect: MeasuredRect;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCloseAutoFocus?: (event: Event) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85dvh] max-w-md overflow-y-auto" onCloseAutoFocus={onCloseAutoFocus}>
        {open ? <RestoreRequestForm rect={rect} onDone={() => onOpenChange(false)} /> : null}
      </DialogContent>
    </Dialog>
  );
}
