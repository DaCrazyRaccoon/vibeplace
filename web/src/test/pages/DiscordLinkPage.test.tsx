/**
 * `/login/discord` (audit B-37): the backend's Discord OAuth callback
 * redirects here. The page refreshes /me, reports the result and moves on
 * to /account — before Batch 7 the path fell through to "Page not found".
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { translate as t } from "@/i18n";
import { useAuthStore } from "@/stores/auth";
import DiscordLinkPage from "@/pages/auth/DiscordLinkPage";
import { makeUser, renderAt } from "./helpers";

vi.mock("@/api", async () => {
  const types = await vi.importActual<typeof import("@/api/types")>("@/api/types");
  const { createMockApi } = await import("./helpers");
  return { ...types, API_MODE: "real", api: createMockApi() };
});
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), loading: vi.fn(() => 1), info: vi.fn(), dismiss: vi.fn() },
}));

const refreshMock = vi.fn();
const location = () => screen.getByTestId("location").textContent;

describe("DiscordLinkPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAuthStore.setState(useAuthStore.getInitialState(), true);
    useAuthStore.setState({ refresh: refreshMock });
  });

  it("shows a loading state while /me refreshes", () => {
    refreshMock.mockReturnValue(new Promise(() => {}));
    renderAt(<DiscordLinkPage />, "/login/discord");
    expect(screen.getByText(t("account.discord.finishing"))).toBeInTheDocument();
    expect(location()).toBe("/login/discord");
  });

  it("refreshes /me, toasts the success and goes to /account after a good link", async () => {
    refreshMock.mockResolvedValue(makeUser({ discordUserId: "123", discord: "raccoon#1" }));
    renderAt(<DiscordLinkPage />, "/login/discord");
    await waitFor(() => expect(location()).toBe("/account"));
    expect(refreshMock).toHaveBeenCalledTimes(1);
    expect(toast.success).toHaveBeenCalledWith(t("account.discord.linked"));
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("toasts the ?error= text behind its own prefix and still goes to /account", async () => {
    refreshMock.mockResolvedValue(makeUser());
    renderAt(<DiscordLinkPage />, `/login/discord?error=${encodeURIComponent("Discord account already linked")}`);
    await waitFor(() => expect(location()).toBe("/account"));
    expect(toast.error).toHaveBeenCalledWith(
      t("account.discord.linkFailed", { error: "Discord account already linked" }),
    );
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("cuts a long error text to 200 characters", async () => {
    refreshMock.mockResolvedValue(makeUser());
    renderAt(<DiscordLinkPage />, `/login/discord?error=${"x".repeat(500)}`);
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
    expect(toast.error).toHaveBeenCalledWith(t("account.discord.linkFailed", { error: "x".repeat(200) }));
  });

  it("claims no success when the refreshed profile shows no Discord link", async () => {
    refreshMock.mockResolvedValue(makeUser({ discordUserId: null }));
    renderAt(<DiscordLinkPage />, "/login/discord");
    await waitFor(() => expect(location()).toBe("/account"));
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("goes to /account (whose guard asks a signed-out player to sign in) when the session is gone", async () => {
    refreshMock.mockResolvedValue(null);
    renderAt(<DiscordLinkPage />, "/login/discord");
    await waitFor(() => expect(location()).toBe("/account"));
    expect(toast.success).not.toHaveBeenCalled();
  });
});
