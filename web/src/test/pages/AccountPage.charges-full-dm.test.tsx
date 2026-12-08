/** The "Discord message when charges are full" switch of the account page. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { api, ApiError } from "@/api";
import type { MeProfile } from "@/api/types";
import { translate as t } from "@/i18n";
import { useAuthStore } from "@/stores/auth";
import AccountPage from "@/pages/AccountPage";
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
const LABEL = t("account.discord.chargesFullDm");
const HINT = t("account.discord.chargesFullDmHint");
const PRIVACY = t("account.discord.chargesFullDmPrivacy");

function withUser(overrides: Partial<MeProfile> = {}) {
  useAuthStore.setState({ user: makeUser(overrides), status: "authenticated" });
}

const findSwitch = () => screen.findByRole("switch", { name: LABEL });

describe("AccountPage: charges-full Discord message", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetMockApi(mockApi);
    useAuthStore.setState(useAuthStore.getInitialState(), true);
    mockApi.getDiscordConfigured.mockResolvedValue({ configured: false });
    mockApi.getDiscordBotLink.mockResolvedValue({ enabled: true });
  });

  it("is not shown where the bot link feature is off", async () => {
    withUser({ discordUserId: "123" });
    mockApi.getDiscordBotLink.mockResolvedValue({ enabled: false });
    renderAt(<AccountPage />, "/account");
    await act(async () => {});
    expect(screen.queryByRole("switch")).not.toBeInTheDocument();
    expect(screen.queryByText(LABEL)).not.toBeInTheDocument();
  });

  it("is shown with Discord OAuth too, as long as the bot link feature is on", async () => {
    withUser({ discordUserId: "123" });
    mockApi.getDiscordConfigured.mockResolvedValue({ configured: true });
    renderAt(<AccountPage />, "/account");
    expect(await findSwitch()).toBeEnabled();
  });

  it("is disabled with one hint while Discord is not linked", async () => {
    withUser({ chargesFullDm: true });
    renderAt(<AccountPage />, "/account");
    const control = await findSwitch();
    expect(control).toBeDisabled();
    expect(control).toHaveAttribute("aria-checked", "false");
    expect(screen.getByText(HINT)).toBeInTheDocument();
    expect(screen.queryByText(PRIVACY)).not.toBeInTheDocument();
    await userEvent.click(control);
    expect(mockApi.setChargesFullDm).not.toHaveBeenCalled();
  });

  it("shows the stored state of a linked account, with the privacy hint only", async () => {
    withUser({ discordUserId: "123", chargesFullDm: true });
    renderAt(<AccountPage />, "/account");
    expect(await findSwitch()).toHaveAttribute("aria-checked", "true");
    expect(screen.queryByText(HINT)).not.toBeInTheDocument();
    expect(screen.getByText(PRIVACY)).toBeInTheDocument();
  });

  it("turns on at once, waits for the answer and shows no toast", async () => {
    withUser({ discordUserId: "123" });
    const answer = deferred<{ success: true; chargesFullDm: boolean }>();
    mockApi.setChargesFullDm.mockReturnValue(answer.promise);
    renderAt(<AccountPage />, "/account");
    const control = await findSwitch();
    expect(control).toHaveAttribute("aria-checked", "false");
    await userEvent.click(control);
    expect(mockApi.setChargesFullDm).toHaveBeenCalledWith(true);
    expect(control).toHaveAttribute("aria-checked", "true");
    // No second request while the first is in flight.
    expect(control).toBeDisabled();
    await act(async () => answer.resolve({ success: true, chargesFullDm: true }));
    expect(control).toBeEnabled();
    expect(control).toHaveAttribute("aria-checked", "true");
    expect(useAuthStore.getState().user?.chargesFullDm).toBe(true);
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("turns off", async () => {
    withUser({ discordUserId: "123", chargesFullDm: true });
    mockApi.setChargesFullDm.mockResolvedValue({ success: true, chargesFullDm: false });
    renderAt(<AccountPage />, "/account");
    const control = await findSwitch();
    await userEvent.click(control);
    expect(mockApi.setChargesFullDm).toHaveBeenCalledWith(false);
    await waitFor(() => expect(control).toBeEnabled());
    expect(control).toHaveAttribute("aria-checked", "false");
  });

  it("puts the switch back and toasts the server's message when the change fails", async () => {
    withUser({ discordUserId: "123" });
    mockApi.setChargesFullDm.mockRejectedValue(new ApiError(400, "Link your Discord account first"));
    renderAt(<AccountPage />, "/account");
    const control = await findSwitch();
    await userEvent.click(control);
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Link your Discord account first"));
    expect(control).toHaveAttribute("aria-checked", "false");
    expect(control).toBeEnabled();
    expect(useAuthStore.getState().user?.chargesFullDm).toBe(false);
  });

  it("toasts the general error for a failure that is not an ApiError", async () => {
    withUser({ discordUserId: "123", chargesFullDm: true });
    mockApi.setChargesFullDm.mockRejectedValue(new Error("offline"));
    renderAt(<AccountPage />, "/account");
    const control = await findSwitch();
    await userEvent.click(control);
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(t("common.error.title")));
    expect(control).toHaveAttribute("aria-checked", "true");
  });
});
