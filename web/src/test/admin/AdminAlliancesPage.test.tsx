import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { api, ApiError } from "@/api";
import type { AdminAllianceFull, AdminAllianceMember, AdminAllianceSummary } from "@/api/types";
import AdminAlliancesPage from "@/pages/admin/AdminAlliancesPage";
import { type ApiMock, confirmDialog, deferred, resetApiMock } from "./helpers";

vi.mock("@/api", async () => {
  const types = await vi.importActual<typeof import("@/api/types")>("@/api/types");
  const { createApiMock } = await import("./helpers");
  return { ...types, API_MODE: "real", api: createApiMock() };
});

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), loading: vi.fn(), dismiss: vi.fn() },
}));

/** A member row as the server sends it: its safe projection, not a user detail (audit B-64). */
function member(overrides: Partial<AdminAllianceMember> = {}): AdminAllianceMember {
  return {
    id: 1,
    name: "login",
    nickname: null,
    role: "user",
    allianceRole: "member",
    allianceJoinedAt: "2026-01-02T00:00:00.000Z",
    pixelsPainted: 10,
    banned: false,
    createdAt: "2025-12-01T00:00:00.000Z",
    ...overrides,
  };
}

const mockApi = api as unknown as ApiMock;

const RESULTS: AdminAllianceSummary[] = [
  { id: 7, name: "Foo", pixelsPainted: 1500 },
  { id: 8, name: "Bar", pixelsPainted: 20, membersCount: 4 },
];

const FULL: AdminAllianceFull = {
  id: 7,
  name: "Foo",
  pixelsPainted: 1500,
  membersCount: 2,
  ownerId: 5,
  ownerName: "Ann",
  description: "We paint",
  hqLatitude: 1.5,
  hqLongitude: 2.25,
  createdAt: "2026-01-01T00:00:00.000Z",
  members: [
    member({ id: 5, name: "Ann", role: "user", allianceRole: "admin" }),
    member({ id: 9, name: "Bob", role: "moderator", allianceRole: "member" }),
  ],
};

function renderPage() {
  return render(
    <MemoryRouter initialEntries={["/admin/alliances"]}>
      <AdminAlliancesPage />
    </MemoryRouter>,
  );
}

function search(query: string) {
  fireEvent.change(screen.getByLabelText("Search alliances"), { target: { value: query } });
  fireEvent.click(screen.getByRole("button", { name: "Look up" }));
}

async function openFoo() {
  mockApi.searchAdminAlliances.mockResolvedValue({ results: RESULTS });
  mockApi.getAdminAllianceFull.mockResolvedValue(FULL);
  renderPage();
  search("fo");
  fireEvent.click(await screen.findByRole("button", { name: /Foo/ }));
  await screen.findByText("We paint");
}

beforeEach(() => {
  resetApiMock(mockApi);
  vi.clearAllMocks();
});

describe("AdminAlliancesPage search", () => {
  it("searches with the trimmed query and disables the button meanwhile", async () => {
    const pending = deferred<{ results: AdminAllianceSummary[] }>();
    mockApi.searchAdminAlliances.mockReturnValue(pending.promise);
    renderPage();
    search("  foo  ");
    expect(mockApi.searchAdminAlliances).toHaveBeenCalledWith("foo");
    expect(screen.getByText("Loading…")).toHaveTextContent("Loading…");
    expect(screen.getByRole("button", { name: "Look up" })).toBeDisabled();
    pending.resolve({ results: RESULTS });
    expect(await screen.findByRole("button", { name: /Foo/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Look up" })).toBeEnabled();
    expect(screen.queryByText("Loading…")).toBeNull();
  });

  it("lists results with id, pixels and — only when present — the member count", async () => {
    mockApi.searchAdminAlliances.mockResolvedValue({ results: RESULTS });
    renderPage();
    search("x");
    const foo = await screen.findByRole("button", { name: /Foo/ });
    expect(foo).toHaveTextContent("#7");
    expect(foo).toHaveTextContent(`${(1500).toLocaleString()} px`);
    expect(foo).not.toHaveTextContent("members");
    const bar = screen.getByRole("button", { name: /Bar/ });
    expect(bar).toHaveTextContent("4 members");
  });

  it("shows the empty state for no matches", async () => {
    mockApi.searchAdminAlliances.mockResolvedValue({ results: [] });
    renderPage();
    search("zzz");
    expect(await screen.findByText("No alliances match.")).toBeInTheDocument();
  });

  it("hides the empty state while a new search is loading", async () => {
    mockApi.searchAdminAlliances.mockResolvedValueOnce({ results: [] });
    renderPage();
    search("zzz");
    await screen.findByText("No alliances match.");
    mockApi.searchAdminAlliances.mockReturnValueOnce(new Promise(() => {}));
    search("yyy");
    expect(screen.queryByText("No alliances match.")).toBeNull();
    expect(screen.getByText("Loading…")).toBeInTheDocument();
  });

  it("shows the error state when the search fails", async () => {
    mockApi.searchAdminAlliances.mockRejectedValue(new Error("down"));
    renderPage();
    search("x");
    expect(await screen.findByRole("alert")).toHaveTextContent("Something went wrong");
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("clears the previous results before a new search loads (Batch 4, BUG-50d)", async () => {
    mockApi.searchAdminAlliances.mockResolvedValueOnce({ results: RESULTS });
    renderPage();
    search("x");
    await screen.findByRole("button", { name: /Foo/ });
  
    const pending = deferred<{ results: AdminAllianceSummary[] }>();
    mockApi.searchAdminAlliances.mockReturnValueOnce(pending.promise);
    search("y");
    expect(screen.getByText("Loading…")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Foo/ })).toBeNull();
    pending.reject(new Error("down"));
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Foo/ })).toBeNull();
  });


  it("closes the open detail card when a new search starts", async () => {
    await openFoo();
    mockApi.searchAdminAlliances.mockReturnValue(new Promise(() => {}));
    search("other");
    expect(screen.queryByText("We paint")).toBeNull();
  });
});

