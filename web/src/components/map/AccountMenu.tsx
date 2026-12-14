/**
 * Account menu — avatar with level-progress ring (src/game/levels), unread
 * notification badge (polled sparingly + refreshed when the panel closes),
 * favourites entry, theme selector and logout.
 */
import { useEffect, useState } from "react";
import { Bell, Heart, LogOut, Shield, ShieldCheck, ShieldHalf, ShoppingBag } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/api";
import { useAuthStore } from "@/stores/auth";
import { roleSatisfies } from "@/lib/roles";
import { SocialDialogs, SocialMenuItems } from "@/components/social/SocialMenuItems";
import { levelProgress } from "@/game/levels";
import { onLive } from "@/lib/live";
import { useHiddenCategories, visibleUnreadCount } from "@/lib/notification-categories";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ThemeSelector } from "@/components/ThemeSelector";
import { useMapUi } from "./map-ui-store";
import { useStaffInbox } from "@/lib/staff-inbox";
import { useT } from "@/i18n";
import { PlayerBadges } from "@/components/PlayerBadges";
import { useStableNavigate } from "@/lib/use-stable-navigate";

/** SVG progress ring around the avatar (progress toward next level). */
function LevelRing({ progress, label }: { progress: number; label: string }) {
  const radius = 17;
  const circumference = 2 * Math.PI * radius;
  return (
    <svg
      className="pointer-events-none absolute -inset-1 size-[calc(100%+8px)] -rotate-90"
      viewBox="0 0 40 40"
      role="img"
      aria-label={label}
    >
      <circle
        cx="20" cy="20" r={radius} fill="none"
        stroke="hsl(var(--border))" strokeWidth="2.5"
      />
      <circle
        cx="20" cy="20" r={radius} fill="none"
        stroke="hsl(var(--primary))" strokeWidth="2.5" strokeLinecap="round"
        strokeDasharray={circumference}
        strokeDashoffset={circumference * (1 - Math.min(1, Math.max(0, progress)))}
      />
    </svg>
  );
}

