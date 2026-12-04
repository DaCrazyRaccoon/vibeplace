import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

const TONE = {
  info: "bg-info-bg text-primary",
  success: "bg-success-bg text-success",
  warning: "bg-warning-bg text-warning",
  danger: "bg-danger-bg text-danger",
} as const;

/**
 * Centered status screen: optional icon disc, title, body, optional action.
 * Pages use it instead of hand-rolled copies of this block (audit S3, R-67).
 */
export function StatusScreen({
  icon,
  tone = "info",
  title,
  body,
  action,
  className,
}: {
  icon?: ReactNode;
  tone?: keyof typeof TONE;
  title: string;
  body?: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-col items-center gap-4 text-center", className)}>
      {icon !== undefined && (
        <div className={cn("flex size-14 items-center justify-center rounded-full", TONE[tone])}>{icon}</div>
      )}
      <h1 className="text-2xl font-semibold">{title}</h1>
      {body !== undefined && <p className="max-w-md text-text-muted">{body}</p>}
      {action}
    </div>
  );
}
