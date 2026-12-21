/**
 * `/moderation/discord-tickets` (moderator+): the tickets of the Discord
 * server, copied here by the bot. A reply written here is posted in the
 * ticket's channel by the bot as "<name>: <text>".
 */
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { ArrowLeft, ChevronDown, Download, MessagesSquare, Send } from "lucide-react";
import { toast } from "sonner";
import { api, ApiError } from "@/api";
import type { DiscordTicketMessage, DiscordTicketsPage as TicketsPage, DiscordTicketThread } from "@/api/types";
import { DiscordEmbedView, DiscordFileView } from "@/components/staff/DiscordMedia";
import { DiscordText } from "@/components/staff/DiscordText";
import { PlayerLink } from "@/components/social/PlayerLink";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Pager } from "@/components/ui/pager";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/state";
import { StatusBadge } from "@/components/ui/status-badge";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { TICKET_MESSAGE_MAX } from "@/components/staff/TicketConversation";
import { useT } from "@/i18n";
import { debounce } from "@/lib/debounce";
import { formatDateTime } from "@/lib/format-time";
import { onLive } from "@/lib/live";
import { saveText } from "@/lib/save-text";
import { useLatestRequest } from "@/lib/use-latest-request";
import { cn } from "@/lib/utils";
import { useAuthStore } from "@/stores/auth";

const REFETCH_MS = 500;

function useDiscordSignal(load: () => void) {
  useEffect(() => {
    load();
    const soon = debounce(load, REFETCH_MS);
    const off = onLive("discord-ticket", soon);
    return () => {
      off();
      soon.cancel();
    };
  }, [load]);
}

function Message({ message }: { message: DiscordTicketMessage }) {
  const t = useT();
  const fromPlayer = message.kind === "opener" || message.kind === "member";
  return (
    <li className={cn("rounded-lg border border-border px-3 py-2 text-sm", fromPlayer && "bg-surface-sunken")}>
      <p className="flex flex-wrap items-center gap-x-2 text-xs text-text-muted">
        <span className="font-medium text-text [overflow-wrap:anywhere]">{message.author}</span>
        {message.kind === "staff" || message.kind === "web" ? <span>{t("tickets.chat.staff")}</span> : null}
        {message.state === "sent" ? null : (
          <span className={cn(message.state === "failed" && "text-danger")}>{t(message.state === "failed" ? "discordTickets.failed" : "discordTickets.pending")}</span>
        )}
        {message.forwarded ? <span>{t("discordTickets.forwarded")}</span> : null}
        {message.deletedAt ? <span className="text-danger">{t("discordTickets.deleted")}</span> : message.editedAt ? <span>{t("discordTickets.edited")}</span> : null}
        <time dateTime={message.createdAt} className="ml-auto tabular-nums">
          {formatDateTime(new Date(message.createdAt))}
        </time>
      </p>
      <div className="mt-1 flex flex-col gap-2">
        {message.replyTo ? (
          <p className="truncate border-l-2 border-border pl-2 text-xs text-text-muted">
            {message.replyTo.author}: {message.replyTo.body}
          </p>
        ) : null}
        {message.body ? <DiscordText text={message.body} /> : null}
        {message.files.map((file) => (
          <DiscordFileView key={file.key} file={file} />
        ))}
        {message.embeds.map((embed, index) => (
          <DiscordEmbedView key={index} embed={embed} />
        ))}
      </div>
    </li>
  );
}

