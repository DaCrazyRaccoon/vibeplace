/**
 * UI rule: a value the player may want to copy (a code, coordinates, a link)
 * is itself the copy control. Clicking the value copies it at once and
 * confirms; there is no separate copy button beside it. The small icon
 * inside is only the hint that the value can be clicked.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Check, Copy } from "lucide-react";
import { toast } from "sonner";
import { writeClipboard } from "@/lib/clipboard";
import { useT } from "@/i18n";
import { cn } from "@/lib/utils";

const CONFIRM_MS = 1600;

export function CopyValue({
  value,
  label,
  copiedMessage,
  spoken,
  icon,
  className,
}: {
  /** The text shown and copied. */
  value: string;
  /** What clicking does, for the tooltip and screen readers ("Copy template code"). */
  label: string;
  /** Toast shown once copied. */
  copiedMessage: string;
  /** How a screen reader should say the value, when the text reads badly. */
  spoken?: string;
  /** Leading icon that says what the value is. */
  icon?: ReactNode;
  className?: string;
}) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const copy = () => {
    void writeClipboard(value).then((ok) => {
      if (!ok) {
        toast.error(t("common.copyFailed"));
        return;
      }
      toast.success(copiedMessage);
      setCopied(true);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), CONFIRM_MS);
    });
  };

  return (
    <button
      type="button"
      onClick={copy}
      aria-label={`${label}: ${spoken ?? value}`}
      title={label}
      className={cn(
        "flex min-h-9 min-w-0 cursor-pointer items-center gap-2 rounded-md border border-transparent bg-surface-sunken px-2.5 py-1.5 text-left transition-colors hover:border-border hover:bg-surface-raised active:scale-[0.98]",
        copied && "border-success/60 bg-success/10",
        className,
      )}
    >
      {icon}
      <span className="min-w-0 flex-1 select-text [overflow-wrap:anywhere]">{value}</span>
      {copied ? (
        <Check className="size-4 shrink-0 text-success" aria-hidden />
      ) : (
        <Copy className="size-4 shrink-0 text-text-muted" aria-hidden />
      )}
    </button>
  );
}