describe("AdminAlliancesPage detail", () => {
  it("opens the full record and renders facts, description, HQ and members", async () => {
    await openFoo();
    expect(mockApi.getAdminAllianceFull).toHaveBeenCalledWith(7);
    expect(screen.getByText("#7", { selector: "span.text-xs.font-normal" })).toBeInTheDocument();
    // "Members" is both the fact label (<p>) and the member-list heading (<h3>).
    expect(screen.getByText("Members", { selector: "p" }).nextElementSibling).toHaveTextContent("2");
    expect(screen.getByRole("heading", { level: 3, name: "Members" })).toBeInTheDocument();
    expect(screen.getByText("px").nextElementSibling).toHaveTextContent((1500).toLocaleString());
    expect(screen.getByText("Owner").nextElementSibling).toHaveTextContent("Ann");
    expect(screen.getByText("Created").nextElementSibling).toHaveTextContent(
      new Date("2026-01-01T00:00:00.000Z").toLocaleDateString(),
    );
    expect(screen.getByText("1.50000, 2.25000")).toBeInTheDocument();
    expect(screen.getByLabelText("Owner")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Make owner" })).toHaveLength(1);
    expect(screen.getByText("moderator")).toBeInTheDocument();
    expect(screen.getByText("#9")).toBeInTheDocument();
  });

  it("falls back to #ownerId, dashes and the no-description copy", async () => {
    mockApi.searchAdminAlliances.mockResolvedValue({ results: RESULTS });
    mockApi.getAdminAllianceFull.mockResolvedValue({
      id: 7,
      name: "Foo",
      pixelsPainted: 0,
      membersCount: 0,
      ownerId: 5,
      description: "",
      hqLatitude: null,
      hqLongitude: 4,
    });
    renderPage();
    search("x");
    fireEvent.click(await screen.findByRole("button", { name: /Foo/ }));
    expect(await screen.findByText("No description set.")).toBeInTheDocument();
    expect(screen.getByText("Owner").nextElementSibling).toHaveTextContent("#5");
    expect(screen.getByText("Created").nextElementSibling).toHaveTextContent("-");
    expect(screen.queryByText(/Headquarters/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Make owner" })).toBeNull();
  });

  it("shows a dash for an alliance with no owner at all", async () => {
    mockApi.searchAdminAlliances.mockResolvedValue({ results: RESULTS });
    mockApi.getAdminAllianceFull.mockResolvedValue({ id: 7, name: "Foo", pixelsPainted: 0, membersCount: 0 });
    renderPage();
    search("x");
    fireEvent.click(await screen.findByRole("button", { name: /Foo/ }));
    await screen.findByText("No description set.");
    expect(screen.getByText("Owner").nextElementSibling).toHaveTextContent("-");
  });

  it("B-64: shows the display name (nickname, else login name) and transfers ownership by id", async () => {
    mockApi.searchAdminAlliances.mockResolvedValue({ results: RESULTS });
    mockApi.getAdminAllianceFull.mockResolvedValue({
      ...FULL,
      members: [member({ id: 11, name: "cy_login", nickname: "Cy" }), member({ id: 12, name: "dee_login", nickname: null })],
    });
    mockApi.setAllianceOwner.mockResolvedValue({ success: true });
    renderPage();
    search("x");
    fireEvent.click(await screen.findByRole("button", { name: /Foo/ }));
    await screen.findByText("We paint");
    expect(screen.getByText("#11")).toBeInTheDocument();
    expect(screen.getByText("Cy", { exact: false })).toBeInTheDocument();
    expect(screen.queryByText("cy_login", { exact: false })).toBeNull();
    expect(screen.getByText("dee_login", { exact: false })).toBeInTheDocument();
    expect(screen.queryByLabelText("Owner")).toBeNull();
    fireEvent.click(screen.getAllByRole("button", { name: "Make owner" })[0]);
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("Make Cy the alliance owner?");
    fireEvent.click(within(dialog).getByRole("button", { name: "Make owner" }));
    expect(mockApi.setAllianceOwner).toHaveBeenCalledWith(7, 11);
    // Settled: the detail was fetched again and the page is no longer busy.
    await waitFor(() => expect(mockApi.getAdminAllianceFull).toHaveBeenCalledTimes(2));
    await waitFor(() => {
      expect(screen.queryByText("Loading…")).toBeNull();
      expect(screen.getAllByRole("button", { name: "Make owner" })[0]).toBeEnabled();
    });
  });

  it("B-39: the last clicked alliance wins even when an older detail answer lands later", async () => {
    mockApi.searchAdminAlliances.mockResolvedValue({ results: RESULTS });
    const foo = deferred<AdminAllianceFull>();
    const bar = deferred<AdminAllianceFull>();
    mockApi.getAdminAllianceFull.mockReturnValueOnce(foo.promise).mockReturnValueOnce(bar.promise);
    renderPage();
    search("x");
    fireEvent.click(await screen.findByRole("button", { name: /Foo/ }));
    fireEvent.click(screen.getByRole("button", { name: /Bar/ }));
    bar.resolve({ ...FULL, id: 8, name: "Bar", description: "Bar story" });
    expect(await screen.findByText("Bar story")).toBeInTheDocument();
    foo.resolve(FULL);
    await waitFor(() => expect(screen.queryByText("Loading…")).toBeNull());
    expect(screen.queryByText("We paint")).toBeNull();
    expect(screen.getByText("Bar story")).toBeInTheDocument();
  });

  it("B-39: a detail answer that lands after a new search does not reopen the old card", async () => {
    mockApi.searchAdminAlliances.mockResolvedValue({ results: RESULTS });
    const foo = deferred<AdminAllianceFull>();
    mockApi.getAdminAllianceFull.mockReturnValueOnce(foo.promise);
    renderPage();
    search("x");
    fireEvent.click(await screen.findByRole("button", { name: /Foo/ }));
    search("y");
    await screen.findByRole("button", { name: /Foo/ });
    foo.resolve(FULL);
    await waitFor(() => expect(mockApi.searchAdminAlliances).toHaveBeenCalledTimes(2));
    expect(screen.queryByText("We paint")).toBeNull();
  });

  it("omits the member list when the alliance has no members", async () => {
    mockApi.searchAdminAlliances.mockResolvedValue({ results: RESULTS });
    mockApi.getAdminAllianceFull.mockResolvedValue({ ...FULL, members: [] });
    renderPage();
    search("x");
    fireEvent.click(await screen.findByRole("button", { name: /Foo/ }));
    await screen.findByText("We paint");
    expect(screen.queryByRole("heading", { level: 3, name: "Members" })).toBeNull();
    expect(screen.getByText("Members", { selector: "p" }).nextElementSibling).toHaveTextContent("2");
  });

  it("does not refetch when the already-open alliance is clicked again", async () => {
    await openFoo();
    fireEvent.click(screen.getByRole("button", { name: /Foo/ }));
    expect(mockApi.getAdminAllianceFull).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Loading…")).toBeNull();
    expect(screen.getByText("We paint")).toBeInTheDocument();
  });

  it("fetches a different alliance and swaps the card", async () => {
    await openFoo();
    mockApi.getAdminAllianceFull.mockResolvedValueOnce({ ...FULL, id: 8, name: "Bar", description: "Other" });
    fireEvent.click(screen.getByRole("button", { name: /Bar/ }));
    expect(mockApi.getAdminAllianceFull).toHaveBeenLastCalledWith(8);
    expect(await screen.findByText("Other")).toBeInTheDocument();
    expect(screen.queryByText("We paint")).toBeNull();
  });

  it("stacks the spinner on the old card while refreshing (quirk)", async () => {
    await openFoo();
    const pending = deferred<AdminAllianceFull>();
    mockApi.getAdminAllianceFull.mockReturnValueOnce(pending.promise);
    fireEvent.click(screen.getByRole("button", { name: /Bar/ }));
    expect(screen.getByText("Loading…")).toBeInTheDocument();
    expect(screen.getByText("We paint")).toBeInTheDocument();
    pending.resolve({ ...FULL, id: 8, name: "Bar", description: "Other" });
    await screen.findByText("Other");
  });

  it("reports a failed detail fetch with a toast (Batch 4, F5-14)", async () => {
    mockApi.searchAdminAlliances.mockResolvedValue({ results: RESULTS });
    mockApi.getAdminAllianceFull.mockRejectedValue(new Error("down"));
    renderPage();
    search("x");
    fireEvent.click(await screen.findByRole("button", { name: /Foo/ }));
    await waitFor(() => expect(screen.queryByText("Loading…")).toBeNull());
    expect(toast.error).toHaveBeenCalledWith("Something went wrong");
    expect(screen.queryByText("Description")).toBeNull();
  });

});

describe("AdminAlliancesPage rename", () => {
  it("keeps Rename disabled for a blank draft and renames with the trimmed value", async () => {
    await openFoo();
    mockApi.renameAlliance.mockResolvedValue({ success: true, name: "Baz" });
    const input = screen.getByLabelText("Rename alliance");
    const button = screen.getByRole("button", { name: "Rename" });
    expect(input).toHaveAttribute("placeholder", "Foo");
    expect(button).toBeDisabled();
    fireEvent.change(input, { target: { value: "   " } });
    expect(button).toBeDisabled();
    fireEvent.change(input, { target: { value: "  Baz " } });
    fireEvent.click(button);
    expect(mockApi.renameAlliance).toHaveBeenCalledWith(7, "Baz");
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Alliance renamed to Baz."));
    await waitFor(() => expect(mockApi.getAdminAllianceFull).toHaveBeenCalledTimes(2));
    expect(screen.getByLabelText("Rename alliance")).toHaveValue("");
  });

  it("toasts the api error without refetching", async () => {
    await openFoo();
    mockApi.renameAlliance.mockRejectedValue(new ApiError(409, "name taken"));
    fireEvent.change(screen.getByLabelText("Rename alliance"), { target: { value: "Baz" } });
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("name taken"));
    expect(mockApi.getAdminAllianceFull).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText("Rename alliance")).toHaveValue("Baz");
  });

  it("disables the controls while busy", async () => {
    await openFoo();
    const pending = deferred<{ success: true; name: string }>();
    mockApi.renameAlliance.mockReturnValue(pending.promise);
    fireEvent.change(screen.getByLabelText("Rename alliance"), { target: { value: "Baz" } });
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    expect(screen.getByRole("button", { name: "Rename" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Ban all members" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Make owner" })).toBeDisabled();
    pending.resolve({ success: true, name: "Baz" });
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
  });
});

describe("AdminAlliancesPage ban all", () => {
  it("confirms with a destructive dialog, bans, toasts the count and refetches", async () => {
    await openFoo();
    mockApi.banAllianceMembers.mockResolvedValue({ success: true, banned: 3, skipped: 1 });
    fireEvent.click(screen.getByRole("button", { name: "Ban all members" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("Ban every member of Foo?");
    expect(dialog).toHaveTextContent("Staff accounts are skipped.");
    fireEvent.click(within(dialog).getByRole("button", { name: "Ban all members" }));
    expect(mockApi.banAllianceMembers).toHaveBeenCalledWith(7);
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("3 members banned."));
    await waitFor(() => expect(mockApi.getAdminAllianceFull).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  });

  it("closes the dialog immediately and keeps the tools disabled until the request settles", async () => {
    await openFoo();
    const pending = deferred<{ success: true; banned: number; skipped: number }>();
    mockApi.banAllianceMembers.mockReturnValue(pending.promise);
    fireEvent.click(screen.getByRole("button", { name: "Ban all members" }));
    await confirmDialog("Ban all members");
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(screen.getByRole("button", { name: "Ban all members" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Rename" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Make owner" })).toBeDisabled();
    expect(mockApi.getAdminAllianceFull).toHaveBeenCalledTimes(1);
    pending.resolve({ success: true, banned: 1, skipped: 0 });
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("1 members banned."));
    await waitFor(() => expect(mockApi.getAdminAllianceFull).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByRole("button", { name: "Ban all members" })).toBeEnabled());
  });

  it("B-64: warns when the server reports members it could not ban", async () => {
    await openFoo();
    mockApi.banAllianceMembers.mockResolvedValue({ success: false, banned: 2, skipped: 0, failed: [31, 32] });
    fireEvent.click(screen.getByRole("button", { name: "Ban all members" }));
    await confirmDialog("Ban all members");
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("2 members banned."));
    expect(toast.warning).toHaveBeenCalledWith("2 bans failed (#31, #32). Try again or ban them one by one.");
  });

  it("B-64: no warning when every ban worked", async () => {
    await openFoo();
    mockApi.banAllianceMembers.mockResolvedValue({ success: true, banned: 2, skipped: 0, failed: [] });
    fireEvent.click(screen.getByRole("button", { name: "Ban all members" }));
    await confirmDialog("Ban all members");
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("2 members banned."));
    expect(toast.warning).not.toHaveBeenCalled();
  });

  it("toasts the generic error when banning fails", async () => {
    await openFoo();
    mockApi.banAllianceMembers.mockRejectedValue(new Error("net"));
    fireEvent.click(screen.getByRole("button", { name: "Ban all members" }));
    await confirmDialog("Ban all members");
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Something went wrong"));
    expect(mockApi.getAdminAllianceFull).toHaveBeenCalledTimes(1);
  });

  it("cancelling does nothing", async () => {
    await openFoo();
    fireEvent.click(screen.getByRole("button", { name: "Ban all members" }));
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(mockApi.banAllianceMembers).not.toHaveBeenCalled();
  });
});

