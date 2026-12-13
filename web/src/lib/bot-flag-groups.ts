import type { BotFlag } from "@/api/types";

/**
 * Flags that name the same accounts (the flagged one, or the other accounts
 * of a ring or farm) as one group, so staff see the suspects together. The
 * groups keep the order of their first flag; so do the flags inside.
 */
export function groupBotFlags(flags: BotFlag[]): BotFlag[][] {
  const groups: BotFlag[][] = [];
  const accounts: Set<number>[] = [];
  for (const flag of flags) {
    const ids = new Set<number>([flag.user.id]);
    for (const partner of flag.partners) if (partner) ids.add(partner.id);
    const hits = accounts.flatMap((known, index) => ([...ids].some((id) => known.has(id)) ? [index] : []));
    const first = hits[0];
    if (first === undefined) {
      groups.push([flag]);
      accounts.push(ids);
      continue;
    }
    groups[first]!.push(flag);
    for (const id of ids) accounts[first]!.add(id);
    // This flag joins groups that were apart until now.
    for (const index of hits.slice(1).reverse()) {
      groups[first]!.push(...groups.splice(index, 1)[0]!);
      for (const id of accounts.splice(index, 1)[0]!) accounts[first]!.add(id);
    }
  }
  return groups;
}

/** The flagged accounts of a group, each once, in first-seen order. */
export function groupSuspects(group: BotFlag[]): { id: number; name: string }[] {
  const seen = new Map<number, string>();
  for (const flag of group) if (!seen.has(flag.user.id)) seen.set(flag.user.id, flag.user.name);
  return [...seen].map(([id, name]) => ({ id, name }));
}
