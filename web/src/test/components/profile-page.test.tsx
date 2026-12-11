/** /u/:id: the public profile, its states, the friend actions and the owner's showcase control. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router";
import ProfilePage from "@/pages/ProfilePage";
import { ApiError } from "@/api";
import { apiMock, resetApiMock } from "./helpers/api-mock";
import { installPointerPolyfills } from "./helpers/dom";
import { makeUser } from "./helpers/fixtures";
import { makeProfile } from "./helpers/social";
import { resetStores, signIn } from "./helpers/stores";
import { emitLive, resetLiveMock, toastMock, resetToastMock } from "./helpers/ui-mocks";

vi.mock("@/api", async () => (await import("./helpers/api-mock")).apiModule());
vi.mock("sonner", async () => (await import("./helpers/ui-mocks")).sonnerModule());
vi.mock("@/lib/live", async () => (await import("./helpers/ui-mocks")).liveModule());

installPointerPolyfills();

function open(path = "/u/7") {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/u/:id" element={<ProfilePage />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  resetStores();
  resetApiMock();
  resetLiveMock();
  resetToastMock();
  signIn(null);
});

describe("ProfilePage", () => {
  it("shows the name, alliance link, numbers, achievements and showcase to a signed-out visitor", async () => {
    apiMock.getUserProfile.mockResolvedValue(makeProfile());
    open();
    expect(await screen.findByRole("heading", { level: 1, name: /Art Fan/ })).toBeInTheDocument();
    expect(apiMock.getUserProfile).toHaveBeenCalledWith(7);
    expect(screen.getByRole("link", { name: "Alliance: Foxes" })).toHaveAttribute("href", "/alliance/2");
    expect(screen.getByText("9,000")).toBeInTheDocument();
    expect(screen.getByText("#5")).toBeInTheDocument();
    expect(screen.getByText("4 days")).toBeInTheDocument();
    expect(screen.getByText("March 2026")).toBeInTheDocument();
    // Achievements: one reached (bronze), one locked with what it needs.
    expect(screen.getByText("Painter")).toBeInTheDocument();
    expect(screen.getByText("Bronze")).toBeInTheDocument();
    expect(screen.getByText("Locked")).toBeInTheDocument();
    expect(screen.getByText("Have 1 friend")).toBeInTheDocument();
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
    // Showcase: the picture, and the coordinate link.
    expect(screen.getByRole("img", { name: "Red fox" })).toHaveAttribute("src", expect.stringContaining("/users/7/showcase/0.png?v=3"));
    expect(screen.getByRole("link", { name: "Show on map" })).toHaveAttribute("href", expect.stringContaining("/?lat=10.50000&lng=20.25000"));
    // No friend control and no remove control without a sign-in.
    expect(screen.queryByRole("button", { name: "Add friend" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Remove/ })).not.toBeInTheDocument();
    // The link is its own copy control.
    expect(screen.getByRole("button", { name: /Copy profile link/ })).toHaveTextContent("/u/7");
  });

  it("a missing rank reads as a dash", async () => {
    apiMock.getUserProfile.mockResolvedValue(makeProfile({ rank: null, alliance: null }));
    open();
    await screen.findByRole("heading", { level: 1 });
    expect(screen.getByText("-")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Alliance/ })).not.toBeInTheDocument();
  });

  it("a signed-in visitor sends a friend request and sees it pending", async () => {
    signIn(makeUser({ id: 2 }));
    apiMock.getUserProfile.mockResolvedValue(makeProfile({ friend: "none" }));
    apiMock.requestFriend.mockResolvedValue({ success: true, state: "outgoing" });
    open();
    const add = await screen.findByRole("button", { name: "Add friend" });
    apiMock.getUserProfile.mockResolvedValue(makeProfile({ friend: "outgoing" }));
    await userEvent.click(add);
    expect(apiMock.requestFriend).toHaveBeenCalledWith(7);
    expect(await screen.findByText("Pending")).toBeInTheDocument();
    expect(toastMock.success).toHaveBeenCalledWith("Friend request sent.");
    expect(screen.getByRole("button", { name: "Cancel request" })).toBeInTheDocument();
  });

  it("an incoming request can be accepted; a refused action shows the server's reason", async () => {
    signIn(makeUser({ id: 2 }));
    apiMock.getUserProfile.mockResolvedValue(makeProfile({ friend: "incoming" }));
    apiMock.acceptFriend.mockRejectedValue(new ApiError(409, "Your friends list is full (200)", {}));
    open();
    await userEvent.click(await screen.findByRole("button", { name: "Accept" }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("Your friends list is full (200)"));
    expect(screen.getByRole("button", { name: "Decline" })).toBeInTheDocument();
  });

  it("removing a friend asks first", async () => {
    signIn(makeUser({ id: 2 }));
    apiMock.getUserProfile.mockResolvedValue(makeProfile({ friend: "friends" }));
    apiMock.removeFriend.mockResolvedValue({ success: true, state: "none" });
    open();
    await userEvent.click(await screen.findByRole("button", { name: "Remove" }));
    apiMock.getUserProfile.mockResolvedValue(makeProfile({ friend: "none" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(apiMock.removeFriend).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(apiMock.removeFriend).toHaveBeenCalledWith(7));
    expect(await screen.findByRole("button", { name: "Add friend" })).toBeInTheDocument();
  });

  it("says when the player takes no requests", async () => {
    signIn(makeUser({ id: 2 }));
    apiMock.getUserProfile.mockResolvedValue(makeProfile({ friend: "none", acceptsFriendRequests: false }));
    open();
    expect(await screen.findByText("Not taking friend requests")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add friend" })).not.toBeInTheDocument();
  });

  it("the owner sees progress, no friend control, and removes an artwork after a confirm", async () => {
    signIn(makeUser({ id: 7 }));
    apiMock.getUserProfile.mockResolvedValue(
      makeProfile({
        own: true,
        achievements: [{ code: "pixels", tiers: [1000, 10_000], tier: 1, unlockedAt: null, progress: 9000 }],
      }),
    );
    apiMock.removeShowcase.mockResolvedValue({ success: true });
    open();
    expect(await screen.findByRole("progressbar", { name: "Progress of Painter" })).toHaveAttribute("aria-valuenow", "9000");
    expect(screen.getByText("9,000 / 10,000")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add friend" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Remove Red fox from the showcase" }));
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(apiMock.removeShowcase).toHaveBeenCalledWith(0));
    expect(toastMock.success).toHaveBeenCalledWith("Artwork removed.");
    await waitFor(() => expect(apiMock.getUserProfile).toHaveBeenCalledTimes(2));
  });

  it("an empty showcase says so, differently to the owner", async () => {
    apiMock.getUserProfile.mockResolvedValue(makeProfile({ showcase: [] }));
    open();
    expect(await screen.findByText("No artworks yet.")).toBeInTheDocument();
  });

  it("shows a skeleton while loading, then not found for a 404", async () => {
    apiMock.getUserProfile.mockRejectedValue(new ApiError(404, "User not found", {}));
    open();
    expect(screen.getByRole("status", { name: "Loading the profile" })).toBeInTheDocument();
    expect(await screen.findByText("Player not found")).toBeInTheDocument();
  });

  it("an id that is not a number is not found without a request", () => {
    open("/u/abc");
    expect(screen.getByText("Player not found")).toBeInTheDocument();
    expect(apiMock.getUserProfile).not.toHaveBeenCalled();
  });

  it("a failed load offers a retry", async () => {
    apiMock.getUserProfile.mockRejectedValueOnce(new ApiError(500, "boom", {}));
    apiMock.getUserProfile.mockResolvedValue(makeProfile());
    open();
    expect(await screen.findByText("Couldn't load the profile.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("heading", { level: 1, name: /Art Fan/ })).toBeInTheDocument();
  });

  it("a banned account shows its name and that it is suspended", async () => {
    apiMock.getUserProfile.mockResolvedValue({ id: 4, name: "griefer", suspended: true });
    open("/u/4");
    expect(await screen.findByText("This account is suspended.")).toBeInTheDocument();
    expect(screen.getByText("griefer")).toBeInTheDocument();
    expect(screen.queryByText("Achievements")).not.toBeInTheDocument();
  });

  it("reloads quietly when the friends signal arrives", async () => {
    signIn(makeUser({ id: 2 }));
    apiMock.getUserProfile.mockResolvedValue(makeProfile({ friend: "outgoing" }));
    open();
    await screen.findByText("Pending");
    apiMock.getUserProfile.mockResolvedValue(makeProfile({ friend: "friends" }));
    emitLive("friends");
    expect(await screen.findByText("Friends", { selector: "span" })).toBeInTheDocument();
  });
});
