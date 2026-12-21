/**
 * One search over website and Discord tickets, on top of both lists. The
 * words are kept in the address (?q=); while there are any, the results take
 * the place of the list.
 */
import { type ReactNode, useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { Search, SearchX } from "lucide-react";
import { api, ApiError } from "@/api";
import { BAN_REASON_MESSAGES, type BanReason, type TicketSearchResult } from "@/api/types";
import { TicketStateBadge } from "@/components/staff/TicketStateBadge";
import { Input } from "@/components/ui/input";
import { EmptyState, LoadingState } from "@/components/ui/state";
import { StatusBadge } from "@/components/ui/status-badge";
import { useT } from "@/i18n";
import { useLatestRequest } from "@/lib/use-latest-request";

const WAIT_MS = 300;

function Hit({ to, title, detail, snippet, createdAt, badge }: { to: string; title: string; detail: string; snippet: string | null; createdAt: string; badge: ReactNode }) {
  return (
    <li>
      <Link to={to} className="flex min-h-11 flex-col gap-1 px-3 py-2.5 text-sm hover:bg-surface-sunken">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="min-w-0 flex-1 truncate max-sm:basis-full">
            <span className="font-medium">{title}</span> <span className="text-text-muted max-sm:block max-sm:truncate">{detail}</span>
          </span>
          {badge}
          <time dateTime={createdAt} className="text-xs tabular-nums text-text-muted">
            {new Date(createdAt).toLocaleDateString()}
          </time>
        </span>
        {snippet ? (
          <span dir="auto" className="line-clamp-2 text-text-muted [overflow-wrap:anywhere]">
            {snippet}
          </span>
        ) : null}
      </Link>
    </li>
  );
}

export function TicketSearch({ children }: { children: ReactNode }) {
  const t = useT();
  const [params, setParams] = useSearchParams();
  const query = params.get("q") ?? "";
  // Typed text holds until the address changes by another way, such as a link.
  const [draft, setDraft] = useState({ query, text: query });
  const text = draft.query === query ? draft.text : query;
  const latest = useLatestRequest();
  const [answer, setAnswer] = useState<{ query: string; found: TicketSearchResult | null; problem: string } | null>(null);
  const current = answer?.query === query ? answer : null;
  const found = current?.found ?? null;

  useEffect(() => {
    if (text.trim() === query) return;
    const timer = window.setTimeout(() => {
      setDraft({ query: text.trim(), text });
      setParams(
        (current) => {
          const next = new URLSearchParams(current);
          if (text.trim()) next.set("q", text.trim());
          else next.delete("q");
          return next;
        },
        { replace: true },
      );
    }, WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [text, query, setParams]);

  useEffect(() => {
    if (query === "") return;
    latest.run(
      api.searchTickets(query),
      (result) => setAnswer({ query, found: result, problem: "" }),
      (e: unknown) => setAnswer({ query, found: null, problem: e instanceof ApiError ? e.message : t("tickets.chat.error") }),
    );
  }, [query, latest, t]);

  const sections = found
    ? [
        {
          title: t("tickets.search.site", { count: found.site.length }),
          rows: found.site.map((hit) => (
            <Hit
              key={hit.id}
              to={`/moderation/tickets?status=all&ticket=${hit.id}`}
              title={hit.reportedUser.name}
              detail={`${BAN_REASON_MESSAGES[hit.reason as BanReason] ?? hit.reason}, ${t("staffProfile.reports.from", { name: hit.author.name })}`}
              snippet={hit.snippet}
              createdAt={hit.createdAt}
              badge={<TicketStateBadge resolution={hit.resolution} />}
            />
          )),
        },
        {
          title: t("tickets.search.discord", { count: found.discord.length }),
          rows: found.discord.map((hit) => (
            <Hit
              key={hit.id}
              to={`/moderation/discord-tickets?ticket=${hit.id}`}
              title={hit.openerName}
              detail={`${hit.category} #${String(hit.id).padStart(4, "0")}`}
              snippet={hit.snippet}
              createdAt={hit.createdAt}
              badge={<StatusBadge kind={hit.status === "open" ? "pending" : "info"}>{t(`tickets.status.${hit.status}`)}</StatusBadge>}
            />
          )),
        },
      ].filter((section) => section.rows.length > 0)
    : [];

  return (
    <>
      <div className="relative" role="search">
        <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-text-muted" aria-hidden />
        <Input
          type="search"
          value={text}
          maxLength={100}
          onChange={(e) => setDraft({ query, text: e.target.value })}
          placeholder={t("tickets.search")}
          aria-label={t("tickets.search")}
          className="pl-9 max-sm:h-11"
        />
      </div>
      {query === "" ? (
        children
      ) : current?.problem ? (
        <p role="alert" className="text-sm text-text-muted">
          {current.problem}
        </p>
      ) : found === null ? (
        <LoadingState />
      ) : sections.length === 0 ? (
        <EmptyState icon={<SearchX />} title={t("tickets.search.empty")} />
      ) : (
        <div className="flex flex-col gap-6">
          {sections.map((section) => (
            <section key={section.title}>
              <h2 className="mb-2 text-sm font-medium">{section.title}</h2>
              <ul className="divide-y divide-border rounded-lg border border-border">{section.rows}</ul>
            </section>
          ))}
          {found.more ? <p className="text-sm text-text-muted">{t("tickets.search.more")}</p> : null}
        </div>
      )}
    </>
  );
}
