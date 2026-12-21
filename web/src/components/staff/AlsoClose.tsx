/**
 * The other open reports a decision can close too, inside the ticket's
 * confirmation: those about the same player are ticked, those about others
 * at the same place are offered.
 */
import { useEffect, useId, useState } from "react";
import { ExternalLink } from "lucide-react";
import { Link } from "react-router";
import { api } from "@/api";
import { BAN_REASON_MESSAGES, type BanReason, type RelatedReport, type RelatedReports, type TicketResolution } from "@/api/types";
import { Checkbox } from "@/components/ui/checkbox";
import { useT } from "@/i18n";

export function AlsoClose({ ticketId, decision, value, onChange }: { ticketId: string; /** The others get it too, so the title names it. */ decision: TicketResolution; value: string[]; onChange: (also: { ids: string[]; players: number }) => void }) {
  const t = useT();
  const id = useId();
  const [related, setRelated] = useState<RelatedReports | null>(null);

  useEffect(() => {
    let alive = true;
    api
      .getRelatedReports(ticketId)
      .then((result) => {
        if (!alive) return;
        setRelated(result);
        onChange({ ids: result.player.map((report) => report.id), players: 0 });
      })
      .catch(() => {
        // The ticket itself can still be closed.
      });
    return () => {
      alive = false;
    };
  }, [ticketId, onChange]);

  if (!related || related.player.length + related.place.length === 0) return null;
  /** The ticked reports, and how many other players they are about. */
  const pick = (ids: string[]) =>
    onChange({ ids, players: new Set(related.place.filter((report) => ids.includes(report.id)).map((report) => report.reportedUser.userId)).size });
  const list = (title: string, reports: RelatedReport[], place: boolean) =>
    reports.length === 0 ? null : (
      <fieldset className="min-w-0">
        <legend className="mb-1 text-sm font-medium">{title}</legend>
        <ul className="max-h-36 divide-y divide-border overflow-y-auto overscroll-contain rounded-lg border border-border">
          {reports.map((report) => (
            <li key={report.id} className="flex items-center gap-3 px-3">
              <Checkbox
                id={`${id}-${report.id}`}
                checked={value.includes(report.id)}
                onCheckedChange={(on) => pick(on === true ? [...value, report.id] : value.filter((entry) => entry !== report.id))}
              />
              <label htmlFor={`${id}-${report.id}`} className="min-w-0 flex-1 cursor-pointer py-2.5 text-sm">
                <span className="block truncate">
                  {place ? `${report.reportedUser.name} #${report.reportedUser.userId}` : (BAN_REASON_MESSAGES[report.reason as BanReason] ?? report.reason)}
                </span>
                <span className="block truncate text-xs text-text-muted">
                  {place ? `${BAN_REASON_MESSAGES[report.reason as BanReason] ?? report.reason}, ` : null}
                  {t("staffProfile.reports.from", { name: report.author.name })}
                </span>
              </label>
              <Link
                to={`/moderation/tickets?status=all&ticket=${report.id}`}
                target="_blank"
                className="-mr-2 flex size-11 shrink-0 items-center justify-center rounded-md text-text-muted hover:text-text"
                aria-label={t("tickets.also.open", { name: report.reportedUser.name })}
              >
                <ExternalLink className="size-4" aria-hidden />
              </Link>
            </li>
          ))}
        </ul>
      </fieldset>
    );
  return (
    <div className="flex flex-col gap-3">
      {list(t("tickets.also.player"), related.player, false)}
      {list(t(`tickets.also.place.${decision}`), related.place, true)}
    </div>
  );
}
