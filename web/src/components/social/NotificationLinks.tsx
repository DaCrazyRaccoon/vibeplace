/** Where a Group D notification leads: a report update to "My reports", a friend request to Friends (and its answer). */
import { useState } from "react";
import { Link } from "react-router";
import { Check, Flag, Users, X } from "lucide-react";
import { toast } from "sonner";
import { api, ApiError } from "@/api";
import { Button } from "@/components/ui/button";
import { useT } from "@/i18n";
import { useSocialUi } from "@/stores/social-ui";

const BUTTON = "touch-manipulation select-none max-sm:h-11";

export function NotificationLinks({
  icon,
  sender,
  onLeave,
}: {
  icon: string;
  /** The player who sent it: set on a friend request only (id 0 otherwise). */
  sender?: { id: number; name: string };
  onLeave: () => void;
}) {
  const t = useT();
  const setFriendsOpen = useSocialUi((s) => s.setFriendsOpen);
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<"accepted" | "declined" | null>(null);
  if (icon === "report") {
    return (
      <Button asChild variant="outline" size="sm" className={`self-start ${BUTTON}`}>
        <Link to="/reports" onClick={onLeave}>
          <Flag className="size-4 text-primary" aria-hidden />
          <span className="ml-1.5">{t("acct.reports")}</span>
        </Link>
      </Button>
    );
  }
  if (icon !== "friend") return null;

  const asker = sender && sender.id > 0 ? sender.id : null;
  const respond = (accept: boolean) => {
    if (asker == null) return;
    setBusy(true);
    (accept ? api.acceptFriend(asker) : api.declineFriend(asker))
      .then(() => {
        setAnswer(accept ? "accepted" : "declined");
        toast.success(t(accept ? "friends.accepted" : "friends.declined"));
      })
      .catch((e: unknown) => toast.error(e instanceof ApiError ? e.message : t("common.error.title")))
      .finally(() => setBusy(false));
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      {asker != null && answer == null ? (
        <>
          <Button size="sm" className={BUTTON} disabled={busy} onClick={() => respond(true)}>
            <Check className="size-4" aria-hidden />
            <span className="ml-1.5">{t("friends.accept")}</span>
          </Button>
          <Button variant="outline" size="sm" className={BUTTON} disabled={busy} onClick={() => respond(false)}>
            <X className="size-4" aria-hidden />
            <span className="ml-1.5">{t("friends.decline")}</span>
          </Button>
        </>
      ) : null}
      {answer ? <p className="text-sm text-text-muted">{t(answer === "accepted" ? "friends.accepted" : "friends.declined")}</p> : null}
      <Button
        variant="outline"
        size="sm"
        className={BUTTON}
        onClick={() => {
          onLeave();
          setFriendsOpen(true);
        }}
      >
        <Users className="size-4 text-primary" aria-hidden />
        <span className="ml-1.5">{t("acct.friends")}</span>
      </Button>
    </div>
  );
}
