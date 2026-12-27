/**
 * The route table of the REAL App.tsx (audit T-15): every path × role goes
 * through the real guards, the real Layout and AdminLayout and the real
 * boot refresh of /me. Only the pages are stand-ins (./page-stubs.tsx), so
 * a changed path, a lost guard or a wrong role in App.tsx fails here.
 * Also: the error boundary and the live suspension refresh.
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api, ApiError, type MeProfile, type UserRole } from "@/api";
import App from "@/App";
import { translate } from "@/i18n";
import { ThemeProvider } from "@/lib/theme";
import { useAuthStore } from "@/stores/auth";
import { pending, resetApiMock, type ApiMock } from "../helpers/api-fake";
import { makeMeProfile } from "../helpers/user";
import { installLocalStorage } from "../components/helpers/dom";
import { emitLive, liveHandlerCount, LocationProbe, onLiveMock, resetLive, stubLocation } from "../pages/helpers";
import { stubControl } from "./page-stubs";

vi.mock("@/api", async () => {
  const types = await vi.importActual<typeof import("@/api/types")>("@/api/types");
  const { createApiMock } = await import("../helpers/api-fake");
  return { ...types, API_MODE: "real", api: createApiMock({ onUnexpected: "throw" }) };
});
vi.mock("@/lib/live", async () => {
  const { onLiveMock } = await import("../pages/helpers");
  return { onLive: onLiveMock, setLiveSession: vi.fn() };
});

// The owner's switches have their own test (lib/site-config.test.ts).
vi.mock("@/lib/site-config", async (load) => ({ ...(await load<typeof import("@/lib/site-config")>()), loadSiteConfig: vi.fn() }));
vi.mock("@/pages/MapPage", async () => (await import("./page-stubs")).stubPage("MapPage"));
vi.mock("@/pages/auth/LoginPage", async () => (await import("./page-stubs")).stubPage("LoginPage"));
vi.mock("@/pages/auth/RegisterPage", async () => (await import("./page-stubs")).stubPage("RegisterPage"));
vi.mock("@/pages/auth/ResetPage", async () => (await import("./page-stubs")).stubPage("ResetPage"));
vi.mock("@/pages/auth/SetPasswordPage", async () => (await import("./page-stubs")).stubPage("SetPasswordPage"));
vi.mock("@/pages/auth/RulesPage", async () => (await import("./page-stubs")).stubPage("RulesPage"));
vi.mock("@/pages/auth/DiscordLinkPage", async () => (await import("./page-stubs")).stubPage("DiscordLinkPage"));
vi.mock("@/pages/JoinPage", async () => (await import("./page-stubs")).stubPage("JoinPage"));
vi.mock("@/pages/AccountPage", async () => (await import("./page-stubs")).stubPage("AccountPage"));
vi.mock("@/pages/VerifyEmailPage", async () => (await import("./page-stubs")).stubPage("VerifyEmailPage"));
vi.mock("@/pages/ProfilePicturePage", async () => (await import("./page-stubs")).stubPage("ProfilePicturePage"));
vi.mock("@/pages/StorePage", async () => (await import("./page-stubs")).stubPage("StorePage"));
vi.mock("@/pages/PaymentSuccessPage", async () => (await import("./page-stubs")).stubPage("PaymentSuccessPage"));
vi.mock("@/pages/OfflinePage", async () => (await import("./page-stubs")).stubPage("OfflinePage"));
vi.mock("@/pages/TwitchMigrationPage", async () => (await import("./page-stubs")).stubPage("TwitchMigrationPage"));
vi.mock("@/pages/AppealPage", async () => (await import("./page-stubs")).stubPage("AppealPage"));
vi.mock("@/pages/ModerationPage", async () => (await import("./page-stubs")).stubPage("ModerationPage"));
vi.mock("@/pages/RecycleBinPage", async () => (await import("./page-stubs")).stubPage("RecycleBinPage"));
vi.mock("@/pages/AppealsPage", async () => (await import("./page-stubs")).stubPage("AppealsPage"));
vi.mock("@/pages/TicketBrowserPage", async () => (await import("./page-stubs")).stubPage("TicketBrowserPage"));
vi.mock("@/pages/NotFoundPage", async () => (await import("./page-stubs")).stubPage("NotFoundPage"));
vi.mock("@/pages/terms/CodeOfConductPage", async () => (await import("./page-stubs")).stubPage("CodeOfConductPage"));
vi.mock("@/pages/terms/PrivacyPage", async () => (await import("./page-stubs")).stubPage("PrivacyPage"));
vi.mock("@/pages/terms/ReturnPage", async () => (await import("./page-stubs")).stubPage("ReturnPage"));
vi.mock("@/pages/terms/TermsOfServicePage", async () => (await import("./page-stubs")).stubPage("TermsOfServicePage"));
vi.mock("@/pages/admin/AdminDashboardPage", async () => (await import("./page-stubs")).stubPage("AdminDashboardPage"));
vi.mock("@/pages/admin/AdminEventsPage", async () => (await import("./page-stubs")).stubPage("AdminEventsPage"));
vi.mock("@/pages/admin/AdminModerationLogsPage", async () =>
  (await import("./page-stubs")).stubPage("AdminModerationLogsPage"),
);
vi.mock("@/pages/admin/AdminModsLeaderboardPage", async () =>
  (await import("./page-stubs")).stubPage("AdminModsLeaderboardPage"),
);
vi.mock("@/pages/admin/AdminModsReportsLeaderboardPage", async () =>
  (await import("./page-stubs")).stubPage("AdminModsReportsLeaderboardPage"),
);
vi.mock("@/pages/admin/AdminUsersPage", async () => (await import("./page-stubs")).stubPage("AdminUsersPage"));
vi.mock("@/pages/admin/AdminAlliancesPage", async () => (await import("./page-stubs")).stubPage("AdminAlliancesPage"));
vi.mock("@/pages/admin/AdminAuditLogsPage", async () => (await import("./page-stubs")).stubPage("AdminAuditLogsPage"));
vi.mock("@/pages/admin/AdminActivityPage", async () => (await import("./page-stubs")).stubPage("AdminActivityPage"));
vi.mock("@/pages/admin/AdminLinkRequestsPage", async () => (await import("./page-stubs")).stubPage("AdminLinkRequestsPage"));
vi.mock("@/pages/admin/AdminPalettePage", async () => (await import("./page-stubs")).stubPage("AdminPalettePage"));
vi.mock("@/pages/admin/AdminBanWavesPage", async () => (await import("./page-stubs")).stubPage("AdminBanWavesPage"));

installLocalStorage();

const mockApi = api as unknown as ApiMock;

type Role = "anonymous" | Exclude<UserRole, "deleted" | "disabled">;
const ROLES: Role[] = ["anonymous", "user", "moderator", "admin", "owner"];

function userFor(role: Role): MeProfile | null {
  return role === "anonymous" ? null : makeMeProfile({ name: `the-${role}`, role });
}

/** Boot as `role`: App's own refresh of /me decides the session. */
function bootAs(role: Role): MeProfile | null {
  const user = userFor(role);
  if (user) mockApi.getMe.mockResolvedValue(user);
  else mockApi.getMe.mockRejectedValue(new ApiError(401, "Unauthorized"));
  return user;
}

