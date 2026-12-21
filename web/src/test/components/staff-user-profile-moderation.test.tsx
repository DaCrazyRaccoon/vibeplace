import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { UserProfileModeration } from "@/components/staff/UserProfileModeration";
import { ApiError } from "@/api/types";
import { apiMock, deferred, resetApiMock } from "./helpers/api-mock";
import { installPointerPolyfills } from "./helpers/dom";
import { makeStaffProfile } from "./helpers/fixtures";
import { resetToastMock, toastMock } from "./helpers/ui-mocks";
import type { StaffUserProfile } from "@/api/types";
import { useAuthStore } from "@/stores/auth";
import { makeUser } from "./helpers/fixtures";

vi.mock("@/api", async () => (await import("./helpers/api-mock")).apiModule());
vi.mock("sonner", async () => (await import("./helpers/ui-mocks")).sonnerModule());

const progress = vi.hoisted(() => ({ trackPixelOpProgress: vi.fn(), withPixelOpProgress: vi.fn() }));
vi.mock("@/components/staff/pixel-op-progress", () => progress);

installPointerPolyfills();

const UUID = "00000000-0000-4000-8000-000000000000" as const;

async function renderLoaded(profile: StaffUserProfile = makeStaffProfile()) {
  apiMock.getStaffUserProfile.mockResolvedValue(profile);
  const view = render(<UserProfileModeration userId={profile.userId} />);
  await screen.findByText(profile.displayName, { exact: false });
  return view;
}

const confirmDialog = () => screen.findByRole("alertdialog");

