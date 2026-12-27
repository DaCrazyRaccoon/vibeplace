/**
 * REQUIRE_LINKED_FOR_SOCIAL: chat, friend requests, kudos, a new alliance,
 * donations, votes, the gallery and pictures need a linked account. A form
 * that would only be refused shows LinkNotice in its place; a single button
 * stays, and its refusal leads to the linking card. Server: middleware/linked.ts.
 */
import { Link } from "react-router";
import { Link2 } from "lucide-react";
import { toast } from "sonner";
import { ApiError, type MeProfile } from "@/api";
import { Button } from "@/components/ui/button";
import { LINK_SECTION_PATH } from "@/components/paint/link-required";
import { translate, useT, type TranslationKey } from "@/i18n";
import { roleSatisfies } from "@/lib/roles";
import { cn } from "@/lib/utils";
import { useAuthStore } from "@/stores/auth";

/** True when the server refuses this account's social actions. Staff are exempt. */
export function socialNeedsLink(user: Pick<MeProfile, "socialRequiresLink" | "linked" | "role"> | null | undefined): boolean {
  return !!user && user.socialRequiresLink === true && user.linked === false && !roleSatisfies(user.role, "moderator");
}

export function useSocialNeedsLink(): boolean {
  return useAuthStore((s) => socialNeedsLink(s.user));
}

/** What the player cannot do yet, and the way to the linking card. */
export function LinkNotice({ text, className }: { text: TranslationKey; className?: string }) {
  const t = useT();
  return (
    <div className={cn("flex min-w-0 items-center gap-2 rounded-lg border border-border bg-surface-sunken p-2 pl-3", className)}>
      <Link2 className="size-4 shrink-0 text-text-muted" aria-hidden />
      <span className="min-w-0 flex-1 text-sm [overflow-wrap:anywhere]">{t(text)}</span>
      <Button asChild size="sm" className="shrink-0 touch-manipulation select-none max-sm:h-11">
        <Link to={LINK_SECTION_PATH}>{t("linking.paint.action")}</Link>
      </Button>
    </div>
  );
}

/** The 403 "link_required" of a social action: says it, with the way to the linking card. False for any other error. */
export function showedLinkRefusal(error: unknown): boolean {
  if (!(error instanceof ApiError) || !error.needsLink) return false;
  toast.error(translate("linking.paint.refused.title"), {
    id: "link-required",
    action: (
      // An open dialog takes the pointer from the rest of the page: the first click must still follow the link.
      <Button asChild size="sm" className="pointer-events-auto ml-auto shrink-0">
        <Link to={LINK_SECTION_PATH} onClick={() => toast.dismiss("link-required")}>
          {translate("linking.paint.action")}
        </Link>
      </Button>
    ),
  });
  return true;
}