describe("AdminAlliancesPage set owner", () => {
  it("confirms, transfers ownership, toasts and refetches", async () => {
    await openFoo();
    mockApi.setAllianceOwner.mockResolvedValue({ success: true });
    fireEvent.click(screen.getByRole("button", { name: "Make owner" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("Make Bob the alliance owner?");
    expect(dialog).toHaveTextContent("sole leader");
    fireEvent.click(within(dialog).getByRole("button", { name: "Make owner" }));
    expect(mockApi.setAllianceOwner).toHaveBeenCalledWith(7, 9);
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Bob is now the alliance owner."));
    await waitFor(() => expect(mockApi.getAdminAllianceFull).toHaveBeenCalledTimes(2));
  });

  it("toasts the api error", async () => {
    await openFoo();
    mockApi.setAllianceOwner.mockRejectedValue(new ApiError(400, "not a member"));
    fireEvent.click(screen.getByRole("button", { name: "Make owner" }));
    await confirmDialog("Make owner");
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("not a member"));
  });
});

describe("AdminAlliancesPage alliance images", () => {
  it("deletes the avatar after a destructive question, toasts and refetches", async () => {
    await openFoo();
    mockApi.deleteAllianceImage.mockResolvedValue({ success: true });
    fireEvent.click(screen.getByRole("button", { name: "Delete avatar" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("Delete the avatar of Foo?");
    expect(dialog).toHaveTextContent("The alliance gets no droplets back.");
    expect(mockApi.deleteAllianceImage).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete avatar" }));
    expect(mockApi.deleteAllianceImage).toHaveBeenCalledWith(7, "avatar");
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Avatar deleted."));
    await waitFor(() => expect(mockApi.getAdminAllianceFull).toHaveBeenCalledTimes(2));
  });

  it("deletes the banner, and toasts the api error when it fails", async () => {
    await openFoo();
    mockApi.deleteAllianceImage.mockRejectedValue(new ApiError(404, "Alliance not found"));
    fireEvent.click(screen.getByRole("button", { name: "Delete banner" }));
    await confirmDialog("Delete banner");
    expect(mockApi.deleteAllianceImage).toHaveBeenCalledWith(7, "banner");
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Alliance not found"));
  });

  it("switches off the button of an image the server says is not set (it stays, so the other does not move)", async () => {
    mockApi.searchAdminAlliances.mockResolvedValue({ results: RESULTS });
    mockApi.getAdminAllianceFull.mockResolvedValue({ ...FULL, avatarHash: null, bannerHash: "bn1" });
    renderPage();
    search("fo");
    fireEvent.click(await screen.findByRole("button", { name: /Foo/ }));
    await screen.findByText("We paint");
    expect(screen.getByRole("button", { name: "Delete avatar" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Delete banner" })).toBeEnabled();
  });
});
