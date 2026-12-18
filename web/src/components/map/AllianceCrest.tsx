/**
 * The gold crest of a level 10 alliance, beside its name (map, leaderboards,
 * profiles). The list comes from GET /alliance-levels/top, fetched once and
 * kept for five minutes; some places only know the name, so it matches by
 * id or by name (names are unique).
 */
import { Shield } from "lucide-react";
import { useTopAlliances } from "./top-alliances";
import { useT } from "@/i18n";
import { cn } from "@/lib/utils";

export function AllianceCrest({ id, name, className }: { id?: number | null; name?: string | null; className?: string }) {
  const t = useT();
  const top = useTopAlliances();
  const isTop = top.some((alliance) => (id != null && alliance.id === id) || (name != null && alliance.name === name));
  if (!isTop) return null;
  return (
    <span title={t("alliance.crest")} className={cn("inline-flex shrink-0 align-middle text-amber-500 dark:text-amber-400", className)}>
      <Shield className="size-3.5 fill-current" aria-hidden />
      <span className="sr-only">{t("alliance.crest")}</span>
    </span>
  );
}
