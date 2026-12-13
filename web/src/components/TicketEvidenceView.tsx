import type { TicketEvidence } from "@/api/types";
import { useT } from "@/i18n";
import { cn } from "@/lib/utils";

/**
 * What the server kept when a report was made: the reported player's name at
 * that moment (shown when it has changed since), the canvas around the
 * reported place, and the chat around a reported message.
 */
export function TicketEvidenceView({
  evidence,
  currentName,
  className,
}: {
  evidence: TicketEvidence;
  currentName?: string;
  className?: string;
}) {
  const t = useT();
  const renamed = evidence.name !== "" && currentName !== undefined && evidence.name !== currentName;
  const chat = evidence.chat ?? [];
  if (!renamed && !evidence.area && chat.length === 0) return null;
  return (
    <div data-testid="ticket-evidence" className={cn("space-y-2", className)}>
      {renamed ? (
        <p className="text-xs text-text-muted">
          {t("moderation.evidence.name")}{" "}
          <span className="font-medium text-text [overflow-wrap:anywhere]">{evidence.name}</span>
        </p>
      ) : null}
      {evidence.area ? (
        <figure>
          <img
            src={`data:image/png;base64,${evidence.area}`}
            alt={t("moderation.evidence.area")}
            width={192}
            height={192}
            className="size-48 rounded-md border border-border bg-surface-sunken [image-rendering:pixelated]"
          />
          <figcaption className="mt-1 text-xs text-text-muted">
            {t("moderation.evidence.areaCaption", { size: evidence.areaSize ?? 0 })}
          </figcaption>
        </figure>
      ) : null}
      {chat.length > 0 ? (
        <div>
          <p className="text-xs text-text-muted">{t("moderation.evidence.chat")}</p>
          <ol className="mt-1 max-h-56 space-y-0.5 overflow-y-auto overscroll-contain rounded-md border border-border bg-background p-2 text-sm">
            {chat.map((line) => (
              <li
                key={line.id}
                className={cn(
                  "rounded px-1.5 py-0.5 [overflow-wrap:anywhere]",
                  line.reported && "bg-danger/10 ring-1 ring-danger/40",
                )}
              >
                <span className="font-medium">{line.name}</span>{" "}
                <span className="text-xs tabular-nums text-text-muted">
                  {new Date(line.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                </span>
                {line.reported ? (
                  <span className="ml-1.5 text-xs font-medium text-danger">{t("moderation.evidence.reported")}</span>
                ) : null}
                <span className="block whitespace-pre-wrap">{line.body}</span>
              </li>
            ))}
          </ol>
        </div>
      ) : null}
    </div>
  );
}
