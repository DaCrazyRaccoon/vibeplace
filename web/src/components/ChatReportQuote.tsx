/**
 * The alliance chat message a report is about, for the staff ticket views:
 * who is reported is on the ticket; this shows the text as it was when it
 * was reported (the server keeps a copy with the report, so a deleted
 * message stays readable), its id, the alliance and the reporter's note.
 */
import { Link } from "react-router";
import { MessageSquareText } from "lucide-react";
import type { ChatReportContext } from "@/api";
import { alliancePagePath } from "@/game/alliance";
import { useT } from "@/i18n";
import { cn } from "@/lib/utils";

export function ChatReportQuote({ chat, className }: { chat: ChatReportContext; className?: string }) {
  const t = useT();
  return (
    <figure data-testid="chat-report" className={cn("rounded-lg border border-border bg-surface-sunken px-3 py-2 text-sm", className)}>
      <figcaption className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-text-muted">
        <span className="inline-flex items-center gap-1 font-semibold text-text">
          <MessageSquareText className="size-3.5" aria-hidden />
          {t("moderation.ticket.chat")}
        </span>
        <Link to={alliancePagePath(chat.allianceId)} dir="auto" className="text-primary underline-offset-4 [overflow-wrap:anywhere] hover:underline">
          {t("moderation.ticket.chat.where", { id: chat.messageId, alliance: chat.allianceName, allianceId: chat.allianceId })}
        </Link>
      </figcaption>
      <blockquote dir="auto" className="mt-1 whitespace-pre-wrap border-l-2 border-border pl-2 [overflow-wrap:anywhere]">
        {chat.body}
      </blockquote>
      {chat.notes ? (
        <p dir="auto" className="mt-2 whitespace-pre-wrap [overflow-wrap:anywhere]">
          <span className="text-xs font-semibold text-text-muted">{t("moderation.ticket.chat.notes")}: </span>
          {chat.notes}
        </p>
      ) : null}
    </figure>
  );
}
