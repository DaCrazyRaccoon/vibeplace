import { act, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/api";
import AdminLayout, { ModsSubTabs } from "@/pages/admin/AdminLayout";
import { useAuthStore } from "@/stores/auth";
import { type ApiMock, makeMe, resetApiMock } from "./helpers";

vi.mock("@/api", async () => {
  const types = await vi.importActual<typeof import("@/api/types")>("@/api/types");
  const { createApiMock } = await import("./helpers");
  return { ...types, API_MODE: "real", api: createApiMock() };
});

const mockApi = api as unknown as ApiMock;

const LIVE_TABS = [
  ["Dashboard", "/admin/dashboard"],
  ["Events", "/admin/events"],
  ["Mods", "/admin/mods"],
  ["Users", "/admin/users"],
  ["Alliances", "/admin/alliances"],
  ["Moderation log", "/admin/moderation-logs"],
  ["Activity", "/admin/activity"],
] as const;

function renderLayout(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/admin" element={<AdminLayout />}>
          <Route path="dashboard" element={<p>dashboard outlet</p>} />
          <Route path="mods" element={<p>mods outlet</p>} />
          <Route path="mods/reports-leaderboard" element={<p>reports outlet</p>} />
          <Route path="users" element={<p>users outlet</p>} />
          <Route path="palette" element={<p>palette outlet</p>} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
}

describe("AdminLayout tabs", () => {
  beforeEach(() => {
    resetApiMock(mockApi);
  });

  it("renders the Administration heading and a labelled tab nav", () => {
    renderLayout("/admin/dashboard");
    expect(screen.getByRole("heading", { level: 1, name: "Administration" })).toBeInTheDocument();
    expect(screen.getByRole("navigation", { name: "Administration" })).toBeInTheDocument();
  });

  it("in real mode shows exactly the seven live tabs, in order, with their routes", () => {
    renderLayout("/admin/dashboard");
    const nav = screen.getByRole("navigation", { name: "Administration" });
    const links = within(nav).getAllByRole("link");
    expect(links.map((link) => link.textContent)).toEqual(LIVE_TABS.map(([label]) => label));
    expect(links.map((link) => link.getAttribute("href"))).toEqual(LIVE_TABS.map(([, href]) => href));
  });

  it("keeps the mock-only Audit Logs and Ban Waves tabs out of real mode", () => {
    renderLayout("/admin/dashboard");
    expect(screen.queryByRole("link", { name: "Audit Logs" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Ban Waves" })).toBeNull();
  });

  it("marks only the current tab active", () => {
    renderLayout("/admin/users");
    const users = screen.getByRole("link", { name: "Users" });
    expect(users).toHaveAttribute("aria-current", "page");
    expect(users.className).toContain("bg-surface-sunken");
    const dashboard = screen.getByRole("link", { name: "Dashboard" });
    expect(dashboard).not.toHaveAttribute("aria-current");
    expect(dashboard.className).not.toContain("bg-surface-sunken");
  });

  it("the Mods tab is active on /admin/mods exactly", () => {
    renderLayout("/admin/mods");
    expect(screen.getByRole("link", { name: "Mods" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByText("mods outlet")).toBeInTheDocument();
  });

  it("R-72 / Q8z: the Mods tab stays highlighted on its reports sub-route", () => {
    renderLayout("/admin/mods/reports-leaderboard");
    const mods = screen.getByRole("link", { name: "Mods" });
    expect(mods).toHaveAttribute("aria-current", "page");
    expect(mods.className).toContain("bg-surface-sunken");
    expect(screen.getByRole("link", { name: "Dashboard" })).not.toHaveAttribute("aria-current");
    expect(screen.getByText("reports outlet")).toBeInTheDocument();
  });

  it("the owner gets the Colours tab after the live ones, linking to /admin/palette", () => {
    useAuthStore.setState({ user: makeMe({ role: "owner" }), status: "authenticated" });
    renderLayout("/admin/dashboard");
    const links = within(screen.getByRole("navigation", { name: "Administration" })).getAllByRole("link");
    expect(links.map((link) => link.textContent)).toEqual([...LIVE_TABS.map(([label]) => label), "Colours"]);
    expect(screen.getByRole("link", { name: "Colours" })).toHaveAttribute("href", "/admin/palette");
  });

  it("shows Link requests only where the server has the form switched on", () => {
    useAuthStore.setState({ user: makeMe({ role: "admin", linkForm: { enabled: false, status: "none" } }), status: "authenticated" });
    const { unmount } = renderLayout("/admin/dashboard");
    expect(screen.queryByRole("link", { name: "Link requests" })).toBeNull();
    unmount();
    useAuthStore.setState({ user: makeMe({ role: "admin", linkForm: { enabled: true, status: "none" } }), status: "authenticated" });
    renderLayout("/admin/dashboard");
    const links = within(screen.getByRole("navigation", { name: "Administration" })).getAllByRole("link");
    expect(links.map((link) => link.textContent)).toEqual([...LIVE_TABS.map(([label]) => label), "Link requests"]);
    expect(screen.getByRole("link", { name: "Link requests" })).toHaveAttribute("href", "/admin/linking");
  });

  it.each(["admin", "moderator", "user"] as const)("hides the Colours tab from a signed-in %s", (role) => {
    useAuthStore.setState({ user: makeMe({ role }), status: "authenticated" });
    renderLayout("/admin/dashboard");
    expect(screen.queryByRole("link", { name: "Colours" })).toBeNull();
    expect(within(screen.getByRole("navigation", { name: "Administration" })).getAllByRole("link")).toHaveLength(LIVE_TABS.length);
  });

  it("hides the Colours tab while nobody is signed in", () => {
    renderLayout("/admin/dashboard");
    expect(screen.queryByRole("link", { name: "Colours" })).toBeNull();
  });

  it("marks the Colours tab active on /admin/palette", () => {
    useAuthStore.setState({ user: makeMe({ role: "owner" }), status: "authenticated" });
    renderLayout("/admin/palette");
    expect(screen.getByRole("link", { name: "Colours" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: "Dashboard" })).not.toHaveAttribute("aria-current");
    expect(screen.getByText("palette outlet")).toBeInTheDocument();
  });

  it("shows and hides the Colours tab when the role changes while the layout is open", () => {
    useAuthStore.setState({ user: makeMe({ role: "admin" }), status: "authenticated" });
    renderLayout("/admin/dashboard");
    expect(screen.queryByRole("link", { name: "Colours" })).toBeNull();
    act(() => useAuthStore.setState({ user: makeMe({ role: "owner" }) }));
    expect(screen.getByRole("link", { name: "Colours" })).toBeInTheDocument();
    act(() => useAuthStore.setState({ user: makeMe({ role: "admin" }) }));
    expect(screen.queryByRole("link", { name: "Colours" })).toBeNull();
  });

  it("renders the matched child route through the outlet", () => {
    renderLayout("/admin/dashboard");
    expect(screen.getByText("dashboard outlet")).toBeInTheDocument();
    expect(screen.queryByText("users outlet")).toBeNull();
  });
});

// The role gate in front of AdminLayout (RequireRole admin: 403 for
// moderators and players; sign-in redirect; loading
// state while /me is in flight) is tested against the real App.tsx route
// table in src/test/app/routes.test.tsx (audit T-15).

describe("ModsSubTabs", () => {
  afterEach(() => {
    window.history.replaceState({}, "", "/");
  });

  it("links to both mods pages inside a labelled nav (R-72: links, not tabs without panels)", () => {
    render(
      <MemoryRouter initialEntries={["/admin/mods"]}>
        <ModsSubTabs />
      </MemoryRouter>,
    );
    const nav = screen.getByRole("navigation", { name: "Mods" });
    expect(within(nav).getByRole("link", { name: "Moderator leaderboard" })).toHaveAttribute("href", "/admin/mods");
    expect(within(nav).getByRole("link", { name: "Moderator reports leaderboard" })).toHaveAttribute(
      "href",
      "/admin/mods/reports-leaderboard",
    );
    expect(screen.queryByRole("tab")).toBeNull();
  });

  it("derives the active sub-tab from the router location (Batch 4, F5-18)", () => {
    render(
      <MemoryRouter initialEntries={["/admin/mods/reports-leaderboard"]}>
        <ModsSubTabs />
      </MemoryRouter>,
    );
    expect(screen.getByRole("link", { name: "Moderator reports leaderboard" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: "Moderator leaderboard" })).not.toHaveAttribute("aria-current");
  });

  it("ignores the window location: the router says leaderboard, so leaderboard is active", () => {
    window.history.replaceState({}, "", "/admin/mods/reports-leaderboard");
    render(
      <MemoryRouter initialEntries={["/admin/mods"]}>
        <ModsSubTabs />
      </MemoryRouter>,
    );
    expect(screen.getByRole("link", { name: "Moderator leaderboard" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: "Moderator reports leaderboard" })).not.toHaveAttribute("aria-current");
  });
});

describe("AdminLayout in mock mode", () => {
  afterEach(() => {
    vi.doUnmock("@/api");
    vi.resetModules();
  });

  it("adds the Audit Logs and Ban Waves tabs after the live ones", async () => {
    vi.resetModules();
    vi.doMock("@/api", async () => {
      const types = await vi.importActual<typeof import("@/api/types")>("@/api/types");
      const { createApiMock } = await import("./helpers");
      return { ...types, API_MODE: "mock", api: createApiMock() };
    });
    const { default: MockModeLayout } = await import("@/pages/admin/AdminLayout");
    render(
      <MemoryRouter initialEntries={["/admin/dashboard"]}>
        <Routes>
          <Route path="/admin" element={<MockModeLayout />}>
            <Route path="dashboard" element={<p>dashboard outlet</p>} />
          </Route>
        </Routes>
      </MemoryRouter>,
    );
    const nav = screen.getByRole("navigation", { name: "Administration" });
    const links = within(nav).getAllByRole("link");
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      ...LIVE_TABS.map(([, href]) => href),
      "/admin/audit-logs",
      "/admin/ban-waves",
    ]);
    expect(within(nav).getByRole("link", { name: "Audit Logs" })).toBeInTheDocument();
    expect(within(nav).getByRole("link", { name: "Ban Waves" })).toBeInTheDocument();
  });
});
