/** Group F: the admin "Link requests" page. */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { api, ApiError } from "@/api";
import type { AdminLinkRequest, AdminLinkRequestsPage as LinkRequestsPage } from "@/api/types-link";
import { translate as t } from "@/i18n";
import AdminLinkRequestsPage from "@/pages/admin/AdminLinkRequestsPage";
import { type ApiMock, chooseOption, confirmDialog, deferred, installRadixPolyfills, resetApiMock } from "./helpers";

vi.mock("@/api", async () => {
  const types = await vi.importActual<typeof import("@/api/types")>("@/api/types");
  const { createApiMock } = await import("./helpers");
  return { ...types, API_MODE: "real", api: createApiMock() };
});

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), loading: vi.fn(), dismiss: vi.fn() },
}));

const live = vi.hoisted(() => ({ handlers: new Map<string, () => void>() }));
vi.mock("@/lib/live", () => ({
  onLive: (event: string, handler: () => void) => {
    live.handlers.set(event, handler);
    return () => live.handlers.delete(event);
  },
}));

const mockApi = api as unknown as ApiMock;
installRadixPolyfills();

function request(overrides: Partial<AdminLinkRequest> = {}): AdminLinkRequest {
  return {
    id: 3,
    userId: 10,
    name: "Newbie",
    username: "newbie",
    accountCreatedAt: "2026-11-01T08:00:00.000Z",
    pixelsPainted: 1234,
    banned: false,
    formLinked: false,
    answers: [
      { question: "Who are you?", answer: "I am Newbie.\nI like owls." },
      { question: "Who invited you?", answer: "Pixel Pro" },
    ],
    status: "pending",
    staffNote: null,
    decidedBy: null,
    decidedByName: null,
    createdAt: "2026-12-10T09:00:00.000Z",
    decidedAt: null,
    ...overrides,
  };
}

function pageOf(requests: AdminLinkRequest[], overrides: Partial<LinkRequestsPage> = {}): LinkRequestsPage {
  return { requests, page: 1, pageSize: 20, total: requests.length, pending: requests.filter((r) => r.status === "pending").length, ...overrides };
}

function renderPage() {
  return render(
    <MemoryRouter initialEntries={["/admin/linking"]}>
      <AdminLinkRequestsPage />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  resetApiMock(mockApi);
  live.handlers.clear();
});

