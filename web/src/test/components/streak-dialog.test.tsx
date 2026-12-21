/** The daily streak chip and dialog, and the Group D entries of the account menu. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { SocialDialogs, SocialMenuItems } from "@/components/social/SocialMenuItems";
import { StreakChip, StreakDialog } from "@/components/social/StreakDialog";
import { NotificationLinks } from "@/components/social/NotificationLinks";
import { PlayerLink } from "@/components/social/PlayerLink";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { ApiError, type MeProfile } from "@/api";
import { useAuthStore } from "@/stores/auth";
import { useSocialUi } from "@/stores/social-ui";
import { apiMock, resetApiMock } from "./helpers/api-mock";
import { installPointerPolyfills } from "./helpers/dom";
import { makeUser, makeUserWithRole } from "./helpers/fixtures";
import { makeStreak } from "./helpers/social";
import { resetStores, signIn } from "./helpers/stores";
import { resetToastMock, toastMock } from "./helpers/ui-mocks";

vi.mock("@/api", async () => (await import("./helpers/api-mock")).apiModule());
vi.mock("sonner", async () => (await import("./helpers/ui-mocks")).sonnerModule());
vi.mock("@/lib/live", async () => (await import("./helpers/ui-mocks")).liveModule());

installPointerPolyfills();

function openStreak(user: MeProfile) {
  signIn(user);
  useSocialUi.setState({ streakOpen: true });
  return render(<StreakDialog />);
}

function menu(user: MeProfile, navigate = vi.fn()) {
  signIn(user);
  render(
    <MemoryRouter>
      <DropdownMenu open>
        <SocialDialogs />
        <DropdownMenuTrigger>menu</DropdownMenuTrigger>
        <DropdownMenuContent>
          <SocialMenuItems user={user} navigate={navigate} />
        </DropdownMenuContent>
      </DropdownMenu>
    </MemoryRouter>,
  );
  return navigate;
}

beforeEach(() => {
  resetStores();
  useSocialUi.setState(useSocialUi.getInitialState(), true);
  resetApiMock();
  resetToastMock();
});

describe("StreakChip", () => {
  it("says the streak in words and when a reward waits", () => {
    const { rerender } = render(<StreakChip streak={makeStreak()} />);
    expect(screen.getByText("3 day streak")).toBeInTheDocument();
    expect(screen.getByText("Reward ready")).toBeInTheDocument();
    rerender(<StreakChip streak={makeStreak({ claimedToday: true })} />);
    expect(screen.queryByText("Reward ready")).not.toBeInTheDocument();
  });
});

describe("StreakDialog", () => {
  it("shows the ladder with today's step, the local reset time, and claims", async () => {
    const streak = makeStreak();
    openStreak(makeUser({ droplets: 100, streak }));
    const dialog = await screen.findByRole("dialog", { name: "Daily streak" });
    expect(within(dialog).getByText("3 days")).toBeInTheDocument();
    expect(within(dialog).getByText("Best: 6")).toBeInTheDocument();
    const steps = within(within(dialog).getByRole("list", { name: "Rewards by streak day" })).getAllByRole("listitem");
    expect(steps).toHaveLength(7);
    expect(steps.map((step) => within(step).getByText(/Claimed|Today|Not reached/).textContent)).toEqual([
      "Claimed", "Claimed", "Today", "Not reached", "Not reached", "Not reached", "Not reached",
    ]);
    expect(steps[2]).toHaveAttribute("aria-current", "step");
    expect(within(steps[6]!).getByText("7+")).toBeInTheDocument();
    expect(within(dialog).getByText("Today's reward: 150 droplets.")).toBeInTheDocument();
    const time = new Date(streak.resetsAt).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
    expect(within(dialog).getByText(`Resets at ${time}`)).toBeInTheDocument();

    apiMock.claimStreak.mockResolvedValue({ success: true, reward: 150, droplets: 250, streak: makeStreak({ claimedToday: true, nextReward: 200 }) });
    await userEvent.click(within(dialog).getByRole("button", { name: "Claim" }));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("+150 droplets"));
    expect(useAuthStore.getState().user).toMatchObject({ droplets: 250, streak: { claimedToday: true } });
    expect(await within(dialog).findByText("Claimed. Tomorrow: 200 droplets.")).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Claim" })).toBeDisabled();
  });

  it("cannot be claimed before the first pixel of the day", async () => {
    openStreak(makeUser({ streak: makeStreak({ current: 0, best: 2, paintedToday: false, nextReward: 50 }) }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Paint a pixel today for 50 droplets.")).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Claim" })).toBeDisabled();
    expect(within(dialog).getByText("0 days")).toBeInTheDocument();
  });

  it("a refused claim shows the server's reason", async () => {
    openStreak(makeUser({ streak: makeStreak() }));
    apiMock.claimStreak.mockRejectedValue(new ApiError(409, "Already claimed today", {}));
    await userEvent.click(await screen.findByRole("button", { name: "Claim" }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("Already claimed today"));
  });

  it("stays closed without a streak (older server)", () => {
    openStreak(makeUser());
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});

describe("account menu entries", () => {
  it("a player gets My profile, Friends, Daily streak, My reports and Recap", async () => {
    const navigate = menu(makeUser({ id: 42, streak: makeStreak() }));
    expect(screen.getByRole("menuitem", { name: /Daily streak/ })).toHaveTextContent("3 day streak");
    expect(screen.getByRole("menuitem", { name: "Recap" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("menuitem", { name: "My profile" }));
    expect(navigate).toHaveBeenCalledWith("/u/42");
  });

  it("My reports leads to /reports", async () => {
    const navigate = menu(makeUser({ streak: makeStreak() }));
    await userEvent.click(screen.getByRole("menuitem", { name: "My reports" }));
    expect(navigate).toHaveBeenCalledWith("/reports");
  });

  it("Daily streak opens its dialog", async () => {
    menu(makeUser({ streak: makeStreak() }));
    await userEvent.click(screen.getByRole("menuitem", { name: /Daily streak/ }));
    expect(await screen.findByRole("dialog", { name: "Daily streak" })).toBeInTheDocument();
  });

  it("Friends opens its dialog", async () => {
    apiMock.getFriends.mockResolvedValue({ friends: [], incoming: [], outgoing: [], limits: { friends: 200, outgoing: 50 } });
    menu(makeUser());
    await userEvent.click(screen.getByRole("menuitem", { name: "Friends" }));
    expect(await screen.findByRole("dialog", { name: "Friends" })).toBeInTheDocument();
    expect(await screen.findByText("No friends yet")).toBeInTheDocument();
  });

  it.each(["moderator", "admin"] as const)("a %s sees Recap", (role) => {
    menu(makeUserWithRole(role));
    expect(screen.getByRole("menuitem", { name: "Recap" })).toBeInTheDocument();
    // No streak from the server: no streak entry.
    expect(screen.queryByRole("menuitem", { name: /Daily streak/ })).not.toBeInTheDocument();
  });

  it("the owner sees Wrapped", async () => {
    const navigate = menu(makeUserWithRole("owner"));
    await userEvent.click(screen.getByRole("menuitem", { name: "Recap" }));
    expect(navigate).toHaveBeenCalledWith("/recap");
  });
});

describe("notification links and player links", () => {
  it("a report update leads to My reports; a friend request opens Friends", async () => {
    const onLeave = vi.fn();
    const { rerender } = render(
      <MemoryRouter>
        <NotificationLinks icon="report" onLeave={onLeave} />
      </MemoryRouter>,
    );
    expect(screen.getByRole("link", { name: "My reports" })).toHaveAttribute("href", "/reports");
    rerender(
      <MemoryRouter>
        <NotificationLinks icon="friend" onLeave={onLeave} />
      </MemoryRouter>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Friends" }));
    expect(onLeave).toHaveBeenCalled();
    expect(useSocialUi.getState().friendsOpen).toBe(true);
    rerender(
      <MemoryRouter>
        <NotificationLinks icon="event" onLeave={onLeave} />
      </MemoryRouter>,
    );
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("a friend request is answered from the notice: Accept, then Decline on another", async () => {
    apiMock.acceptFriend.mockResolvedValue({ success: true, state: "friends" });
    apiMock.declineFriend.mockResolvedValue({ success: true, state: "none" });
    const { unmount } = render(
      <MemoryRouter>
        <NotificationLinks icon="friend" sender={{ id: 7, name: "Raven" }} onLeave={vi.fn()} />
      </MemoryRouter>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Accept" }));
    expect(apiMock.acceptFriend).toHaveBeenCalledWith(7);
    expect(await screen.findByText("You are now friends.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Accept" })).toBeNull();
    unmount();
    render(
      <MemoryRouter>
        <NotificationLinks icon="friend" sender={{ id: 8, name: "Crow" }} onLeave={vi.fn()} />
      </MemoryRouter>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Decline" }));
    expect(apiMock.declineFriend).toHaveBeenCalledWith(8);
    expect(await screen.findByText("Request declined")).toBeInTheDocument();
  });

  it("offers no answer on a friend notice without an asker (accepted, kudos)", () => {
    render(
      <MemoryRouter>
        <NotificationLinks icon="friend" sender={{ id: 0, name: "Admin team" }} onLeave={vi.fn()} />
      </MemoryRouter>,
    );
    expect(screen.queryByRole("button", { name: "Accept" })).toBeNull();
    expect(screen.getByRole("button", { name: "Friends" })).toBeInTheDocument();
  });

  it("a player's name links to the profile, and is plain text outside a router", () => {
    const { unmount } = render(
      <MemoryRouter>
        <PlayerLink id={9} name="Raven" />
      </MemoryRouter>,
    );
    expect(screen.getByRole("link", { name: "Raven" })).toHaveAttribute("href", "/u/9");
    unmount();
    render(<PlayerLink id={9} name="Raven" />);
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    expect(screen.getByText("Raven")).toBeInTheDocument();
  });
});
