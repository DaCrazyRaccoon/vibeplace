import { fireEvent, render, screen, waitFor, within, act } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { api, ApiError } from "@/api";
import type { AdminUserDetail, PixelDeletionBatch, PixelDeletionsResponse, SameIpAccounts } from "@/api/types";
import { trackPixelOpProgress, withPixelOpProgress } from "@/components/staff/pixel-op-progress";
import { useAuthStore } from "@/stores/auth";
import AdminUsersPage from "@/pages/admin/AdminUsersPage";
import {
  type ApiMock,
  chooseOption,
  confirmDialog,
  deferred,
  flush,
  installRadixPolyfills,
  makeAdminUser,
  makeMe,
  pending,
  resetApiMock,
} from "./helpers";

vi.mock("@/api", async () => {
  const types = await vi.importActual<typeof import("@/api/types")>("@/api/types");
  const { createApiMock } = await import("./helpers");
  return { ...types, API_MODE: "real", api: createApiMock() };
});

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), loading: vi.fn(), dismiss: vi.fn() },
}));

vi.mock("@/components/staff/pixel-op-progress", () => ({
  trackPixelOpProgress: vi.fn(),
  withPixelOpProgress: vi.fn(
    async (_label: string, run: (opId: string) => Promise<unknown>, done: (result: never) => string) => {
      try {
        const result = await run("op-test");
        done(result as never);
        return result;
      } catch {
        return null;
      }
    },
  ),
}));

vi.mock("@/components/staff/UserProfileModeration", () => ({
  UserProfileModeration: ({ userId, onChanged }: { userId: number; onChanged?: () => void }) => (
    <p>
      profile moderation for {userId}
      <button type="button" onClick={() => onChanged?.()}>
        panel action done
      </button>
    </p>
  ),
}));

const mockApi = api as unknown as ApiMock;
const UUID = "11111111-1111-4111-8111-111111111111" as const;

const STATS = {
  closedTotal: 4,
  ignored: 1,
  timeouts: 2,
  bans: 1,
  rclosedTotal: 7,
  rignored: 0,
  rtimeouts: 0,
  rbans: 0,
};

const BIN_WITH_BATCH = {
  appealDays: 30,
  batches: [
    {
      batchId: "b1",
      cause: "ban",
      count: 10,
      deletedBy: 3,
      deletedByName: "Mod",
      deletedAt: "2026-09-01T10:00:00.000Z",
      expiresAt: "2026-10-01T10:00:00.000Z",
    },
    {
      batchId: "b2",
      cause: "user-wipe",
      count: 4,
      deletedBy: 0,
      deletedByName: null,
      deletedAt: "2026-09-02T10:00:00.000Z",
      expiresAt: "2026-10-02T10:00:00.000Z",
    },
  ],
} as unknown as PixelDeletionsResponse;

function makeBatch(overrides: Partial<PixelDeletionBatch> = {}): PixelDeletionBatch {
  return {
    batchId: "b1",
    cause: "ban",
    count: 10,
    deletedBy: 3,
    deletedByName: "Mod",
    deletedAt: "2026-09-01T10:00:00.000Z",
    expiresAt: "2026-10-01T10:00:00.000Z",
    ...overrides,
  };
}

function primeUser(detail: AdminUserDetail = makeAdminUser()) {
  mockApi.getAdminUser.mockResolvedValue(detail);
  mockApi.getAdminUserNotes.mockResolvedValue({ notes: [] });
  mockApi.getAdminUserTickets.mockResolvedValue(STATS);
  mockApi.getAdminUserPurchases.mockResolvedValue({ purchases: [] });
  mockApi.getPixelDeletions.mockResolvedValue({ batches: [], appealDays: 90 });
}

function renderPage() {
  return render(
    <MemoryRouter initialEntries={["/admin/users"]}>
      <AdminUsersPage />
    </MemoryRouter>,
  );
}

function search(value: string) {
  fireEvent.change(screen.getByLabelText("User ID or name"), { target: { value } });
  fireEvent.click(screen.getByRole("button", { name: "Look up" }));
}

async function openUser(detail: AdminUserDetail = makeAdminUser()) {
  primeUser(detail);
  renderPage();
  search(String(detail.userId));
  await screen.findByText(detail.name);
}

/** First occurrence wins: "Timeouts" is both an account fact and a ticket stat. */
function factValue(label: string): string {
  return screen.getAllByText(label)[0]?.nextElementSibling?.textContent ?? "";
}

beforeEach(() => {
  installRadixPolyfills();
  resetApiMock(mockApi);
  vi.clearAllMocks();
  useAuthStore.setState({ user: makeMe({ id: 1, role: "admin" }), status: "authenticated" });
  vi.spyOn(crypto, "randomUUID").mockReturnValue(UUID);
});