describe("AdminLinkRequestsPage", () => {
  it("lists the pending requests with the player, the account facts and the answers", async () => {
    mockApi.getAdminLinkRequests.mockResolvedValue(pageOf([request()]));
    renderPage();
    expect(screen.getByRole("heading", { name: t("admin.linking.title") })).toBeInTheDocument();
    const player = await screen.findByRole("link", { name: "Newbie" });
    expect(mockApi.getAdminLinkRequests).toHaveBeenCalledWith("pending", 1);
    expect(player).toHaveAttribute("href", "/admin/users?user=10");
    const row = player.closest("li")!;
    expect(within(row).getByText("#10")).toBeInTheDocument();
    expect(within(row).getByText("1,234 pixels")).toBeInTheDocument();
    expect(within(row).getByText(/^Joined /)).toBeInTheDocument();
    expect(within(row).getByText("Who are you?")).toBeInTheDocument();
    expect(within(row).getByText(/I am Newbie\./)).toBeInTheDocument();
    expect(within(row).getByText("Pixel Pro")).toBeInTheDocument();
    expect(within(row).getByRole("button", { name: t("admin.linking.approve") })).toBeInTheDocument();
    expect(within(row).getByRole("button", { name: t("admin.linking.decline") })).toBeInTheDocument();
    expect(screen.getByText("1 waiting")).toBeInTheDocument();
  });

  it("shows a placeholder while loading, then the empty state", async () => {
    const answer = deferred<LinkRequestsPage>();
    mockApi.getAdminLinkRequests.mockReturnValue(answer.promise);
    renderPage();
    expect(screen.getByRole("status", { name: t("common.loadingLabel") })).toBeInTheDocument();
    answer.resolve(pageOf([]));
    expect(await screen.findByText(t("admin.linking.empty.pending"))).toBeInTheDocument();
    expect(screen.queryByText(/^\d+ waiting$/)).not.toBeInTheDocument();
  });

  it("shows an error with a retry", async () => {
    mockApi.getAdminLinkRequests.mockRejectedValueOnce(new Error("offline"));
    renderPage();
    const retry = await screen.findByRole("button", { name: t("common.retry") });
    mockApi.getAdminLinkRequests.mockResolvedValue(pageOf([request()]));
    fireEvent.click(retry);
    expect(await screen.findByRole("link", { name: "Newbie" })).toBeInTheDocument();
  });

  it("approves at once and reads the list again", async () => {
    mockApi.getAdminLinkRequests.mockResolvedValueOnce(pageOf([request()]));
    mockApi.getAdminLinkRequests.mockResolvedValue(pageOf([]));
    mockApi.approveLinkRequest.mockResolvedValue({ success: true, userId: 10 });
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: t("admin.linking.approve") }));
    await waitFor(() => expect(mockApi.approveLinkRequest).toHaveBeenCalledWith(3));
    expect(await screen.findByText(t("admin.linking.empty.pending"))).toBeInTheDocument();
    expect(toast.success).toHaveBeenCalledWith(t("admin.linking.approved"));
    expect(mockApi.getAdminLinkRequests).toHaveBeenCalledTimes(2);
  });

  it("declines after asking, with the optional note", async () => {
    mockApi.getAdminLinkRequests.mockResolvedValue(pageOf([request()]));
    const answer = deferred<{ success: true; userId: number }>();
    mockApi.declineLinkRequest.mockReturnValue(answer.promise);
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: t("admin.linking.decline") }));
    const dialog = await screen.findByRole("alertdialog", { name: t("admin.linking.decline.title", { name: "Newbie" }) });
    expect(mockApi.declineLinkRequest).not.toHaveBeenCalled();
    const note = within(dialog).getByLabelText(t("admin.linking.decline.note"));
    expect(note).toHaveAttribute("maxlength", "200");
    fireEvent.change(note, { target: { value: "  Who invited you?  " } });
    await confirmDialog(t("admin.linking.decline"));
    await waitFor(() => expect(mockApi.declineLinkRequest).toHaveBeenCalledWith(3, "Who invited you?"));
    await act(async () => answer.resolve({ success: true, userId: 10 }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(toast.success).toHaveBeenCalledWith(t("admin.linking.declined"));
    await waitFor(() => expect(mockApi.getAdminLinkRequests).toHaveBeenCalledTimes(2));
    await act(async () => {});
  });

  it("declines without a note", async () => {
    mockApi.getAdminLinkRequests.mockResolvedValue(pageOf([request()]));
    const answer = deferred<{ success: true; userId: number }>();
    mockApi.declineLinkRequest.mockReturnValue(answer.promise);
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: t("admin.linking.decline") }));
    await confirmDialog(t("admin.linking.decline"));
    await waitFor(() => expect(mockApi.declineLinkRequest).toHaveBeenCalledWith(3, undefined));
    await act(async () => answer.resolve({ success: true, userId: 10 }));
    await waitFor(() => expect(mockApi.getAdminLinkRequests).toHaveBeenCalledTimes(2));
    await act(async () => {});
  });

  it("shows the server's refusal and reads the list again", async () => {
    mockApi.getAdminLinkRequests.mockResolvedValue(pageOf([request()]));
    mockApi.approveLinkRequest.mockRejectedValue(new ApiError(409, "This request was decided already", { error: "This request was decided already", status: 409 }));
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: t("admin.linking.approve") }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("This request was decided already"));
    await waitFor(() => expect(mockApi.getAdminLinkRequests).toHaveBeenCalledTimes(2));
  });

  it("filters by status: a decided request shows who decided and the note, no buttons", async () => {
    mockApi.getAdminLinkRequests.mockResolvedValueOnce(pageOf([]));
    renderPage();
    await screen.findByText(t("admin.linking.empty.pending"));
    mockApi.getAdminLinkRequests.mockResolvedValue(
      pageOf([request({ status: "declined", staffNote: "Tell us more.", decidedBy: 1, decidedByName: "Site Admin", decidedAt: "2026-12-10T10:00:00.000Z" })]),
    );
    await chooseOption(screen.getByRole("combobox", { name: t("admin.linking.filter") }), t("admin.linking.filter.declined"));
    await waitFor(() => expect(mockApi.getAdminLinkRequests).toHaveBeenLastCalledWith("declined", 1));
    const row = (await screen.findByRole("link", { name: "Newbie" })).closest("li")!;
    expect(within(row).getByText(/^By Site Admin, /)).toBeInTheDocument();
    expect(within(row).getByText(t("admin.linking.staffNote", { note: "Tell us more." }))).toBeInTheDocument();
    expect(within(row).getByText(t("linking.state.declined"))).toBeInTheDocument();
    expect(within(row).queryByRole("button")).not.toBeInTheDocument();
  });

  it("shows an account that is gone without a link", async () => {
    mockApi.getAdminLinkRequests.mockResolvedValue(pageOf([request({ name: null, username: null, accountCreatedAt: null, pixelsPainted: 1 })]));
    renderPage();
    expect(await screen.findByText(t("admin.linking.gone"))).toBeInTheDocument();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    expect(screen.getByText("1 pixel")).toBeInTheDocument();
    expect(screen.getByText("-")).toBeInTheDocument();
  });

  it("pages through a long list", async () => {
    mockApi.getAdminLinkRequests.mockResolvedValue(pageOf([request()], { total: 45 }));
    renderPage();
    await screen.findByRole("link", { name: "Newbie" });
    fireEvent.click(screen.getByRole("button", { name: "2" }));
    await waitFor(() => expect(mockApi.getAdminLinkRequests).toHaveBeenLastCalledWith("pending", 2));
  });

  it("reads the list again on the live signal", async () => {
    mockApi.getAdminLinkRequests.mockResolvedValue(pageOf([]));
    renderPage();
    await screen.findByText(t("admin.linking.empty.pending"));
    mockApi.getAdminLinkRequests.mockResolvedValue(pageOf([request()]));
    live.handlers.get("link-request")!();
    expect(await screen.findByRole("link", { name: "Newbie" })).toBeInTheDocument();
  });
});
