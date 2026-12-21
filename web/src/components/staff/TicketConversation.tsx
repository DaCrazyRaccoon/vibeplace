/**
 * The conversation of a ticket for staff: messages to the player who made
 * the report (they arrive as a notification), the player's answers, and
 * notes only staff see. Closed until asked for, so the list stays short.
 */
import { useCallback, useEffect, useId, useState } from "react";
import { ChevronDown, Download, Hand, MessagesSquare, NotebookPen, Send } from "lucide-react";
import { toast } from "sonner";
import { api, ApiError } from "@/api";
import type { TicketClaimant, TicketThread } from "@/api/types";
import { TicketEvidenceView } from "@/components/TicketEvidenceView";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusBadge } from "@/components/ui/status-badge";
import { ErrorState } from "@/components/ui/state";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useT } from "@/i18n";
import { formatDateTime } from "@/lib/format-time";
import { onLive } from "@/lib/live";
import { saveText } from "@/lib/save-text";
import { useLatestRequest } from "@/lib/use-latest-request";
import { cn } from "@/lib/utils";
import { useAuthStore } from "@/stores/auth";

/** Longest message the server takes. */
export const TICKET_MESSAGE_MAX = 1000;

export interface TicketConversationProps {
  ticketId: string;
  /** The player who made the report. */
  reporterName: string;
  reportedName?: string;
  open: boolean;
  messageCount: number;
  waiting: boolean;
  claimedBy: TicketClaimant | null;
  /** Shows the screenshot and what was kept with the report too (a list without them). */
  withEvidence?: boolean;
  /** Without the claim button: a claim holds for every report about the player. */
  withoutClaim?: boolean;
  onChanged: () => void;
}

type Mode = "message" | "reported" | "note";

