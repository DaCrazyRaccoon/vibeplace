/**
 * Non-map content shell: top bar with brand, theme
 * selector and account menu slot; centered container (max-w-5xl/6xl).
 * Map routes render WITHOUT this chrome (full-viewport).
 *
 * Routing pattern: nested layout route — renders <Outlet/>.
 */
import { Link, Outlet, useNavigate } from "react-router";
import { LogOut, Shield, ShieldCheck, ShieldHalf, UserRound } from "lucide-react";
import { randomMajorCityUrl } from "@/game/major-cities";
import { useAuthStore } from "@/stores/auth";
import { roleSatisfies } from "@/lib/roles";
import { ThemeSelector } from "@/components/ThemeSelector";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { useT } from "@/i18n";
import { cn } from "@/lib/utils";
import { BRAND_LOGO } from "@/brand";

/** `compact`: the wordmark hides on phones (the map chrome has no room for it). */
export function BrandMark({ to = "/", compact = false }: { to?: string; compact?: boolean }) {
  const t = useT();
  const navigate = useNavigate();
  return (
    <Link
      to={to}
      // Product rule: the logo always drops the player on a RANDOM major
      // city (fresh pick per click). Plain href kept for middle-click/new-tab:
      // a modified or non-primary click keeps the browser default (audit B-70).
      onClick={(event) => {
        if (to !== "/") return;
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        navigate(randomMajorCityUrl());
      }}
      className="flex items-center gap-2.5"
      aria-label={t("shell.brand")}
    >
      <img src={BRAND_LOGO} alt="" className="size-8 rounded-md" width={32} height={32} />
      <span className={cn("font-pixel text-xl leading-none tracking-tight", compact && "hidden sm:inline")}>
        {t("shell.brand")}
      </span>
    </Link>
  );
}

function AccountMenuSlot() {
  const t = useT();
  const navigate = useNavigate();
  const user = useAuthStore((s) => s.user);
  const status = useAuthStore((s) => s.status);
  const logout = useAuthStore((s) => s.logout);

  // While the boot /me request runs the player may well be signed in: show
  // nothing instead of a "Sign in" button that flips away (audit B-72).
  if (status === "idle" || status === "loading") {
    return <span aria-hidden className="block h-10 w-11 sm:w-20" />;
  }

  if (status === "authenticated" && user) {
    return (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" className="h-10 gap-2 px-2" aria-label={t("shell.nav.account")}>
            <Avatar className="size-7">
              {user.picture ? <AvatarImage src={user.picture} alt="" /> : null}
              <AvatarFallback className="bg-primary text-xs text-primary-foreground">
                {user.name.slice(0, 2).toUpperCase()}
              </AvatarFallback>
            </Avatar>
            <span className="hidden max-w-32 truncate text-sm font-medium sm:inline">{user.name}</span>
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          <DropdownMenuLabel>
            <div className="flex flex-col">
              <span className="font-medium">{user.name}</span>
              <span className="text-xs text-text-muted">
                {t("shell.accountLabel", { id: user.id, level: Math.floor(user.level), droplets: user.droplets.toLocaleString() })}
              </span>
            </div>
          </DropdownMenuLabel>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => navigate("/account")}>
            <ShieldCheck className="mr-2 size-4" aria-hidden />
            {t("account.title")}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => navigate("/profile-picture")}>
            <UserRound className="mr-2 size-4" aria-hidden />
            {t("profilePicture.title")}
          </DropdownMenuItem>
          {roleSatisfies(user.role, "moderator") ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => navigate("/moderation")}>
                <ShieldHalf className="mr-2 size-4" aria-hidden />
                {t("moderation.title")}
              </DropdownMenuItem>
              {roleSatisfies(user.role, "admin") ? (
                <DropdownMenuItem onSelect={() => navigate("/admin")}>
                  <Shield className="mr-2 size-4" aria-hidden />
                  {t("admin.title")}
                </DropdownMenuItem>
              ) : null}
            </>
          ) : null}
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => void logout().then(() => navigate("/"))}>
            <LogOut className="mr-2 size-4" aria-hidden />
            {t("common.signOut")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    );
  }

  return (
    <Button asChild variant="default" size="sm">
      <Link to="/login">{t("common.signIn")}</Link>
    </Button>
  );
}

export default function Layout() {
  const t = useT();
  return (
    <div className="flex min-h-[100dvh] flex-col bg-surface text-text">
      <header className="sticky top-0 z-50 border-b border-border bg-surface-raised/90 backdrop-blur-sm">
        <div className="mx-auto flex h-14 w-full max-w-6xl items-center justify-between gap-4 px-4">
          <BrandMark />
          <div className="flex items-center gap-2">
            <ThemeSelector />
            <AccountMenuSlot />
          </div>
        </div>
      </header>
      <main className="mx-auto min-h-[calc(100svh-3.5rem)] w-full max-w-5xl flex-1 px-4 py-8">
        <Outlet />
      </main>
      <footer className="border-t border-border py-4">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-2 px-4">
          <p className="text-xs text-text-muted">{t("shell.footer.attribution")}</p>
          {/* The rules stay re-readable after signup; terms live here too. */}
          <nav className="flex flex-wrap gap-3 text-xs" aria-label={t("shell.footer.links")}>
            <Link className="text-text-muted underline-offset-4 hover:text-text hover:underline" to="/login/rules">
              {t("shell.footer.rules")}
            </Link>
            <Link className="text-text-muted underline-offset-4 hover:text-text hover:underline" to="/terms/terms-of-service">
              {t("shell.footer.terms")}
            </Link>
            <Link className="text-text-muted underline-offset-4 hover:text-text hover:underline" to="/terms/privacy">
              {t("shell.footer.privacy")}
            </Link>
            <Link className="text-text-muted underline-offset-4 hover:text-text hover:underline" to="/terms/code-of-conduct">
              {t("shell.footer.conduct")}
            </Link>
          </nav>
        </div>
      </footer>
    </div>
  );
}
