/** A player's name as the link to their profile (UI rule: the name is the control, no extra button). */
import type { ReactNode } from "react";
import { Link, useInRouterContext } from "react-router";
import { profilePath } from "@/lib/social-links";
import { useT } from "@/i18n";
import { cn } from "@/lib/utils";

export function PlayerLink({
  id,
  name,
  children,
  className,
  onNavigate,
}: {
  id: number;
  name: string;
  children?: ReactNode;
  className?: string;
  onNavigate?: () => void;
}) {
  const t = useT();
  const routed = useInRouterContext();
  // Outside a router (a panel rendered alone) the name stays plain text.
  if (!routed) return <span className={cn("max-w-full truncate", className)}>{children ?? <bdi>{name}</bdi>}</span>;
  return (
    <Link
      to={profilePath(id)}
      onClick={onNavigate}
      title={t("profile.open", { name })}
      className={cn(
        "max-w-full truncate rounded-sm underline decoration-text-muted decoration-dotted underline-offset-4 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 [@media(hover:hover)_and_(pointer:fine)]:hover:decoration-solid",
        className,
      )}
    >
      {children ?? <bdi>{name}</bdi>}
    </Link>
  );
}