function renderApp(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <ThemeProvider>
        <App />
        <LocationProbe />
      </ThemeProvider>
    </MemoryRouter>,
  );
}

const location = () => screen.getByTestId("location").textContent;

beforeEach(() => {
  resetApiMock(mockApi);
  resetLive();
  // The app-wide maintenance banner reads its state at boot: off.
  mockApi.getMaintenance.mockResolvedValue({ on: false, message: null, endsAt: null, updatedAt: null });
  // The app-wide pop-ups read the inbox: empty.
  mockApi.getNotificationPage.mockResolvedValue({ notifications: [] });
  stubControl.throwIn = null;
  stubControl.error = null;
});

/* ------------------------------------------------------------------ */
/* The table                                                           */
/* ------------------------------------------------------------------ */

type Access = "public" | "signed-in" | "moderator" | "admin" | "owner";

/** [path, page it reaches, who may see it, where the router ends up when allowed]. */
const ROUTES: Array<[path: string, page: string, access: Access, landsOn?: string]> = [
  ["/", "MapPage", "public"],
  ["/beta", "MapPage", "public", "/"],
  ["/login", "LoginPage", "public"],
  ["/login/register", "RegisterPage", "public"],
  ["/login/reset", "ResetPage", "public"],
  ["/login/set-password", "SetPasswordPage", "public"],
  ["/login/rules", "RulesPage", "public"],
  // The backend's Discord OAuth callback lands here (audit B-37).
  ["/login/discord", "DiscordLinkPage", "public"],
  ["/join", "JoinPage", "public"],
  ["/verify-email", "VerifyEmailPage", "public"],
  ["/payment/success", "PaymentSuccessPage", "public"],
  ["/offline", "OfflinePage", "public"],
  ["/terms/code-of-conduct", "CodeOfConductPage", "public"],
  ["/terms/privacy", "PrivacyPage", "public"],
  ["/terms/return", "ReturnPage", "public"],
  ["/terms/terms-of-service", "TermsOfServicePage", "public"],
  ["/twitch-migration", "TwitchMigrationPage", "public"],
  ["/appeal", "AppealPage", "public"],
  ["/no/such/page", "NotFoundPage", "public"],
  ["/recycle-bin", "NotFoundPage", "public"],
  ["/appeals", "NotFoundPage", "public"],
  ["/account", "AccountPage", "signed-in"],
  ["/profile-picture", "ProfilePicturePage", "signed-in"],
  ["/store", "StorePage", "signed-in"],
  ["/moderation", "ModerationPage", "moderator"],
  ["/moderation/recycle-bin", "RecycleBinPage", "moderator"],
  ["/moderation/appeals", "AppealsPage", "moderator"],
  ["/moderation/tickets", "TicketBrowserPage", "moderator"],
  ["/admin", "AdminDashboardPage", "admin", "/admin/dashboard"],
  ["/admin/dashboard", "AdminDashboardPage", "admin"],
  ["/admin/events", "AdminEventsPage", "admin"],
  ["/admin/mods", "AdminModsLeaderboardPage", "admin"],
  ["/admin/mods/reports-leaderboard", "AdminModsReportsLeaderboardPage", "admin"],
  ["/admin/users", "AdminUsersPage", "admin"],
  ["/admin/alliances", "AdminAlliancesPage", "admin"],
  ["/admin/moderation-logs", "AdminModerationLogsPage", "admin"],
  ["/admin/activity", "AdminActivityPage", "admin"],
  ["/admin/linking", "AdminLinkRequestsPage", "admin"],
  ["/admin/audit-logs", "AdminAuditLogsPage", "admin"],
  ["/admin/ban-waves", "AdminBanWavesPage", "admin"],
  // The owner's own page sits inside the admin area, behind a second guard.
  ["/admin/palette", "AdminPalettePage", "owner"],
];

