/**
 * Report flow: report a pixel's painter to the moderators.
 * Reason select (canonical BanReason set), notes (min 5 chars), OPTIONAL
 * evidence image (any image/*, 10 MB max) — when none is attached, a
 * grid-accurate snapshot of the area around the pixel is captured
 * automatically (the server always requires an image).
 */
import { useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { api, BAN_REASON_MESSAGES, type BanReason } from "@/api";
import { useAuthStore } from "@/stores/auth";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useMap } from "@/map";
import { captureAreaSnapshot } from "./report-snapshot";
import { useT } from "@/i18n";
import { useMapUi, type ReportTarget } from "./map-ui-store";

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

const REASONS = Object.keys(BAN_REASON_MESSAGES).filter(
  (reason): reason is BanReason => reason !== "ip-list",
);

export function ReportDialog() {
  const reportTarget = useMapUi((s) => s.reportTarget);
  const setReportTarget = useMapUi((s) => s.setReportTarget);
  const close = () => setReportTarget(null);

  return (
    <Dialog open={reportTarget != null} onOpenChange={(next) => !next && close()}>
      <DialogContent className="max-w-md">
        {/* The form state lives in ReportForm, inside the content that Radix
            unmounts on close: every report starts blank — no old reason,
            notes or evidence image (audit B-38). */}
        <ReportForm reportTarget={reportTarget} onClose={close} />
      </DialogContent>
    </Dialog>
  );
}

function ReportForm({ reportTarget, onClose: close }: { reportTarget: ReportTarget | null; onClose: () => void }) {
  const t = useT();
  const { map } = useMap();
  const user = useAuthStore((s) => s.user);
  const [reason, setReason] = useState<BanReason | "">("");
  const [notes, setNotes] = useState("");
  const [image, setImage] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const onPickImage = (file: File | null) => {
    setError(null);
    if (!file) {
      setImage(null);
      return;
    }
    if (!file.type.startsWith("image/") || file.size > MAX_IMAGE_BYTES) {
      setImage(null);
      setError(t("report.image.invalid"));
      return;
    }
    setImage(file);
  };

  const submit = async () => {
    if (!reportTarget || !reason || !user) return;
    const trimmed = notes.trim();
    if (trimmed.length < 5) {
      setError(t("report.notes.invalid"));
      return;
    }
    setBusy(true);
    setError(null);
    const { selection, painterId } = reportTarget;
    try {
      // The server always requires an image; when the player didn't attach
      // one, capture a grid-accurate snapshot of the area automatically.
      const evidence =
        image ?? (await captureAreaSnapshot(selection.globalX, selection.globalY));
      if (!evidence) {
        setError(t("report.snapshot.failed"));
        return;
      }
      await api.reportUser({
        reportedUserId: painterId,
        latitude: selection.lngLat.lat,
        longitude: selection.lngLat.lng,
        zoom: map?.getZoom() ?? 11,
        reason,
        notes: trimmed,
        image: evidence,
      });
      toast.success(t("report.success"));
      close();
    } catch {
      setError(t("report.error"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>{t("report.title")}</DialogTitle>
        <DialogDescription>
          {t("report.description")}
          {reportTarget?.painterName ? ` · ${reportTarget.painterName}` : ""}
        </DialogDescription>
      </DialogHeader>

      <div className="space-y-4">
        <div className="space-y-1.5">
          <Label htmlFor="report-reason">{t("common.reason")}</Label>
          <Select value={reason} onValueChange={(value) => setReason(value as BanReason)}>
            <SelectTrigger id="report-reason" aria-label={t("common.reason")}>
              <SelectValue placeholder={t("report.reason.placeholder")} />
            </SelectTrigger>
            <SelectContent>
              {REASONS.map((value) => (
                <SelectItem key={value} value={value}>
                  {BAN_REASON_MESSAGES[value]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="report-notes">{t("report.notes")}</Label>
          <Textarea
            id="report-notes"
            value={notes}
            onChange={(event) => setNotes(event.target.value)}
            placeholder={t("report.notes.placeholder")}
            rows={4}
            aria-invalid={error === t("report.notes.invalid")}
          />
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="report-image">{t("report.image")}</Label>
          <input
            id="report-image"
            type="file"
            accept="image/*"
            onChange={(event) => onPickImage(event.target.files?.[0] ?? null)}
            className="block w-full text-sm text-text-muted file:mr-3 file:rounded-md file:border file:border-border file:bg-surface-sunken file:px-3 file:py-1.5 file:text-sm file:text-text hover:file:bg-table-row-hover"
          />
          <p className="text-xs text-text-muted">{t("report.image.hint")}</p>
        </div>

        {error ? (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        ) : null}
      </div>

      <DialogFooter>
        <Button variant="outline" onClick={close} disabled={busy}>
          {t("common.cancel")}
        </Button>
        <Button onClick={submit} disabled={busy || !reason || notes.trim().length < 5}>
          {busy ? (
            <>
              <Loader2 className="size-4 animate-spin" aria-hidden />
              <span className="ml-1.5">{t("report.submitting")}</span>
            </>
          ) : (
            t("report.submit")
          )}
        </Button>
      </DialogFooter>
    </>
  );
}
