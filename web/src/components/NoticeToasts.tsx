/**
 * A pop-up for each notification that arrives, or is edited, while the player
 * is on the site. What was already in the inbox when the page opened stays
 * silent, and so do the categories the player filtered out.
 *
 * An edited notification comes back from the server with a new `createdAt`
 * (a tile build that opened its next tile), so it is new here too.
 */
import { useEffect, useRef } from "react";
import { toast } from "sonner";
import { api, type NotificationItem } from "@/api";
import { useMapUi } from "@/components/map/map-ui-store";
import { useT } from "@/i18n";
import { onLive } from "@/lib/live";
import { hiddenCategoriesOf, visibleNotifications } from "@/lib/notification-categories";
import { htmlToText, noticeTitle } from "@/lib/notice-text";
import { localTimes } from "@/lib/notice-time";
import { useStableNavigate } from "@/lib/use-stable-navigate";
import { useAuthStore } from "@/stores/auth";

/** More than this at once (back after a while away) and the badge says it instead. */
const MOST_AT_ONCE = 3;
const DURATION_MS = 8000;

const versionOf = (item: NotificationItem) => `${item.id}@${item.createdAt}`;

export function NoticeToasts() {
  const t = useT();
  const [navigate, navigateBridge] = useStableNavigate();
  const userId = useAuthStore((s) => s.user?.id);
  // Read inside the effect without restarting it: a restart would forget what was seen.
  const show = useRef<(item: NotificationItem) => void>(() => {});
  useEffect(() => {
    show.current = (item) => {
      const { location } = item;
      const open = () => {
        if (item.read) return;
        api.markNotificationsRead([item.id]).catch(() => {});
      };
      const id = `notice-${item.id}`;
      onScreen.current.add(id);
      toast(noticeTitle(item), {
        id,
        description: (
          <span className="line-clamp-2 [overflow-wrap:anywhere]">
            {item.updateNote ?? localTimes(htmlToText(item.message))}
          </span>
        ),
        duration: DURATION_MS,
        action: location
          ? {
              label: t("notif.toast.go"),
              onClick: () => {
                open();
                navigate(`/?lat=${location.lat}&lng=${location.lng}&zoom=${location.zoom}`);
              },
            }
          : {
              label: t("notif.toast.view"),
              onClick: () => {
                navigate("/");
                useMapUi.getState().setNotificationsOpen(true);
              },
            },
      });
    };
  });

  // The open panel lists them: the pop-ups over it would only be in the way.
  const panelOpen = useMapUi((s) => s.notificationsOpen);
  const onScreen = useRef(new Set<string>());
  useEffect(() => {
    if (!panelOpen) return;
    for (const id of onScreen.current) toast.dismiss(id);
    onScreen.current.clear();
  }, [panelOpen]);

  useEffect(() => {
    if (!userId) return;
    let alive = true;
    /** Null until the first page: that one is what the player already had. */
    let seen: Set<string> | null = null;
    let newest = "";
    const check = () => {
      // A hidden tab catches up when the player returns to it.
      if (seen && document.visibilityState === "hidden") return;
      api
        .getNotificationPage()
        .then(({ notifications }) => {
          if (!alive) return;
          const before = seen;
          const since = newest;
          seen = new Set(notifications.map(versionOf));
          for (const item of notifications) if (item.createdAt > newest) newest = item.createdAt;
          // The open panel shows them itself.
          if (!before || useMapUi.getState().notificationsOpen) return;
          const fresh = notifications.filter(
            (item) => !item.read && item.createdAt >= since && !before.has(versionOf(item)),
          );
          // Oldest first, so the newest ends on top of the pile.
          for (const item of visibleNotifications(fresh, hiddenCategoriesOf(userId)).slice(0, MOST_AT_ONCE).reverse()) {
            show.current(item);
          }
        })
        .catch(() => {});
    };
    check();
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") check();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    const off = onLive("notification", check);
    return () => {
      alive = false;
      document.removeEventListener("visibilitychange", onVisibilityChange);
      off();
    };
  }, [userId]);

  return navigateBridge;
}
