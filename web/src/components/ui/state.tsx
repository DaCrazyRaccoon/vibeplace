/**
 * Loading / empty / error state primitives.
 * Feature agents compose these instead of hand-rolling spinners per page.
 */
import { type ReactNode } from "react";
import { AlertCircle, Inbox, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { useT } from "@/i18n";

export function LoadingState({
  label,
  className,
}: {
  label?: string;
  className?: string;
}) {
  const t = useT();
  return (
    <div
      role="status"
      aria-live="polite"
      className={cn("flex min-h-32 flex-col items-center justify-center gap-3 p-8 text-text-muted", className)}
    >
      {/* The container is the one status region: the spinner stays silent
          (audit B-73 — it was announced twice). */}
      <Spinner className="size-6" role={undefined} aria-label={undefined} aria-hidden />
      <p className="text-sm">{label ?? t("common.loading")}</p>
    </div>
  );
}

export function EmptyState({
  icon,
  title,
  description,
  action,
  className,
}: {
  icon?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <Empty className={cn("min-h-32", className)}>
      <EmptyHeader>
        <EmptyMedia variant="icon">{icon ?? <Inbox />}</EmptyMedia>
        <EmptyTitle>{title}</EmptyTitle>
        {description ? <EmptyDescription>{description}</EmptyDescription> : null}
      </EmptyHeader>
      {action ? <EmptyContent>{action}</EmptyContent> : null}
    </Empty>
  );
}

export function ErrorState({
  title,
  description,
  onRetry,
  retryLabel,
  className,
}: {
  title?: ReactNode;
  description?: ReactNode;
  onRetry?: () => void;
  retryLabel?: ReactNode;
  className?: string;
}) {
  const t = useT();
  return (
    <Empty className={cn("min-h-32", className)} role="alert">
      <EmptyHeader>
        <EmptyMedia variant="icon" className="text-danger">
          <AlertCircle />
        </EmptyMedia>
        <EmptyTitle>{title ?? t("common.error.title")}</EmptyTitle>
        <EmptyDescription>{description ?? t("common.error.body")}</EmptyDescription>
      </EmptyHeader>
      {onRetry ? (
        <EmptyContent>
          <Button variant="outline" onClick={onRetry}>
            <RefreshCw className="mr-2 size-4" aria-hidden />
            {retryLabel ?? t("common.retry")}
          </Button>
        </EmptyContent>
      ) : null}
    </Empty>
  );
}
