import type { TicketResolution } from "@/api/types";
import { StatusBadge } from "@/components/ui/status-badge";
import { useT } from "@/i18n";

/** Open, or how the ticket was closed. */
export function TicketStateBadge({ resolution }: { resolution: TicketResolution | null }) {
  const t = useT();
  if (resolution === null) return <StatusBadge kind="pending">{t("tickets.status.open")}</StatusBadge>;
  return <StatusBadge kind={resolution === "ignore" ? "neutral" : "danger"}>{t(`tickets.resolution.${resolution}`)}</StatusBadge>;
}
