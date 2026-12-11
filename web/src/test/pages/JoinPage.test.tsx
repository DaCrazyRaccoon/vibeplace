import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { api, ApiError } from "@/api";
import { translate as t } from "@/i18n";
import { useAuthStore } from "@/stores/auth";
import JoinPage from "@/pages/JoinPage";
import { deferred, makeUser, renderAt, resetMockApi, type MockApi } from "./helpers";

vi.mock("@/api", async () => {
  const types = await vi.importActual<typeof import("@/api/types")>("@/api/types");
  const { createMockApi } = await import("./helpers");
  return { ...types, API_MODE: "real", api: createMockApi() };
});

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), loading: vi.fn(() => 1), info: vi.fn(), dismiss: vi.fn() },
}));

const mockApi = api as unknown as MockApi;

function signedIn() {
  useAuthStore.setState({ user: makeUser(), status: "authenticated" });
}
function signedOut() {
  useAuthStore.setState({ user: null, status: "unauthenticated" });
}

describe("JoinPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetMockApi(mockApi);
    useAuthStore.setState(useAuthStore.getInitialState(), true);
  });

  it("shows only the loading state until the session is resolved", () => {
    useAuthStore.setState({ status: "loading" });
    renderAt(<JoinPage />, "/join?invite=abc");
    expect(screen.getByText(t("join.title"))).toBeInTheDocument();
    expect(screen.queryByText(t("join.body"))).not.toBeInTheDocument();
  });

  it("explains a missing invite and offers a link back to the map", () => {
    signedIn();
    renderAt(<JoinPage />, "/join");
    expect(screen.getByText(t("join.missingInvite"))).toBeInTheDocument();
    expect(screen.getByRole("link", { name: t("common.backToMap") })).toHaveAttribute("href", "/");
    expect(screen.queryByRole("button", { name: t("join.accept") })).not.toBeInTheDocument();
  });

  it("asks a signed-out visitor to sign in with a return link to this invite", () => {
    signedOut();
    renderAt(<JoinPage />, "/join?invite=abc");
    expect(screen.getByText(t("join.body"))).toBeInTheDocument();
    expect(screen.getByText(t("join.signedOut"))).toBeInTheDocument();
    expect(screen.getByRole("link", { name: t("join.signIn") })).toHaveAttribute(
      "href",
      `/login?r=${encodeURIComponent("/join?invite=abc")}`,
    );
  });

  it("B-72: keeps an invite with & or # intact through the sign-in return path", () => {
    signedOut();
    renderAt(<JoinPage />, `/join?invite=${encodeURIComponent("a&b#c")}`);
    const href = screen.getByRole("link", { name: t("join.signIn") }).getAttribute("href")!;
    const returnTo = new URLSearchParams(href.split("?")[1]).get("r")!;
    expect(returnTo).toBe(`/join?invite=${encodeURIComponent("a&b#c")}`);
    expect(new URLSearchParams(returnTo.split("?")[1]).get("invite")).toBe("a&b#c");
  });

  it("accepts ?code= as an alias for ?invite=", () => {
    signedOut();
    renderAt(<JoinPage />, "/join?code=xyz");
    expect(screen.getByRole("link", { name: t("join.signIn") })).toHaveAttribute(
      "href",
      `/login?r=${encodeURIComponent("/join?invite=xyz")}`,
    );
  });

  it("prefers ?invite= over ?code= when both are present", async () => {
    signedIn();
    mockApi.joinAlliance.mockResolvedValue({ success: true });
    renderAt(<JoinPage />, "/join?code=other&invite=first");
    await userEvent.click(screen.getByRole("button", { name: t("join.accept") }));
    await waitFor(() => expect(mockApi.joinAlliance).toHaveBeenCalledWith("first"));
  });

  it("joins the alliance, toasts, and navigates home on success", async () => {
    signedIn();
    mockApi.joinAlliance.mockResolvedValue({ success: true });
    renderAt(<JoinPage />, "/join?invite=abc");
    await userEvent.click(screen.getByRole("button", { name: t("join.accept") }));
    await waitFor(() => expect(mockApi.joinAlliance).toHaveBeenCalledWith("abc"));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith(t("join.success")));
    await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/"));
  });

  it("shows the ApiError message inline and stays on the page", async () => {
    signedIn();
    mockApi.joinAlliance.mockRejectedValue(new ApiError(404, "Invite not found"));
    renderAt(<JoinPage />, "/join?invite=abc");
    await userEvent.click(screen.getByRole("button", { name: t("join.accept") }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Invite not found");
    expect(screen.getByTestId("location").textContent).toBe("/join?invite=abc");
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("says that a link has expired or is used up (410, group A)", async () => {
    signedIn();
    mockApi.joinAlliance.mockRejectedValueOnce(new ApiError(410, "This invite link has expired"));
    mockApi.joinAlliance.mockRejectedValueOnce(new ApiError(410, "This invite link has no uses left"));
    renderAt(<JoinPage />, "/join?invite=abc");
    await userEvent.click(screen.getByRole("button", { name: t("join.accept") }));
    expect(await screen.findByRole("alert")).toHaveTextContent("This invite link has expired.");
    await userEvent.click(screen.getByRole("button", { name: t("join.accept") }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("This invite link has no uses left."));
  });

  it("shows the join.error copy for a non-ApiError failure", async () => {
    signedIn();
    mockApi.joinAlliance.mockRejectedValue(new Error("boom"));
    renderAt(<JoinPage />, "/join?invite=abc");
    await userEvent.click(screen.getByRole("button", { name: t("join.accept") }));
    expect(await screen.findByRole("alert")).toHaveTextContent(t("join.error"));
  });

  it("disables the accept button while the request is pending and clears a previous error", async () => {
    signedIn();
    mockApi.joinAlliance.mockRejectedValueOnce(new ApiError(409, "Already a member"));
    renderAt(<JoinPage />, "/join?invite=abc");
    await userEvent.click(screen.getByRole("button", { name: t("join.accept") }));
    await screen.findByRole("alert");
    const pending = deferred<{ success: true }>();
    mockApi.joinAlliance.mockReturnValueOnce(pending.promise);
    await userEvent.click(screen.getByRole("button", { name: t("join.accept") }));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: t("join.accept") })).toBeDisabled();
    pending.resolve({ success: true });
    await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/"));
  });
});