type Outcome = "page" | "login" | "403";

function outcome(access: Access, role: Role): Outcome {
  if (access === "public") return "page";
  if (role === "anonymous") return "login";
  if (access === "signed-in") return "page";
  if (access === "moderator") return role === "user" ? "403" : "page";
  if (access === "admin") return role === "admin" || role === "owner" ? "page" : "403";
  return role === "owner" ? "page" : "403";
}

/** The guard that answers 403: the admin area turns non-admins away before the owner guard is reached. */
function refusedBy(access: Access, role: Role): Access {
  return access === "owner" && role !== "admin" ? "admin" : access;
}

const CASES = ROUTES.flatMap(([path, page, access, landsOn]) =>
  ROLES.map((role) => ({ path, page, access, landsOn: landsOn ?? path, role, expected: outcome(access, role) })),
);

describe("App route table (path × role)", () => {
  it.each(CASES)("$path as $role → $expected", async ({ path, page, access, landsOn, role, expected }) => {
    const user = bootAs(role);
    renderApp(path);

    if (expected === "page") {
      expect(await screen.findByTestId("page")).toHaveTextContent(new RegExp(`^${page}$`));
      expect(location()).toBe(landsOn);
      // Map routes render without the content shell; everything else inside it.
      // The shell header is one link: logo, name and the "Map" chip.
      const shell = screen.queryByRole("link", { name: translate("common.backToMap") });
      if (page === "MapPage") expect(shell).toBeNull();
      else expect(shell).toBeInTheDocument();
      // The admin pages sit inside the real AdminLayout.
      const adminHeading = screen.queryByRole("heading", { level: 1, name: translate("admin.title") });
      if (access === "admin" || access === "owner") expect(adminHeading).toBeInTheDocument();
      else expect(adminHeading).toBeNull();
    } else if (expected === "login") {
      await waitFor(() => expect(location()).toBe(`/login?r=${encodeURIComponent(path)}`));
      expect(await screen.findByTestId("page")).toHaveTextContent(/^LoginPage$/);
    } else {
      expect(
        await screen.findByRole("heading", { name: translate("guards.forbidden.title") }),
      ).toBeInTheDocument();
      expect(screen.getByText(translate("guards.forbidden.body", { role: refusedBy(access, role) }))).toBeInTheDocument();
      expect(
        screen.getByText(translate("guards.forbidden.yourRole", { name: user!.name, role: user!.role })),
      ).toBeInTheDocument();
      expect(screen.queryByTestId("page")).toBeNull();
      // An admin on the owner's page is inside the admin area: its tabs stay, the page is the 403.
      const adminHeading = screen.queryByRole("heading", { level: 1, name: translate("admin.title") });
      if (access === "owner" && role === "admin") expect(adminHeading).toBeInTheDocument();
      else expect(adminHeading).toBeNull();
      expect(location()).toBe(path);
    }
  });

  it("keeps the query string in the sign-in return path", async () => {
    bootAs("anonymous");
    renderApp("/moderation/tickets?status=open&page=2");
    await waitFor(() =>
      expect(location()).toBe(`/login?r=${encodeURIComponent("/moderation/tickets?status=open&page=2")}`),
    );
  });

  it("shows the loading state, not the page, while /me is in flight", async () => {
    mockApi.getMe.mockReturnValue(pending());
    renderApp("/admin/users");
    expect(await screen.findByText(translate("common.loading"))).toBeInTheDocument();
    expect(screen.queryByTestId("page")).toBeNull();
    expect(screen.queryByRole("heading", { name: translate("guards.forbidden.title") })).toBeNull();
    expect(location()).toBe("/admin/users");
  });
});

