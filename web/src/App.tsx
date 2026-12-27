/**
 * Route table. Routes without a real page yet render StubPage (the owner
 * keeps them, audit L-25); paths and guards stay stable.
 *
 * Layout contract: map routes render WITHOUT chrome; everything else renders
 * inside <Layout/> (nested layout-route pattern — Layout owns <Outlet/>).
 */
import { Component, Suspense, lazy, useEffect, type ComponentType, type CSSProperties, type LazyExoticComponent, type ReactNode } from "react";
import { Navigate, Route, Routes } from "react-router";
import Layout from "@/components/Layout";
import { MaintenanceBanner } from "@/components/MaintenanceBanner";
import { MAINTENANCE_CLEAR_VAR } from "@/lib/maintenance";
import { Toaster } from "@/components/ui/sonner";
import { NoticeToasts } from "@/components/NoticeToasts";
import { useIsMobile } from "@/hooks/use-mobile";
import { TOAST_CLEAR_VAR } from "@/hooks/use-toast-clearance";
import { RequireAuth, RequireRole } from "@/components/guards";
import { PaletteSync } from "@/game/PaletteSync";
import { StaffBackTracker } from "@/components/staff/StaffBackLink";
import { LoadingState } from "@/components/ui/state";
import { useAuthStore } from "@/stores/auth";
import { loadSiteConfig } from "@/lib/site-config";
import { onLive } from "@/lib/live";
import { startAutoBuy } from "@/lib/auto-buy";
import { translate, useT } from "@/i18n";
import { isChunkLoadError } from "@/lib/chunk-reload";

// Route code-splitting (audit P11): the map chunk starts downloading as
// soon as this module evaluates, and every other page ships in its own
// chunk, so a player who opens "/" never downloads the admin, moderation,
// auth or terms pages. Guards (RequireAuth/RequireRole) stay outside the
// Suspense boundaries so the 403/redirect behavior is unchanged.
const mapPageImport = import("@/pages/MapPage");
const MapPage = lazy(() => mapPageImport);
const ArchivePage = lazy(() => import("@/pages/ArchivePage"));
const StatusPage = lazy(() => import("@/pages/StatusPage"));
const ChangelogPage = lazy(() => import("@/pages/ChangelogPage"));
const ApiDocsPage = lazy(() => import("@/pages/ApiDocsPage"));
const EmbedPage = lazy(() => import("@/pages/EmbedPage"));
const EventsPage = lazy(() => import("@/pages/EventsPage"));
const EventDetailPage = lazy(() => import("@/pages/EventDetailPage"));
const LoginPage = lazy(() => import("@/pages/auth/LoginPage"));
const RegisterPage = lazy(() => import("@/pages/auth/RegisterPage"));
const ResetPage = lazy(() => import("@/pages/auth/ResetPage"));
const SetPasswordPage = lazy(() => import("@/pages/auth/SetPasswordPage"));
const DiscordLinkPage = lazy(() => import("@/pages/auth/DiscordLinkPage"));
const RulesPage = lazy(() => import("@/pages/auth/RulesPage"));
const JoinPage = lazy(() => import("@/pages/JoinPage"));
const AccountPage = lazy(() => import("@/pages/AccountPage"));
const VerifyEmailPage = lazy(() => import("@/pages/VerifyEmailPage"));
const ProfilePicturePage = lazy(() => import("@/pages/ProfilePicturePage"));
const StorePage = lazy(() => import("@/pages/StorePage"));
const PaymentSuccessPage = lazy(() => import("@/pages/PaymentSuccessPage"));
const OfflinePage = lazy(() => import("@/pages/OfflinePage"));
const TwitchMigrationPage = lazy(() => import("@/pages/TwitchMigrationPage"));
const AppealPage = lazy(() => import("@/pages/AppealPage"));
// Group A: public alliance page.
const AlliancePage = lazy(() => import("@/pages/AlliancePage"));
// Group D: public profile, own reports, yearly wrap-up.
const ProfilePage = lazy(() => import("@/pages/ProfilePage"));
const ReportsPage = lazy(() => import("@/pages/ReportsPage"));
const WrappedPage = lazy(() => import("@/pages/WrappedPage"));
const ModerationPage = lazy(() => import("@/pages/ModerationPage"));
const RecycleBinPage = lazy(() => import("@/pages/RecycleBinPage"));
const AppealsPage = lazy(() => import("@/pages/AppealsPage"));
const RestoreRequestsPage = lazy(() => import("@/pages/RestoreRequestsPage"));
const DiscordTicketsPage = lazy(() => import("@/pages/DiscordTicketsPage"));
const BotFlagsPage = lazy(() => import("@/pages/BotFlagsPage"));
const TicketBrowserPage = lazy(() => import("@/pages/TicketBrowserPage"));
const NotFoundPage = lazy(() => import("@/pages/NotFoundPage"));
const CodeOfConductPage = lazy(() => import("@/pages/terms/CodeOfConductPage"));
const PrivacyPage = lazy(() => import("@/pages/terms/PrivacyPage"));
const ReturnPage = lazy(() => import("@/pages/terms/ReturnPage"));
const TermsOfServicePage = lazy(() => import("@/pages/terms/TermsOfServicePage"));
const AdminLayout = lazy(() => import("@/pages/admin/AdminLayout"));
const AdminDashboardPage = lazy(() => import("@/pages/admin/AdminDashboardPage"));
const AdminEventsPage = lazy(() => import("@/pages/admin/AdminEventsPage"));
const AdminPalettePage = lazy(() => import("@/pages/admin/AdminPalettePage"));
const AdminModerationLogsPage = lazy(() => import("@/pages/admin/AdminModerationLogsPage"));
const AdminModsLeaderboardPage = lazy(() => import("@/pages/admin/AdminModsLeaderboardPage"));
const AdminModsReportsLeaderboardPage = lazy(() => import("@/pages/admin/AdminModsReportsLeaderboardPage"));
const AdminUsersPage = lazy(() => import("@/pages/admin/AdminUsersPage"));
const AdminAlliancesPage = lazy(() => import("@/pages/admin/AdminAlliancesPage"));
const AdminAuditLogsPage = lazy(() => import("@/pages/admin/AdminAuditLogsPage"));
const AdminActivityPage = lazy(() => import("@/pages/admin/AdminActivityPage"));
const AdminLinkRequestsPage = lazy(() => import("@/pages/admin/AdminLinkRequestsPage"));
const AdminBanWavesPage = lazy(() => import("@/pages/admin/AdminBanWavesPage"));