export function TicketConversation({
  ticketId,
  reporterName,
  reportedName,
  open: ticketOpen,
  messageCount,
  waiting,
  claimedBy,
  withEvidence = false,
  withoutClaim = false,
  onChanged,
}: TicketConversationProps) {
  const t = useT();
  const fieldId = useId();
  const myId = useAuthStore((s) => s.user?.id);
  const latest = useLatestRequest();
  const [shown, setShown] = useState(false);
  const [thread, setThread] = useState<TicketThread | null>(null);
  const [failed, setFailed] = useState(false);
  const [mode, setMode] = useState<Mode>("message");
  // One draft per reader: text for staff must not end up with a player.
  const [drafts, setDrafts] = useState<Record<Mode, string>>({ message: "", reported: "", note: "" });
  const body = drafts[mode];
  const setBody = (text: string) => setDrafts((current) => ({ ...current, [mode]: text }));
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    latest.run(
      api.getTicketThread(ticketId),
      (result) => {
        setThread(result);
        setFailed(false);
      },
      () => setFailed(true),
    );
  }, [latest, ticketId]);

  useEffect(() => {
    if (!shown) return;
    load();
    return onLive("ticket", load);
  }, [shown, load]);

  const run = (task: () => Promise<unknown>) => {
    setBusy(true);
    task()
      .then(onChanged)
      .catch((e: unknown) => toast.error(e instanceof ApiError ? e.message : t("tickets.chat.error")))
      .finally(() => setBusy(false));
  };

  const send = () =>
    run(async () => {
      const note = mode === "note";
      const { messages } = await api.sendTicketMessage(ticketId, { body: body.trim(), ...(note ? { note } : mode === "reported" ? { to: "reported" } : {}) });
      setThread((current) => (current ? { ...current, messages } : current));
      setBody("");
      toast.success(t(note ? "tickets.chat.noteSaved" : "tickets.chat.sent"));
    });

  const mine = claimedBy !== null && claimedBy.userId === myId;

  return (
    <div className="flex flex-col gap-3 border-t border-border pt-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="ghost" size="sm" className="max-sm:h-11" aria-expanded={shown} onClick={() => setShown((value) => !value)}>
          <MessagesSquare className="mr-1.5 size-4" aria-hidden />
          {t("tickets.chat.title")}
          {messageCount > 0 ? <span className="ml-1.5 tabular-nums text-text-muted">{messageCount}</span> : null}
          <ChevronDown className={cn("ml-1 size-4 transition-transform", shown && "rotate-180")} aria-hidden />
        </Button>
        {waiting ? <StatusBadge kind="info">{t("tickets.status.waiting")}</StatusBadge> : null}
        <span className="ml-auto flex items-center gap-2">
          {!withoutClaim && claimedBy && !mine ? <span className="text-xs text-text-muted [overflow-wrap:anywhere]">{t("tickets.claim.by", { name: claimedBy.name })}</span> : null}
          {!withoutClaim && ticketOpen && (claimedBy === null || mine) ? (
            <Button
              variant="outline"
              size="sm"
              className="max-sm:h-11"
              disabled={busy}
              onClick={() => run(() => api.claimTicket(ticketId, !mine))}
            >
              <Hand className="mr-1.5 size-4" aria-hidden />
              {t(mine ? "tickets.claim.release" : "tickets.claim")}
            </Button>
          ) : null}
        </span>
      </div>

      {!shown ? null : failed && thread === null ? (
        <ErrorState onRetry={load} />
      ) : thread === null ? (
        <Skeleton className="h-24 w-full" />
      ) : (
        <>
          {withEvidence && thread.imageUrl ? (
            <img
              src={thread.imageUrl}
              alt={t("moderation.ticket.evidence")}
              className="max-h-48 self-start rounded-md border border-border object-contain"
            />
          ) : null}
          {withEvidence && thread.evidence ? <TicketEvidenceView evidence={thread.evidence} currentName={reportedName} /> : null}

          {thread.messages.length > 0 ? (
            <ol className="max-h-80 space-y-2 overflow-y-auto overscroll-contain" aria-label={t("tickets.chat.title")}>
              {thread.messages.map((message) => (
                <li
                  key={message.id}
                  className={cn(
                    "rounded-lg border border-border px-3 py-2 text-sm",
                    message.kind === "player" && "bg-surface-sunken",
                    message.kind === "note" && "border-dashed",
                  )}
                >
                  <p className="flex flex-wrap items-center gap-x-2 text-xs text-text-muted">
                    <span className="font-medium text-text [overflow-wrap:anywhere]">{message.author.name}</span>
                    {message.kind === "player" ? null : (
                      <span>{t(message.kind === "note" ? "tickets.chat.note" : message.kind === "warning" ? "tickets.chat.warning" : "tickets.chat.staff")}</span>
                    )}
                    <time dateTime={message.createdAt} className="ml-auto tabular-nums">
                      {formatDateTime(new Date(message.createdAt))}
                    </time>
                  </p>
                  <p dir="auto" className="mt-1 whitespace-pre-wrap [overflow-wrap:anywhere]">
                    {message.body}
                  </p>
                </li>
              ))}
            </ol>
          ) : null}

          <form
            className="flex flex-col gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (body.trim() !== "" && !busy) send();
            }}
          >
            <ToggleGroup
              type="single"
              variant="outline"
              size="sm"
              value={mode}
              onValueChange={(value) => value && setMode(value as Mode)}
              aria-label={t("tickets.chat.kind")}
              className="self-start max-sm:w-full"
            >
              <ToggleGroupItem value="message" className="px-3 max-sm:h-11 max-sm:flex-auto max-sm:px-1.5 max-sm:text-xs">
                {t("tickets.chat.toPlayer")}
              </ToggleGroupItem>
              <ToggleGroupItem value="reported" className="px-3 max-sm:h-11 max-sm:flex-auto max-sm:px-1.5 max-sm:text-xs">
                {t("tickets.chat.toReported")}
              </ToggleGroupItem>
              <ToggleGroupItem value="note" className="px-3 max-sm:h-11 max-sm:flex-auto max-sm:px-1.5 max-sm:text-xs">
                {t("tickets.chat.note")}
              </ToggleGroupItem>
            </ToggleGroup>
            <Label htmlFor={fieldId} className="text-xs font-normal text-text-muted [overflow-wrap:anywhere]">
              {mode === "note" ? t("tickets.chat.noteHint") : mode === "reported" ? t("tickets.chat.reportedHint", { name: reportedName ?? "" }) : t("tickets.chat.playerHint", { name: reporterName })}
            </Label>
            <Textarea id={fieldId} value={body} maxLength={TICKET_MESSAGE_MAX} rows={3} onChange={(e) => setBody(e.target.value)} />
            <div className="flex flex-wrap justify-between gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="max-sm:h-11"
                disabled={busy}
                onClick={() => {
                  setBusy(true);
                  api
                    .getTicketTranscript(ticketId)
                    .then(({ name, text }) => saveText(name, text))
                    .catch((e: unknown) => toast.error(e instanceof ApiError ? e.message : t("tickets.chat.error")))
                    .finally(() => setBusy(false));
                }}
              >
                <Download className="mr-1.5 size-4" aria-hidden />
                {t("tickets.transcript")}
              </Button>
              <Button type="submit" size="sm" className="max-sm:h-11" disabled={busy || body.trim() === ""}>
                {mode === "note" ? <NotebookPen className="mr-1.5 size-4" aria-hidden /> : <Send className="mr-1.5 size-4" aria-hidden />}
                {t(mode === "note" ? "tickets.chat.saveNote" : "tickets.chat.send")}
              </Button>
            </div>
          </form>
        </>
      )}
    </div>
  );
}

/** The optional message that goes to the reporter when a ticket is closed. */
export function TicketCloseMessage({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const t = useT();
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{t("tickets.close.message")}</Label>
      <Textarea id={id} value={value} maxLength={TICKET_MESSAGE_MAX} rows={3} onChange={(e) => onChange(e.target.value)} />
    </div>
  );
}
