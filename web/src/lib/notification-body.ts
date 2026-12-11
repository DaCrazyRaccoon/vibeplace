/**
 * Splits a notification's server-rendered markdown into parts to lay out.
 * Only text leaves this file: no markup of the message is kept.
 *
 *   <p>Build it together.</p>                                    text
 *   <p><strong>Milestones</strong> Paid to all who helped.</p>   field
 *   <ul><li>20%: 10,000 droplets</li></ul>                       the field's rows
 *   <p><strong>Event page</strong> /events/12</p>                link (a button)
 */
import { localEndTime, localTimes } from "./notice-time";

export interface NoticeField {
  label: string;
  value: string;
  rows: string[];
}

export type NoticePart =
  | { kind: "text"; text: string }
  | { kind: "list"; rows: string[] }
  | { kind: "fields"; fields: NoticeField[] }
  /** A page of this site to open. Only the paths listed in LINKS pass. */
  | { kind: "link"; to: "event"; path: string };

/** Label of a link line, and the only shape its value may have. */
const LINKS: Record<string, { to: "event"; path: RegExp }> = {
  "Event page": { to: "event", path: /^\/events\/\d{1,10}$/ },
};

const BLOCKS = new Set(["P", "UL", "OL", "DIV", "BLOCKQUOTE", "PRE", "H1", "H2", "H3", "H4", "H5", "H6", "TABLE", "HR"]);

const squash = (text: string | null | undefined) => (text ?? "").replace(/\s+/g, " ").trim();
const clean = (text: string | null | undefined) => localTimes(squash(text));

export function parseNotificationBody(html: string): NoticePart[] {
  let nodes: ChildNode[];
  try {
    const doc = new DOMParser().parseFromString(html, "text/html");
    for (const drop of doc.body.querySelectorAll("script, style")) drop.remove();
    for (const br of doc.body.querySelectorAll("br")) br.replaceWith(" ");
    nodes = [...doc.body.childNodes];
  } catch {
    return [{ kind: "text", text: html }];
  }
  const parts: NoticePart[] = [];
  const last = () => parts[parts.length - 1];
  // Words and inline tags outside any block read as one paragraph.
  let loose = "";
  const flush = () => {
    const text = clean(loose);
    if (text) parts.push({ kind: "text", text });
    loose = "";
  };
  for (const node of nodes) {
    if (!(node instanceof Element) || !BLOCKS.has(node.tagName)) {
      loose += node.textContent ?? "";
      continue;
    }
    flush();
    if (node.tagName === "UL" || node.tagName === "OL") {
      const rows = [...node.querySelectorAll("li")].map((li) => clean(li.textContent)).filter(Boolean);
      if (rows.length === 0) continue;
      const before = last();
      if (before?.kind === "fields") before.fields[before.fields.length - 1].rows.push(...rows);
      else parts.push({ kind: "list", rows });
      continue;
    }
    const first = node.firstChild;
    const label = first instanceof Element && first.tagName === "STRONG" ? clean(first.textContent) : "";
    if (node.tagName === "P" && label) {
      const value = squash(squash(node.textContent).slice(label.length));
      const link = Object.hasOwn(LINKS, label) ? LINKS[label] : undefined;
      if (link?.path.test(value)) {
        parts.push({ kind: "link", to: link.to, path: value });
        continue;
      }
      const field: NoticeField = { label, value: label === "Ends" ? localEndTime(value) : localTimes(value), rows: [] };
      const before = last();
      if (before?.kind === "fields") before.fields.push(field);
      else parts.push({ kind: "fields", fields: [field] });
      continue;
    }
    const text = clean(node.textContent);
    if (text) parts.push({ kind: "text", text });
  }
  flush();
  return parts;
}
