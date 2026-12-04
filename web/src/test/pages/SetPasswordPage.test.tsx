import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { api, ApiError } from "@/api";
import { translate as t } from "@/i18n";
import SetPasswordPage from "@/pages/auth/SetPasswordPage";
import { deferred, renderAt, resetMockApi, type MockApi } from "./helpers";

vi.mock("@/api", async () => {
  const types = await vi.importActual<typeof import("@/api/types")>("@/api/types");
  const { createMockApi } = await import("./helpers");
  return { ...types, API_MODE: "real", api: createMockApi() };
});

const mockApi = api as unknown as MockApi;

function submitWith(password: string, confirm = password) {
  fireEvent.change(screen.getByLabelText(t("auth.setPassword.password")), { target: { value: password } });
  fireEvent.change(screen.getByLabelText(t("auth.setPassword.confirm")), { target: { value: confirm } });
  fireEvent.submit(screen.getByLabelText(t("auth.setPassword.password")).closest("form")!);
}

describe("SetPasswordPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetMockApi(mockApi);
  });

  it("shows the missing-token error with a link to the reset page when ?token is absent", () => {
    renderAt(<SetPasswordPage />, "/login/set-password");
    expect(screen.getByRole("alert")).toHaveTextContent(t("auth.setPassword.missingToken"));
    expect(screen.getByRole("link", { name: t("auth.reset.title") })).toHaveAttribute("href", "/login/reset");
    expect(screen.queryByLabelText(t("auth.setPassword.password"))).not.toBeInTheDocument();
    expect(mockApi.resetPassword).not.toHaveBeenCalled();
  });

  it("treats an empty ?token= as missing", () => {
    renderAt(<SetPasswordPage />, "/login/set-password?token=");
    expect(screen.getByRole("alert")).toHaveTextContent(t("auth.setPassword.missingToken"));
  });

  it("renders the form when a token is present", () => {
    renderAt(<SetPasswordPage />, "/login/set-password?token=tok-1");
    expect(screen.getByText(t("auth.setPassword.title"), { selector: "div" })).toBeInTheDocument();
    expect(screen.getByLabelText(t("auth.setPassword.password"))).toHaveAttribute("autocomplete", "new-password");
    expect(screen.getByText(t("auth.register.passwordHint"))).toBeInTheDocument();
    expect(screen.getByLabelText(t("auth.setPassword.confirm"))).toHaveAttribute("type", "password");
    expect(screen.getByRole("button", { name: t("auth.setPassword.submit") })).toBeEnabled();
  });

  it("rejects a password shorter than 8 characters before calling the API", async () => {
    renderAt(<SetPasswordPage />, "/login/set-password?token=tok-1");
    submitWith("short7!");
    expect(await screen.findByRole("alert")).toHaveTextContent(t("auth.register.shortPassword"));
    expect(mockApi.resetPassword).not.toHaveBeenCalled();
  });

  it("rejects a mismatched confirmation before calling the API", async () => {
    renderAt(<SetPasswordPage />, "/login/set-password?token=tok-1");
    submitWith("hunter22x", "hunter22y");
    expect(await screen.findByRole("alert")).toHaveTextContent(t("auth.register.mismatch"));
    expect(mockApi.resetPassword).not.toHaveBeenCalled();
  });

  it("checks the length before the confirmation", async () => {
    renderAt(<SetPasswordPage />, "/login/set-password?token=tok-1");
    submitWith("abc", "xyz");
    expect(await screen.findByRole("alert")).toHaveTextContent(t("auth.register.shortPassword"));
  });

  it("submits the token and password, then shows the done screen with a sign-in link", async () => {
    mockApi.resetPassword.mockResolvedValue({ success: true });
    renderAt(<SetPasswordPage />, "/login/set-password?token=tok-1");
    submitWith("hunter22x");
    await waitFor(() =>
      expect(mockApi.resetPassword).toHaveBeenCalledWith({ token: "tok-1", password: "hunter22x" }),
    );
    expect(await screen.findByRole("heading", { name: t("auth.setPassword.done.title") })).toBeInTheDocument();
    expect(screen.getByText(t("auth.setPassword.done.body"))).toBeInTheDocument();
    expect(screen.getByRole("link", { name: t("auth.login.title") })).toHaveAttribute("href", "/login");
  });

  it("shows the ApiError message when the token is rejected", async () => {
    mockApi.resetPassword.mockRejectedValue(new ApiError(400, "Token expired"));
    renderAt(<SetPasswordPage />, "/login/set-password?token=tok-1");
    submitWith("hunter22x");
    expect(await screen.findByRole("alert")).toHaveTextContent("Token expired");
    expect(screen.getByLabelText(t("auth.setPassword.password"))).toBeInTheDocument();
  });

  it("shows the generic error title for a non-ApiError failure", async () => {
    mockApi.resetPassword.mockRejectedValue(new Error("boom"));
    renderAt(<SetPasswordPage />, "/login/set-password?token=tok-1");
    submitWith("hunter22x");
    expect(await screen.findByRole("alert")).toHaveTextContent(t("common.error.title"));
  });

  it("disables the submit button while the request is pending", async () => {
    const pending = deferred<{ success: true }>();
    mockApi.resetPassword.mockReturnValue(pending.promise);
    renderAt(<SetPasswordPage />, "/login/set-password?token=tok-1");
    submitWith("hunter22x");
    await waitFor(() =>
      expect(screen.getByRole("button", { name: t("auth.setPassword.submit") })).toBeDisabled(),
    );
    pending.resolve({ success: true });
    await screen.findByRole("heading", { name: t("auth.setPassword.done.title") });
  });
});
