/**
 * The Group D entries of the account menu (My profile, Friends, Daily
 * streak, My reports, and the wrap-up for its audience), and the dialogs
 * they open. AccountMenu renders both; nothing else lives there.
 */
import { Flag, Flame, Sparkles, UserRound, Users } from "lucide-react";
import type { MeProfile } from "@/api";
import { FriendsDialog } from "@/components/social/FriendsDialog";
import { StreakChip, StreakDialog } from "@/components/social/StreakDialog";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useT } from "@/i18n";
import { profilePath } from "@/lib/social-links";
import { maySeeWrapped } from "@/lib/wrapped";
import { useSocialUi } from "@/stores/social-ui";

export function SocialMenuItems({ user, navigate }: { user: MeProfile; navigate: (to: string) => void }) {
  const t = useT();
  const setFriendsOpen = useSocialUi((s) => s.setFriendsOpen);
  const setStreakOpen = useSocialUi((s) => s.setStreakOpen);
  return (
    <>
      <DropdownMenuItem onSelect={() => navigate(profilePath(user.id))}>
        <UserRound className="size-4" aria-hidden />
        <span>{t("acct.profile")}</span>
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={() => setFriendsOpen(true)}>
        <Users className="size-4" aria-hidden />
        <span>{t("acct.friends")}</span>
      </DropdownMenuItem>
      {user.streak ? (
        <DropdownMenuItem onSelect={() => setStreakOpen(true)}>
          <Flame className="size-4" aria-hidden />
          <span className="flex-1">{t("acct.streak")}</span>
          <StreakChip streak={user.streak} />
        </DropdownMenuItem>
      ) : null}
      <DropdownMenuItem onSelect={() => navigate("/reports")}>
        <Flag className="size-4" aria-hidden />
        <span>{t("acct.reports")}</span>
      </DropdownMenuItem>
      {maySeeWrapped(user.role) ? (
        <DropdownMenuItem onSelect={() => navigate("/wrapped")}>
          <Sparkles className="size-4" aria-hidden />
          <span>{t("acct.wrapped")}</span>
        </DropdownMenuItem>
      ) : null}
    </>
  );
}

/** Rendered once, outside the menu content (which unmounts when the menu closes). */
export function SocialDialogs() {
  return (
    <>
      <FriendsDialog />
      <StreakDialog />
    </>
  );
}