/** Phone toasts open under the top bar, and under the maintenance banner while it shows. */
const PHONE_TOAST_TOP = `calc(env(safe-area-inset-top, 0px) + 4rem + var(${MAINTENANCE_CLEAR_VAR}, 0px))`;

function PageFallback() {
  const t = useT();
  return <LoadingState label={t("common.loading")} />;
}

/** A lazily loaded page with the shared loading fallback. */
function page(Page: LazyExoticComponent<ComponentType>) {
  return (
    <Suspense fallback={<PageFallback />}>
      <Page />
    </Suspense>
  );
}

function MapLoadingFallback() {
  const t = useT();
  return (
    <div style={{ height: "100dvh" }} className="flex items-center justify-center bg-surface">
      <LoadingState label={t("map.loading")} />
    </div>
  );
}

/**
 * Last-resort error boundary: an uncaught render/effect error must never
 * leave players on a blank page — show a friendly reload screen instead.
 * A missing code chunk (a deploy while the tab was open) gets its own copy:
 * a reload fetches the new build (audit B-49; main.tsx already reloads once
 * per session on `vite:preloadError`).
 */
class AppErrorBoundary extends Component<
  { children: ReactNode },
  { failed: boolean; newBuild: boolean }
> {
  state = { failed: false, newBuild: false };

  static getDerivedStateFromError(error: unknown): { failed: boolean; newBuild: boolean } {
    return { failed: true, newBuild: isChunkLoadError(error) };
  }

  componentDidCatch(error: unknown) {
    console.error("Unrecoverable UI error:", error);
  }

  render() {
    if (!this.state.failed) return this.props.children;
    const { newBuild } = this.state;
    return (
      <div
        style={{ height: "100dvh" }}
        className="flex flex-col items-center justify-center gap-4 bg-surface p-6 text-center text-text"
      >
        <h1 className="text-2xl font-semibold">
          {translate(newBuild ? "common.update.title" : "common.error.title")}
        </h1>
        <p className="max-w-md text-text-muted">
          {translate(newBuild ? "common.update.body" : "common.error.body")}
        </p>
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="rounded-lg bg-primary px-4 py-2 font-medium text-primary-foreground"
        >
          {translate(newBuild ? "common.reload" : "common.retry")}
        </button>
      </div>
    );
  }
}

