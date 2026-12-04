import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { api, ApiError } from "@/api";
import { translate as t } from "@/i18n";
import ResetPage from "@/pages/auth/ResetPage";
import { deferred, renderAt, resetMockApi, type MockApi } from "./helpers";

vi.mock("@/api", async () => {
  const types = await vi.importActual<typeof import("@/api/types")>("@/api/types");
  const { createMockApi } = await import("./helpers");
  return { ...types, API_MODE: "real", api: createMockApi() };
});

const mockApi = api as unknown as MockApi;

function submitWith(email: string) {
  fireEvent.change(screen.getByLabelText(t("common.email")), { target: { value: email } });
  fireEvent.submit(screen.getByLabelText(t("common.email")).closest("form")!);
}

describe("ResetPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetMockApi(mockApi);
  });

  it("renders the request form with a back-to-login link", () => {
    renderAt(<ResetPage />, "/login/reset");
    expect(screen.getByText(t("auth.reset.title"), { selector: "div" })).toBeInTheDocument();
    expect(screen.getByText(t("auth.reset.body"))).toBeInTheDocument();
    expect(screen.getByLabelText(t("common.email"))).toHaveAttribute("type", "email");
    expect(screen.getByRole("button", { name: t("auth.reset.submit") })).toBeEnabled();
    expect(screen.getByRole("link", { name: t("auth.reset.backToLogin") })).toHaveAttribute("href", "/login");
    expect(mockApi.requestPasswordReset).not.toHaveBeenCalled();
  });

  it("requests a reset for the trimmed email and shows the sent screen", async () => {
    mockApi.requestPasswordReset.mockResolvedValue({ success: true });
    renderAt(<ResetPage />, "/login/reset");
    submitWith("  someone@example.com  ");
    await waitFor(() =>
      expect(mockApi.requestPasswordReset).toHaveBeenCalledWith({ email: "someone@example.com" }),
    );
    expect(await screen.findByRole("heading", { name: t("auth.reset.sent.title") })).toBeInTheDocument();
    expect(screen.getByText(t("auth.reset.sent.body"))).toBeInTheDocument();
    expect(screen.getByRole("link", { name: t("auth.reset.backToLogin") })).toHaveAttribute("href", "/login");
    expect(screen.queryByLabelText(t("common.email"))).not.toBeInTheDocument();
  });

  it("shows the ApiError message and stays on the form", async () => {
    mockApi.requestPasswordReset.mockRejectedValue(new ApiError(429, "Too many requests"));
    renderAt(<ResetPage />, "/login/reset");
    submitWith("someone@example.com");
    expect(await screen.findByRole("alert")).toHaveTextContent("Too many requests");
    expect(screen.getByLabelText(t("common.email"))).toBeInTheDocument();
  });

  it("shows the generic error title for a non-ApiError failure", async () => {
    mockApi.requestPasswordReset.mockRejectedValue(new Error("offline"));
    renderAt(<ResetPage />, "/login/reset");
    submitWith("someone@example.com");
    expect(await screen.findByRole("alert")).toHaveTextContent(t("common.error.title"));
  });

  it("disables the submit button while the request is pending and clears a prior error", async () => {
    mockApi.requestPasswordReset.mockRejectedValueOnce(new ApiError(500, "first"));
    renderAt(<ResetPage />, "/login/reset");
    submitWith("someone@example.com");
    await screen.findByRole("alert");
    const pending = deferred<{ success: true }>();
    mockApi.requestPasswordReset.mockReturnValueOnce(pending.promise);
    submitWith("someone@example.com");
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: t("auth.reset.submit") })).toBeDisabled();
    pending.resolve({ success: true });
    await screen.findByRole("heading", { name: t("auth.reset.sent.title") });
  });
});
