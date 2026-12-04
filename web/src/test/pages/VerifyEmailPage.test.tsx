import { beforeEach, describe, expect, it, vi } from "vitest";
import { StrictMode } from "react";
import { render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { api, ApiError } from "@/api";
import { translate as t } from "@/i18n";
import { useAuthStore } from "@/stores/auth";
import VerifyEmailPage from "@/pages/VerifyEmailPage";
import { makeUser, pending, renderAt, resetMockApi, type MockApi } from "./helpers";

vi.mock("@/api", async () => {
  const types = await vi.importActual<typeof import("@/api/types")>("@/api/types");
  const { createMockApi } = await import("./helpers");
  return { ...types, API_MODE: "real", api: createMockApi() };
});

const mockApi = api as unknown as MockApi;
const refreshMock = vi.fn();

describe("VerifyEmailPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetMockApi(mockApi);
    // Redeeming the token; unprimed, the request stays in flight (strict api fake).
    mockApi.verifyEmail.mockReturnValue(pending());
    useAuthStore.setState(useAuthStore.getInitialState(), true);
    useAuthStore.setState({ refresh: refreshMock });
    refreshMock.mockResolvedValue(makeUser());
  });

  it("fails immediately without a token and links back to the account page", () => {
    renderAt(<VerifyEmailPage />, "/verify-email");
    expect(screen.getByRole("heading", { name: t("verifyEmail.failed.title") })).toBeInTheDocument();
    expect(screen.getByText(t("verifyEmail.missingToken"))).toBeInTheDocument();
    expect(screen.getByRole("link", { name: t("account.title") })).toHaveAttribute("href", "/account");
    expect(mockApi.verifyEmail).not.toHaveBeenCalled();
    expect(refreshMock).not.toHaveBeenCalled();
  });

  it("treats an empty ?token= as missing", () => {
    renderAt(<VerifyEmailPage />, "/verify-email?token=");
    expect(screen.getByRole("heading", { name: t("verifyEmail.failed.title") })).toBeInTheDocument();
    expect(screen.getByText(t("verifyEmail.missingToken"))).toBeInTheDocument();
    expect(mockApi.verifyEmail).not.toHaveBeenCalled();
  });

  it("shows the working state while the token is being redeemed", () => {
    renderAt(<VerifyEmailPage />, "/verify-email?token=tok-1");
    expect(screen.getByText(t("verifyEmail.working"))).toBeInTheDocument();
    expect(mockApi.verifyEmail).toHaveBeenCalledWith("tok-1");
  });

  it("shows the done screen, refreshes /me and links back to the map on success", async () => {
    mockApi.verifyEmail.mockResolvedValue({ success: true });
    renderAt(<VerifyEmailPage />, "/verify-email?token=tok-1");
    expect(await screen.findByRole("heading", { name: t("verifyEmail.done.title") })).toBeInTheDocument();
    expect(screen.getByText(t("verifyEmail.done.body"))).toBeInTheDocument();
    expect(screen.getByRole("link", { name: t("common.backToMap") })).toHaveAttribute("href", "/");
    await waitFor(() => expect(refreshMock).toHaveBeenCalledTimes(1));
  });

  it("still shows the done screen when the /me refresh rejects", async () => {
    mockApi.verifyEmail.mockResolvedValue({ success: true });
    refreshMock.mockRejectedValue(new Error("refresh failed"));
    renderAt(<VerifyEmailPage />, "/verify-email?token=tok-1");
    expect(await screen.findByRole("heading", { name: t("verifyEmail.done.title") })).toBeInTheDocument();
    await waitFor(() => expect(refreshMock).toHaveBeenCalledTimes(1));
  });

  it("shows the ApiError message when the token is rejected", async () => {
    mockApi.verifyEmail.mockRejectedValue(new ApiError(400, "Token expired"));
    renderAt(<VerifyEmailPage />, "/verify-email?token=tok-1");
    expect(await screen.findByRole("heading", { name: t("verifyEmail.failed.title") })).toBeInTheDocument();
    expect(screen.getByText("Token expired")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: t("account.title") })).toHaveAttribute("href", "/account");
    expect(refreshMock).not.toHaveBeenCalled();
  });

  it("shows the generic error title for a non-ApiError failure", async () => {
    mockApi.verifyEmail.mockRejectedValue(new Error("boom"));
    renderAt(<VerifyEmailPage />, "/verify-email?token=tok-1");
    expect(await screen.findByRole("heading", { name: t("verifyEmail.failed.title") })).toBeInTheDocument();
    expect(screen.getByText(t("common.error.title"))).toBeInTheDocument();
  });

  it("redeems the token only once under StrictMode's double effect", async () => {
    mockApi.verifyEmail.mockResolvedValue({ success: true });
    render(
      <StrictMode>
        <MemoryRouter initialEntries={["/verify-email?token=tok-1"]}>
          <VerifyEmailPage />
        </MemoryRouter>
      </StrictMode>,
    );
    await screen.findByRole("heading", { name: t("verifyEmail.done.title") });
    expect(mockApi.verifyEmail).toHaveBeenCalledTimes(1);
  });
});
