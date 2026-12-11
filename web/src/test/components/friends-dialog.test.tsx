/** The Friends dialog: the three lists, their actions, "Add by ID", and the empty and error states. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { FriendsDialog } from "@/components/social/FriendsDialog";
import { FriendsPrivacy } from "@/components/social/FriendsPrivacy";
import { ApiError } from "@/api";
import { useAuthStore } from "@/stores/auth";
import { useSocialUi } from "@/stores/social-ui";
import { apiMock, deferred, resetApiMock } from "./helpers/api-mock";
import { installPointerPolyfills } from "./helpers/dom";
import { makeUser } from "./helpers/fixtures";
import { makeFriends } from "./helpers/social";
import { resetStores, signIn } from "./helpers/stores";
import { emitLive, resetLiveMock, resetToastMock, toastMock } from "./helpers/ui-mocks";

vi.mock("@/api", async () => (await import("./helpers/api-mock")).apiModule());
vi.mock("sonner", async () => (await import("./helpers/ui-mocks")).sonnerModule());
vi.mock("@/lib/live", async () => (await import("./helpers/ui-mocks")).liveModule());

installPointerPolyfills();

function open() {
  useSocialUi.setState({ friendsOpen: true });
  return render(
    <MemoryRouter>
      <FriendsDialog />
    </MemoryRouter>,
  );
}

const row = (name: string) => screen.getByRole("link", { name }).closest("li")!;

beforeEach(() => {
  resetStores();
  useSocialUi.setState(useSocialUi.getInitialState(), true);
  resetApiMock();
  resetLiveMock();
  resetToastMock();
  signIn(makeUser({ id: 2 }));
});

describe("FriendsDialog", () => {
  it("stays closed and silent until it is opened", () => {
    render(
      <MemoryRouter>
        <FriendsDialog />
      </MemoryRouter>,
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(apiMock.getFriends).not.toHaveBeenCalled();
  });

  it("lists friends with an online state in words, requests and sent requests", async () => {
    apiMock.getFriends.mockResolvedValue(makeFriends());
    open();
    expect(await screen.findByRole("dialog", { name: "Friends" })).toBeInTheDocument();
    const pro = row("Pixel Pro");
    expect(within(pro).getByText("Online")).toBeInTheDocument();
    expect(within(row("Art Fan")).getByText("Offline")).toBeInTheDocument();
    // The name is the link to the profile; "Show on map" only with a last pixel.
    expect(screen.getByRole("link", { name: "Pixel Pro" })).toHaveAttribute("href", "/u/6");
    expect(within(pro).getByRole("link", { name: "Show the last pixel of Pixel Pro on the map" })).toHaveAttribute(
      "href",
      expect.stringContaining("/?lat=35.50000&lng=139.25000"),
    );
    expect(within(row("Art Fan")).queryByRole("link", { name: /last pixel/ })).not.toBeInTheDocument();
    expect(within(row("Newbie")).getByRole("button", { name: "Accept" })).toBeInTheDocument();
    expect(within(row("Moderator")).getByRole("button", { name: "Cancel request" })).toBeInTheDocument();
  });

  it("accepts and declines a request, and cancels a sent one", async () => {
    apiMock.getFriends.mockResolvedValue(makeFriends());
    apiMock.acceptFriend.mockResolvedValue({ success: true, state: "friends" });
    apiMock.declineFriend.mockResolvedValue({ success: true, state: "none" });
    apiMock.removeFriend.mockResolvedValue({ success: true, state: "none" });
    open();
    await screen.findByRole("link", { name: "Newbie" });
    await userEvent.click(within(row("Newbie")).getByRole("button", { name: "Accept" }));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("You are now friends."));
    expect(apiMock.acceptFriend).toHaveBeenCalledWith(10);
    await waitFor(() => expect(apiMock.getFriends).toHaveBeenCalledTimes(2));
    await userEvent.click(within(row("Newbie")).getByRole("button", { name: "Decline" }));
    await waitFor(() => expect(apiMock.declineFriend).toHaveBeenCalledWith(10));
    await userEvent.click(within(row("Moderator")).getByRole("button", { name: "Cancel request" }));
    await waitFor(() => expect(apiMock.removeFriend).toHaveBeenCalledWith(3));
  });

  it("removes a friend only after a confirm", async () => {
    apiMock.getFriends.mockResolvedValue(makeFriends());
    apiMock.removeFriend.mockResolvedValue({ success: true, state: "none" });
    open();
    await userEvent.click(await screen.findByRole("button", { name: "Remove Art Fan from friends" }));
    const confirm = await screen.findByRole("alertdialog", { name: "Remove Art Fan from your friends?" });
    expect(apiMock.removeFriend).not.toHaveBeenCalled();
    await userEvent.click(within(confirm).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(apiMock.removeFriend).toHaveBeenCalledWith(7));
    expect(toastMock.success).toHaveBeenCalledWith("Friend removed.");
  });

  it("adds by ID, refusing text that is not an ID and showing the server's reason", async () => {
    apiMock.getFriends.mockResolvedValue(makeFriends({ friends: [], incoming: [], outgoing: [] }));
    open();
    const input = await screen.findByLabelText("Add by ID");
    const send = screen.getByRole("button", { name: "Send request" });
    expect(send).toBeDisabled();
    await userEvent.type(input, "abc");
    await userEvent.click(send);
    expect(toastMock.error).toHaveBeenCalledWith("Enter a player ID, such as 1234.");
    expect(apiMock.requestFriend).not.toHaveBeenCalled();
    apiMock.requestFriend.mockRejectedValueOnce(new ApiError(403, "This player does not take friend requests", {}));
    await userEvent.clear(input);
    await userEvent.type(input, "#8");
    await userEvent.click(send);
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("This player does not take friend requests"));
    expect(apiMock.requestFriend).toHaveBeenCalledWith(8);
    apiMock.requestFriend.mockResolvedValue({ success: true, state: "outgoing" });
    await userEvent.click(send);
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("Friend request sent."));
    expect(input).toHaveValue("");
  });

  it("shows a skeleton, then the empty state", async () => {
    const answer = deferred<ReturnType<typeof makeFriends>>();
    apiMock.getFriends.mockReturnValue(answer.promise);
    open();
    expect(await screen.findByRole("status", { name: "Loading friends" })).toBeInTheDocument();
    answer.resolve(makeFriends({ friends: [], incoming: [], outgoing: [] }));
    expect(await screen.findByText("No friends yet")).toBeInTheDocument();
    expect(screen.queryByText("Requests")).not.toBeInTheDocument();
    expect(screen.queryByText("Sent")).not.toBeInTheDocument();
  });

  it("a failed load offers a retry, and the friends signal reloads", async () => {
    apiMock.getFriends.mockRejectedValueOnce(new ApiError(500, "boom", {}));
    apiMock.getFriends.mockResolvedValue(makeFriends({ incoming: [], outgoing: [] }));
    open();
    expect(await screen.findByText("Couldn't load your friends.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    await screen.findByRole("link", { name: "Pixel Pro" });
    apiMock.getFriends.mockResolvedValue(makeFriends());
    emitLive("friends");
    expect(await screen.findByRole("link", { name: "Newbie" })).toBeInTheDocument();
  });
});

describe("FriendsPrivacy", () => {
  const social = { showOnline: true, allowFriendRequests: true };

  it("renders nothing on a server without the switches", () => {
    const { container } = render(<FriendsPrivacy user={makeUser()} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("changes a switch at once and keeps the server's answer", async () => {
    signIn(makeUser({ social }));
    apiMock.setSocialSettings.mockResolvedValue({ success: true, social: { showOnline: false, allowFriendRequests: true } });
    const View = () => <FriendsPrivacy user={useAuthStore((s) => s.user)!} />;
    render(<View />);
    const online = screen.getByRole("switch", { name: "Show when I am online" });
    expect(online).toBeChecked();
    expect(screen.getByRole("switch", { name: "Allow friend requests" })).toBeChecked();
    await userEvent.click(online);
    expect(apiMock.setSocialSettings).toHaveBeenCalledWith({ showOnline: false });
    await waitFor(() => expect(online).not.toBeChecked());
  });

  it("puts the switch back when the change is refused", async () => {
    signIn(makeUser({ social }));
    apiMock.setSocialSettings.mockRejectedValue(new ApiError(400, "Nothing to change", {}));
    const View = () => <FriendsPrivacy user={useAuthStore((s) => s.user)!} />;
    render(<View />);
    const requests = screen.getByRole("switch", { name: "Allow friend requests" });
    await userEvent.click(requests);
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("Nothing to change"));
    expect(requests).toBeChecked();
  });
});
