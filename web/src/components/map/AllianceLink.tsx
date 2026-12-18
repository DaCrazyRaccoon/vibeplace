/**
 * An alliance name as a plain link to its public page (/alliance/:id,
 * pages/AlliancePage). Outside a router (a panel rendered alone) the name
 * stays plain text.
 */
import { AllianceCrest } from "@/components/map/AllianceCrest";
import { Link, useInRouterContext } from "react-router";
import { alliancePagePath } from "@/game/alliance";
import { useT } from "@/i18n";
import { cn } from "@/lib/utils";

export function AllianceLink({ id, name, className, onNavigate }: { id: number; name: string; className?: string; onNavigate?: () => void }) {
  const t = useT();
  const routed = useInRouterContext();
  if (!routed)
    return (
      <span className={className}>
        <bdi>{name}</bdi>
        <AllianceCrest id={id} className="ml-1" />
      </span>
    );
  return (
    <Link
      to={alliancePagePath(id)}
      onClick={onNavigate}
      title={t("alliance.page.open", { name })}
      className={cn(
        "max-w-full rounded-sm underline-offset-4 outline-none focus-visible:underline active:underline [@media(hover:hover)_and_(pointer:fine)]:hover:underline",
        className,
      )}
    >
      <bdi>{name}</bdi>
      <AllianceCrest id={id} className="ml-1" />
    </Link>
  );
}