describe("AdminUsersPage lookup", () => {
  it("text that is not an id searches names and never asks for a user", async () => {
    mockApi.searchAdminUsers.mockResolvedValue({ results: [] });
    renderPage();
    search("12abc");
    expect(await screen.findByText("No player with that name.")).toBeInTheDocument();
    expect(mockApi.searchAdminUsers).toHaveBeenCalledWith("12abc");
    expect(mockApi.getAdminUser).not.toHaveBeenCalled();
  });

  it("rejects zero and negative ids", () => {
    renderPage();
    search("0");
    expect(screen.getByRole("alert")).toHaveTextContent("No user with that ID.");
    search("-5");
    expect(screen.getByRole("alert")).toHaveTextContent("No user with that ID.");
    expect(mockApi.getAdminUser).not.toHaveBeenCalled();
    expect(mockApi.searchAdminUsers).not.toHaveBeenCalled();
  });

  it("loads the detail first and only then fans out to notes, tickets, purchases and the bin", async () => {
    const detail = deferred<AdminUserDetail>();
    mockApi.getAdminUser.mockReturnValue(detail.promise);
    mockApi.getAdminUserNotes.mockReturnValue(pending());
    mockApi.getAdminUserTickets.mockReturnValue(pending());
    mockApi.getAdminUserPurchases.mockReturnValue(pending());
    mockApi.getPixelDeletions.mockReturnValue(pending());
    renderPage();
    search("42");
    expect(mockApi.getAdminUser).toHaveBeenCalledWith(42);
    expect(screen.getByText("Loading…")).toHaveTextContent("Loading…");
    expect(screen.getByRole("button", { name: "Look up" })).toBeDisabled();
    expect(mockApi.getAdminUserNotes).not.toHaveBeenCalled();
    expect(mockApi.getAdminUserTickets).not.toHaveBeenCalled();
    expect(mockApi.getAdminUserPurchases).not.toHaveBeenCalled();
    expect(mockApi.getPixelDeletions).not.toHaveBeenCalled();

    detail.resolve(makeAdminUser());
    await screen.findByText("Alice");
    expect(mockApi.getAdminUserNotes).toHaveBeenCalledWith(42);
    expect(mockApi.getAdminUserTickets).toHaveBeenCalledWith(42);
    expect(mockApi.getAdminUserPurchases).toHaveBeenCalledWith(42);
    expect(mockApi.getPixelDeletions).toHaveBeenCalledWith(42);
    expect(screen.getByRole("button", { name: "Look up" })).toBeEnabled();
  });

  it("shows not-found when the detail request fails and never fans out", async () => {
    mockApi.getAdminUser.mockRejectedValue(new ApiError(404, "nope"));
    renderPage();
    search("42");
    expect(await screen.findByRole("alert")).toHaveTextContent("No user with that ID.");
    expect(mockApi.getAdminUserNotes).not.toHaveBeenCalled();
    expect(screen.queryByText("Loading…")).toBeNull();
  });

  it("clears the previously loaded user on a non-numeric search (Batch 4, F5-15)", async () => {
    await openUser();
    mockApi.searchAdminUsers.mockResolvedValue({ results: [] });
    search("abc");
    expect(screen.queryByText("Alice")).toBeNull();
    expect(await screen.findByText("No player with that name.")).toBeInTheDocument();
  });


  it("drops the answer of a superseded lookup (Batch 4, F5-11)", async () => {
    const first = deferred<AdminUserDetail>();
    const second = deferred<AdminUserDetail>();
    mockApi.getAdminUser.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    mockApi.getAdminUserNotes.mockResolvedValue({ notes: [] });
    mockApi.getAdminUserTickets.mockResolvedValue(STATS);
    mockApi.getAdminUserPurchases.mockResolvedValue({ purchases: [] });
    mockApi.getPixelDeletions.mockResolvedValue({ batches: [], appealDays: 90 });
    renderPage();
    const input = screen.getByLabelText("User ID or name");
    const form = input.closest("form")!;
    search("1");
    fireEvent.change(input, { target: { value: "2" } });
    fireEvent.submit(form);
    expect(mockApi.getAdminUser).toHaveBeenNthCalledWith(1, 1);
    expect(mockApi.getAdminUser).toHaveBeenNthCalledWith(2, 2);

    second.resolve(makeAdminUser({ userId: 2, id: 2, name: "Beta" }));
    await screen.findByText("Beta");
    first.resolve(makeAdminUser({ userId: 1, id: 1, name: "Alpha" }));
    await flush();
    // The superseded lookup's answer is dropped (Batch 4, F5-11).
    expect(screen.getByText("Beta")).toBeInTheDocument();
    expect(screen.queryByText("Alpha")).toBeNull();
  });


  it("falls back to the detail's id when userId is missing, for the chip and for mutations", async () => {
    primeUser(makeAdminUser({ userId: undefined as unknown as number, id: 77 }));
    mockApi.setAdminUserDroplets.mockResolvedValue({ success: true });
    renderPage();
    search("77");
    await screen.findByText("Alice");
    expect(screen.getByText("#77")).toBeInTheDocument();
    expect(screen.getByText("profile moderation for 77")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Adjust droplets"), { target: { value: "5" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(mockApi.setAdminUserDroplets).toHaveBeenCalledWith(77, 5);
    await waitFor(() => expect(mockApi.getAdminUser).toHaveBeenCalledTimes(2));
    await screen.findByText("Alice");
  });
});

describe("AdminUsersPage detail card", () => {
  it("renders the identity chip, role badge and the fact grid", async () => {
    await openUser(
      makeAdminUser({
        droplets: 1234,
        pixels_painted: 56789,
        reported_times: 2,
        timeouts_count: 1,
        same_ip_accounts: 3,
        discord: "alice#1",
        alliance_id: 7,
        alliance_name: "Foo",
        phone_validated: true,
      }),
    );
    expect(screen.getByText("#42")).toBeInTheDocument();
    // The role badge and the role list both name the role.
    expect(screen.getAllByText("Player")).toHaveLength(2);
    expect(screen.getByText("Active")).toBeInTheDocument();
    expect(factValue("Droplets")).toBe((1234).toLocaleString());
    expect(factValue("Pixels painted")).toBe((56789).toLocaleString());
    expect(factValue("Times reported")).toBe("2");
    expect(factValue("Timeouts")).toBe("1");
    expect(factValue("Same-IP accounts")).toBe("3View");
    expect(factValue("Discord")).toBe("alice#1");
    expect(factValue("Alliance")).toBe("Foo");
    expect(factValue("Phone verified")).toBe("✓");
    expect(screen.getByText("profile moderation for 42")).toBeInTheDocument();
  });

  it("falls back to dashes, #alliance-id and 0 for missing facts", async () => {
    await openUser(
      makeAdminUser({
        discord: null,
        alliance_id: 9,
        alliance_name: undefined,
        phone_validated: false,
        pixels_painted: undefined as unknown as number,
        reported_times: undefined as unknown as number,
      }),
    );
    expect(factValue("Discord")).toBe("-");
    expect(factValue("Alliance")).toBe("#9");
    expect(factValue("Phone verified")).toBe("-");
    expect(factValue("Pixels painted")).toBe("0");
    expect(factValue("Times reported")).toBe("0");
  });

  it("shows a banned user with the reason label, Remove ban, and no Ban button", async () => {
    await openUser(makeAdminUser({ ban_reason: "griefing" }));
    expect(screen.getByText("Banned")).toBeInTheDocument();
    expect(screen.getByText("Griefing")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Remove ban" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Ban" })).toBeNull();
    expect(screen.getByRole("button", { name: "Timeout (3 days)" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Remove timeout" })).toBeNull();
  });

  it("shows an unknown ban reason verbatim", async () => {
    await openUser(makeAdminUser({ ban_reason: "made-up" as AdminUserDetail["ban_reason"] }));
    expect(screen.getByText("made-up")).toBeInTheDocument();
  });

  it("shows a timed-out user with Remove timeout and no Timeout button", async () => {
    const future = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    await openUser(makeAdminUser({ timeout_until: future }));
    expect(screen.getByText("Timed out")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Remove timeout" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Timeout (3 days)" })).toBeNull();
    expect(screen.getByRole("button", { name: "Ban" })).toBeInTheDocument();
  });

  it("treats an expired timeout as active standing", async () => {
    const past = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    await openUser(makeAdminUser({ timeout_until: past }));
    expect(screen.getByText("Active")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Remove timeout" })).toBeNull();
  });

  it("hides the punish reason picker only when the user is both banned and timed out", async () => {
    const future = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    await openUser(makeAdminUser({ ban_reason: "bot", timeout_until: future }));
    expect(screen.queryByRole("combobox", { name: "Ban reason" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Ban" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Timeout (3 days)" })).toBeNull();
  });

  it("renders ticket stats, notes and purchases", async () => {
    primeUser();
    mockApi.getAdminUserNotes.mockResolvedValue({
      notes: [
        {
          id: 1,
          author: { id: 3, name: "Mod", role: "moderator" },
          note: "watch this one",
          createdAt: "2026-09-01T10:00:00.000Z",
        },
      ],
    });
    mockApi.getAdminUserPurchases.mockResolvedValue({
      purchases: [
        {
          id: 5,
          userId: 42,
          productId: 70,
          amount: 1,
          variant: 2,
          dropletsSpent: 20_000,
          createdAt: "2026-09-01T10:00:00.000Z",
        },
        { id: 6, userId: 42, productId: 71, amount: 3, dropletsSpent: 500, createdAt: "2026-09-02T10:00:00.000Z" },
      ],
    });
    renderPage();
    search("42");
    await screen.findByText("Alice");
    expect(await screen.findByText("watch this one")).toBeInTheDocument();
    expect(screen.getByText(/Mod \(moderator\)/)).toBeInTheDocument();
    expect(factValue("Closed tickets")).toBe("4");
    expect(factValue("Ignored")).toBe("1");
    expect(factValue("Bans")).toBe("1");
    expect(factValue("Reports filed by this user")).toBe("7");
    expect(screen.getByText(/#70 · variant 2 × 1/)).toBeInTheDocument();
    expect(screen.getByText(/#71 × 3/)).toBeInTheDocument();
    expect(screen.getByText(new RegExp((20_000).toLocaleString()))).toBeInTheDocument();
  });

  it("B-67: a failed card shows an error with a retry, never a fake 'empty' (notes, purchases, bin, history)", async () => {
    mockApi.getAdminUser.mockResolvedValue(makeAdminUser());
    mockApi.getAdminUserNotes.mockRejectedValue(new Error("x"));
    mockApi.getAdminUserTickets.mockRejectedValue(new Error("x"));
    mockApi.getAdminUserPurchases.mockRejectedValue(new Error("x"));
    mockApi.getPixelDeletions.mockRejectedValue(new Error("x"));
    renderPage();
    search("42");
    await screen.findByText("Alice");
    const card = (title: string) => screen.getByText(title).closest("[data-slot=card]") as HTMLElement;
    for (const title of ["Staff notes", "Purchases", "Moderation history"]) {
      expect(await within(card(title)).findByText("Something went wrong")).toBeInTheDocument();
      expect(within(card(title)).queryByText("Loading…")).toBeNull();
    }
    expect(await within(card("Pixel recycle bin")).findByText("Something went wrong")).toBeInTheDocument();
    expect(screen.queryByText("No notes on this user yet.")).toBeNull();
    expect(screen.queryByText("No purchase records")).toBeNull();
    expect(screen.queryByText("No deleted pixels in the bin.")).toBeNull();
    expect(screen.getByText(/\(90 days\)/)).toBeInTheDocument();
    expect(toast.error).not.toHaveBeenCalled();

    // Retry refetches only that card.
    mockApi.getAdminUserNotes.mockResolvedValue({ notes: [] });
    mockApi.getAdminUserPurchases.mockResolvedValue({ purchases: [] });
    mockApi.getPixelDeletions.mockResolvedValue({ batches: [], appealDays: 90 });
    fireEvent.click(within(card("Staff notes")).getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("No notes on this user yet.")).toBeInTheDocument();
    fireEvent.click(within(card("Purchases")).getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("No purchase records")).toBeInTheDocument();
    fireEvent.click(within(card("Pixel recycle bin")).getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("No deleted pixels in the bin.")).toBeInTheDocument();
    expect(mockApi.getAdminUser).toHaveBeenCalledTimes(1);
  });

  it("B-67: says the bin shows only the newest batches when the server cap (50) is reached", async () => {
    primeUser();
    mockApi.getPixelDeletions.mockResolvedValue({
      appealDays: 90,
      batches: Array.from({ length: 50 }, (_, i) => makeBatch({ batchId: `b-${i}` })),
    });
    renderPage();
    search("42");
    expect(await screen.findByText("Showing the newest 50. Older entries are not listed.")).toBeInTheDocument();
  });


  it("treats a purchases payload without the purchases key as empty", async () => {
    primeUser();
    mockApi.getAdminUserPurchases.mockResolvedValue({});
    renderPage();
    search("42");
    expect(await screen.findByText("No purchase records")).toBeInTheDocument();
  });
});

describe("AdminUsersPage droplets", () => {
  const applyButton = () => screen.getByRole("button", { name: "Apply" });

  it("ignores an empty, zero or non-numeric delta", async () => {
    await openUser();
    for (const value of ["", "0", "abc"]) {
      fireEvent.change(screen.getByLabelText("Adjust droplets"), { target: { value } });
      fireEvent.click(applyButton());
    }
    expect(mockApi.setAdminUserDroplets).not.toHaveBeenCalled();
  });

  it("sends the parsed delta, toasts, clears the field and reloads the user", async () => {
    await openUser();
    mockApi.setAdminUserDroplets.mockResolvedValue({ success: true });
    fireEvent.change(screen.getByLabelText("Adjust droplets"), { target: { value: "+250" } });
    fireEvent.click(applyButton());
    expect(mockApi.setAdminUserDroplets).toHaveBeenCalledWith(42, 250);
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Droplets updated"));
    await waitFor(() => expect(mockApi.getAdminUser).toHaveBeenCalledTimes(2));
    await screen.findByText("Alice");
    expect(screen.getByLabelText("Adjust droplets")).toHaveValue("");
  });

  it("accepts a negative delta", async () => {
    await openUser();
    mockApi.setAdminUserDroplets.mockResolvedValue({ success: true });
    fireEvent.change(screen.getByLabelText("Adjust droplets"), { target: { value: "-1000" } });
    fireEvent.click(applyButton());
    expect(mockApi.setAdminUserDroplets).toHaveBeenCalledWith(42, -1000);
    await waitFor(() => expect(mockApi.getAdminUser).toHaveBeenCalledTimes(2));
    await screen.findByText("Alice");
  });

  it.each(["1.9", "12abc"])("T-7 (fixed in Batch 7): sends nothing for %j (not a whole number)", async (raw) => {
    await openUser();
    mockApi.setAdminUserDroplets.mockResolvedValue({ success: true });
    fireEvent.change(screen.getByLabelText("Adjust droplets"), { target: { value: raw } });
    fireEvent.click(applyButton());
    expect(mockApi.setAdminUserDroplets).not.toHaveBeenCalled();
  });

  it.each([
    [" 7", 7],
    ["+500", 500],
  ])("accepts the whole number %j and sends %i", async (raw, sent) => {
    await openUser();
    mockApi.setAdminUserDroplets.mockResolvedValue({ success: true });
    fireEvent.change(screen.getByLabelText("Adjust droplets"), { target: { value: raw } });
    fireEvent.click(applyButton());
    expect(mockApi.setAdminUserDroplets).toHaveBeenCalledWith(42, sent);
    await waitFor(() => expect(mockApi.getAdminUser).toHaveBeenCalledTimes(2));
    await screen.findByText("Alice");
  });

  it("toasts the ApiError message on failure and does not reload", async () => {
    await openUser();
    mockApi.setAdminUserDroplets.mockRejectedValue(new ApiError(400, "Too rich"));
    fireEvent.change(screen.getByLabelText("Adjust droplets"), { target: { value: "5" } });
    fireEvent.click(applyButton());
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Too rich"));
    expect(mockApi.getAdminUser).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText("Adjust droplets")).toHaveValue("5");
  });

  it("toasts the generic error for non-Api failures", async () => {
    await openUser();
    mockApi.setAdminUserDroplets.mockRejectedValue(new Error("net"));
    fireEvent.change(screen.getByLabelText("Adjust droplets"), { target: { value: "5" } });
    fireEvent.click(applyButton());
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Something went wrong"));
  });

  it("disables the action buttons while a mutation is in flight", async () => {
    await openUser();
    const pending = deferred<{ success: true }>();
    mockApi.setAdminUserDroplets.mockReturnValue(pending.promise);
    fireEvent.change(screen.getByLabelText("Adjust droplets"), { target: { value: "5" } });
    fireEvent.click(applyButton());
    expect(applyButton()).toBeDisabled();
    expect(screen.getByRole("button", { name: "Send password reset" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Ban" })).toBeDisabled();
    pending.resolve({ success: true });
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    await screen.findByText("Alice");
    expect(applyButton()).toBeEnabled();
  });
});

describe("AdminUsersPage reload after a mutation", () => {
  it("blanks the whole page and re-fetches all five endpoints after a successful mutation (quirk)", async () => {
    await openUser();
    const reload = deferred<AdminUserDetail>();
    mockApi.getAdminUser.mockReturnValueOnce(reload.promise);
    mockApi.setAdminUserDroplets.mockResolvedValue({ success: true });
    fireEvent.change(screen.getByLabelText("Adjust droplets"), { target: { value: "5" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Droplets updated"));
    expect(mockApi.getAdminUser).toHaveBeenCalledTimes(2);
    // Every card is gone while the re-fetch is in flight — not just the facts.
    await waitFor(() => expect(screen.queryByText("Alice")).toBeNull());
    expect(screen.getByText("Loading…")).toBeInTheDocument();
    expect(screen.queryByText("Staff notes")).toBeNull();
    expect(screen.queryByText("Pixel recycle bin")).toBeNull();
    expect(screen.getByRole("button", { name: "Look up" })).toBeDisabled();

    reload.resolve(makeAdminUser({ droplets: 1239 }));
    await screen.findByText("Alice");
    expect(factValue("Droplets")).toBe((1239).toLocaleString());
    expect(mockApi.getAdminUserNotes).toHaveBeenCalledTimes(2);
    expect(mockApi.getAdminUserTickets).toHaveBeenCalledTimes(2);
    expect(mockApi.getAdminUserPurchases).toHaveBeenCalledTimes(2);
    expect(mockApi.getPixelDeletions).toHaveBeenCalledTimes(2);
  });

  it.todo(
    "AUDIT F5-9: a mutation should refresh the changed data in place instead of blanking the page and re-fetching all five endpoints",
  );
});

describe("AdminUsersPage: answers for a user who is no longer shown (audit B-39)", () => {
  it("a restore that finishes after the admin looked up another user does not touch that user's bin", async () => {
    await openUser(makeAdminUser({ ban_reason: "griefing" }));
    mockApi.removeBan.mockResolvedValue({});
    fireEvent.click(screen.getByRole("button", { name: "Remove ban" }));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(trackPixelOpProgress).toHaveBeenCalled());
    const onFinished = vi.mocked(trackPixelOpProgress).mock.calls[0][3] as () => void;
    await waitFor(() => expect(mockApi.getAdminUser).toHaveBeenCalledTimes(2));
    await screen.findByText("Alice");

    // The admin moves on to user 43, whose bin is empty.
    mockApi.getAdminUser.mockResolvedValue(makeAdminUser({ userId: 43, id: 43, name: "Bob" }));
    mockApi.getPixelDeletions.mockResolvedValue({ batches: [], appealDays: 90 });
    search("43");
    await screen.findByText("Bob");
    expect(await screen.findByText("No deleted pixels in the bin.")).toBeInTheDocument();
    const calls = mockApi.getPixelDeletions.mock.calls.length;

    // Alice's restore ends now: nothing is fetched or written for Bob's page.
    mockApi.getPixelDeletions.mockResolvedValue(BIN_WITH_BATCH);
    act(() => onFinished());
    await flush();
    expect(mockApi.getPixelDeletions).toHaveBeenCalledTimes(calls);
    expect(screen.getByText("No deleted pixels in the bin.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Restore all" })).toBeNull();
  });

  it("a late bin answer for the previous user is dropped", async () => {
    const aliceBin = deferred<PixelDeletionsResponse>();
    primeUser();
    mockApi.getPixelDeletions.mockReturnValueOnce(aliceBin.promise);
    renderPage();
    search("42");
    await screen.findByText("Alice");
    mockApi.getAdminUser.mockResolvedValue(makeAdminUser({ userId: 43, id: 43, name: "Bob" }));
    mockApi.getPixelDeletions.mockResolvedValue({ batches: [], appealDays: 90 });
    search("43");
    await screen.findByText("Bob");
    expect(await screen.findByText("No deleted pixels in the bin.")).toBeInTheDocument();
    aliceBin.resolve(BIN_WITH_BATCH);
    await flush();
    expect(screen.getByText("No deleted pixels in the bin.")).toBeInTheDocument();
  });

  it("the note refetch after 'Add note' is dropped when the admin moved on", async () => {
    await openUser();
    const add = deferred<Record<string, never>>();
    mockApi.addAdminUserNote.mockReturnValue(add.promise);
    fireEvent.change(screen.getByPlaceholderText("Write a note for other staff…"), { target: { value: "watch" } });
    fireEvent.click(screen.getByRole("button", { name: "Add note" }));
    mockApi.getAdminUser.mockResolvedValue(makeAdminUser({ userId: 43, id: 43, name: "Bob" }));
    search("43");
    await screen.findByText("Bob");
    await screen.findByText("No notes on this user yet.");
    const noteCalls = mockApi.getAdminUserNotes.mock.calls.length;
    add.resolve({});
    await flush();
    expect(mockApi.getAdminUserNotes).toHaveBeenCalledTimes(noteCalls);
  });
});

describe("AdminUsersPage profile panel (audit B-68)", () => {
  it("refreshes the header in place after a panel action", async () => {
    await openUser();
    mockApi.getAdminUser.mockResolvedValue(makeAdminUser({ ban_reason: "griefing" }));
    fireEvent.click(screen.getByRole("button", { name: "panel action done" }));
    expect(await screen.findByRole("button", { name: "Remove ban" })).toBeInTheDocument();
    expect(mockApi.getAdminUser).toHaveBeenCalledTimes(2);
    // In place: the other cards are not refetched.
    expect(mockApi.getAdminUserNotes).toHaveBeenCalledTimes(1);
    expect(mockApi.getPixelDeletions).toHaveBeenCalledTimes(1);
  });
});

describe("AdminUsersPage role select (audit B-72)", () => {
  it("offers user, moderator and admin, and no other role", async () => {
    await openUser(makeAdminUser({ role: "moderator" }));
    const trigger = screen.getByRole("combobox", { name: "Role" });
    expect(trigger).toHaveTextContent("Moderator");
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: "mouse" });
    const options = await screen.findAllByRole("option");
    expect(options.map((option) => option.textContent)).toEqual(["Player", "Moderator", "Admin"]);
  });
});

describe("AdminUsersPage email verified pill", () => {
  it("shows the pill only for a verified email", async () => {
    await openUser(makeAdminUser({ email_verified: true }));
    expect(screen.getByText("Verified")).toBeInTheDocument();
    expect(screen.getByText("Email verified")).toBeInTheDocument();
  });

  it("shows no pill without a verified email", async () => {
    await openUser(makeAdminUser());
    expect(screen.queryByText("Verified")).not.toBeInTheDocument();
    expect(screen.queryByText("Email verified")).not.toBeInTheDocument();
  });
});

describe("AdminUsersPage login name", () => {
  it("shows the current login name, asks first, sends the name and reloads", async () => {
    await openUser(makeAdminUser({ login_name: "alice_login" }));
    mockApi.setAdminUserLoginName.mockResolvedValue({ success: true, loginName: "alice_new" });
    const input = screen.getByLabelText("Change login name");
    expect(input).toHaveAttribute("placeholder", "alice_login");
    const button = screen.getByRole("button", { name: "Set login name" });
    expect(button).toBeDisabled();
    // The sign-up rule: 3 to 16 letters, digits, _ or -.
    for (const bad of ["ab", "has space", "semi;colon"]) {
      fireEvent.change(input, { target: { value: bad } });
      expect(button, bad).toBeDisabled();
    }
    fireEvent.change(input, { target: { value: " alice_new " } });
    fireEvent.click(button);
    expect(mockApi.setAdminUserLoginName).not.toHaveBeenCalled();
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("Change login name to alice_new?");
    expect(dialog).toHaveTextContent("The player signs in with the new name and gets a notice.");
    // The rename, its toast and the reload settle inside act.
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Confirm" }));
    });
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Login name changed to alice_new."));
    expect(mockApi.setAdminUserLoginName).toHaveBeenCalledWith(42, "alice_new");
    await waitFor(() => expect(mockApi.getAdminUser).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    await waitFor(() => expect(mockApi.getPixelDeletions).toHaveBeenCalledTimes(2));
    expect(await screen.findByLabelText("Change login name")).toHaveValue("");
    await flush();
  });

  it("cancelling sends nothing; a taken name shows the server's message", async () => {
    await openUser();
    fireEvent.change(screen.getByLabelText("Change login name"), { target: { value: "taken_name" } });
    fireEvent.click(screen.getByRole("button", { name: "Set login name" }));
    await confirmDialog("Cancel");
    expect(mockApi.setAdminUserLoginName).not.toHaveBeenCalled();
    mockApi.setAdminUserLoginName.mockRejectedValue(new ApiError(409, "Username already exists"));
    fireEvent.click(screen.getByRole("button", { name: "Set login name" }));
    await confirmDialog("Confirm");
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Username already exists"));
    expect(mockApi.getAdminUser).toHaveBeenCalledTimes(1);
  });
});

describe("AdminUsersPage owner", () => {
  const OWNER_NOTE = "Only the owner can edit this account.";

  it("an admin sees the Owner badge and a note instead of the account controls", async () => {
    await openUser(makeAdminUser({ role: "owner" }));
    expect(screen.getByText("Owner")).toBeInTheDocument();
    expect(screen.getByText(OWNER_NOTE)).toBeInTheDocument();
    for (const label of ["Adjust droplets", "Change display name", "Change login name", "Change email", "Recovery code", "Role"]) {
      expect(screen.queryByLabelText(label), label).toBeNull();
    }
    for (const name of ["Send password reset", "Ban", "Timeout (3 days)", "Wipe pixels"]) {
      expect(screen.queryByRole("button", { name }), name).toBeNull();
    }
    // Notes stay: an admin may still leave one.
    expect(screen.getByPlaceholderText("Write a note for other staff…")).toBeInTheDocument();
  });

  it("the role list never offers Owner", async () => {
    await openUser(makeAdminUser({ role: "moderator" }));
    fireEvent.pointerDown(screen.getByRole("combobox", { name: "Role" }), { button: 0, ctrlKey: false, pointerType: "mouse" });
    await screen.findByRole("option", { name: "Admin" });
    expect(screen.queryByRole("option", { name: "Owner" })).toBeNull();
  });

  it("the owner keeps every control on other accounts, and has no role list on an owner", async () => {
    useAuthStore.setState({ user: makeMe({ id: 1, role: "owner" }), status: "authenticated" });
    await openUser(makeAdminUser({ role: "admin" }));
    expect(screen.getByLabelText("Adjust droplets")).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Role" })).toBeInTheDocument();
    expect(screen.queryByText(OWNER_NOTE)).toBeNull();
  });
});

describe("AdminUsersPage suspensions", () => {
  it("removes a ban with a tracked restore op, toasts, reloads and refetches the bin when the restore finishes (Batch 4, F5-A-4)", async () => {
    await openUser(makeAdminUser({ ban_reason: "griefing" }));
    mockApi.removeBan.mockResolvedValue({});
    fireEvent.click(screen.getByRole("button", { name: "Remove ban" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("Remove the ban on Alice?");
    fireEvent.click(within(dialog).getByRole("button", { name: "Confirm" }));
    expect(mockApi.removeBan).toHaveBeenCalledWith(42, UUID);
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Done"));
    expect(trackPixelOpProgress).toHaveBeenCalledWith(
      "Restoring pixels",
      UUID,
      "The user's pixels have been restored.",
      expect.any(Function),
    );
    await waitFor(() => expect(mockApi.getAdminUser).toHaveBeenCalledTimes(2));
    await screen.findByText("Alice");
    expect(mockApi.getPixelDeletions).toHaveBeenCalledTimes(2);
    // Once the background restore reports finished, the bin card refetches (Batch 4, F5-A-4).
    const onFinished = vi.mocked(trackPixelOpProgress).mock.calls[0][3] as () => void;
    act(() => onFinished());
    await flush();
    expect(mockApi.getPixelDeletions).toHaveBeenCalledTimes(3);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });


  it("removes a timeout without a tracked op", async () => {
    const future = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    await openUser(makeAdminUser({ timeout_until: future }));
    mockApi.removeTimeout.mockResolvedValue({});
    fireEvent.click(screen.getByRole("button", { name: "Remove timeout" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("Remove the active timeout on Alice?");
    fireEvent.click(within(dialog).getByRole("button", { name: "Confirm" }));
    expect(mockApi.removeTimeout).toHaveBeenCalledWith(42);
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Done"));
    expect(trackPixelOpProgress).not.toHaveBeenCalled();
    expect(mockApi.removeBan).not.toHaveBeenCalled();
  });

  it("cancelling the dialog performs nothing", async () => {
    await openUser(makeAdminUser({ ban_reason: "griefing" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove ban" }));
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(mockApi.removeBan).not.toHaveBeenCalled();
  });

  it("keeps the dialog open with Confirm and Cancel disabled while the unban request runs", async () => {
    await openUser(makeAdminUser({ ban_reason: "griefing" }));
    const pending = deferred<Record<string, never>>();
    mockApi.removeBan.mockReturnValue(pending.promise);
    fireEvent.click(screen.getByRole("button", { name: "Remove ban" }));
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Confirm" }));
    expect(within(dialog).getByRole("button", { name: "Confirm" })).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeDisabled();
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    pending.resolve({});
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Done"));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  });

  it("toasts the api error when lifting a ban fails", async () => {
    await openUser(makeAdminUser({ ban_reason: "griefing" }));
    mockApi.removeBan.mockRejectedValue(new ApiError(500, "db down"));
    fireEvent.click(screen.getByRole("button", { name: "Remove ban" }));
    await confirmDialog("Confirm");
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("db down"));
    expect(trackPixelOpProgress).not.toHaveBeenCalled();
    expect(mockApi.getAdminUser).toHaveBeenCalledTimes(1);
  });

  it("times a user out directly with the default reason", async () => {
    await openUser();
    mockApi.staffPunish.mockResolvedValue({ success: true });
    fireEvent.click(screen.getByRole("button", { name: "Timeout (3 days)" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("Time out Alice?");
    expect(dialog).toHaveTextContent("The reported user will be unable to paint for 3 days.");
    fireEvent.click(within(dialog).getByRole("button", { name: "Timeout (3 days)" }));
    expect(mockApi.staffPunish).toHaveBeenCalledWith(42, "timeout", "inappropriate-content", undefined);
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Done"));
    expect(trackPixelOpProgress).not.toHaveBeenCalled();
    await waitFor(() => expect(mockApi.getAdminUser).toHaveBeenCalledTimes(2));
  });

  it("bans a user with the picked reason and tracks the wipe", async () => {
    await openUser();
    mockApi.staffPunish.mockResolvedValue({ success: true });
    await chooseOption(screen.getByRole("combobox", { name: "Ban reason" }), "Botting");
    fireEvent.click(screen.getByRole("button", { name: "Ban" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("Ban Alice?");
    fireEvent.click(within(dialog).getByRole("button", { name: "Ban" }));
    expect(mockApi.staffPunish).toHaveBeenCalledWith(42, "ban", "bot", UUID);
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Done"));
    expect(trackPixelOpProgress).toHaveBeenCalledWith(
      "Erasing pixels",
      UUID,
      "The banned user's pixels are in the recycle bin.",
      expect.any(Function),
    );
  });

  it("B-69: offers the one staff reason list, doxxing and multi-accounting included", async () => {
    await openUser();
    fireEvent.pointerDown(screen.getByRole("combobox", { name: "Ban reason" }), {
      button: 0,
      ctrlKey: false,
      pointerType: "mouse",
    });
    const options = await screen.findAllByRole("option");
    expect(options.map((option) => option.textContent)).toEqual([
      "Griefing",
      "Inappropriate content",
      "Hate speech",
      "Doxxing",
      "Botting",
      "Multi-accounting",
      "Copyright",
      "Other",
    ]);
  });

  it("toasts the error when punishing fails", async () => {
    await openUser();
    mockApi.staffPunish.mockRejectedValue(new Error("net"));
    fireEvent.click(screen.getByRole("button", { name: "Ban" }));
    await confirmDialog("Ban");
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Something went wrong"));
    expect(trackPixelOpProgress).not.toHaveBeenCalled();
  });
});

describe("AdminUsersPage name, email and recovery code", () => {
  it("keeps Set name disabled until the name follows the username rule and sends the trimmed name", async () => {
    await openUser();
    mockApi.setAdminUserName.mockResolvedValue({ success: true, name: "Bob" });
    const input = screen.getByLabelText("Change display name");
    const button = screen.getByRole("button", { name: "Set name" });
    expect(input).toHaveAttribute("placeholder", "Alice");
    expect(input).toHaveAttribute("maxLength", "16");
    expect(input).toHaveAttribute("autocapitalize", "none");
    expect(input).toHaveAttribute("autocorrect", "off");
    expect(input).toHaveAttribute("spellcheck", "false");
    expect(input).toHaveAccessibleDescription("3 to 16 letters, digits, _ or -.");
    expect(input).toHaveAttribute("aria-invalid", "false");
    expect(button).toBeDisabled();
    for (const bad of ["ab", "Bob Ross", "Zo\u00E9", "b.o.b", "bob\u{1F600}"]) {
      fireEvent.change(input, { target: { value: bad } });
      expect(button, bad).toBeDisabled();
      expect(input, bad).toHaveAttribute("aria-invalid", "true");
    }
    fireEvent.change(input, { target: { value: "  Bob  " } });
    expect(button).toBeEnabled();
    fireEvent.click(button);
    expect(mockApi.setAdminUserName).toHaveBeenCalledWith(42, "Bob");
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Name changed to Bob."));
    await waitFor(() => expect(mockApi.getAdminUser).toHaveBeenCalledTimes(2));
    await screen.findByText("Alice");
    expect(screen.getByLabelText("Change display name")).toHaveValue("");
  });

  it("toasts a name error", async () => {
    await openUser();
    mockApi.setAdminUserName.mockRejectedValue(new ApiError(409, "taken"));
    fireEvent.change(screen.getByLabelText("Change display name"), { target: { value: "Bob" } });
    fireEvent.click(screen.getByRole("button", { name: "Set name" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("taken"));
  });

  it("keeps Set email disabled when blank and sends the trimmed address", async () => {
    await openUser();
    mockApi.setAdminUserEmail.mockResolvedValue({ success: true });
    const button = screen.getByRole("button", { name: "Set email" });
    expect(button).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Change email"), { target: { value: "  a@b.c  " } });
    expect(button).toBeEnabled();
    fireEvent.click(button);
    expect(mockApi.setAdminUserEmail).toHaveBeenCalledWith(42, "a@b.c");
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        "Email updated. A verification link was sent to the new address.",
      ),
    );
    await waitFor(() => expect(mockApi.getAdminUser).toHaveBeenCalledTimes(2));
    await screen.findByText("Alice");
    expect(screen.getByLabelText("Change email")).toHaveValue("");
  });

  it("toasts an email error", async () => {
    await openUser();
    mockApi.setAdminUserEmail.mockRejectedValue(new ApiError(400, "bad email"));
    fireEvent.change(screen.getByLabelText("Change email"), { target: { value: "x@y.z" } });
    fireEvent.click(screen.getByRole("button", { name: "Set email" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("bad email"));
  });

  it("checks a recovery code and shows the match badge", async () => {
    await openUser();
    mockApi.verifyRecoveryCode.mockResolvedValue({ match: true, hasCode: true });
    const button = screen.getByRole("button", { name: "Check" });
    expect(button).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Recovery code"), { target: { value: " ABCD-1234 " } });
    fireEvent.click(button);
    expect(mockApi.verifyRecoveryCode).toHaveBeenCalledWith(42, "ABCD-1234");
    expect(await screen.findByText("Match: account ownership verified")).toBeInTheDocument();
    // Editing the code clears the verdict.
    fireEvent.change(screen.getByLabelText("Recovery code"), { target: { value: "ABCD-1235" } });
    expect(screen.queryByText("Match: account ownership verified")).toBeNull();
  });

  it("shows No match and No code on file", async () => {
    await openUser();
    mockApi.verifyRecoveryCode.mockResolvedValueOnce({ match: false, hasCode: true });
    fireEvent.change(screen.getByLabelText("Recovery code"), { target: { value: "AAAA" } });
    fireEvent.click(screen.getByRole("button", { name: "Check" }));
    expect(await screen.findByText("No match")).toBeInTheDocument();
    mockApi.verifyRecoveryCode.mockResolvedValueOnce({ match: false, hasCode: false });
    fireEvent.change(screen.getByLabelText("Recovery code"), { target: { value: "BBBB" } });
    fireEvent.click(screen.getByRole("button", { name: "Check" }));
    expect(await screen.findByText("No code on file")).toBeInTheDocument();
    expect(mockApi.getAdminUser).toHaveBeenCalledTimes(1);
  });

  it("toasts a recovery-check error", async () => {
    await openUser();
    mockApi.verifyRecoveryCode.mockRejectedValue(new ApiError(429, "slow down"));
    fireEvent.change(screen.getByLabelText("Recovery code"), { target: { value: "AAAA" } });
    fireEvent.click(screen.getByRole("button", { name: "Check" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("slow down"));
  });

  it("keeps Check disabled for a whitespace-only code", async () => {
    await openUser();
    fireEvent.change(screen.getByLabelText("Recovery code"), { target: { value: "   " } });
    expect(screen.getByRole("button", { name: "Check" })).toBeDisabled();
    expect(mockApi.verifyRecoveryCode).not.toHaveBeenCalled();
  });

  it("clears the previous verdict as soon as a new check starts and disables Check meanwhile", async () => {
    await openUser();
    mockApi.verifyRecoveryCode.mockResolvedValueOnce({ match: true, hasCode: true });
    fireEvent.change(screen.getByLabelText("Recovery code"), { target: { value: "AAAA" } });
    fireEvent.click(screen.getByRole("button", { name: "Check" }));
    await screen.findByText("Match: account ownership verified");

    const pending = deferred<{ match: boolean; hasCode: boolean }>();
    mockApi.verifyRecoveryCode.mockReturnValueOnce(pending.promise);
    fireEvent.click(screen.getByRole("button", { name: "Check" }));
    expect(screen.queryByText("Match: account ownership verified")).toBeNull();
    expect(screen.getByRole("button", { name: "Check" })).toBeDisabled();
    expect(mockApi.verifyRecoveryCode).toHaveBeenCalledTimes(2);

    pending.resolve({ match: false, hasCode: true });
    expect(await screen.findByText("No match")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Check" })).toBeEnabled();
  });
});

describe("AdminUsersPage role", () => {
  it("hides the role picker when looking at yourself", async () => {
    useAuthStore.setState({ user: makeMe({ id: 42, role: "admin" }) });
    await openUser();
    expect(screen.queryByRole("combobox", { name: "Role" })).toBeNull();
  });

  it("hides the role picker when no session user is loaded", async () => {
    useAuthStore.setState({ user: null });
    await openUser();
    expect(screen.queryByRole("combobox", { name: "Role" })).toBeNull();
    // Everything else on the card still renders.
    expect(screen.getByRole("button", { name: "Apply" })).toBeInTheDocument();
  });

  it("shows the current role and does nothing when the same role is re-selected", async () => {
    await openUser();
    const trigger = screen.getByRole("combobox", { name: "Role" });
    expect(trigger).toHaveTextContent("Player");
    await chooseOption(trigger, "Player");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(mockApi.setAdminUserRole).not.toHaveBeenCalled();
  });

  it("confirms a moderator promotion, applies it, toasts and reloads", async () => {
    await openUser();
    mockApi.setAdminUserRole.mockResolvedValue({ success: true });
    await chooseOption(screen.getByRole("combobox", { name: "Role" }), "Moderator");
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("Change Alice's role to moderator?");
    expect(dialog).toHaveTextContent("Moderators can review reports");
    fireEvent.click(within(dialog).getByRole("button", { name: "Confirm" }));
    expect(mockApi.setAdminUserRole).toHaveBeenCalledWith(42, "moderator");
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Role updated"));
    await waitFor(() => expect(mockApi.getAdminUser).toHaveBeenCalledTimes(2));
  });

  it("warns about full control before granting admin", async () => {
    await openUser();
    await chooseOption(screen.getByRole("combobox", { name: "Role" }), "Admin");
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("Change Alice's role to admin?");
    expect(dialog).toHaveTextContent("Admins have FULL control");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(mockApi.setAdminUserRole).not.toHaveBeenCalled();
  });

  it("toasts a role error", async () => {
    await openUser();
    mockApi.setAdminUserRole.mockRejectedValue(new ApiError(403, "not yourself"));
    await chooseOption(screen.getByRole("combobox", { name: "Role" }), "Moderator");
    await confirmDialog("Confirm");
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("not yourself"));
  });
});

describe("AdminUsersPage notes", () => {
  it("keeps Add note disabled for a blank draft", async () => {
    await openUser();
    const button = screen.getByRole("button", { name: "Add note" });
    expect(button).toBeDisabled();
    fireEvent.change(screen.getByPlaceholderText("Write a note for other staff…"), { target: { value: "   " } });
    expect(button).toBeDisabled();
  });

  it("adds a trimmed note, clears the draft and refetches only the notes", async () => {
    await openUser();
    mockApi.addAdminUserNote.mockResolvedValue({});
    mockApi.getAdminUserNotes.mockResolvedValue({
      notes: [{ id: 1, author: { id: 1, name: "Root", role: "admin" }, note: "hello", createdAt: "2026-09-01T00:00:00Z" }],
    });
    const textarea = screen.getByPlaceholderText("Write a note for other staff…");
    fireEvent.change(textarea, { target: { value: "  hello  " } });
    fireEvent.click(screen.getByRole("button", { name: "Add note" }));
    expect(mockApi.addAdminUserNote).toHaveBeenCalledWith(42, "hello");
    expect(await screen.findByText("hello")).toBeInTheDocument();
    expect(textarea).toHaveValue("");
    expect(mockApi.getAdminUserNotes).toHaveBeenCalledTimes(2);
    expect(mockApi.getAdminUser).toHaveBeenCalledTimes(1);
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("toasts a note error and keeps the draft", async () => {
    await openUser();
    mockApi.addAdminUserNote.mockRejectedValue(new ApiError(400, "too long"));
    const textarea = screen.getByPlaceholderText("Write a note for other staff…");
    fireEvent.change(textarea, { target: { value: "x" } });
    fireEvent.click(screen.getByRole("button", { name: "Add note" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("too long"));
    expect(textarea).toHaveValue("x");
  });
});

describe("AdminUsersPage recycle bin", () => {
  async function openWithBin() {
    primeUser();
    mockApi.getPixelDeletions.mockResolvedValue(BIN_WITH_BATCH);
    renderPage();
    search("42");
    await screen.findByText("Alice");
    await screen.findByText("Ban (automatic)");
  }

  it("renders the batches with cause, count, author and expiry", async () => {
    await openWithBin();
    expect(screen.getByText("Ban (automatic)")).toBeInTheDocument();
    expect(screen.getByText("User wipe")).toBeInTheDocument();
    expect(screen.getByText("10 px")).toBeInTheDocument();
    expect(screen.getByText("4 px")).toBeInTheDocument();
    expect(screen.getByText(/by Mod/)).toBeInTheDocument();
    expect(screen.getByText(/automatic ·/)).toBeInTheDocument();
    expect(screen.getAllByText(/expires /)).toHaveLength(2);
    expect(screen.getByText(/\(30 days\)/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Restore all" })).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Restore" })).toHaveLength(2);
  });

  it("hides Restore all when the bin is empty", async () => {
    await openUser();
    expect(await screen.findByText("No deleted pixels in the bin.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Restore all" })).toBeNull();
    expect(screen.getByRole("button", { name: "Wipe pixels" })).toBeInTheDocument();
  });

  it("labels every cause, tints only bans red, echoes unknown causes and falls back to #id for an unnamed author", async () => {
    primeUser();
    mockApi.getPixelDeletions.mockResolvedValue({
      appealDays: 90,
      batches: [
        makeBatch({ batchId: "a", cause: "area-wipe", deletedBy: 3, deletedByName: null }),
        makeBatch({ batchId: "e", cause: "erase", count: 1 }),
        makeBatch({ batchId: "x", cause: "mystery-cause", count: 2 }),
        makeBatch({ batchId: "b", cause: "ban", count: 3 }),
      ],
    });
    renderPage();
    search("42");
    await screen.findByText("Alice");
    expect(await screen.findByText("Area clear")).toBeInTheDocument();
    expect(screen.getByText("Admin erase")).toBeInTheDocument();
    expect(screen.getByText("mystery-cause")).toBeInTheDocument();
    expect(screen.getByText("Ban (automatic)")).toBeInTheDocument();
    expect(screen.getByText(/by #3/)).toBeInTheDocument();
    expect(screen.getAllByText(/by Mod/)).toHaveLength(3);
    const tint = (label: string) => (screen.getByText(label).parentElement as HTMLElement).className;
    expect(tint("Ban (automatic)")).toContain("bg-danger-bg");
    expect(tint("Area clear")).toContain("bg-warning-bg");
    expect(tint("Admin erase")).toContain("bg-warning-bg");
    expect(tint("mystery-cause")).toContain("bg-warning-bg");
    expect(screen.getAllByRole("button", { name: "Restore" })).toHaveLength(4);
  });

  it("wipes through the progress helper and refetches the bin when the op settles", async () => {
    await openUser();
    mockApi.wipeUserPixels.mockResolvedValue({ deleted: 7, batchId: "b9", tiles: 2 });
    fireEvent.click(screen.getByRole("button", { name: "Wipe pixels" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("Wipe all pixels painted by Alice?");
    fireEvent.click(within(dialog).getByRole("button", { name: "Wipe pixels" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(withPixelOpProgress).toHaveBeenCalledTimes(1);
    const [label, , done] = vi.mocked(withPixelOpProgress).mock.calls[0] as unknown as [
      string,
      unknown,
      (result: { deleted: number }) => string,
    ];
    expect(label).toBe("Erasing pixels");
    expect(done({ deleted: 7 })).toBe("7 pixels moved to the recycle bin.");
    await waitFor(() => expect(mockApi.wipeUserPixels).toHaveBeenCalledWith(42, "op-test"));
    await waitFor(() => expect(mockApi.getPixelDeletions).toHaveBeenCalledTimes(2));
    expect(mockApi.getAdminUser).toHaveBeenCalledTimes(1);
  });

  it("restores all of the user's pixels", async () => {
    await openWithBin();
    mockApi.restoreUserPixels.mockResolvedValue({ restored: 5, skipped: 1, tiles: 1 });
    fireEvent.click(screen.getByRole("button", { name: "Restore all" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("Restore all of this user's wiped pixels?");
    fireEvent.click(within(dialog).getByRole("button", { name: "Restore" }));
    await waitFor(() => expect(mockApi.restoreUserPixels).toHaveBeenCalledWith(42, "op-test"));
    const [label, , done] = vi.mocked(withPixelOpProgress).mock.calls[0] as unknown as [
      string,
      unknown,
      (result: { restored: number; skipped: number }) => string,
    ];
    expect(label).toBe("Restoring pixels");
    expect(done({ restored: 5, skipped: 1 })).toBe("5 pixels restored (1 painted over).");
    await waitFor(() => expect(mockApi.getPixelDeletions).toHaveBeenCalledTimes(2));
  });

  it("restores a single batch by id", async () => {
    await openWithBin();
    mockApi.restorePixelBatch.mockResolvedValue({ restored: 4, skipped: 0, tiles: 1 });
    fireEvent.click(screen.getAllByRole("button", { name: "Restore" })[1]);
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("Restore this deletion batch?");
    fireEvent.click(within(dialog).getByRole("button", { name: "Restore" }));
    await waitFor(() => expect(mockApi.restorePixelBatch).toHaveBeenCalledWith("b2", "op-test"));
    expect(mockApi.restoreUserPixels).not.toHaveBeenCalled();
    await waitFor(() => expect(mockApi.getPixelDeletions).toHaveBeenCalledTimes(2));
  });

  it("still refetches the bin when the op fails; the page adds no error toast of its own (the real helper toasts and swallows the error)", async () => {
    await openUser();
    mockApi.wipeUserPixels.mockRejectedValue(new Error("boom"));
    fireEvent.click(screen.getByRole("button", { name: "Wipe pixels" }));
    await confirmDialog("Wipe pixels");
    await waitFor(() => expect(mockApi.getPixelDeletions).toHaveBeenCalledTimes(2));
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("does not mark the page busy during a bin op (quirk: buttons stay enabled)", async () => {
    await openUser();
    mockApi.wipeUserPixels.mockReturnValue(new Promise(() => {}));
    fireEvent.click(screen.getByRole("button", { name: "Wipe pixels" }));
    await confirmDialog("Wipe pixels");
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(screen.getByRole("button", { name: "Wipe pixels" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Apply" })).toBeEnabled();
  });
});

describe("AdminUsersPage password reset", () => {
  afterEach(() => {
    Reflect.deleteProperty(navigator, "clipboard");
  });

  async function sendReset() {
    fireEvent.click(screen.getByRole("button", { name: "Send password reset" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("Send Alice a password reset link?");
    // The click starts the request: an answer that is already there lands
    // inside this act scope, not after the helper returns.
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Send password reset" }));
    });
  }

  it.each([
    ["email", "Reset link sent to the linked email."],
    ["discord", "Reset link sent via Discord DM."],
    ["notification", "Reset link delivered as an in-app notification."],
  ] as const)("toasts the %s delivery", async (delivery, message) => {
    await openUser();
    mockApi.adminSendPasswordReset.mockResolvedValue({ delivery });
    await sendReset();
    expect(mockApi.adminSendPasswordReset).toHaveBeenCalledWith(42);
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith(message));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(mockApi.getAdminUser).toHaveBeenCalledTimes(1);
  });

  it("shows the manual link dialog and copies it to the clipboard", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    await openUser();
    mockApi.adminSendPasswordReset.mockResolvedValue({ delivery: "manual", url: "https://x.test/reset?token=abc" });
    await sendReset();
    const manual = await screen.findByRole("alertdialog", { name: "No delivery channel available" });
    expect(manual).toHaveTextContent("https://x.test/reset?token=abc");
    expect(toast.success).not.toHaveBeenCalled();
    fireEvent.click(within(manual).getByRole("button", { name: "Copy link" }));
    expect(writeText).toHaveBeenCalledWith("https://x.test/reset?token=abc");
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Link copied"));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  });

  it("keeps the manual link dialog open when the copy fails (audit R-68)", async () => {
    const writeText = vi.fn().mockRejectedValue(new Error("denied"));
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    Object.defineProperty(document, "execCommand", { value: () => false, configurable: true });
    try {
      await openUser();
      mockApi.adminSendPasswordReset.mockResolvedValue({ delivery: "manual", url: "https://x.test/reset?token=abc" });
      await sendReset();
      const manual = await screen.findByRole("alertdialog", { name: "No delivery channel available" });
      fireEvent.click(within(manual).getByRole("button", { name: "Copy link" }));
      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith("Couldn't copy. Select the link and copy it manually."),
      );
      expect(toast.success).not.toHaveBeenCalled();
      expect(screen.getByRole("alertdialog", { name: "No delivery channel available" })).toHaveTextContent(
        "https://x.test/reset?token=abc",
      );
    } finally {
      Reflect.deleteProperty(document, "execCommand");
    }
  });

  it("toasts a reset error and leaves the confirm dialog open", async () => {
    await openUser();
    mockApi.adminSendPasswordReset.mockRejectedValue(new ApiError(500, "mailer down"));
    await sendReset();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("mailer down"));
    expect(screen.getByRole("alertdialog")).toHaveTextContent("Send Alice a password reset link?");
  });
});

describe("AdminUsersPage same-IP accounts", () => {
  const LIST: SameIpAccounts = {
    total: 3,
    accounts: [
      { id: 77, name: "Twin", login_name: "twin_login", role: "user", banned: true, ban_reason: "bot", timeout_until: null, pixels_painted: 1200, match: "both" },
      { id: 78, name: "roomie", login_name: "roomie", role: "user", banned: false, ban_reason: null, timeout_until: null, pixels_painted: 5, match: "registration" },
    ],
  };

  it("shows no View button when the count is zero", async () => {
    await openUser(makeAdminUser({ same_ip_accounts: 0 }));
    expect(factValue("Same-IP accounts")).toBe("0");
    expect(screen.queryByRole("button", { name: /same-IP accounts/ })).toBeNull();
  });

  it("lists the accounts with standing, matched address and pixels, and says when there are more", async () => {
    await openUser(makeAdminUser({ same_ip_accounts: 3 }));
    mockApi.getSameIpAccounts.mockResolvedValue(LIST);
    fireEvent.click(screen.getByRole("button", { name: "View the 3 same-IP accounts" }));
    const dialog = await screen.findByRole("dialog");
    expect(mockApi.getSameIpAccounts).toHaveBeenCalledWith(42);
    const twin = await within(dialog).findByRole("button", { name: "Open Twin" });
    expect(twin).toHaveTextContent("#77");
    expect(twin).toHaveTextContent("twin_login · Latest and sign-up address · 1,200 px");
    expect(twin).toHaveTextContent("Banned");
    const roomie = within(dialog).getByRole("button", { name: "Open roomie" });
    expect(roomie).toHaveTextContent("Sign-up address · 5 px");
    expect(roomie).not.toHaveTextContent("roomie · Sign-up");
    expect(within(dialog).getByText("First 2 of 3, most pixels first.")).toBeInTheDocument();
  });

  it("opens the chosen account and closes the list", async () => {
    await openUser(makeAdminUser({ same_ip_accounts: 3 }));
    mockApi.getSameIpAccounts.mockResolvedValue(LIST);
    fireEvent.click(screen.getByRole("button", { name: "View the 3 same-IP accounts" }));
    const twin = await screen.findByRole("button", { name: "Open Twin" });
    primeUser(makeAdminUser({ id: 77, userId: 77, name: "Twin", same_ip_accounts: 3 }));
    fireEvent.click(twin);
    await waitFor(() => expect(mockApi.getAdminUser).toHaveBeenLastCalledWith(77));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(await screen.findByText("#77")).toBeInTheDocument();
  });

  it("offers a retry when the list cannot be loaded", async () => {
    await openUser(makeAdminUser({ same_ip_accounts: 1 }));
    mockApi.getSameIpAccounts.mockRejectedValueOnce(new Error("down")).mockResolvedValue({ total: 0, accounts: [] });
    fireEvent.click(screen.getByRole("button", { name: "View the 1 same-IP accounts" }));
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText("The accounts could not be loaded.")).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: /retry|try again/i }));
    await waitFor(() => expect(mockApi.getSameIpAccounts).toHaveBeenCalledTimes(2));
  });
});

describe("AdminUsersPage name search", () => {
  const hit = (id: number, name: string, login_name = name) => ({
    id, name, login_name, role: "user" as const, banned: false, timeout_until: null, pixels_painted: id * 10,
  });

  it("searches usernames and display names for text that is not an ID and lists the players", async () => {
    mockApi.searchAdminUsers.mockResolvedValue({ results: [hit(7, "The Zebra", "zeb"), hit(8, "zebulon")] });
    renderPage();
    search("  zeb ");
    expect(await screen.findByText("Players found")).toBeInTheDocument();
    expect(mockApi.searchAdminUsers).toHaveBeenCalledWith("zeb");
    expect(mockApi.getAdminUser).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Open The Zebra" })).toHaveTextContent("zeb · 70 px");
    expect(screen.getByRole("button", { name: "Open zebulon" })).toHaveTextContent("#8");
  });

  it("opens a found player and removes the list", async () => {
    mockApi.searchAdminUsers.mockResolvedValue({ results: [hit(42, "alice")] });
    renderPage();
    search("ali");
    const row = await screen.findByRole("button", { name: "Open alice" });
    primeUser(makeAdminUser());
    fireEvent.click(row);
    await waitFor(() => expect(mockApi.getAdminUser).toHaveBeenCalledWith(42));
    await waitFor(() => expect(screen.queryByText("Players found")).toBeNull());
    expect(screen.getByLabelText("User ID or name")).toHaveValue("42");
  });

  it("says so when nobody matches, when the text is one character, and when the search fails", async () => {
    mockApi.searchAdminUsers.mockResolvedValueOnce({ results: [] }).mockRejectedValueOnce(new Error("down"));
    renderPage();
    search("nobody");
    expect(await screen.findByText("No player with that name.")).toBeInTheDocument();
    search("x");
    expect(await screen.findByText("Type at least 2 characters.")).toBeInTheDocument();
    expect(mockApi.searchAdminUsers).toHaveBeenCalledTimes(1);
    search("broken");
    expect(await screen.findByText("The search failed.")).toBeInTheDocument();
  });

  it("tells the admin when the list is cut at 20", async () => {
    mockApi.searchAdminUsers.mockResolvedValue({ results: Array.from({ length: 20 }, (_, i) => hit(i + 1, `player${i}`)) });
    renderPage();
    search("player");
    expect(await screen.findByText("First 20 shown. Type more to narrow it down.")).toBeInTheDocument();
  });
});