beforeEach(() => {
  resetApiMock();
  apiMock.getUserReports.mockResolvedValue({ about: { total: 0, reports: [] }, filed: { total: 0, reports: [] } });
  resetToastMock();
  progress.trackPixelOpProgress.mockReset();
  vi.spyOn(crypto, "randomUUID").mockReturnValue(UUID);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("UserProfileModeration loading", () => {
  it("fetches the profile and shows the loading state", () => {
    apiMock.getStaffUserProfile.mockReturnValue(new Promise(() => {}));
    render(<UserProfileModeration userId={77} />);
    expect(apiMock.getStaffUserProfile).toHaveBeenCalledWith(77);
    expect(screen.getByText("Loading…")).toBeInTheDocument();
  });

  it("shows the error state and retries", async () => {
    const user = userEvent.setup();
    apiMock.getStaffUserProfile.mockRejectedValueOnce(new Error("down")).mockResolvedValueOnce(makeStaffProfile());
    render(<UserProfileModeration userId={77} />);
    expect(await screen.findByText("Something went wrong")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Login name: login77")).toBeInTheDocument();
    expect(apiMock.getStaffUserProfile).toHaveBeenCalledTimes(2);
  });

  it("reloads when the userId prop changes", async () => {
    const view = await renderLoaded();
    apiMock.getStaffUserProfile.mockResolvedValue(makeStaffProfile({ userId: 88, displayName: "Other" }));
    view.rerender(<UserProfileModeration userId={88} />);
    expect(await screen.findByText("Other", { exact: false })).toBeInTheDocument();
    expect(apiMock.getStaffUserProfile).toHaveBeenLastCalledWith(88);
  });
});

describe("UserProfileModeration header and buttons", () => {
  it("shows the identity block, badges and picture grid", async () => {
    await renderLoaded(makeStaffProfile({ banned: true, timedOut: true }));
    expect(screen.getByText("#77")).toBeInTheDocument();
    expect(screen.getByText("Login name: login77")).toBeInTheDocument();
    expect(screen.getByText("User banned")).toBeInTheDocument();
    expect(screen.getByText("User timed out")).toBeInTheDocument();
    expect(screen.getByText("Saved profile pictures (2)")).toBeInTheDocument();
    const items = screen.getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(within(items[0]).getByText("in use")).toBeInTheDocument();
    expect(within(items[0]).getByRole("button", { name: "Delete" })).toBeInTheDocument();
    expect(within(items[1]).queryByText("in use")).toBeNull();
    expect(within(items[1]).getByRole("button", { name: "Restore" })).toBeInTheDocument();
    // alt="" pictures are presentational (no img role) — query the elements directly.
    expect(items[0].querySelector("img")).toHaveAttribute("src", "data:image/png;base64,AAA");
    expect(items[0].querySelector("img")).not.toHaveClass("grayscale");
    expect(items[1].querySelector("img")).toHaveAttribute("src", "data:image/png;base64,BBB");
    expect(items[1].querySelector("img")).toHaveClass("grayscale");
    expect(screen.getByRole("button", { name: "Timeout (3 days)" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Ban" })).toBeDisabled();
  });

  it("shows the empty pictures state and disables 'Reset picture' without a picture", async () => {
    await renderLoaded(makeStaffProfile({ picture: null, pictures: [] }));
    expect(screen.getByText("No saved profile pictures.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reset picture" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Reset name" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Timeout (3 days)" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Ban" })).toBeEnabled();
  });

  it("protects administrators from timeout and ban", async () => {
    await renderLoaded(makeStaffProfile({ role: "admin" }));
    const timeout = screen.getByRole("button", { name: "Timeout (3 days)" });
    expect(timeout).toBeDisabled();
    expect(timeout).toHaveAttribute("title", "Administrators cannot be banned or timed out.");
    expect(screen.getByRole("button", { name: "Ban" })).toBeDisabled();
    expect(screen.getAllByText("Administrators cannot be banned or timed out.")).toHaveLength(1);
  });
});

describe("UserProfileModeration actions", () => {
  it.each([
    ["Delete", "Delete this profile picture?", "staffDeletePicture", [1]],
    ["Restore", "Restore this profile picture?", "staffRestorePicture", [2]],
    ["Reset picture", "Reset Nick's profile picture?", "staffResetPicture", [77]],
    ["Reset name", "Reset Nick's display name?", "staffResetName", [77]],
  ] as const)("%s opens a confirm dialog and calls %s", async (label, title, method, args) => {
    const user = userEvent.setup();
    apiMock[method].mockResolvedValue({ success: true, name: "user77" } as never);
    await renderLoaded();
    await user.click(screen.getByRole("button", { name: label }));
    const dialog = await confirmDialog();
    expect(dialog).toHaveTextContent(title);
    await user.click(within(dialog).getByRole("button", { name: "Confirm" }));
    expect(apiMock[method]).toHaveBeenCalledWith(...args);
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("Done"));
    expect(apiMock.getStaffUserProfile).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(progress.trackPixelOpProgress).not.toHaveBeenCalled();
  });

  it("times out with the chosen reason (no progress toast)", async () => {
    const user = userEvent.setup();
    apiMock.staffPunish.mockResolvedValue({ success: true });
    await renderLoaded();
    await user.click(screen.getByRole("button", { name: "Timeout (3 days)" }));
    const dialog = await confirmDialog();
    expect(dialog).toHaveTextContent("Time out Nick?");
    expect(dialog).toHaveTextContent("The reported user will be unable to paint for 3 days.");
    const select = within(dialog).getByRole("combobox", { name: "Ban reason" });
    expect(select).toHaveTextContent("Inappropriate content");
    await user.click(select);
    const options = (await screen.findAllByRole("option")).map((o) => o.textContent);
    expect(options).toEqual(["Inappropriate content", "Hate speech", "Copyright", "Other"]);
    await user.click(screen.getByRole("option", { name: "Hate speech" }));
    await user.click(within(dialog).getByRole("button", { name: "Confirm" }));
    expect(apiMock.staffPunish).toHaveBeenCalledWith(77, "timeout", "hate-speech", undefined);
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("Done"));
    expect(progress.trackPixelOpProgress).not.toHaveBeenCalled();
  });

  it("bans with a generated opId and tracks the background pixel wipe", async () => {
    const user = userEvent.setup();
    apiMock.staffPunish.mockResolvedValue({ success: true });
    await renderLoaded();
    await user.click(screen.getByRole("button", { name: "Ban" }));
    const dialog = await confirmDialog();
    expect(dialog).toHaveTextContent("Ban Nick?");
    await user.click(within(dialog).getByRole("button", { name: "Confirm" }));
    expect(apiMock.staffPunish).toHaveBeenCalledWith(77, "ban", "inappropriate-content", UUID);
    await waitFor(() =>
      expect(progress.trackPixelOpProgress).toHaveBeenCalledWith(
        "Erasing pixels",
        UUID,
        "The banned user's pixels are in the recycle bin.",
      ),
    );
    expect(toastMock.success).toHaveBeenCalledWith("Done");
  });

  it("disables the confirm and the action buttons while the request is pending", async () => {
    const user = userEvent.setup();
    const pending = deferred<{ success: true }>();
    apiMock.staffResetName.mockReturnValue(pending.promise as never);
    await renderLoaded();
    await user.click(screen.getByRole("button", { name: "Reset name" }));
    const dialog = await confirmDialog();
    await user.click(within(dialog).getByRole("button", { name: "Confirm" }));
    expect(within(dialog).getByRole("button", { name: "Confirm" })).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeDisabled();
    // The open alert dialog aria-hides the panel behind it.
    expect(screen.getByRole("button", { name: "Reset name", hidden: true })).toBeDisabled();
    pending.resolve({ success: true });
    await waitFor(() => expect(screen.getByRole("button", { name: "Reset name" })).toBeEnabled());
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("surfaces ApiError messages and falls back to the generic error otherwise", async () => {
    const user = userEvent.setup();
    apiMock.staffResetName
      .mockRejectedValueOnce(new ApiError(403, "Not allowed"))
      .mockRejectedValueOnce(new Error("plain"));
    await renderLoaded();
    await user.click(screen.getByRole("button", { name: "Reset name" }));
    await user.click(within(await confirmDialog()).getByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("Not allowed"));
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    await user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("Something went wrong"));
    expect(apiMock.getStaffUserProfile).toHaveBeenCalledTimes(1);
  });

  it("cancelling the dialog performs no request", async () => {
    const user = userEvent.setup();
    await renderLoaded();
    await user.click(screen.getByRole("button", { name: "Ban" }));
    await user.click(within(await confirmDialog()).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(apiMock.staffPunish).not.toHaveBeenCalled();
  });
});

describe("UserProfileModeration: one user at a time (audit B-39)", () => {
  it("never shows user A while its buttons would act on user B", async () => {
    const view = await renderLoaded();
    const next = deferred<StaffUserProfile>();
    apiMock.getStaffUserProfile.mockReturnValue(next.promise);
    view.rerender(<UserProfileModeration userId={88} />);
    // Until B's profile arrives, A's name and buttons are gone.
    expect(screen.queryByText("Nick", { exact: false })).toBeNull();
    expect(screen.queryByRole("button", { name: "Ban" })).toBeNull();
    expect(screen.getByText("Loading…")).toBeInTheDocument();
    next.resolve(makeStaffProfile({ userId: 88, displayName: "Other" }));
    expect(await screen.findByText("Other", { exact: false })).toBeInTheDocument();
  });

  it("drops a late answer for the previous user", async () => {
    const first = deferred<StaffUserProfile>();
    const second = deferred<StaffUserProfile>();
    apiMock.getStaffUserProfile.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const view = render(<UserProfileModeration userId={77} />);
    view.rerender(<UserProfileModeration userId={88} />);
    second.resolve(makeStaffProfile({ userId: 88, displayName: "Other" }));
    expect(await screen.findByText("Other", { exact: false })).toBeInTheDocument();
    first.resolve(makeStaffProfile());
    await waitFor(() => expect(screen.queryByText("Nick", { exact: false })).toBeNull());
    expect(screen.getByText("Other", { exact: false })).toBeInTheDocument();
  });
});

describe("UserProfileModeration staff rules (audit B-68)", () => {
  it("a moderator viewer cannot act on another staff account: every action is disabled with a reason", async () => {
    useAuthStore.setState({ user: makeUser({ role: "moderator" }), status: "authenticated" });
    await renderLoaded(makeStaffProfile({ role: "moderator" }));
    for (const name of ["Timeout (3 days)", "Ban", "Reset name", "Reset picture", "Delete", "Restore"]) {
      expect(screen.getByRole("button", { name }), name).toBeDisabled();
    }
    expect(screen.getByRole("button", { name: "Ban" })).toHaveAttribute("title", "Only admins can moderate staff accounts.");
    expect(screen.getByText("Only admins can moderate staff accounts.")).toBeInTheDocument();
  });

  it("an admin viewer may act on a moderator", async () => {
    useAuthStore.setState({ user: makeUser({ role: "admin" }), status: "authenticated" });
    await renderLoaded(makeStaffProfile({ role: "moderator" }));
    expect(screen.getByRole("button", { name: "Ban" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Timeout (3 days)" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Reset name" })).toBeEnabled();
    expect(screen.queryByText("Only admins can moderate staff accounts.")).toBeNull();
  });

  it("an admin viewer cannot act on the owner: every action is disabled with the owner note", async () => {
    useAuthStore.setState({ user: makeUser({ role: "admin" }), status: "authenticated" });
    await renderLoaded(makeStaffProfile({ role: "owner" }));
    for (const name of ["Timeout (3 days)", "Ban", "Reset name", "Reset picture", "Delete", "Restore"]) {
      expect(screen.getByRole("button", { name }), name).toBeDisabled();
    }
    expect(screen.getByText("Only the owner can edit this account.")).toBeInTheDocument();
  });

  it("the owner viewer may act on an admin's profile, but nobody bans an admin", async () => {
    useAuthStore.setState({ user: makeUser({ role: "owner" }), status: "authenticated" });
    await renderLoaded(makeStaffProfile({ role: "admin" }));
    expect(screen.getByRole("button", { name: "Reset name" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Ban" })).toBeDisabled();
  });

  it("a moderator viewer still acts on players", async () => {
    useAuthStore.setState({ user: makeUser({ role: "moderator" }), status: "authenticated" });
    await renderLoaded(makeStaffProfile({ role: "user" }));
    expect(screen.getByRole("button", { name: "Ban" })).toBeEnabled();
  });

  it("calls onChanged after a successful action (the admin page refreshes its header)", async () => {
    const user = userEvent.setup();
    const onChanged = vi.fn();
    apiMock.getStaffUserProfile.mockResolvedValue(makeStaffProfile());
    apiMock.staffResetName.mockResolvedValue({ success: true, name: "user77" });
    render(<UserProfileModeration userId={77} onChanged={onChanged} />);
    await screen.findByText("Nick", { exact: false });
    await user.click(screen.getByRole("button", { name: "Reset name" }));
    await user.click(within(await confirmDialog()).getByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
  });

  it("does not call onChanged when the action fails", async () => {
    const user = userEvent.setup();
    const onChanged = vi.fn();
    apiMock.getStaffUserProfile.mockResolvedValue(makeStaffProfile());
    apiMock.staffResetName.mockRejectedValue(new ApiError(403, "Nope"));
    render(<UserProfileModeration userId={77} onChanged={onChanged} />);
    await screen.findByText("Nick", { exact: false });
    await user.click(screen.getByRole("button", { name: "Reset name" }));
    await user.click(within(await confirmDialog()).getByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("Nope"));
    expect(onChanged).not.toHaveBeenCalled();
  });
});