/** The page is the embed view, inside another site's iframe (pages/EmbedPage.tsx). */
const IS_EMBED = window.location.pathname === "/embed";

export default function App() {
  const refresh = useAuthStore((s) => s.refresh);
  const signedIn = useAuthStore((s) => s.user != null);
  const isMobile = useIsMobile();

  // Restore the session once on boot (cookie session / mock session). The
  // embed view (other sites' iframes) is anonymous: no session, no live stream.
  useEffect(() => {
    if (IS_EMBED) return;
    void refresh();
  }, [refresh]);

  // The owner's switches: signup without email, the area open for painting.
  useEffect(() => (IS_EMBED ? undefined : loadSiteConfig()), []);

  // Suspension changes (banned, timed out, or lifted — e.g. an approved
  // appeal) arrive over SSE: refetch /me so every gate in the app flips
  // instantly, no reload. Gated on a signed-in user so the EventSource is
  // never opened against a 401.
  useEffect(() => {
    if (!signedIn) return;
    return onLive("suspension", () => void refresh());
  }, [signedIn, refresh]);

  // Group F: staff approved, declined or removed the account link.
  useEffect(() => {
    if (!signedIn) return;
    return onLive("link", () => void refresh());
  }, [signedIn, refresh]);

  // Auto buy (store): buys the upgrades the player picked when the droplets are there.
  useEffect(() => (IS_EMBED ? undefined : startAutoBuy()), []);

  return (
    <AppErrorBoundary>
    {IS_EMBED ? null : <PaletteSync />}
    {IS_EMBED ? null : <StaffBackTracker />}
    {/* Over every page, the map included; nothing is reserved while it is off. */}
    {IS_EMBED ? null : <MaintenanceBanner />}
    <Routes>
      {/* Map experience — no chrome */}
      <Route
        path="/"
        element={
          <Suspense fallback={<MapLoadingFallback />}>
            <MapPage />
          </Suspense>
        }
      />
      <Route
        path="/archive"
        element={
          <Suspense fallback={<MapLoadingFallback />}>
            <ArchivePage />
          </Suspense>
        }
      />
      <Route
        path="/embed"
        element={
          <Suspense fallback={<MapLoadingFallback />}>
            <EmbedPage />
          </Suspense>
        }
      />
      <Route path="/beta" element={<Navigate to={`/${window.location.search}`} replace />} />

      {/* Content shell */}
      <Route element={<Layout />}>
        <Route path="/login" element={page(LoginPage)} />
        <Route path="/login/register" element={page(RegisterPage)} />
        <Route path="/login/reset" element={page(ResetPage)} />
        <Route path="/login/set-password" element={page(SetPasswordPage)} />
        <Route path="/login/rules" element={page(RulesPage)} />
        {/* The backend's Discord OAuth callback redirects here (audit B-37). */}
        <Route path="/login/discord" element={page(DiscordLinkPage)} />
        <Route path="/join" element={page(JoinPage)} />
        <Route
          path="/account"
          element={
            <RequireAuth>
              {page(AccountPage)}
            </RequireAuth>
          }
        />
        <Route
          path="/profile-picture"
          element={
            <RequireAuth>
              {page(ProfilePicturePage)}
            </RequireAuth>
          }
        />
        <Route
          path="/store"
          element={
            <RequireAuth>
              {page(StorePage)}
            </RequireAuth>
          }
        />
        <Route path="/verify-email" element={page(VerifyEmailPage)} />
        <Route path="/payment/success" element={page(PaymentSuccessPage)} />
        <Route path="/offline" element={page(OfflinePage)} />
        <Route path="/status" element={page(StatusPage)} />
        <Route path="/changelog" element={page(ChangelogPage)} />
        <Route path="/developers" element={page(ApiDocsPage)} />
        <Route path="/events" element={page(EventsPage)} />
        <Route path="/events/:id" element={page(EventDetailPage)} />
        <Route path="/terms/code-of-conduct" element={page(CodeOfConductPage)} />
        <Route path="/terms/privacy" element={page(PrivacyPage)} />
        <Route path="/terms/return" element={page(ReturnPage)} />
        <Route path="/terms/terms-of-service" element={page(TermsOfServicePage)} />
        <Route path="/twitch-migration" element={page(TwitchMigrationPage)} />
        <Route path="/appeal" element={page(AppealPage)} />
        <Route path="/alliance/:id" element={page(AlliancePage)} />
        <Route path="/u/:id" element={page(ProfilePage)} />
        <Route path="/reports" element={<RequireAuth>{page(ReportsPage)}</RequireAuth>} />
        {/* The page gates itself: lib/wrapped.ts WRAPPED_AUDIENCE. */}
        <Route path="/recap" element={page(WrappedPage)} />
        <Route path="/wrapped" element={<Navigate to="/recap" replace />} />
        <Route
          path="/moderation"
          element={
            <RequireRole role="moderator">
              {page(ModerationPage)}
            </RequireRole>
          }
        />
        <Route
          path="/moderation/recycle-bin"
          element={
            <RequireRole role="moderator">
              {page(RecycleBinPage)}
            </RequireRole>
          }
        />
        <Route
          path="/moderation/appeals"
          element={
            <RequireRole role="moderator">
              {page(AppealsPage)}
            </RequireRole>
          }
        />
        <Route
          path="/moderation/restore-requests"
          element={
            <RequireRole role="moderator">
              {page(RestoreRequestsPage)}
            </RequireRole>
          }
        />
        <Route
          path="/moderation/discord-tickets"
          element={
            <RequireRole role="moderator">
              {page(DiscordTicketsPage)}
            </RequireRole>
          }
        />
        <Route
          path="/moderation/bot-flags"
          element={
            <RequireRole role="moderator">
              {page(BotFlagsPage)}
            </RequireRole>
          }
        />
        <Route
          path="/moderation/tickets"
          element={
            <RequireRole role="moderator">
              {page(TicketBrowserPage)}
            </RequireRole>
          }
        />
        <Route
          path="/admin"
          element={
            <RequireRole role="admin">
              {page(AdminLayout)}
            </RequireRole>
          }
        >
          <Route index element={<Navigate to="/admin/dashboard" replace />} />
          <Route path="dashboard" element={page(AdminDashboardPage)} />
          <Route path="events" element={page(AdminEventsPage)} />
          <Route path="mods" element={page(AdminModsLeaderboardPage)} />
          <Route path="mods/reports-leaderboard" element={page(AdminModsReportsLeaderboardPage)} />
          <Route path="users" element={page(AdminUsersPage)} />
          <Route path="alliances" element={page(AdminAlliancesPage)} />
          <Route path="moderation-logs" element={page(AdminModerationLogsPage)} />
          <Route path="activity" element={page(AdminActivityPage)} />
          <Route path="linking" element={page(AdminLinkRequestsPage)} />
          <Route path="palette" element={<RequireRole role="owner">{page(AdminPalettePage)}</RequireRole>} />
          <Route path="audit-logs" element={page(AdminAuditLogsPage)} />
          <Route path="ban-waves" element={page(AdminBanWavesPage)} />
        </Route>
        <Route path="*" element={page(NotFoundPage)} />
      </Route>
    </Routes>
    <NoticeToasts />
    {/* One app-wide toaster — pages must never lack toast feedback. */}
    <Toaster
      // On a phone the bottom holds the paint buttons: toasts show under the top bar instead.
      position={isMobile ? "top-center" : "bottom-center"}
      // Sonner calls 600 px and less "mobile"; the app's phone layout goes up to 767 px.
      // On desktop they rise above the paint buttons when those reach the middle (see useToastClearance).
      offset={isMobile ? { top: PHONE_TOAST_TOP } : { bottom: `calc(var(${TOAST_CLEAR_VAR}, 0px) + 24px)` }}
      mobileOffset={{ top: PHONE_TOAST_TOP }}
      style={
        {
          "--normal-bg": "hsl(var(--surface-raised))",
          "--normal-text": "hsl(var(--text))",
          "--normal-border": "hsl(var(--border))",
          "--border-radius": "var(--radius)",
        } as CSSProperties
      }
    />
    </AppErrorBoundary>
  );
}
