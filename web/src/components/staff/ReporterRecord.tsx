/** How many of a player's closed reports led to a timeout or a ban. Green for reporters who are usually right. */
import type { ReporterRecord as Record } from "@/api/types";
import { StatusBadge } from "@/components/ui/status-badge";
import { useT } from "@/i18n";

/** Fewer closed reports than this say little. */
const ENOUGH = 5;
const RELIABLE = 0.8;

export function ReporterRecord({ record }: { record: Record | undefined }) {
  const t = useT();
  if (!record || record.closed === 0) return null;
  const text = t("tickets.record", { right: record.right, count: record.closed });
  return record.closed >= ENOUGH && record.right / record.closed >= RELIABLE ? (
    <StatusBadge kind="success">{text}</StatusBadge>
  ) : (
    <span className="text-xs text-text-muted">{text}</span>
  );
}
