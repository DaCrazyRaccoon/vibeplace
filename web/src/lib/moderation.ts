/**
 * Staff helpers shared by the moderation queue, the ticket browser and the
 * recycle bin (audit S2: the reason list, the day countdown and the resolve
 * call were duplicated verbatim).
 */
import { toast } from "sonner";
import { api, ApiError } from "@/api";
import type { BanReason, SetTicketStatusRequest } from "@/api/types";
import { trackPixelOpProgress } from "@/components/staff/pixel-op-progress";
import type { TFunction } from "@/i18n";

/**
 * The one list of reasons staff can record on a ban or timeout (excludes the
 * automated ip-list). The server accepts all of them (audit B-69: three pages
 * had their own lists of 7, 5 and 3 values).
 */
export const BAN_REASONS: BanReason[] = [
  "griefing",
  "inappropriate-content",
  "hate-speech",
  "doxxing",
  "bot",
  "multi-accounting",
  "copyright",
  "other",
];

/** The subset for profile problems (pictures and names) in the profile panel. */
export const PROFILE_BAN_REASONS: BanReason[] = BAN_REASONS.filter((reason) =>
  (["inappropriate-content", "hate-speech", "copyright", "other"] as BanReason[]).includes(reason),
);

/** Days (rounded up) until a batch is purged; ≤0 = purging imminently. */
export function daysLeft(expiresAt: string): number {
  return Math.ceil((new Date(expiresAt).getTime() - Date.now()) / 86_400_000);
}

/**
 * Resolve a ticket: a ban carries the chosen reason and a progress id for
 * the background pixel wipe, whose toast starts once the call succeeds.
 * Errors are shown as toasts; the promise always resolves.
 */
export function submitTicketResolution(input: {
  ticketId: SetTicketStatusRequest["ticketId"];
  status: SetTicketStatusRequest["status"];
  banReason: BanReason;
  /** Goes to the reporter with the outcome; left out when empty. */
  message?: string;
  /** Other open reports that get the same decision. */
  alsoClose?: string[];
  t: TFunction;
  onSuccess: () => void;
}): Promise<void> {
  const { ticketId, status, banReason, t, onSuccess } = input;
  const message = input.message?.trim();
  const banOpId = status === "ban" ? crypto.randomUUID() : undefined;
  return api
    .setTicketStatus({
      ticketId,
      status,
      ...(status === "ban" ? { assignedReason: banReason, opId: banOpId } : {}),
      ...(message ? { message } : {}),
      ...(input.alsoClose?.length ? { alsoClose: input.alsoClose } : {}),
    })
    .then(() => {
      toast.success(t("moderation.resolve.success"));
      onSuccess();
      if (banOpId) {
        trackPixelOpProgress(t("pixelops.wipe.label"), banOpId, t("pixelops.wipe.banDone"));
      }
    })
    .catch((e: unknown) => {
      toast.error(e instanceof ApiError ? e.message : t("moderation.resolve.error"));
    });
}