/* ------------------------------------------------------------------ */
/* Boot refresh and the live suspension refresh                        */
/* ------------------------------------------------------------------ */

describe("App session wiring", () => {
  it("restores the session once on boot, also on a public page", async () => {
    const user = bootAs("user");
    renderApp("/");
    await screen.findByTestId("page");
    await waitFor(() => expect(useAuthStore.getState().status).toBe("authenticated"));
    expect(useAuthStore.getState().user).toEqual(user);
    expect(mockApi.getMe).toHaveBeenCalledTimes(1);
  });

  it("shares one GET /me between the boot refresh and a route guard", async () => {
    bootAs("admin");
    renderApp("/admin/users");
    await screen.findByTestId("page");
    expect(mockApi.getMe).toHaveBeenCalledTimes(1);
  });

  it("refetches /me on a live 'suspension' signal while signed in", async () => {
    const user = bootAs("user")!;
    renderApp("/account");
    await screen.findByTestId("page");
    await waitFor(() => expect(liveHandlerCount("suspension")).toBe(1));
    mockApi.getMe.mockResolvedValue({ ...user, banned: true, suspensionReason: "griefing" });
    // The embedded template overlay learns about the suspension from this event.
    const announced: Array<MeProfile | null> = [];
    const onMe = (event: Event) => announced.push((event as CustomEvent<MeProfile | null>).detail);
    window.addEventListener("openplace:me", onMe);
    try {
      emitLive("suspension");
      await waitFor(() => expect(useAuthStore.getState().user?.banned).toBe(true));
      expect(announced).toEqual([expect.objectContaining({ id: user.id, banned: true })]);
    } finally {
      window.removeEventListener("openplace:me", onMe);
    }
    expect(mockApi.getMe).toHaveBeenCalledTimes(2);
  });

  it("does not subscribe to 'suspension' while signed out", async () => {
    bootAs("anonymous");
    renderApp("/");
    await screen.findByTestId("page");
    await waitFor(() => expect(useAuthStore.getState().status).toBe("unauthenticated"));
    expect(onLiveMock).not.toHaveBeenCalledWith("suspension", expect.any(Function));
    expect(liveHandlerCount("suspension")).toBe(0);
  });

  it("drops the 'suspension' subscription after a logout", async () => {
    bootAs("user");
    renderApp("/");
    await waitFor(() => expect(liveHandlerCount("suspension")).toBe(1));
    act(() => useAuthStore.setState({ user: null, status: "unauthenticated" }));
    expect(liveHandlerCount("suspension")).toBe(0);
  });
});

/* ------------------------------------------------------------------ */
/* Error boundary                                                      */
/* ------------------------------------------------------------------ */

describe("App error boundary", () => {
  it("replaces a crashed page with the reload screen, and Retry reloads", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    stubControl.throwIn = "StorePage";
    bootAs("user");
    renderApp("/store");
    expect(await screen.findByRole("heading", { name: translate("common.error.title") })).toBeInTheDocument();
    expect(screen.getByText(translate("common.error.body"))).toBeInTheDocument();
    expect(screen.queryByTestId("page")).toBeNull();
    expect(consoleError).toHaveBeenCalledWith("Unrecoverable UI error:", expect.any(Error));

    const { fake, restore } = stubLocation();
    try {
      fireEvent.click(screen.getByRole("button", { name: translate("common.retry") }));
      expect(fake.reload).toHaveBeenCalledTimes(1);
    } finally {
      restore();
    }
  });

  it("offers a reload to the new build when a code chunk is missing after a deploy (audit B-49)", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    stubControl.throwIn = "StorePage";
    stubControl.error = new TypeError(
      "Failed to fetch dynamically imported module: https://openplace.live/assets/StorePage-old.js",
    );
    bootAs("user");
    renderApp("/store");
    expect(await screen.findByRole("heading", { name: translate("common.update.title") })).toBeInTheDocument();
    expect(screen.getByText(translate("common.update.body"))).toBeInTheDocument();
    const { fake, restore } = stubLocation();
    try {
      fireEvent.click(screen.getByRole("button", { name: translate("common.reload") }));
      expect(fake.reload).toHaveBeenCalledTimes(1);
    } finally {
      restore();
    }
  });
});
