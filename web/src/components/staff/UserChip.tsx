/**
 * Compact user identity chip for staff surfaces — avatar, name, id and
 * account-standing badge. Reads the loose user summaries the moderation and
 * admin endpoints return (picture optional, banned flag optional).
 */
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { StatusBadge } from "@/components/ui/status-badge";
import { cn } from "@/lib/utils";
import { useT } from "@/i18n";

export interface ChipUser {
  id?: number;
  userId?: number;
  name: string;
  picture?: string | null;
  banned?: boolean;
}

export function UserChip({ user, className }: { user: ChipUser; className?: string }) {
  const t = useT();
  const id = user.userId ?? user.id;
  return (
    <span className={cn("inline-flex min-w-0 max-w-full items-center gap-2", className)}>
      <Avatar className="size-7 shrink-0">
        {user.picture ? <AvatarImage src={user.picture} alt="" /> : null}
        <AvatarFallback className="bg-primary text-[10px] text-primary-foreground">
          {user.name.slice(0, 2).toUpperCase()}
        </AvatarFallback>
      </Avatar>
      <span className="flex min-w-0 flex-col leading-tight">
        <span className="text-sm font-medium [overflow-wrap:anywhere]">{user.name}</span>
        {id !== undefined ? <span className="text-xs text-text-muted">#{id}</span> : null}
      </span>
      {user.banned ? <StatusBadge kind="banned">{t("common.banned")}</StatusBadge> : null}
    </span>
  );
}
