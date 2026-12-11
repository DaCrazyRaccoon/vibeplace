/**
 * Group F: this server lets only linked accounts paint (REQUIRE_LINKED_TO_PAINT).
 * The rule of who is held back, and what a refused paint shows. The notice
 * that stands in for the paint toolbar is LinkRequired.tsx.
 */
import { toast } from "sonner";
import type { MeProfile } from "@/api/types";
import { translate } from "@/i18n";
import { roleSatisfies } from "@/lib/roles";
import { useAuthStore } from "@/stores/auth";

/** The linking card of the account page. */
export const LINK_SECTION_PATH = "/account#link";

/** True when the server's rule keeps this account from painting. Staff are exempt. */
export function paintNeedsLink(user: Pick<MeProfile, "paintRequiresLink" | "linked" | "role"> | null | undefined): boolean {
  return !!user && user.paintRequiresLink === true && user.linked === false && !roleSatisfies(user.role, "moderator");
}

/**
 * The paint 403 "link_required" (the rule came on since the profile was
 * read): says why and reads the profile again, so the toolbar turns into
 * the notice with the way to the linking card.
 */
export function showLinkRequired(): void {
  toast.error(translate("linking.paint.refused.title"), { description: translate("linking.paint.refused.body") });
  void useAuthStore.getState().refresh();
}
