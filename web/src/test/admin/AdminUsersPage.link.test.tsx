/** Group F on the admin Users page: the `?user=` deep link of the link requests page and "Remove form link". */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/api";
import { translate as t } from "@/i18n";
import { useAuthStore } from "@/stores/auth";
import AdminUsersPage from "@/pages/admin/AdminUsersPage";
import { type ApiMock, installRadixPolyfills, makeAdminUser, makeMe, resetApiMock } from "./helpers";

vi.mock("@/api", async () => {
  const types = await vi.importActual<typeof import("@/api/types")>("@/api/types");
  const { createApiMock } = await import("./helpers");
  return { ...types, API_MODE: "real", api: createApiMock() };
});

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), loading: vi.fn(), dismiss: vi.fn() },
}));

vi.mock("@/components/staff/UserProfileModeration", () => ({
  UserProfileModeration: ({ userId }: { userId: number }) => <p>profile moderation for {userId}</p>,
}));

const mockApi = api as unknown as ApiMock;

function prime(detail = makeAdminUser()) {
  mockApi.getAdminUser.mockResolvedValue(detail);
  mockApi.getAdminUserNotes.mockResolvedValue({ notes: [] });
  mockApi.getAdminUserTickets.mockResolvedValue({ closedTotal: 0, ignored: 0, timeouts: 0, bans: 0, rclosedTotal: 0, rignored: 0, rtimeouts: 0, rbans: 0 });
  mockApi.getAdminUserPurchases.mockResolvedValue({ purchases: [] });
  mockApi.getPixelDeletions.mockResolvedValue({ batches: [], appealDays: 90 });
}

function renderPage() {
  return render(
    <MemoryRouter initialEntries={["/admin/users"]}>
      <AdminUsersPage />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  installRadixPolyfills();
  resetApiMock(mockApi);
  vi.clearAllMocks();
  useAuthStore.setState({ user: makeMe({ id: 1, role: "admin" }), status: "authenticated" });
});

afterEach(() => {
  window.history.replaceState(null, "", "/");
});

describe("AdminUsersPage: /admin/users?user=", () => {
  it("opens the account the link names", async () => {
    const detail = makeAdminUser();
    prime(detail);
    window.history.replaceState(null, "", `/admin/users?user=${detail.userId}`);
    renderPage();
    expect(await screen.findByText(detail.name)).toBeInTheDocument();
    expect(mockApi.getAdminUser).toHaveBeenCalledWith(detail.userId);
    expect(screen.getByLabelText("User ID or name")).toHaveValue(String(detail.userId));
    await screen.findByText(`profile moderation for ${detail.userId}`);
  });

  it("looks nothing up without the parameter or with a bad one", () => {
    window.history.replaceState(null, "", "/admin/users?user=abc");
    renderPage();
    expect(mockApi.getAdminUser).not.toHaveBeenCalled();
  });
});

describe("AdminUsersPage: allow VPN", () => {
  const open = async () => {
    const detail = makeAdminUser({ vpn_allowed: false });
    prime(detail);
    window.history.replaceState(null, "", `/admin/users?user=${detail.userId}`);
    renderPage();
    return { detail, toggle: await screen.findByRole("switch", { name: /Allow VPN/ }) };
  };

  it("turns on for the account and reads it again", async () => {
    const { detail, toggle } = await open();
    expect(toggle).not.toBeChecked();
    mockApi.setAdminUserVpnAllowed.mockResolvedValue({ success: true });
    mockApi.getAdminUser.mockResolvedValue(makeAdminUser({ vpn_allowed: true }));
    fireEvent.click(toggle);
    await waitFor(() => expect(mockApi.setAdminUserVpnAllowed).toHaveBeenCalledWith(detail.userId, true));
    await waitFor(() => expect(toggle).toBeEnabled());
    expect(toggle).toBeChecked();
  });

  it("goes back when the server refuses", async () => {
    const { toggle } = await open();
    mockApi.setAdminUserVpnAllowed.mockRejectedValue(new Error("down"));
    fireEvent.click(toggle);
    await waitFor(() => expect(toggle).toBeEnabled());
    expect(toggle).not.toBeChecked();
  });
});

describe("AdminUsersPage: remove form link", () => {
  it("is offered only for an account linked by the form, and reads the account again after", async () => {
    const detail = makeAdminUser({ form_linked: true });
    prime(detail);
    window.history.replaceState(null, "", `/admin/users?user=${detail.userId}`);
    renderPage();
    const button = await screen.findByRole("button", { name: t("admin.users.formLink.remove") });
    mockApi.removeFormLink.mockResolvedValue({ success: true });
    mockApi.getAdminUser.mockResolvedValue(makeAdminUser());
    fireEvent.click(button);
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: t("admin.users.formLink.remove") }));
    await waitFor(() => expect(mockApi.removeFormLink).toHaveBeenCalledWith(detail.userId));
    await waitFor(() => expect(screen.queryByRole("button", { name: t("admin.users.formLink.remove") })).not.toBeInTheDocument());
    expect(mockApi.getAdminUser).toHaveBeenCalledTimes(2);
  });

  it("is absent for other accounts", async () => {
    const detail = makeAdminUser();
    prime(detail);
    window.history.replaceState(null, "", `/admin/users?user=${detail.userId}`);
    renderPage();
    await screen.findByText(`profile moderation for ${detail.userId}`);
    expect(screen.queryByRole("button", { name: t("admin.users.formLink.remove") })).not.toBeInTheDocument();
  });
});