export function AccountMenu() {
  const t = useT();
  // Stable: a camera move (URL write) does not re-render the menu (audit P-30).
  const [navigate, navigateBridge] = useStableNavigate();
  const user = useAuthStore((s) => s.user);
  const logout = useAuthStore((s) => s.logout);
  const setNotificationsOpen = useMapUi((s) => s.setNotificationsOpen);
  const setFavoritesOpen = useMapUi((s) => s.setFavoritesOpen);
  const notificationsOpen = useMapUi((s) => s.notificationsOpen);
  const [unread, setUnread] = useState(0);
  // Keyed on the id, not the profile object (audit P17/F3-1): every paint
  // commit and /me poll produces a new object and used to re-fetch the count.
  const userId = user?.id;
  const hiddenCategories = useHiddenCategories(userId);
  const staffInbox = useStaffInbox(user != null && roleSatisfies(user.role, "moderator"));
  const staffWaiting =
    staffInbox.total > 0
      ? t("acct.staffWaiting", { tickets: staffInbox.tickets, flags: staffInbox.botFlags, appeals: staffInbox.appeals })
      : null;

  // Unread badge: live push (SSE), plus a sparse poll as fallback and a
  // refresh when the panel closes.
  useEffect(() => {
    if (!userId) return; // stale count is never rendered while signed out
    let alive = true;
    const fetchCount = () => {
      // With a category filter on, the notifications it hides do not count.
      const filtered = hiddenCategories.length > 0;
      Promise.all([
        api.getNotificationCount(),
        filtered ? api.getNotificationPage() : null,
      ])
        .then(([{ count }, page]) => {
          if (alive) setUnread(page ? visibleUnreadCount(count, page.notifications, hiddenCategories) : count);
        })
        .catch(() => {});
    };
    fetchCount();
    // Hidden tabs skip the poll and catch up once on return (audit P-52j).
    const id = window.setInterval(() => {
      if (document.visibilityState !== "hidden") fetchCount();
    }, 60_000);
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") fetchCount();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    const offLive = onLive("notification", fetchCount);
    return () => {
      alive = false;
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      offLive();
    };
  }, [userId, notificationsOpen, hiddenCategories]);

  if (!user) return null;

  const progress = levelProgress(user.pixelsPainted);
  const levelLabel = t("acct.pixelsToNext", {
    count: progress.pixelsToNextLevel.toLocaleString(),
    level: (progress.currentLevel + 1).toLocaleString(),
  });

  const levelText = t("acct.level", { level: progress.currentLevel.toLocaleString() });

  const onLogout = () => {
    logout()
      .then(() => toast.success(t("acct.signedOut")))
      .catch(() => toast.success(t("acct.signedOut")));
  };

  return (
    <DropdownMenu>
      {navigateBridge}
      <SocialDialogs />
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          className="relative h-11 gap-2 rounded-xl px-2"
          aria-label={[t("acct.menu"), unread > 0 ? t("acct.unread", { count: unread }) : null, staffWaiting].filter(Boolean).join(", ")}
        >
          <span className="relative">
            <Avatar className="size-8">
              {user.picture ? <AvatarImage src={user.picture} alt="" /> : null}
              <AvatarFallback className="bg-primary text-xs text-primary-foreground">
                {user.name.slice(0, 2).toUpperCase()}
              </AvatarFallback>
            </Avatar>
            <LevelRing progress={progress.progress} label={levelLabel} />
            {/* The level, on the avatar's lower right corner. */}
            <span
              className="absolute -bottom-2 left-1/2 flex h-4 min-w-4 -translate-x-1/2 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold leading-none tabular-nums text-primary-foreground ring-2 ring-map-control-bg"
              title={levelText}
            >
              <span className="sr-only">{levelText}</span>
              <span aria-hidden>{progress.currentLevel}</span>
            </span>
          </span>
          {unread > 0 ? (
            <span
              aria-hidden
              className="absolute -right-1 -top-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-danger px-1 text-[10px] font-semibold text-white"
            >
              {unread > 9 ? "9+" : unread}
            </span>
          ) : null}
          {staffInbox.total > 0 ? (
            <span
              aria-hidden
              data-testid="staff-inbox-badge"
              title={staffWaiting ?? undefined}
              className="absolute -left-1 -top-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold text-primary-foreground ring-2 ring-map-control-bg"
            >
              {staffInbox.total > 9 ? "9+" : staffInbox.total}
            </span>
          ) : null}
          <span className="hidden max-w-28 truncate text-sm font-medium md:inline">{user.name}</span>
        </Button>
      </DropdownMenuTrigger>

      <DropdownMenuContent align="end" className="w-64 max-sm:[&_[role=menuitem]]:min-h-10">
        <DropdownMenuLabel className="flex flex-col gap-0.5">
          <span className="flex flex-wrap items-center gap-1.5 font-medium">
            <span className="min-w-0 [overflow-wrap:anywhere]">{user.name}</span>
            <PlayerBadges milestone={user.milestone} topPainter={user.topPainter} />
          </span>
          <span className="text-xs font-normal text-text-muted">
            #{user.id} · {levelText} ·{" "}
            {t("acct.pixelsPainted", { count: user.pixelsPainted.toLocaleString() })}
          </span>
          <span className="text-xs font-normal text-text-muted">
            {user.droplets === 1 ? t("acct.droplets.one") : t("acct.droplets", { count: user.droplets.toLocaleString() })} · {levelLabel}
          </span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => setNotificationsOpen(true)}>
          <Bell className="size-4" aria-hidden />
          <span className="flex-1">{t("acct.notifications")}</span>
          {unread > 0 ? (
            <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-danger px-1 text-[10px] font-semibold text-white">
              <span className="sr-only">{t("acct.unread", { count: unread })}</span>
              <span aria-hidden>{unread > 9 ? "9+" : unread}</span>
            </span>
          ) : null}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => setFavoritesOpen(true)}>
          <Heart className="size-4" aria-hidden />
          <span className="flex-1">{t("acct.favorites")}</span>
          <span className="text-xs text-text-muted">{user.favoriteLocations.length}</span>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => navigate("/store")}>
          <ShoppingBag className="size-4" aria-hidden />
          <span>{t("acct.store")}</span>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => navigate("/account")}>
          <ShieldCheck className="size-4" aria-hidden />
          <span>{t("acct.account")}</span>
        </DropdownMenuItem>
        <SocialMenuItems user={user} navigate={navigate} />
        {roleSatisfies(user.role, "moderator") ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => navigate("/moderation")}>
              <ShieldHalf className="size-4" aria-hidden />
              <span>{t("acct.moderation")}</span>
              {staffInbox.total > 0 ? (
                <span
                  title={staffWaiting ?? undefined}
                  className="ml-auto flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold tabular-nums text-primary-foreground"
                >
                  <span className="sr-only">{staffWaiting}</span>
                  <span aria-hidden>{staffInbox.total > 99 ? "99+" : staffInbox.total}</span>
                </span>
              ) : null}
            </DropdownMenuItem>
            {roleSatisfies(user.role, "admin") ? (
              <DropdownMenuItem onSelect={() => navigate("/admin")}>
                <Shield className="size-4" aria-hidden />
                <span>{t("acct.admin")}</span>
              </DropdownMenuItem>
            ) : null}
          </>
        ) : null}
        <DropdownMenuSeparator />
        <div className="flex items-center justify-between gap-2 px-2 py-1.5">
          <span className="text-sm text-text-muted">{t("acct.theme")}</span>
          <ThemeSelector />
        </div>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={onLogout} className="text-danger focus:text-danger">
          <LogOut className="size-4" aria-hidden />
          <span>{t("common.signOut")}</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
