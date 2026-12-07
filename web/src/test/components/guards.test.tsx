import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { ForbiddenPage, RequireAuth, RequireRole } from "@/components/guards";
import { useAuthStore } from "@/stores/auth";
import { apiMock, resetApiMock } from "./helpers/api-mock";
import { makeUser, makeUserWithRole } from "./helpers/fixtures";
import { resetStores } from "./helpers/stores";
import type { UserRole } from "@/api/types";

vi.mock("@/api", async () => (await import("./helpers/api-mock")).apiModule());

function LocationProbe() {
  const location = useLocation();
  return <p data-testid="location">{location.pathname + location.search}</p>;
}

function renderAt(path: string, element: React.ReactNode) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/login" element={<LocationProbe />} />
        <Route path="*" element={element} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  resetStores();
  resetApiMock();
});

describe("RequireAuth", () => {
  it("kicks off a /me refresh while idle and shows the loading state", () => {
    apiMock.getMe.mockReturnValue(new Promise(() => {}));
    renderAt("/account", (
      <RequireAuth>
        <p>secret</p>
      </RequireAuth>
    ));
    expect(apiMock.getMe).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Loading…")).toBeInTheDocument();
    expect(screen.queryByText("secret")).toBeNull();
    expect(useAuthStore.getState().status).toBe("loading");
  });

  it("does not refresh again while already loading", () => {
    useAuthStore.setState({ status: "loading" });
    renderAt("/account", (
      <RequireAuth>
        <p>secret</p>
      </RequireAuth>
    ));
    expect(apiMock.getMe).not.toHaveBeenCalled();
    expect(screen.getByText("Loading…")).toBeInTheDocument();
  });

  it("redirects unauthenticated visitors to /login with the return path encoded", () => {
    useAuthStore.setState({ status: "unauthenticated", user: null });
    renderAt("/moderation?tab=all", (
      <RequireAuth>
        <p>secret</p>
      </RequireAuth>
    ));
    expect(screen.getByTestId("location")).toHaveTextContent(
      `/login?r=${encodeURIComponent("/moderation?tab=all")}`,
    );
    expect(screen.queryByText("secret")).toBeNull();
  });

  it("renders children once authenticated", () => {
    useAuthStore.setState({ status: "authenticated", user: makeUser() });
    renderAt("/account", (
      <RequireAuth>
        <p>secret</p>
      </RequireAuth>
    ));
    expect(screen.getByText("secret")).toBeInTheDocument();
    expect(apiMock.getMe).not.toHaveBeenCalled();
  });

  it("renders children after the refresh resolves", async () => {
    apiMock.getMe.mockResolvedValue(makeUser());
    renderAt("/account", (
      <RequireAuth>
        <p>secret</p>
      </RequireAuth>
    ));
    expect(await screen.findByText("secret")).toBeInTheDocument();
  });

});

describe("RequireRole", () => {
  it("shows the loading state while idle and triggers a refresh", () => {
    apiMock.getMe.mockReturnValue(new Promise(() => {}));
    renderAt("/admin", (
      <RequireRole role="admin">
        <p>admin stuff</p>
      </RequireRole>
    ));
    expect(apiMock.getMe).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Loading…")).toBeInTheDocument();
  });

  it("redirects unauthenticated visitors to /login", () => {
    useAuthStore.setState({ status: "unauthenticated", user: null });
    renderAt("/admin/users", (
      <RequireRole role="admin">
        <p>admin stuff</p>
      </RequireRole>
    ));
    expect(screen.getByTestId("location")).toHaveTextContent(`/login?r=${encodeURIComponent("/admin/users")}`);
  });

  it("redirects when authenticated but the user object is missing", () => {
    useAuthStore.setState({ status: "authenticated", user: null });
    renderAt("/admin", (
      <RequireRole role="admin">
        <p>admin stuff</p>
      </RequireRole>
    ));
    expect(screen.getByTestId("location")).toHaveTextContent("/login?r=%2Fadmin");
  });

  it.each<[UserRole, "moderator" | "admin", boolean]>([
    // A role string that is not on the staff list (the removed global_moderator) is not staff.
    ["global_moderator" as UserRole, "moderator", false],
    ["user", "moderator", false],
    ["deleted", "moderator", false],
    ["moderator", "moderator", true],
    ["admin", "moderator", true],
    ["user", "admin", false],
    ["moderator", "admin", false],
    ["admin", "admin", true],
  ])("role %s requesting %s → allowed=%s", (userRole, required, allowed) => {
    useAuthStore.setState({ status: "authenticated", user: makeUserWithRole(userRole) });
    renderAt("/staff", (
      <RequireRole role={required}>
        <p>staff stuff</p>
      </RequireRole>
    ));
    if (allowed) {
      expect(screen.getByText("staff stuff")).toBeInTheDocument();
      expect(screen.queryByText("Access restricted")).toBeNull();
    } else {
      expect(screen.queryByText("staff stuff")).toBeNull();
      expect(screen.getByRole("heading", { name: "Access restricted" })).toBeInTheDocument();
    }
  });

  it("explains the required role and the current role on the 403 page", () => {
    useAuthStore.setState({ status: "authenticated", user: makeUserWithRole("moderator", { name: "Mia" }) });
    renderAt("/admin", (
      <RequireRole role="admin">
        <p>admin stuff</p>
      </RequireRole>
    ));
    expect(screen.getByText("This area requires the admin role.")).toBeInTheDocument();
    expect(screen.getByText("You are signed in as Mia (moderator).")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to the map" })).toHaveAttribute("href", "/");
  });
});

describe("ForbiddenPage", () => {
  it("omits the signed-in line when there is no user", () => {
    render(
      <MemoryRouter>
        <ForbiddenPage requiredRole="moderator" />
      </MemoryRouter>,
    );
    expect(screen.getByText("This area requires the moderator role.")).toBeInTheDocument();
    expect(screen.queryByText(/You are signed in as/)).toBeNull();
  });

  it("R-72: goes back to the map with a router link (no full page reload)", () => {
    function Probe() {
      const location = useLocation();
      return <p data-testid="where">{location.pathname}</p>;
    }
    render(
      <MemoryRouter initialEntries={["/admin"]}>
        <ForbiddenPage requiredRole="admin" />
        <Probe />
      </MemoryRouter>,
    );
    const link = screen.getByRole("link", { name: "Back to the map" });
    // A plain <a href="/"> would reload the page; a router link navigates in place.
    fireEvent.click(link);
    expect(screen.getByTestId("where")).toHaveTextContent(/^\/$/);
  });
});
