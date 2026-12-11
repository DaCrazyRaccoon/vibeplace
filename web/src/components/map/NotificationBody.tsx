/**
 * The text of an opened notification, laid out in parts instead of one
 * block. The server sends rendered markdown; only its text is used (no HTML
 * is injected). A paragraph that starts with a bold label becomes a labelled
 * line, and a list right after it becomes that line's rows:
 *
 *   <p>Build it together.</p>
 *   <p><strong>Milestones</strong> Paid to everyone who helped.</p>
 *   <ul><li>20%: 10,000 droplets</li></ul>
 *   <p><strong>Ends</strong> 12/19/2026, 5:00 PM</p>
 */
import { useMemo } from "react";
import { Link, useInRouterContext } from "react-router";
import { Trophy } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useT } from "@/i18n";
import { parseNotificationBody } from "@/lib/notification-body";

/** A line such as "Event page /events/12": a button to that page of this site. */
function PageLink({ path }: { path: string }) {
  const t = useT();
  const routed = useInRouterContext();
  const content = (
    <>
      <Trophy className="size-4" aria-hidden />
      {t("notif.event.page")}
    </>
  );
  return (
    <Button asChild variant="outline" className="w-full touch-manipulation select-none max-sm:h-11">
      {routed ? <Link to={path}>{content}</Link> : <a href={path}>{content}</a>}
    </Button>
  );
}

/** "20%: 10,000 droplets" reads as two columns; anything else as one line. */
function Row({ text }: { text: string }) {
  const split = /^([^:]{1,24}):\s+(.+)$/.exec(text);
  return split ? (
    <li className="flex items-baseline justify-between gap-3 py-1">
      <span className="text-text-muted">{split[1]}</span>
      <span className="text-right font-medium">{split[2]}</span>
    </li>
  ) : (
    <li className="py-1">{text}</li>
  );
}

export function NotificationBody({ html }: { html: string }) {
  const parts = useMemo(() => parseNotificationBody(html), [html]);
  return (
    <div className="space-y-3 text-sm leading-relaxed [overflow-wrap:anywhere]">
      {parts.map((part, index) =>
        part.kind === "text" ? (
          <p key={index}>{part.text}</p>
        ) : part.kind === "link" ? (
          <PageLink key={index} path={part.path} />
        ) : part.kind === "list" ? (
          <ul key={index} className="divide-y divide-border">
            {part.rows.map((row, i) => (
              <Row key={i} text={row} />
            ))}
          </ul>
        ) : (
          <dl key={index} className="divide-y divide-border rounded-lg border border-border bg-surface-sunken/60">
            {part.fields.map((field, i) => (
              <div key={i} className="px-3 py-2">
                <dt className="text-xs font-semibold uppercase tracking-wide text-text-muted">{field.label}</dt>
                <dd>
                  {field.value}
                  {field.rows.length > 0 ? (
                    <ul className="mt-1 divide-y divide-border/70">
                      {field.rows.map((row, r) => (
                        <Row key={r} text={row} />
                      ))}
                    </ul>
                  ) : null}
                </dd>
              </div>
            ))}
          </dl>
        ),
      )}
    </div>
  );
}
