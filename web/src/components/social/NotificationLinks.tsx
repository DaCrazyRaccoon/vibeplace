/** Where a Group D notification leads: a report update to "My reports", a friend request to Friends. */
import { Link } from "react-router";
import { Flag, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useT } from "@/i18n";
import { useSocialUi } from "@/stores/social-ui";

export function NotificationLinks({ icon, onLeave }: { icon: string; onLeave: () => void }) {
  const t = useT();
  const setFriendsOpen = useSocialUi((s) => s.setFriendsOpen);
  if (icon === "report") {
    return (
      <Button asChild variant="outline" size="sm" className="self-start touch-manipulation select-none max-sm:h-11">
        <Link to="/reports" onClick={onLeave}>
          <Flag className="size-4 text-primary" aria-hidden />
          <span className="ml-1.5">{t("acct.reports")}</span>
        </Link>
      </Button>
    );
  }
  if (icon === "friend") {
    return (
      <Button
        variant="outline"
        size="sm"
        className="self-start touch-manipulation select-none max-sm:h-11"
        onClick={() => {
          onLeave();
          setFriendsOpen(true);
        }}
      >
        <Users className="size-4 text-primary" aria-hidden />
        <span className="ml-1.5">{t("acct.friends")}</span>
      </Button>
    );
  }
  return null;
}
