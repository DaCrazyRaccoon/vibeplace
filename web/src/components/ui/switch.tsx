/**
 * An on/off switch. `label` names it for screen readers when no visible
 * <label htmlFor> does.
 */
import { cn } from "@/lib/utils";

export function Switch({
  checked,
  onCheckedChange,
  label,
  id,
  disabled = false,
  className,
}: {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  label?: string;
  id?: string;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      id={id}
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onCheckedChange(!checked)}
      className={cn(
        // The 44 px hit area is the padding box; the track is the visible part.
        "relative inline-flex h-6 w-10 shrink-0 cursor-pointer items-center rounded-full border border-transparent outline-none transition-colors duration-150 ease-out",
        "before:absolute before:-inset-x-0.5 before:-inset-y-2.5 before:content-['']",
        "focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50",
        // Off: an outlined well with a muted thumb, readable on every surface in both themes.
        checked ? "border-primary bg-primary" : "border-text-muted bg-surface-sunken",
        className,
      )}
    >
      <span
        aria-hidden
        className={cn(
          "pointer-events-none block size-[18px] rounded-full shadow-sm transition-[transform,background-color] duration-150 ease-out",
          checked ? "translate-x-[19px] bg-white" : "translate-x-[2px] bg-text-muted",
        )}
      />
    </button>
  );
}