function Thread({ id, open }: { id: number; open: boolean }) {
  const t = useT();
  const fieldId = useId();
  const me = useAuthStore((s) => s.user);
  const latest = useLatestRequest();
  const [thread, setThread] = useState<DiscordTicketThread | null>(null);
  const [failed, setFailed] = useState(false);
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    latest.run(
      api.getDiscordTicket(id),
      (result) => {
        setThread(result);
        setFailed(false);
      },
      () => setFailed(true),
    );
  }, [latest, id]);
  useDiscordSignal(load);

  // The newest message is in view, also once its pictures have loaded.
  const listRef = useRef<HTMLOListElement>(null);
  const atEnd = useRef(true);
  const toEnd = () => {
    const list = listRef.current;
    if (list && atEnd.current) list.scrollTop = list.scrollHeight;
  };
  const count = thread?.messages.length;
  useEffect(toEnd, [count]);

  const run = (task: Promise<void>) => {
    setBusy(true);
    task.catch((e: unknown) => toast.error(e instanceof ApiError ? e.message : t("tickets.chat.error"))).finally(() => setBusy(false));
  };

  const transcript = (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className="self-start max-sm:h-11"
      disabled={busy}
      onClick={() => run(api.getDiscordTranscript(id).then(({ name, text }) => saveText(name, text)))}
    >
      <Download className="mr-1.5 size-4" aria-hidden />
      {t("tickets.transcript")}
    </Button>
  );

  if (thread === null) return failed ? <ErrorState onRetry={load} /> : <Skeleton className="h-40 w-full" />;
  return (
    <div className="flex flex-col gap-3 border-t border-border pt-3">
      {thread.answers.length > 0 ? (
        <dl className="space-y-2 rounded-lg bg-surface-sunken px-3 py-2 text-sm">
          {thread.answers.map((answer) => (
            <div key={answer.label}>
              <dt className="text-xs text-text-muted">{answer.label}</dt>
              <dd dir="auto" className="whitespace-pre-wrap [overflow-wrap:anywhere]">
                {answer.value}
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
      {thread.messages.length > 0 ? (
        <ol
          ref={listRef}
          tabIndex={0}
          onScroll={({ currentTarget: list }) => {
            atEnd.current = list.scrollHeight - list.scrollTop - list.clientHeight < 48;
          }}
          onLoadCapture={toEnd}
          className="max-h-[32rem] space-y-2 overflow-y-auto overscroll-contain"
          aria-label={t("tickets.chat.title")}
        >
          {thread.messages.map((message) => (
            <Message key={message.id} message={message} />
          ))}
        </ol>
      ) : null}
      {open ? (
        <form
          className="flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (body.trim() === "" || busy) return;
            run(
              api.replyToDiscordTicket(id, body.trim()).then((result) => {
                atEnd.current = true;
                setThread(result);
                setBody("");
              }),
            );
          }}
        >
          <Label htmlFor={fieldId} className="text-xs font-normal text-text-muted [overflow-wrap:anywhere]">
            {t("discordTickets.replyHint", { name: me?.name ?? "" })}
          </Label>
          <Textarea id={fieldId} value={body} maxLength={TICKET_MESSAGE_MAX} rows={3} onChange={(e) => setBody(e.target.value)} />
          <div className="flex flex-wrap justify-between gap-2">
            {transcript}
            <Button type="submit" size="sm" className="max-sm:h-11" disabled={busy || body.trim() === ""}>
              <Send className="mr-1.5 size-4" aria-hidden />
              {t("tickets.chat.send")}
            </Button>
          </div>
        </form>
      ) : null}
      {open ? null : transcript}
    </div>
  );
}

export default function DiscordTicketsPage() {
  const t = useT();
  const [params, setParams] = useSearchParams();
  const status = params.get("status") === "closed" ? "closed" : "open";
  const page = Math.max(1, Number.parseInt(params.get("page") ?? "1", 10) || 1);
  const latest = useLatestRequest();
  const [data, setData] = useState<TicketsPage | null>(null);
  const [failed, setFailed] = useState(false);
  const [shown, setShown] = useState<number | null>(null);

  const load = useCallback(() => {
    latest.run(
      api.getDiscordTickets(status, page),
      (result) => {
        setData(result);
        setFailed(false);
      },
      () => setFailed(true),
    );
  }, [latest, status, page]);
  useDiscordSignal(load);

  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <Button asChild variant="ghost" size="icon" className="max-sm:size-11" aria-label={t("common.back")}>
          <Link to="/moderation">
            <ArrowLeft className="size-4" aria-hidden />
          </Link>
        </Button>
        <h1 className="text-2xl font-semibold">{t("discordTickets.title")}</h1>
      </div>
      <ToggleGroup
        type="single"
        variant="outline"
        value={status}
        onValueChange={(value) => {
          if (!value) return;
          setShown(null);
          setData(null);
          setParams(value === "closed" ? { status: value } : {}, { replace: true });
        }}
        aria-label={t("tickets.filter.status")}
        className="self-start"
      >
        <ToggleGroupItem value="open" className="px-4 max-sm:h-11">
          {t("tickets.status.open")}
        </ToggleGroupItem>
        <ToggleGroupItem value="closed" className="px-4 max-sm:h-11">
          {t("tickets.status.closed")}
        </ToggleGroupItem>
      </ToggleGroup>

      {failed && data === null ? (
        <ErrorState onRetry={load} />
      ) : data === null ? (
        <LoadingState />
      ) : data.tickets.length === 0 ? (
        <EmptyState icon={<MessagesSquare />} title={t(status === "open" ? "discordTickets.empty.open" : "discordTickets.empty.closed")} />
      ) : (
        <ul className="space-y-3">
          {data.tickets.map((ticket) => (
            <li key={ticket.id}>
              <Card>
                <CardContent className="flex flex-col gap-3">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                    <h2 className="text-sm font-medium">
                      {ticket.category} <span className="tabular-nums text-text-muted">#{String(ticket.id).padStart(4, "0")}</span>
                    </h2>
                    {ticket.waiting ? <StatusBadge kind="pending">{t("discordTickets.waiting")}</StatusBadge> : null}
                    <time dateTime={ticket.createdAt} className="ml-auto text-xs tabular-nums text-text-muted">
                      {formatDateTime(new Date(ticket.createdAt))}
                    </time>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-text-muted">
                    <span className="text-text [overflow-wrap:anywhere]">{ticket.openerName}</span>
                    {ticket.player ? <PlayerLink id={ticket.player.userId} name={ticket.player.name} className="max-sm:-my-3 max-sm:py-3" /> : null}
                    {ticket.site ? <span>{ticket.site}</span> : null}
                    {ticket.status === "open" && ticket.claimedBy ? <span>{t("tickets.claim.by", { name: ticket.claimedBy })}</span> : null}
                    {ticket.closedBy ? <span>{t("discordTickets.closedBy", { name: ticket.closedBy })}</span> : null}
                    {ticket.closeReason ? <span className="[overflow-wrap:anywhere]">{ticket.closeReason}</span> : null}
                  </div>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="self-start max-sm:h-11"
                    aria-expanded={shown === ticket.id}
                    onClick={() => setShown((current) => (current === ticket.id ? null : ticket.id))}
                  >
                    <MessagesSquare className="mr-1.5 size-4" aria-hidden />
                    {t("tickets.chat.title")}
                    <span className="ml-1.5 tabular-nums text-text-muted">{ticket.messageCount}</span>
                    <ChevronDown className={cn("ml-1 size-4 transition-transform", shown === ticket.id && "rotate-180")} aria-hidden />
                  </Button>
                  {shown === ticket.id ? <Thread id={ticket.id} open={ticket.status === "open"} /> : null}
                </CardContent>
              </Card>
            </li>
          ))}
        </ul>
      )}
      {data ? (
        <Pager
          page={page}
          totalPages={Math.max(1, Math.ceil(data.total / data.pageSize))}
          onPageChange={(next) => setParams({ ...(status === "closed" ? { status } : {}), page: String(next) }, { replace: true })}
        />
      ) : null}
    </div>
  );
}
