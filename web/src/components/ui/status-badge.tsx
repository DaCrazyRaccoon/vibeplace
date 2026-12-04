/**
 * Status badge set (statuses never rely on color alone — every
 * badge pairs the tint with an icon + text label).
 */
import { type ReactNode } from "react";
import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  Clock,
  Info,
  ShieldCheck,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { useT } from "@/i18n";

export type StatusKind =
  | "success"
  | "warning"
  | "danger"
  | "info"
  | "neutral"
  | "pending"
  | "banned"
  | "timeout";

const KIND_STYLES: Record<StatusKind, { className: string; icon: ReactNode }> = {
  success: {
    className: "border-transparent bg-success-bg text-success",
    icon: <CheckCircle2 className="size-3.5" aria-hidden />,
  },
  warning: {
    className: "border-transparent bg-warning-bg text-warning",
    icon: <AlertTriangle className="size-3.5" aria-hidden />,
  },
  danger: {
    className: "border-transparent bg-danger-bg text-danger",
    icon: <Ban className="size-3.5" aria-hidden />,
  },
  info: {
    className: "border-transparent bg-info-bg text-primary",
    icon: <Info className="size-3.5" aria-hidden />,
  },
  neutral: {
    className: "border-border bg-surface-sunken text-text-muted",
    icon: <Info className="size-3.5" aria-hidden />,
  },
  pending: {
    className: "border-transparent bg-warning-bg text-warning",
    icon: <Clock className="size-3.5" aria-hidden />,
  },
  banned: {
    className: "border-transparent bg-danger-bg text-danger",
    icon: <Ban className="size-3.5" aria-hidden />,
  },
  timeout: {
    className: "border-transparent bg-warning-bg text-warning",
    icon: <Clock className="size-3.5" aria-hidden />,
  },
};

export function StatusBadge({
  kind,
  children,
  className,
}: {
  kind: StatusKind;
  children: ReactNode;
  className?: string;
}) {
  const style = KIND_STYLES[kind];
  return (
    <Badge variant="outline" className={cn("gap-1.5 font-medium", style.className, className)}>
      {style.icon}
      <span>{children}</span>
    </Badge>
  );
}

/** Convenience mapper for account standing. */
export function AccountStandingBadge({
  banned,
  timeoutUntil,
}: {
  banned: boolean;
  timeoutUntil?: string | null;
}) {
  const t = useT();
  // eslint-disable-next-line react-hooks/purity -- "now" is intrinsic to a standing badge
  const timedOut = !!timeoutUntil && new Date(timeoutUntil).getTime() > Date.now();
  if (banned) return <StatusBadge kind="banned">{t("common.banned")}</StatusBadge>;
  if (timedOut) return <StatusBadge kind="timeout">{t("common.timedOut")}</StatusBadge>;
  return (
    <StatusBadge kind="success">
      <ShieldCheck className="sr-only" />
      {t("common.active")}
    </StatusBadge>
  );
}
