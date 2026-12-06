import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { api, ApiError } from "@/api";
import type { MeProfile } from "@/api/types";
import { translate as t } from "@/i18n";
import { useAuthStore } from "@/stores/auth";
import AccountPage, { LINK_POLL_MS } from "@/pages/AccountPage";
import { deferred, makeUser, renderAt, resetMockApi, stubLocation, type MockApi } from "./helpers";

vi.mock("@/api", async () => {
  const types = await vi.importActual<typeof import("@/api/types")>("@/api/types");
  const { createMockApi } = await import("./helpers");
  return { ...types, API_MODE: "real", api: createMockApi() };
});

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), loading: vi.fn(() => 1), info: vi.fn(), dismiss: vi.fn() },
}));

const mockApi = api as unknown as MockApi;
const refreshMock = vi.fn();

function withUser(overrides: Partial<MeProfile> = {}) {
  const user = makeUser(overrides);
  useAuthStore.setState({ user, status: "authenticated", refresh: refreshMock });
  return user;
}

describe("AccountPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetMockApi(mockApi);
    useAuthStore.setState(useAuthStore.getInitialState(), true);
    refreshMock.mockResolvedValue(makeUser());
    mockApi.getDiscordConfigured.mockResolvedValue({ configured: false });
    mockApi.getDiscordBotLink.mockResolvedValue({ enabled: false });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("renders nothing without a signed-in user (the discord probe still fires)", async () => {
    useAuthStore.setState({ user: null, status: "unauthenticated" });
    const view = renderAt(<AccountPage />, "/account");
    expect(mockApi.getDiscordConfigured).toHaveBeenCalledTimes(1);
    expect(view.container.querySelector("h1")).toBeNull();
    expect(screen.queryByText(t("account.title"))).not.toBeInTheDocument();
    // Nothing renders the probe's answer here: flush it.
    await act(async () => {});
  });

  describe("recovery warning", () => {
    it("warns when neither an email nor Discord is linked", async () => {
      withUser();
      renderAt(<AccountPage />, "/account");
      expect(screen.getByRole("heading", { name: t("account.title") })).toBeInTheDocument();
      expect(screen.getByText(t("account.noRecoveryEmail"))).toBeInTheDocument();
      expect(await screen.findByText(t("account.discord.unavailable"))).toBeInTheDocument();
    });

    it("keeps the warning while the linked email is unverified and hides it once verified (Batch 4, BUG-42)", async () => {
      withUser({ email: "rac@example.com", emailVerified: false });
      const view = renderAt(<AccountPage />, "/account");
      expect(screen.getByText(t("account.noRecoveryEmail"))).toBeInTheDocument();
      view.unmount();
      withUser({ email: "rac@example.com", emailVerified: true });
      renderAt(<AccountPage />, "/account");
      expect(screen.queryByText(t("account.noRecoveryEmail"))).not.toBeInTheDocument();
      expect(await screen.findByText(t("account.discord.unavailable"))).toBeInTheDocument();
    });


    it("hides the warning when Discord is linked and the server has Discord OAuth", async () => {
      withUser({ discordUserId: "123" });
      mockApi.getDiscordConfigured.mockResolvedValue({ configured: true });
      renderAt(<AccountPage />, "/account");
      expect(screen.queryByText(t("account.noRecovery"))).not.toBeInTheDocument();
      // A linked account does not show the probe's answer: flush it.
      await act(async () => {});
      expect(screen.queryByText(t("account.noRecovery"))).not.toBeInTheDocument();
      expect(screen.queryByText(t("account.noRecoveryEmail"))).not.toBeInTheDocument();
    });

    it("a Discord link made with a code is no recovery method: the warning stays and names email only", async () => {
      withUser({ discordUserId: "123" });
      mockApi.getDiscordBotLink.mockResolvedValue({ enabled: true });
      renderAt(<AccountPage />, "/account");
      // No flash before the probe answers.
      expect(screen.queryByText(t("account.noRecoveryEmail"))).not.toBeInTheDocument();
      expect(await screen.findByText(t("account.noRecoveryEmail"))).toBeInTheDocument();
      expect(screen.queryByText(t("account.noRecovery"))).not.toBeInTheDocument();
    });

    it("a verified email still counts where Discord is linked with a code", async () => {
      withUser({ discordUserId: "123", email: "rac@example.com", emailVerified: true });
      mockApi.getDiscordBotLink.mockResolvedValue({ enabled: true });
      renderAt(<AccountPage />, "/account");
      expect(await screen.findByText(t("account.discord.bodyBotLinked"))).toBeVisible();
      expect(screen.queryByText(t("account.noRecoveryEmail"))).not.toBeInTheDocument();
      expect(screen.queryByText(t("account.noRecovery"))).not.toBeInTheDocument();
    });

    it("names Discord in the warning only where the server has Discord OAuth", async () => {
      withUser();
      mockApi.getDiscordConfigured.mockResolvedValue({ configured: true });
      renderAt(<AccountPage />, "/account");
      expect(await screen.findByText(t("account.noRecovery"))).toBeInTheDocument();
    });
  });

  describe("email card", () => {
    it("shows the link form with a disabled button until an address is typed", async () => {
      withUser();
      renderAt(<AccountPage />, "/account");
      expect(screen.getByText(t("account.email.body"))).toBeInTheDocument();
      const input = screen.getByLabelText(t("common.email"));
      expect(input).toHaveAttribute("type", "email");
      expect(input).toHaveAttribute("placeholder", "you@example.com");
      const button = screen.getByRole("button", { name: t("account.email.link") });
      expect(button).toBeDisabled();
      fireEvent.change(input, { target: { value: "   " } });
      expect(button).toBeDisabled();
      fireEvent.change(input, { target: { value: "rac@example.com" } });
      expect(button).toBeEnabled();
      expect(screen.getByText(t("account.email.onceHint"))).toBeInTheDocument();
      expect(screen.queryByText(t("account.email.verified"))).not.toBeInTheDocument();
      expect(screen.queryByText(t("account.email.unverified"))).not.toBeInTheDocument();
      expect(await screen.findByText(t("account.discord.unavailable"))).toBeInTheDocument();
    });

    it("links the trimmed address, toasts, clears the field and refreshes /me", async () => {
      withUser();
      mockApi.setMyEmail.mockResolvedValue({ success: true });
      renderAt(<AccountPage />, "/account");
      const input = screen.getByLabelText(t("common.email"));
      fireEvent.change(input, { target: { value: "  rac@example.com  " } });
      fireEvent.submit(input.closest("form")!);
      await waitFor(() => expect(mockApi.setMyEmail).toHaveBeenCalledWith("rac@example.com"));
      await waitFor(() => expect(toast.success).toHaveBeenCalledWith(t("account.email.verificationSent")));
      await waitFor(() => expect(refreshMock).toHaveBeenCalledTimes(1));
      expect(input).toHaveValue("");
    });

    it("toasts the ApiError message when linking fails", async () => {
      withUser();
      mockApi.setMyEmail.mockRejectedValue(new ApiError(403, "Email already set"));
      renderAt(<AccountPage />, "/account");
      const input = screen.getByLabelText(t("common.email"));
      fireEvent.change(input, { target: { value: "rac@example.com" } });
      fireEvent.submit(input.closest("form")!);
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Email already set"));
      expect(refreshMock).not.toHaveBeenCalled();
      expect(input).toHaveValue("rac@example.com");
    });

    it("toasts the generic error title for a non-ApiError failure", async () => {
      withUser();
      mockApi.setMyEmail.mockRejectedValue(new Error("boom"));
      renderAt(<AccountPage />, "/account");
      const input = screen.getByLabelText(t("common.email"));
      fireEvent.change(input, { target: { value: "rac@example.com" } });
      fireEvent.submit(input.closest("form")!);
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith(t("common.error.title")));
    });

    it("shows a verified badge and no resend button for a verified address", async () => {
      withUser({ email: "rac@example.com", emailVerified: true });
      renderAt(<AccountPage />, "/account");
      expect(screen.getByText(t("account.email.verified"))).toBeInTheDocument();
      expect(screen.getByText("rac@example.com")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: t("account.email.resend") })).not.toBeInTheDocument();
      expect(screen.queryByText(t("account.email.checkInbox"))).not.toBeInTheDocument();
      expect(screen.getByText(t("account.email.staffOnly"))).toBeInTheDocument();
      expect(screen.queryByLabelText(t("common.email"))).not.toBeInTheDocument();
      expect(await screen.findByText(t("account.discord.unavailable"))).toBeInTheDocument();
    });

    it("shows the unverified badge, the inbox hint and a resend button for an unverified address", async () => {
      withUser({ email: "rac@example.com", emailVerified: false });
      renderAt(<AccountPage />, "/account");
      expect(screen.getByText(t("account.email.unverified"))).toBeInTheDocument();
      expect(screen.getByText(t("account.email.checkInbox"))).toBeInTheDocument();
      expect(screen.getByRole("button", { name: t("account.email.resend") })).toBeEnabled();
      expect(await screen.findByText(t("account.discord.unavailable"))).toBeInTheDocument();
    });

    it("resends the verification mail and toasts on success", async () => {
      withUser({ email: "rac@example.com", emailVerified: false });
      mockApi.resendEmailVerification.mockResolvedValue({ success: true });
      renderAt(<AccountPage />, "/account");
      await userEvent.click(screen.getByRole("button", { name: t("account.email.resend") }));
      await waitFor(() => expect(mockApi.resendEmailVerification).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(toast.success).toHaveBeenCalledWith(t("account.email.verificationSent")));
      expect(refreshMock).not.toHaveBeenCalled();
    });

    it("toasts the ApiError message when the resend fails", async () => {
      withUser({ email: "rac@example.com", emailVerified: false });
      mockApi.resendEmailVerification.mockRejectedValue(new ApiError(429, "Slow down"));
      renderAt(<AccountPage />, "/account");
      await userEvent.click(screen.getByRole("button", { name: t("account.email.resend") }));
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Slow down"));
    });
  });

  describe("discord card", () => {
    it("shows the unavailable note when Discord is not configured", async () => {
      withUser();
      renderAt(<AccountPage />, "/account");
      expect(await screen.findByText(t("account.discord.unavailable"))).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: t("account.discord.link") })).not.toBeInTheDocument();
    });

    it("B-72: says nothing about availability until the probe answers (no 'not configured' flash)", () => {
      withUser();
      mockApi.getDiscordConfigured.mockReturnValue(new Promise(() => {}));
      mockApi.getDiscordBotLink.mockReturnValue(new Promise(() => {}));
      renderAt(<AccountPage />, "/account");
      expect(screen.queryByText(t("account.discord.unavailable"))).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: t("account.discord.link") })).not.toBeInTheDocument();
      expect(screen.getByText(t("common.loading"))).toBeInTheDocument();
    });

    it("treats a failed configuration probe as unavailable", async () => {
      withUser();
      mockApi.getDiscordConfigured.mockRejectedValue(new Error("down"));
      renderAt(<AccountPage />, "/account");
      expect(await screen.findByText(t("account.discord.unavailable"))).toBeInTheDocument();
    });

    it("offers the link button when Discord is configured", async () => {
      withUser();
      mockApi.getDiscordConfigured.mockResolvedValue({ configured: true });
      renderAt(<AccountPage />, "/account");
      expect(await screen.findByRole("button", { name: t("account.discord.link") })).toBeEnabled();
      expect(screen.queryByText(t("account.discord.unavailable"))).not.toBeInTheDocument();
    });

    describe("link redirect", () => {
      let restore: (() => void) | null = null;
      afterEach(() => {
        restore?.();
        restore = null;
      });

      it("navigates to the auth URL and keeps the button disabled", async () => {
        const stub = stubLocation();
        restore = stub.restore;
        withUser();
        mockApi.getDiscordConfigured.mockResolvedValue({ configured: true });
        mockApi.getDiscordAuthUrl.mockResolvedValue({ url: "https://discord.example/oauth" });
        renderAt(<AccountPage />, "/account");
        const button = await screen.findByRole("button", { name: t("account.discord.link") });
        await userEvent.click(button);
        await waitFor(() => expect(stub.fake.href).toBe("https://discord.example/oauth"));
        expect(button).toBeDisabled();
      });

      it("toasts and re-enables the button when the auth URL request fails", async () => {
        const stub = stubLocation();
        restore = stub.restore;
        withUser();
        mockApi.getDiscordConfigured.mockResolvedValue({ configured: true });
        mockApi.getDiscordAuthUrl.mockRejectedValue(new ApiError(503, "Discord down"));
        renderAt(<AccountPage />, "/account");
        const button = await screen.findByRole("button", { name: t("account.discord.link") });
        await userEvent.click(button);
        await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Discord down"));
        expect(button).toBeEnabled();
        expect(stub.fake.href).toBe("http://localhost/");
      });
    });

    it("shows the linked badge and the Discord handle when linked", async () => {
      withUser({ discordUserId: "123", discord: "rac#0001" });
      renderAt(<AccountPage />, "/account");
      expect(screen.getByText(t("account.linked"))).toBeInTheDocument();
      expect(screen.getByText("rac#0001")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: t("account.unlink") })).toBeEnabled();
      // A linked account does not show the probe's answer: flush it.
      await act(async () => {});
    });

    it("falls back to the generic 'Discord linked' label when the handle is empty", async () => {
      withUser({ discordUserId: "123", discord: "" });
      renderAt(<AccountPage />, "/account");
      expect(screen.getByText(t("account.discord.linkedAccount"))).toBeInTheDocument();
      // A linked account does not show the probe's answer: flush it.
      await act(async () => {});
    });

    it("opens a destructive confirm dialog and unlinks on confirm", async () => {
      withUser({ discordUserId: "123", discord: "rac#0001" });
      mockApi.unlinkDiscord.mockResolvedValue({ success: true, message: "ok" });
      renderAt(<AccountPage />, "/account");
      await userEvent.click(screen.getByRole("button", { name: t("account.unlink") }));
      const dialog = await screen.findByRole("alertdialog");
      expect(dialog).toHaveTextContent(t("account.discord.unlink.confirm"));
      expect(dialog).toHaveTextContent(t("account.unlink.body"));
      await userEvent.click(within(dialog).getByRole("button", { name: t("account.unlink") }));
      await waitFor(() => expect(mockApi.unlinkDiscord).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(toast.success).toHaveBeenCalledWith(t("account.unlinked")));
      await waitFor(() => expect(refreshMock).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    });

    it("cancelling the dialog makes no request", async () => {
      withUser({ discordUserId: "123" });
      renderAt(<AccountPage />, "/account");
      await userEvent.click(screen.getByRole("button", { name: t("account.unlink") }));
      const dialog = await screen.findByRole("alertdialog");
      await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
      await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
      expect(mockApi.unlinkDiscord).not.toHaveBeenCalled();
    });

    it("toasts the ApiError message and keeps the dialog open when unlinking fails", async () => {
      withUser({ discordUserId: "123" });
      mockApi.unlinkDiscord.mockRejectedValue(new ApiError(500, "Unlink failed"));
      renderAt(<AccountPage />, "/account");
      await userEvent.click(screen.getByRole("button", { name: t("account.unlink") }));
      const dialog = await screen.findByRole("alertdialog");
      await userEvent.click(within(dialog).getByRole("button", { name: t("account.unlink") }));
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Unlink failed"));
      expect(screen.getByRole("alertdialog")).toBeInTheDocument();
      expect(refreshMock).not.toHaveBeenCalled();
    });

    describe("link code (Discord bot, no OAuth)", () => {
      const CODE = { code: "ABCD-EFGH", expiresAt: "" };
      const inTenMinutes = () => new Date(Date.now() + 10 * 60 * 1000).toISOString();

      beforeEach(() => {
        mockApi.getDiscordBotLink.mockResolvedValue({ enabled: true });
        refreshMock.mockResolvedValue(makeUser());
      });

      async function showCode(expiresAt = inTenMinutes()) {
        mockApi.createDiscordLinkCode.mockResolvedValue({ ...CODE, expiresAt });
        renderAt(<AccountPage />, "/account");
        await userEvent.click(await screen.findByRole("button", { name: t("account.discord.getCode") }));
        return screen.findByRole("button", { name: `${t("account.discord.copyCode")}: A B C D E F G H` });
      }

      it("offers one button, the role text, and neither the OAuth button nor the unavailable note", async () => {
        withUser();
        renderAt(<AccountPage />, "/account");
        expect(await screen.findByRole("button", { name: t("account.discord.getCode") })).toBeEnabled();
        expect(screen.getByText(t("account.discord.bodyBot"))).toBeVisible();
        expect(screen.queryByText(t("account.discord.body"))).not.toBeInTheDocument();
        expect(screen.queryByRole("button", { name: t("account.discord.link") })).not.toBeInTheDocument();
        expect(screen.queryByText(t("account.discord.unavailable"))).not.toBeInTheDocument();
        expect(mockApi.createDiscordLinkCode).not.toHaveBeenCalled();
      });

      it("keeps today's behaviour where OAuth is available: no code button, the reset-DM text", async () => {
        withUser();
        mockApi.getDiscordConfigured.mockResolvedValue({ configured: true });
        renderAt(<AccountPage />, "/account");
        expect(await screen.findByRole("button", { name: t("account.discord.link") })).toBeEnabled();
        expect(screen.getByText(t("account.discord.body"))).toBeVisible();
        expect(screen.queryByRole("button", { name: t("account.discord.getCode") })).not.toBeInTheDocument();
        expect(screen.queryByText(t("account.discord.bodyBot"))).not.toBeInTheDocument();
      });

      it("keeps today's text where neither is available, also when the bot-link probe fails", async () => {
        withUser();
        mockApi.getDiscordBotLink.mockRejectedValue(new Error("down"));
        renderAt(<AccountPage />, "/account");
        expect(await screen.findByText(t("account.discord.unavailable"))).toBeInTheDocument();
        expect(screen.getByText(t("account.discord.body"))).toBeVisible();
        expect(screen.queryByRole("button", { name: t("account.discord.getCode") })).not.toBeInTheDocument();
      });

      it("says nothing until both probes have answered", async () => {
        withUser();
        const probe = deferred<{ enabled: boolean }>();
        mockApi.getDiscordBotLink.mockReturnValue(probe.promise);
        renderAt(<AccountPage />, "/account");
        await act(async () => {});
        expect(screen.getByText(t("common.loading"))).toBeInTheDocument();
        expect(screen.queryByText(t("account.discord.unavailable"))).not.toBeInTheDocument();
        expect(screen.queryByRole("button", { name: t("account.discord.getCode") })).not.toBeInTheDocument();
        expect(screen.queryByText(t("account.discord.body"))).not.toBeInTheDocument();
        probe.resolve({ enabled: true });
        expect(await screen.findByRole("button", { name: t("account.discord.getCode") })).toBeEnabled();
      });

      describe("server invite link", () => {
        afterEach(() => vi.unstubAllEnvs());

        it("links to the Discord server next to the button and under the code when an invite is set", async () => {
          vi.stubEnv("VITE_DISCORD_INVITE_URL", "https://discord.gg/example");
          withUser();
          await showCode();
          const link = screen.getByRole("link", { name: t("account.discord.openServer") });
          expect(link).toHaveAttribute("href", "https://discord.gg/example");
          expect(link).toHaveAttribute("target", "_blank");
          expect(link.getAttribute("rel")).toContain("noopener");
        });

        it("shows the link before a code is asked for too", async () => {
          vi.stubEnv("VITE_DISCORD_INVITE_URL", "https://discord.com/invite/abc-123");
          withUser();
          renderAt(<AccountPage />, "/account");
          await screen.findByRole("button", { name: t("account.discord.getCode") });
          expect(screen.getByRole("link", { name: t("account.discord.openServer") })).toHaveAttribute("href", "https://discord.com/invite/abc-123");
        });

        it.each(["", "javascript:alert(1)", "http://discord.gg/x", "https://evil.test/discord.gg/x", "https://discord.gg/a b"])(
          "shows no link for %j",
          async (value) => {
            vi.stubEnv("VITE_DISCORD_INVITE_URL", value);
            withUser();
            renderAt(<AccountPage />, "/account");
            await screen.findByRole("button", { name: t("account.discord.getCode") });
            expect(screen.queryByRole("link", { name: t("account.discord.openServer") })).not.toBeInTheDocument();
          },
        );
      });

      it("shows the code as the copy control with one line of help, and no second button", async () => {
        withUser();
        const writeText = vi.fn().mockResolvedValue(undefined);
        Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
        const code = await showCode();
        expect(code).toHaveTextContent("ABCD-EFGH");
        expect(screen.getByText(t("account.discord.codeHint"))).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: t("account.discord.getCode") })).not.toBeInTheDocument();
        expect(mockApi.createDiscordLinkCode).toHaveBeenCalledTimes(1);
        // The card holds the code and nothing else to press.
        const card = code.closest("[data-slot='card']") as HTMLElement;
        expect(within(card).getAllByRole("button")).toEqual([code]);
        await userEvent.click(code);
        await waitFor(() => expect(toast.success).toHaveBeenCalledWith(t("account.discord.codeCopied")));
        expect(writeText).toHaveBeenCalledWith("ABCD-EFGH");
      });

      it("disables the button while the code is requested", async () => {
        withUser();
        const request = deferred<{ code: string; expiresAt: string }>();
        mockApi.createDiscordLinkCode.mockReturnValue(request.promise);
        renderAt(<AccountPage />, "/account");
        const button = await screen.findByRole("button", { name: t("account.discord.getCode") });
        await userEvent.click(button);
        expect(button).toBeDisabled();
        request.resolve({ ...CODE, expiresAt: inTenMinutes() });
        expect(await screen.findByText("ABCD-EFGH")).toBeInTheDocument();
      });

      it("toasts the server's reason when the code request fails (429) and keeps the button", async () => {
        withUser();
        mockApi.createDiscordLinkCode.mockRejectedValue(new ApiError(429, "Too many codes. Try again in an hour."));
        renderAt(<AccountPage />, "/account");
        const button = await screen.findByRole("button", { name: t("account.discord.getCode") });
        await userEvent.click(button);
        await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Too many codes. Try again in an hour."));
        expect(button).toBeEnabled();
        expect(screen.queryByText(t("account.discord.codeHint"))).not.toBeInTheDocument();
      });

      it("toasts the generic error when the request fails without a reason", async () => {
        withUser();
        mockApi.createDiscordLinkCode.mockRejectedValue(new Error("offline"));
        renderAt(<AccountPage />, "/account");
        await userEvent.click(await screen.findByRole("button", { name: t("account.discord.getCode") }));
        await waitFor(() => expect(toast.error).toHaveBeenCalledWith(t("common.error.title")));
        expect(screen.getByRole("button", { name: t("account.discord.getCode") })).toBeEnabled();
      });

      it("reads the profile every few seconds while the code is shown, and shows the linked state when the link arrives", async () => {
        withUser();
        await showCode();
        expect(refreshMock).not.toHaveBeenCalled();
        vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
        // The effect's interval was made with the real timer: remount it under the fake one.
        fireEvent(window, new Event("focus"));
        await waitFor(() => expect(refreshMock).toHaveBeenCalledTimes(1));
        expect(toast.success).not.toHaveBeenCalled();
        expect(screen.getByText("ABCD-EFGH")).toBeInTheDocument();

        // The bot linked the account: the next read brings it.
        refreshMock.mockImplementation(async () => {
          const linkedUser = makeUser({ discordUserId: "123456789012345678", discord: "rac" });
          useAuthStore.setState({ user: linkedUser });
          return linkedUser;
        });
        fireEvent(window, new Event("focus"));
        await waitFor(() => expect(toast.success).toHaveBeenCalledWith(t("account.discord.linked")));
        expect(toast.success).toHaveBeenCalledTimes(1);
        expect(screen.queryByText("ABCD-EFGH")).not.toBeInTheDocument();
        expect(screen.getByText(t("account.linked"))).toBeInTheDocument();
        expect(screen.getByText(t("account.discord.bodyBotLinked"))).toBeInTheDocument();
        expect(screen.getByText("rac")).toBeInTheDocument();
        expect(screen.getByRole("button", { name: t("account.unlink") })).toBeEnabled();
        // The polling stopped with the code.
        const reads = refreshMock.mock.calls.length;
        fireEvent(window, new Event("focus"));
        await act(async () => {});
        expect(refreshMock).toHaveBeenCalledTimes(reads);
      });

      it("polls on a timer", async () => {
        withUser();
        vi.useFakeTimers({ shouldAdvanceTime: true });
        mockApi.createDiscordLinkCode.mockResolvedValue({ ...CODE, expiresAt: inTenMinutes() });
        renderAt(<AccountPage />, "/account");
        fireEvent.click(await screen.findByRole("button", { name: t("account.discord.getCode") }));
        expect(await screen.findByText("ABCD-EFGH")).toBeInTheDocument();
        expect(refreshMock).not.toHaveBeenCalled();
        await act(async () => {
          await vi.advanceTimersByTimeAsync(LINK_POLL_MS);
        });
        expect(refreshMock).toHaveBeenCalledTimes(1);
        await act(async () => {
          await vi.advanceTimersByTimeAsync(2 * LINK_POLL_MS);
        });
        expect(refreshMock).toHaveBeenCalledTimes(3);
        // A failed read changes nothing.
        refreshMock.mockRejectedValue(new Error("offline"));
        await act(async () => {
          await vi.advanceTimersByTimeAsync(LINK_POLL_MS);
        });
        expect(screen.getByText("ABCD-EFGH")).toBeInTheDocument();
        expect(toast.error).not.toHaveBeenCalled();
      });

      it("goes back to the button when the code expires", async () => {
        withUser();
        vi.useFakeTimers({ shouldAdvanceTime: true });
        mockApi.createDiscordLinkCode.mockResolvedValue({ ...CODE, expiresAt: new Date(Date.now() + 60_000).toISOString() });
        renderAt(<AccountPage />, "/account");
        fireEvent.click(await screen.findByRole("button", { name: t("account.discord.getCode") }));
        expect(await screen.findByText("ABCD-EFGH")).toBeInTheDocument();
        await act(async () => {
          await vi.advanceTimersByTimeAsync(59_000);
        });
        expect(screen.getByText("ABCD-EFGH")).toBeInTheDocument();
        await act(async () => {
          await vi.advanceTimersByTimeAsync(1500);
        });
        expect(screen.queryByText("ABCD-EFGH")).not.toBeInTheDocument();
        expect(screen.queryByText(t("account.discord.codeHint"))).not.toBeInTheDocument();
        expect(screen.getByRole("button", { name: t("account.discord.getCode") })).toBeEnabled();
        // No more reads once the code is gone.
        const reads = refreshMock.mock.calls.length;
        await act(async () => {
          await vi.advanceTimersByTimeAsync(3 * LINK_POLL_MS);
        });
        expect(refreshMock).toHaveBeenCalledTimes(reads);
      });

      it("a linked account shows the linked state, and unlinking does not talk about recovery", async () => {
        withUser({ discordUserId: "123", discord: "rac" });
        renderAt(<AccountPage />, "/account");
        expect(await screen.findByText(t("account.discord.bodyBotLinked"))).toBeVisible();
        expect(screen.queryByText(t("account.discord.bodyBot"))).not.toBeInTheDocument();
        expect(screen.queryByRole("button", { name: t("account.discord.getCode") })).not.toBeInTheDocument();
        await userEvent.click(screen.getByRole("button", { name: t("account.unlink") }));
        const dialog = await screen.findByRole("alertdialog");
        expect(dialog).toHaveTextContent(t("account.discord.unlink.bodyBot"));
        expect(dialog).not.toHaveTextContent("recover");
      });
    });

    it("disables the dialog buttons while the unlink is pending", async () => {
      withUser({ discordUserId: "123" });
      const pending = deferred<{ success: true; message: string }>();
      mockApi.unlinkDiscord.mockReturnValue(pending.promise);
      renderAt(<AccountPage />, "/account");
      await userEvent.click(screen.getByRole("button", { name: t("account.unlink") }));
      const dialog = await screen.findByRole("alertdialog");
      await userEvent.click(within(dialog).getByRole("button", { name: t("account.unlink") }));
      await waitFor(() =>
        expect(within(dialog).getByRole("button", { name: t("account.unlink") })).toBeDisabled(),
      );
      expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeDisabled();
      pending.resolve({ success: true, message: "ok" });
      await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    });
  });
});
