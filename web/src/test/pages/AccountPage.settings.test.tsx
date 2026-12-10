import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { toast } from "sonner";
import { api, ApiError } from "@/api";
import type { MeProfile } from "@/api/types";
import { translate as t } from "@/i18n";
import { useAuthStore } from "@/stores/auth";
import AccountPage from "@/pages/AccountPage";
import { makeUser, renderAt, resetMockApi, type MockApi } from "./helpers";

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

async function open(overrides: Partial<MeProfile> = {}) {
  const user = makeUser({ username: "raccoon_login", ...overrides });
  useAuthStore.setState({ user, status: "authenticated", refresh: refreshMock });
  renderAt(<AccountPage />, "/account");
  await waitFor(() => expect(mockApi.getDiscordBotLink).toHaveBeenCalled());
  return user;
}

const type = (label: string, value: string, within_: HTMLElement = document.body) =>
  fireEvent.change(within(within_).getByLabelText(label), { target: { value } });

describe("AccountPage: name and sign-in", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetMockApi(mockApi);
    useAuthStore.setState(useAuthStore.getInitialState(), true);
    refreshMock.mockResolvedValue(makeUser());
    mockApi.getDiscordConfigured.mockResolvedValue({ configured: false });
    mockApi.getDiscordBotLink.mockResolvedValue({ enabled: false });
  });

  it("saves a new display name; Save waits for a change", async () => {
    await open();
    const save = screen.getByRole("button", { name: t("common.save") });
    expect(save).toBeDisabled();
    type(t("account.name.label"), "  Trash_Panda ");
    mockApi.updateMe.mockResolvedValue({ success: true });
    fireEvent.click(save);
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith(t("account.name.saved")));
    expect(mockApi.updateMe).toHaveBeenCalledWith({ name: "Trash_Panda" });
    expect(useAuthStore.getState().user?.name).toBe("Trash_Panda");
  });

  it("the display name follows the username rule: the hint turns into the error and Save stays off", async () => {
    await open({ name: "Raccoon" });
    const input = screen.getByLabelText(t("account.name.label"));
    const save = screen.getByRole("button", { name: t("common.save") });
    const hint = screen.getByText(t("account.name.hint"));
    expect(input).toHaveAttribute("maxLength", "16");
    expect(input).toHaveAttribute("autocapitalize", "none");
    expect(input).toHaveAttribute("autocorrect", "off");
    expect(input).toHaveAttribute("spellcheck", "false");
    expect(input).toHaveAccessibleDescription(t("account.name.hint"));
    expect(hint).toHaveClass("text-text-muted");
    for (const bad of ["Trash Panda", "Zo\u00E9", "a.b.c", "panda\u{1F43C}", "ab", "", "<b>x</b>"]) {
      type(t("account.name.label"), bad);
      expect(save, bad).toBeDisabled();
      expect(input, bad).toHaveAttribute("aria-invalid", "true");
      expect(hint, bad).toHaveClass("text-danger");
    }
    fireEvent.submit(input.closest("form")!);
    expect(mockApi.updateMe).not.toHaveBeenCalled();
    for (const good of ["abc", "Trash_Panda-42", "a".repeat(16)]) {
      type(t("account.name.label"), good);
      expect(save, good).toBeEnabled();
      expect(input, good).toHaveAttribute("aria-invalid", "false");
      expect(hint, good).toHaveClass("text-text-muted");
    }
  });

  it("a name from before the rule shows without an error until it is edited", async () => {
    await open({ name: "Trash Panda" });
    const input = screen.getByLabelText(t("account.name.label"));
    expect(input).toHaveValue("Trash Panda");
    expect(input).toHaveAttribute("aria-invalid", "false");
    expect(screen.getByText(t("account.name.hint"))).toHaveClass("text-text-muted");
    type(t("account.name.label"), "Trash Pand");
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByRole("button", { name: t("common.save") })).toBeDisabled();
    type(t("account.name.label"), "Trash Panda");
    expect(input).toHaveAttribute("aria-invalid", "false");
  });

  it("an unverified account cannot open the username or password change, and is told why", async () => {
    await open();
    expect(screen.getByText(t("account.signin.needsVerified"))).toBeInTheDocument();
    expect(screen.getByRole("button", { name: t("account.username.change") })).toBeDisabled();
    expect(screen.getByRole("button", { name: t("account.password.change") })).toBeDisabled();
  });

  it("a linked Discord account counts as verified", async () => {
    await open({ discordUserId: "123456789012345678" });
    expect(screen.queryByText(t("account.signin.needsVerified"))).toBeNull();
    expect(screen.getByRole("button", { name: t("account.username.change") })).toBeEnabled();
  });

  it("changes the username with the current password and reads the profile again", async () => {
    await open({ emailVerified: true, email: "r@example.com" });
    fireEvent.click(screen.getByRole("button", { name: t("account.username.change") }));
    const dialog = screen.getByRole("dialog");
    const submit = within(dialog).getByRole("button", { name: t("account.username.change") });
    type(t("account.username.new"), "no", dialog);
    type(t("account.currentPassword"), "secret-pass", dialog);
    expect(submit).toBeDisabled();
    type(t("account.username.new"), "trash_panda", dialog);
    mockApi.changeUsername.mockResolvedValue({ success: true, username: "trash_panda" });
    fireEvent.click(submit);
    await waitFor(() => expect(refreshMock).toHaveBeenCalled());
    expect(mockApi.changeUsername).toHaveBeenCalledWith("trash_panda", "secret-pass");
    expect(toast.success).toHaveBeenCalledWith(t("account.username.saved", { username: "trash_panda" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows the server's refusal inside the dialog and keeps it open", async () => {
    await open({ emailVerified: true });
    fireEvent.click(screen.getByRole("button", { name: t("account.username.change") }));
    const dialog = screen.getByRole("dialog");
    type(t("account.username.new"), "trash_panda", dialog);
    type(t("account.currentPassword"), "nope", dialog);
    mockApi.changeUsername.mockRejectedValue(new ApiError(403, "Your current password is not correct", {}));
    fireEvent.click(within(dialog).getByRole("button", { name: t("account.username.change") }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("Your current password is not correct");
  });

  it("a recent username change says when the next one is possible", async () => {
    await open({ emailVerified: true, usernameChangedAt: new Date().toISOString() });
    expect(screen.getByRole("button", { name: t("account.username.change") })).toBeDisabled();
    expect(screen.getByText(/You can change it again on/)).toBeInTheDocument();
  });

  it("changes the password once both new entries match and are long enough", async () => {
    await open({ emailVerified: true });
    fireEvent.click(screen.getByRole("button", { name: t("account.password.change") }));
    const dialog = screen.getByRole("dialog");
    const submit = within(dialog).getByRole("button", { name: t("account.password.change") });
    type(t("account.currentPassword"), "old-password", dialog);
    type(t("account.password.new"), "new-password-1", dialog);
    type(t("account.password.repeat"), "new-password-2", dialog);
    expect(submit).toBeDisabled();
    expect(within(dialog).getByRole("alert")).toHaveTextContent(t("account.password.mismatch"));
    type(t("account.password.repeat"), "new-password-1", dialog);
    mockApi.changePassword.mockResolvedValue({ success: true });
    fireEvent.click(submit);
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith(t("account.password.saved")));
    expect(mockApi.changePassword).toHaveBeenCalledWith("old-password", "new-password-1");
  });
});

describe("AccountPage: sessions and account", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetMockApi(mockApi);
    useAuthStore.setState(useAuthStore.getInitialState(), true);
    mockApi.getDiscordConfigured.mockResolvedValue({ configured: false });
    mockApi.getDiscordBotLink.mockResolvedValue({ enabled: false });
  });

  it("signs out everywhere only after the confirmation", async () => {
    await open();
    fireEvent.click(screen.getByRole("button", { name: t("account.sessions.action") }));
    expect(mockApi.deleteAllSessions).not.toHaveBeenCalled();
    const dialog = screen.getByRole("alertdialog");
    expect(within(dialog).getByText(t("account.sessions.confirm"))).toBeInTheDocument();
    mockApi.deleteAllSessions.mockResolvedValue({ success: true });
    fireEvent.click(within(dialog).getByRole("button", { name: t("account.sessions.action") }));
    await waitFor(() => expect(useAuthStore.getState().user).toBeNull());
    expect(mockApi.deleteAllSessions).toHaveBeenCalledTimes(1);
  });

  it("cancelling the confirmation signs nobody out", async () => {
    await open();
    fireEvent.click(screen.getByRole("button", { name: t("account.sessions.action") }));
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: t("common.cancel") }));
    expect(mockApi.deleteAllSessions).not.toHaveBeenCalled();
    expect(useAuthStore.getState().user).not.toBeNull();
  });

  it("deletes the account only with the typed name and the password", async () => {
    const user = await open({ name: "Trash Panda" });
    fireEvent.click(screen.getByRole("button", { name: t("account.delete.action") }));
    const dialog = screen.getByRole("dialog");
    const submit = within(dialog).getByRole("button", { name: t("account.delete.action") });
    type(t("account.delete.type", { name: user.name }), "trash panda", dialog);
    type(t("account.currentPassword"), "secret-pass", dialog);
    expect(submit).toBeDisabled();
    type(t("account.delete.type", { name: user.name }), "Trash Panda", dialog);
    mockApi.deleteMe.mockResolvedValue({ success: true });
    fireEvent.click(submit);
    await waitFor(() => expect(useAuthStore.getState().user).toBeNull());
    expect(mockApi.deleteMe).toHaveBeenCalledWith("Trash Panda", "secret-pass");
  });

  it("a refused deletion keeps the account signed in and shows why", async () => {
    await open({ name: "Trash Panda" });
    fireEvent.click(screen.getByRole("button", { name: t("account.delete.action") }));
    const dialog = screen.getByRole("dialog");
    type(t("account.delete.type", { name: "Trash Panda" }), "Trash Panda", dialog);
    type(t("account.currentPassword"), "nope", dialog);
    mockApi.deleteMe.mockRejectedValue(new ApiError(403, "Your current password is not correct", {}));
    fireEvent.click(within(dialog).getByRole("button", { name: t("account.delete.action") }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("Your current password is not correct");
    expect(useAuthStore.getState().user).not.toBeNull();
  });
});
