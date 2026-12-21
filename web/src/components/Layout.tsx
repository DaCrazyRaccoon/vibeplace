/**
 * Non-map content shell: top bar with brand, a button back to the map, theme
 * selector and account menu slot; centered container (max-w-5xl/6xl).
 * Map routes render WITHOUT this chrome (full-viewport).
 *
 * Routing pattern: nested layout route — renders <Outlet/>.
 */
import { useLayoutEffect, useRef } from "react";
import { Link, Outlet, useNavigate } from "react-router";
import { ArrowLeft, LogOut, Shield, ShieldCheck, ShieldHalf, ShoppingBag, UserRound } from "lucide-react";
import { randomMajorCityUrl } from "@/game/major-cities";
import { useAuthStore } from "@/stores/auth";
import { roleSatisfies } from "@/lib/roles";
import { ThemeSelector } from "@/components/ThemeSelector";
import { Button, buttonVariants } from "@/components/ui/button";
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
      // Product rule: on the map the logo drops the player on a RANDOM major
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

/** The width of the account chip at the last visit: its room is kept while the profile loads. */
const ACCOUNT_CHIP_WIDTH_KEY = "openplace:shell:account-chip-width";

/** The chip shows the name only from the `sm` width up: one stored width for each of the two layouts. */
function chipWidthKey(): string {
  const wide = typeof window.matchMedia === "function" && window.matchMedia("(min-width: 640px)").matches;
  return `${ACCOUNT_CHIP_WIDTH_KEY}:${wide ? "sm" : "base"}`;
}

function storedChipWidth(): number | null {
  try {
    const width = Number(window.localStorage.getItem(chipWidthKey()));
    return width > 0 && width < 400 ? width : null;
  } catch {
    return null;
  }
}

function AccountMenuSlot() {
  const t = useT();
  const chipRef = useRef<HTMLButtonElement>(null);
  const navigate = useNavigate();
  const user = useAuthStore((s) => s.user);
  const status = useAuthStore((s) => s.status);
  const logout = useAuthStore((s) => s.logout);

  // While the boot /me request runs the player may well be signed in: show
  // nothing instead of a "Sign in" button that flips away (audit B-72).
  const signedIn = status === "authenticated" && user !== null;
  const userName = user?.name;
  // Remember how wide the chip is (it depends on the name), or that there is none.
  useLayoutEffect(() => {
    if (status === "idle" || status === "loading") return;
    try {
      const width = signedIn ? (chipRef.current?.offsetWidth ?? 0) : 0;
      if (width > 0) window.localStorage.setItem(chipWidthKey(), String(width));
      else {
        window.localStorage.removeItem(`${ACCOUNT_CHIP_WIDTH_KEY}:sm`);
        window.localStorage.removeItem(`${ACCOUNT_CHIP_WIDTH_KEY}:base`);
      }
    } catch {
      // Private mode: the default room is used at the next load.
    }
  }, [status, signedIn, userName]);

  if (status === "idle" || status === "loading") {
    // The chip's own width from the last visit, so the theme buttons do not
    // slide when it comes. Without one: the room of the "Sign in" button.
    const width = storedChipWidth();
    return (
      <span
        aria-hidden
        data-testid="account-slot"
        className={cn("block h-10", width === null && "w-11 sm:w-20")}
        style={width === null ? undefined : { width }}
      />
    );
  }

  if (status === "authenticated" && user) {
    return (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button ref={chipRef} variant="ghost" className="h-10 gap-2 px-2" aria-label={t("shell.nav.account")}>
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
          <DropdownMenuItem onSelect={() => navigate("/store")}>
            <ShoppingBag className="mr-2 size-4" aria-hidden />
            {t("acct.store")}
          </DropdownMenuItem>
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
          <div className="flex min-w-0 items-center gap-3">
            {/* One control (UI rule 1): the logo and the button are one link.
                "/" without a place opens the map where the player left it (MapView). */}
            <Link to="/" aria-label={t("common.backToMap")} className="group flex items-center gap-3">
              <img src={BRAND_LOGO} alt="" className="size-8 rounded-md" width={32} height={32} />
              <span className="hidden font-pixel text-xl leading-none tracking-tight sm:inline">{t("shell.brand")}</span>
              <span className={cn(buttonVariants({ variant: "outline", size: "sm" }), "max-sm:h-10 group-hover:bg-accent group-active:scale-[0.97]")}>
                <ArrowLeft className="size-4" aria-hidden />
                {t("shell.map")}
              </span>
            </Link>
          </div>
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
            <Link className="text-text-muted underline-offset-4 hover:text-text hover:underline" to="/status">
              {t("shell.footer.status")}
            </Link>
            <Link className="text-text-muted underline-offset-4 hover:text-text hover:underline" to="/changelog">
              {t("shell.footer.changelog")}
            </Link>
            <Link className="text-text-muted underline-offset-4 hover:text-text hover:underline" to="/developers">
              {t("shell.footer.api")}
            </Link>
          </nav>
        </div>
      </footer>
    </div>
  );
}
