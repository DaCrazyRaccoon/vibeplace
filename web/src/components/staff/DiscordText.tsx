/**
 * Text of a Discord message with Discord's own formatting: bold, italic,
 * underline, strikethrough, spoilers, code, quotes, headings, lists, links,
 * times and custom emojis. Built as React nodes, so a message can never add
 * markup of its own. Emoji pictures come from the copies on this site.
 */
import { Fragment, useState, type ReactNode } from "react";
import { api } from "@/api";
import { useT } from "@/i18n";
import { formatDateTime } from "@/lib/format-time";
import { cn } from "@/lib/utils";

const LINK = "text-link underline-offset-4 hover:underline [overflow-wrap:anywhere]";

const INLINE = new RegExp(
  [
    String.raw`\\(?<escaped>[^\w\s])`,
    String.raw`(?<ticks>\x60{1,2})(?<code>[^\x60]+)\k<ticks>`,
    String.raw`<(?<animated>a?):(?<emoji>\w{2,32}):(?<emojiId>\d{15,22})>`,
    String.raw`<t:(?<time>-?\d{1,12})(?::[a-zA-Z])?>`,
    String.raw`\[(?<label>[^\]\n]+)\]\(<?(?<target>https?:\/\/[^\s)>]+)>?(?:\s+"[^"\n]*")?\)`,
    String.raw`<(?<quiet>https?:\/\/[^\s>]+)>`,
    String.raw`(?<url>https?:\/\/[^\s<]*[^\s<.,:;"'!?)\]])`,
    String.raw`\|\|(?<spoiler>[\s\S]+?)\|\|`,
    String.raw`\*\*(?<bold>[\s\S]+?)\*\*(?!\*)`,
    String.raw`__(?<underline>[\s\S]+?)__(?!_)`,
    String.raw`~~(?<strike>[\s\S]+?)~~`,
    String.raw`\*(?<star>[^\s*](?:[\s\S]*?[^\s*])?)\*(?!\*)`,
    String.raw`(?<!\w)_(?<under>[^\s_](?:[\s\S]*?[^\s_])?)_(?!\w)`,
  ].join("|"),
  "g",
);

export function Spoiler({ children, block = false }: { children: ReactNode; block?: boolean }) {
  const t = useT();
  const [shown, setShown] = useState(false);
  if (shown) return block ? <>{children}</> : <span className="rounded bg-surface-sunken px-1">{children}</span>;
  return (
    <button
      type="button"
      onClick={() => setShown(true)}
      className={cn("rounded border border-border bg-surface-raised px-2 text-xs text-text-muted hover:text-text", block && "min-h-11 self-start px-3")}
    >
      {t("discordTickets.spoiler")}
    </button>
  );
}

function Emoji({ id, name, large }: { id: string; name: string; large: boolean }) {
  const [broken, setBroken] = useState(false);
  if (broken) return <>:{name}:</>;
  return (
    <img
      src={api.discordFileUrl(`e-${id}`)}
      alt={`:${name}:`}
      title={`:${name}:`}
      loading="lazy"
      onError={() => setBroken(true)}
      className={cn("inline-block object-contain align-text-bottom", large ? "size-10" : "size-5")}
    />
  );
}

function External({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={LINK}>
      {children}
    </a>
  );
}

function inline(text: string, large = false): ReactNode[] {
  const out: ReactNode[] = [];
  let from = 0;
  for (const match of text.matchAll(INLINE)) {
    const g = match.groups!;
    if (match.index > from) out.push(text.slice(from, match.index));
    from = match.index + match[0].length;
    const key = match.index;
    if (g.escaped) out.push(g.escaped);
    else if (g.code) out.push(<code key={key} className="rounded bg-surface-sunken px-1 font-mono text-[0.9em]">{g.code}</code>);
    else if (g.emoji) out.push(<Emoji key={key} id={g.emojiId!} name={g.emoji} large={large} />);
    else if (g.time) {
      const date = new Date(Number(g.time) * 1000);
      out.push(
        <time key={key} dateTime={Number.isNaN(date.getTime()) ? undefined : date.toISOString()} className="rounded bg-surface-sunken px-1">
          {Number.isNaN(date.getTime()) ? match[0] : formatDateTime(date)}
        </time>,
      );
    } else if (g.target) out.push(<External key={key} href={g.target}>{inline(g.label!)}</External>);
    else if (g.quiet || g.url) out.push(<External key={key} href={(g.quiet ?? g.url)!}>{g.quiet ?? g.url}</External>);
    else if (g.spoiler) out.push(<Spoiler key={key}>{inline(g.spoiler)}</Spoiler>);
    else if (g.bold) out.push(<strong key={key} className="font-semibold">{inline(g.bold)}</strong>);
    else if (g.underline) out.push(<u key={key}>{inline(g.underline)}</u>);
    else if (g.strike) out.push(<s key={key}>{inline(g.strike)}</s>);
    else out.push(<em key={key}>{inline((g.star ?? g.under)!)}</em>);
  }
  if (from < text.length) out.push(text.slice(from));
  return out;
}

function lines(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  let plain: string[] = [];
  let quote: string[] = [];
  const flush = () => {
    if (quote.length > 0) out.push(<blockquote key={out.length} className="border-l-2 border-border pl-3">{inline(quote.join("\n"))}</blockquote>);
    // Joined again, so formatting may run over several lines.
    if (plain.length > 0) out.push(<Fragment key={out.length}>{inline(plain.join("\n"))}</Fragment>);
    quote = [];
    plain = [];
  };
  for (const line of text.split("\n")) {
    const quoted = /^> ?(.*)$/.exec(line);
    const heading = /^#{1,3} (.+)$/.exec(line);
    const small = /^-# (.+)$/.exec(line);
    const item = /^( *)[-*] (.+)$/.exec(line);
    if (quoted) {
      if (plain.length > 0) flush();
      quote.push(quoted[1]!);
      continue;
    }
    if (quote.length > 0 || heading || small || item) flush();
    if (heading) out.push(<p key={out.length} className="font-semibold">{inline(heading[1]!)}</p>);
    else if (small) out.push(<p key={out.length} className="text-xs text-text-muted">{inline(small[1]!)}</p>);
    else if (item) out.push(<p key={out.length} className={cn("pl-4 -indent-3", item[1] && "pl-8")}>{"\u2022 "}{inline(item[2]!)}</p>);
    else plain.push(line);
  }
  flush();
  return out;
}

const ONLY_EMOJIS = /^(?:\s*<a?:\w{2,32}:\d{15,22}>\s*){1,27}$/;

export function DiscordText({ text, className }: { text: string; className?: string }) {
  const parts = text.split(/```(?:[\w+-]*\n)?([\s\S]+?)```/);
  return (
    <div dir="auto" className={cn("whitespace-pre-wrap [overflow-wrap:anywhere]", className)}>
      {ONLY_EMOJIS.test(text)
        ? inline(text, true)
        : parts.map((part, index) =>
            index % 2 === 1 ? (
              <pre key={index} className="my-1 max-w-full overflow-x-auto rounded bg-surface-sunken p-2 font-mono text-xs">
                {part.replace(/\n$/, "")}
              </pre>
            ) : part ? (
              <Fragment key={index}>{lines(index > 0 ? part.replace(/^\n/, "") : part)}</Fragment>
            ) : null,
          )}
    </div>
  );
}
