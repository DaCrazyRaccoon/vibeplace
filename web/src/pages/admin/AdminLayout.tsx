/**
 * Admin shell: persistent header with tabs — Dashboard, Mods
 * (sub-tabs: Moderator leaderboard / Moderator reports leaderboard), Users,
 * Alliances, Audit Logs, Ban Waves. Role gate lives on the route in App.tsx;
 * unauthorized users get the deliberate 403 page, never an empty dashboard.
 */
import { NavLink, Outlet } from "react-router";
import { API_MODE } from "@/api";
import { cn } from "@/lib/utils";
import { useT } from "@/i18n";
import { useAuthStore } from "@/stores/auth";
import { isOwnerRole } from "@/lib/roles";

const TAB_LINKS = [
  { to: "/admin/dashboard", key: "admin.tabs.dashboard" },
  { to: "/admin/events", key: "admin.tabs.events" },
  { to: "/admin/mods", key: "admin.tabs.mods" },
  { to: "/admin/users", key: "admin.tabs.users" },
  { to: "/admin/alliances", key: "admin.tabs.alliances" },
  { to: "/admin/moderation-logs", key: "admin.tabs.moderationLogs" },
  { to: "/admin/activity", key: "admin.tabs.activity" },
  // Audit logs & ban waves have no backend routes (the owner keeps the pages,
  // audit L-14) — the mock demonstrates them, so the tabs show in mock mode only.
  ...(API_MODE === "mock"
    ? ([
        { to: "/admin/audit-logs", key: "admin.tabs.auditLogs" },
        { to: "/admin/ban-waves", key: "admin.tabs.banWaves" },
      ] as const)
    : []),
] as const;

/** Shown only where the server has the link request form switched on (LINK_FORM_ENABLED). */
const LINKING_TAB = { to: "/admin/linking", key: "admin.tabs.linking" } as const;

/** The owner's own pages. */
const OWNER_TABS = [{ to: "/admin/palette", key: "admin.tabs.palette" }] as const;

export default function AdminLayout() {
  const t = useT();
  const owner = useAuthStore((s) => isOwnerRole(s.user?.role));
  const linkForm = useAuthStore((s) => s.user?.linkForm?.enabled === true);
  const tabs = [...TAB_LINKS, ...(linkForm ? [LINKING_TAB] : []), ...(owner ? OWNER_TABS : [])];
  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-2xl font-semibold">{t("admin.title")}</h1>
      <nav aria-label={t("admin.title")} className="flex flex-wrap gap-1 border-b border-border">
        {tabs.map((tab) => (
          // No `end`: a tab stays highlighted on its sub-routes, e.g. "Mods"
          // on /admin/mods/reports-leaderboard (audit R-72, owner Q8z).
          <NavLink
            key={tab.to}
            to={tab.to}
            className={({ isActive }) =>
              cn(
                "rounded-t-md px-3 py-2 text-sm font-medium text-text-muted transition-colors hover:text-text",
                isActive && "bg-surface-sunken text-text shadow-[inset_0_-2px_0_0_hsl(var(--primary))]",
              )
            }
          >
            {t(tab.key)}
          </NavLink>
        ))}
      </nav>
      <Outlet />
    </div>
  );
}

const SUB_TAB =
  "inline-flex min-h-8 flex-1 items-center justify-center gap-1.5 rounded-md text-center sm:h-[calc(100%-1px)] sm:min-h-0 sm:whitespace-nowrap border border-transparent px-2 py-1 text-sm font-medium text-foreground transition-[color,box-shadow] focus-visible:border-ring focus-visible:outline-1 focus-visible:outline-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 dark:text-muted-foreground";
const SUB_TAB_ACTIVE = "bg-background shadow-sm dark:border-input dark:bg-input/30 dark:text-foreground";

/**
 * Mods sub-tab bar used by both mods pages. These are links between two
 * pages, so a labelled nav of router links with aria-current, not a Radix
 * tab list without tab panels (audit R-72). The look of the kit tabs stays.
 */
export function ModsSubTabs() {
  const t = useT();
  return (
    <nav
      aria-label={t("admin.tabs.mods")}
      className="flex w-full items-stretch justify-center rounded-lg bg-muted p-[3px] text-muted-foreground sm:inline-flex sm:h-9 sm:w-fit sm:items-center"
    >
      <NavLink to="/admin/mods" end className={({ isActive }) => cn(SUB_TAB, isActive && SUB_TAB_ACTIVE)}>
        {t("admin.tabs.mods.leaderboard")}
      </NavLink>
      <NavLink
        to="/admin/mods/reports-leaderboard"
        className={({ isActive }) => cn(SUB_TAB, isActive && SUB_TAB_ACTIVE)}
      >
        {t("admin.tabs.mods.reportsLeaderboard")}
      </NavLink>
    </nav>
  );
}
