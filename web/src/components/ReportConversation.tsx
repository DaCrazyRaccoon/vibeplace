/** What staff wrote about the player's own report, and the player's answers. */
import { useId, useState } from "react";
import { MessageSquarePlus, Send } from "lucide-react";
import { toast } from "sonner";
import { api, ApiError, type MyReport } from "@/api";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useT } from "@/i18n";
import { formatDateTime } from "@/lib/format-time";
import { cn } from "@/lib/utils";

/** Longest message the server takes. */
const MESSAGE_MAX = 1000;

export function ReportConversation({ report, onSent }: { report: MyReport; onSent: () => void }) {
  const t = useT();
  const fieldId = useId();
  const [writing, setWriting] = useState(false);
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const answering = report.messages.some((message) => message.from === "staff");
  if (report.messages.length === 0 && !report.canAnswer) return null;

  const send = () => {
    setBusy(true);
    api
      .answerReport(report.id, body.trim())
      .then(() => {
        setBody("");
        setWriting(false);
        toast.success(t("reports.chat.sent"));
        onSent();
      })
      .catch((e: unknown) => toast.error(e instanceof ApiError ? e.message : t("reports.chat.error")))
      .finally(() => setBusy(false));
  };

  return (
    <div className="flex w-full flex-col gap-2">
      {report.messages.length > 0 ? (
        <ol className="space-y-2" aria-label={t("reports.chat.title")}>
          {report.messages.map((message) => (
            <li
              key={message.id}
              className={cn("rounded-lg border border-border px-3 py-2 text-sm", message.from === "staff" ? "bg-surface-sunken" : "ml-6")}
            >
              <p className="flex flex-wrap items-center justify-between gap-x-2 text-xs text-text-muted">
                <span className="font-medium text-text">{t(message.from === "staff" ? "reports.chat.staff" : "reports.chat.you")}</span>
                <time dateTime={message.createdAt}>{formatDateTime(new Date(message.createdAt))}</time>
              </p>
              <p dir="auto" className="mt-1 whitespace-pre-wrap [overflow-wrap:anywhere]">
                {message.body}
              </p>
            </li>
          ))}
        </ol>
      ) : null}
      {!report.canAnswer ? null : writing ? (
        <form
          className="flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (body.trim() !== "" && !busy) send();
          }}
        >
          <Label htmlFor={fieldId}>{t("reports.chat.message")}</Label>
          <Textarea id={fieldId} autoFocus value={body} maxLength={MESSAGE_MAX} rows={3} onChange={(e) => setBody(e.target.value)} />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" size="sm" className="max-sm:h-11" disabled={busy} onClick={() => setWriting(false)}>
              {t("common.cancel")}
            </Button>
            <Button type="submit" size="sm" className="max-sm:h-11" disabled={busy || body.trim() === ""}>
              <Send className="mr-1.5 size-4" aria-hidden />
              {t("tickets.chat.send")}
            </Button>
          </div>
        </form>
      ) : (
        <Button variant="outline" size="sm" className="self-start max-sm:h-11" onClick={() => setWriting(true)}>
          <MessageSquarePlus className="mr-1.5 size-4" aria-hidden />
          {t(answering ? "reports.chat.answer" : "reports.chat.add")}
        </Button>
      )}
    </div>
  );
}
