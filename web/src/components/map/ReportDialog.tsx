/**
 * Report flow: report a pixel's painter to the moderators.
 * Reason select (canonical BanReason set), notes (min 5 chars), OPTIONAL
 * evidence image (any image/*, 10 MB max) — when none is attached, a
 * grid-accurate snapshot of the area around the pixel is captured
 * automatically (the server always requires an image).
 *
 * The same dialog reports an alliance chat message (opened from the chat):
 * the message is shown, the notes are optional and there is no image, as the
 * server keeps the text with the report.
 */
import { useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { api, ApiError, BAN_REASON_MESSAGES, type BanReason } from "@/api";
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
import { useMapUi, type ChatReportTarget, type ReportTarget } from "./map-ui-store";
import type { TranslationKey } from "@/i18n";

/** Server limit (services/alliance-social.ts CHAT_REPORT_NOTES_MAX). */
const CHAT_NOTES_MAX = 500;

function chatReportErrorKey(error: unknown): TranslationKey {
  if (!(error instanceof ApiError)) return "report.error";
  if (error.status === 404) return "report.chat.error.gone";
  if (error.status === 429) return "report.chat.error.limit";
  if (error.status === 409) return "report.chat.error.open";
  return "report.error";
}

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

const REASONS = Object.keys(BAN_REASON_MESSAGES).filter(
  (reason): reason is BanReason => reason !== "ip-list",
);

export function ReportDialog() {
  const reportTarget = useMapUi((s) => s.reportTarget);
  const setReportTarget = useMapUi((s) => s.setReportTarget);
  const chatTarget = useMapUi((s) => s.chatReportTarget);
  const setChatReportTarget = useMapUi((s) => s.setChatReportTarget);
  const close = () => {
    setReportTarget(null);
    setChatReportTarget(null);
  };

  return (
    <Dialog open={reportTarget != null || chatTarget != null} onOpenChange={(next) => !next && close()}>
      <DialogContent className="max-w-md">
        {/* The form state lives in ReportForm, inside the content that Radix
            unmounts on close: every report starts blank — no old reason,
            notes or evidence image (audit B-38). */}
        <ReportForm reportTarget={reportTarget} chat={chatTarget} onClose={close} />
      </DialogContent>
    </Dialog>
  );
}

function ReportForm({
  reportTarget,
  chat: chatTarget,
  onClose: close,
}: {
  reportTarget: ReportTarget | null;
  chat: ChatReportTarget | null;
  onClose: () => void;
}) {
  const t = useT();
  const { map } = useMap();
  const user = useAuthStore((s) => s.user);
  const [reason, setReason] = useState<BanReason | "">("");
  const [notes, setNotes] = useState("");
  const [image, setImage] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Kept while the dialog closes: the store's target is gone by then.
  const [chat] = useState(chatTarget);

  const submitChat = async () => {
    if (!chat || !reason || !user) return;
    setBusy(true);
    setError(null);
    try {
      const trimmed = notes.trim();
      await api.reportAllianceChatMessage(chat.messageId, { reason, ...(trimmed ? { notes: trimmed } : {}) });
      toast.success(t("report.success"));
      chat.onReported();
      close();
    } catch (e) {
      // Reported before, from another tab or device: the chat shows it now.
      if (e instanceof ApiError && e.status === 409 && e.message === "You already reported this message") {
        chat.onReported();
        close();
        return;
      }
      setError(t(chatReportErrorKey(e)));
    } finally {
      setBusy(false);
    }
  };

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
        <DialogTitle>{t(chat ? "report.chat.title" : "report.title")}</DialogTitle>
        <DialogDescription>
          {chat ? (
            t("report.chat.description")
          ) : (
            <>
              {t("report.description")}
              {reportTarget?.painterName ? ` · ${reportTarget.painterName}` : ""}
            </>
          )}
        </DialogDescription>
      </DialogHeader>

      <div className="space-y-4">
        {chat ? (
          <figure className="rounded-lg border border-border bg-surface-sunken px-3 py-2 text-sm">
            <figcaption dir="auto" className="text-xs font-semibold text-text-muted [overflow-wrap:anywhere]">
              {t("report.chat.message", { name: chat.authorName })}
            </figcaption>
            <blockquote dir="auto" className="max-h-32 overflow-y-auto whitespace-pre-wrap [overflow-wrap:anywhere]">
              {chat.body}
            </blockquote>
          </figure>
        ) : null}

        <div className="space-y-1.5">
          <Label htmlFor="report-reason">{t("common.reason")}</Label>
          <Select value={reason} onValueChange={(value) => setReason(value as BanReason)}>
            <SelectTrigger id="report-reason" aria-label={t("common.reason")} className="max-sm:h-11">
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
          <Label htmlFor="report-notes">{t(chat ? "report.chat.notes" : "report.notes")}</Label>
          <Textarea
            id="report-notes"
            value={notes}
            onChange={(event) => setNotes(event.target.value)}
            placeholder={t(chat ? "report.chat.notes.placeholder" : "report.notes.placeholder")}
            rows={chat ? 3 : 4}
            maxLength={chat ? CHAT_NOTES_MAX : undefined}
            aria-invalid={error === t("report.notes.invalid")}
          />
        </div>

        {chat ? null : (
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
        )}

        {error ? (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        ) : null}
      </div>

      <DialogFooter>
        <Button variant="outline" className="max-sm:h-11" onClick={close} disabled={busy}>
          {t("common.cancel")}
        </Button>
        <Button className="max-sm:h-11" onClick={chat ? submitChat : submit} disabled={busy || !reason || (!chat && notes.trim().length < 5)}>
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
