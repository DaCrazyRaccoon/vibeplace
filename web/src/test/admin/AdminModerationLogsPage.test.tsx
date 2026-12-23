import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/api";
import type { ModerationLogsResponse } from "@/api/types";
import AdminModerationLogsPage from "@/pages/admin/AdminModerationLogsPage";
import { type TranslationKey, translate as t } from "@/i18n";
import {
  type ApiMock,
  chooseOption,
  deferred,
  flush,
  installRadixPolyfills,
  makeLogEntry,
  openSelect,
  pending,
  resetApiMock,
} from "./helpers";

vi.mock("@/api", async () => {
  const types = await vi.importActual<typeof import("@/api/types")>("@/api/types");
  const { createApiMock } = await import("./helpers");
  return { ...types, API_MODE: "real", api: createApiMock() };
});

const mockApi = api as unknown as ApiMock;

function page(logs: ModerationLogsResponse["logs"], total = logs.length, totalPages = 1, pageNo = 1) {
  return { logs, pagination: { page: pageNo, limit: 25, total, totalPages } };
}

function renderPage() {
  return render(
    <MemoryRouter initialEntries={["/admin/moderation-logs"]}>
      <AdminModerationLogsPage />
    </MemoryRouter>,
  );
}

function applyFilters(actor: string, target: string) {
  fireEvent.change(screen.getByLabelText("Staff ID"), { target: { value: actor } });
  fireEvent.change(screen.getByLabelText("Target ID"), { target: { value: target } });
  fireEvent.click(screen.getByRole("button", { name: "Filter" }));
}

beforeEach(() => {
  installRadixPolyfills();
  resetApiMock(mockApi);
});

describe("AdminModerationLogsPage loading", () => {
  it("requests page 1 with a limit of 25 on mount", () => {
    mockApi.getModerationLogs.mockReturnValue(pending());
    renderPage();
    expect(mockApi.getModerationLogs).toHaveBeenCalledTimes(1);
    expect(mockApi.getModerationLogs).toHaveBeenCalledWith({ page: 1, limit: 25 });
    expect(screen.getByText("Loading…")).toHaveTextContent("Loading…");
  });

  it("shows the empty state", async () => {
    mockApi.getModerationLogs.mockResolvedValue(page([]));
    renderPage();
    expect(await screen.findByText("No moderation actions logged yet.")).toBeInTheDocument();
    expect(screen.getByText("0 entries")).toBeInTheDocument();
  });

  it("shows the error state and retries", async () => {
    mockApi.getModerationLogs.mockRejectedValueOnce(new Error("down")).mockResolvedValueOnce(page([]));
    renderPage();
    const alert = await screen.findByRole("alert");
    fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
    expect(mockApi.getModerationLogs).toHaveBeenCalledTimes(2);
    expect(await screen.findByText("No moderation actions logged yet.")).toBeInTheDocument();
  });
});

describe("AdminModerationLogsPage entries", () => {
  it("renders actor, target, action badge and timestamp", async () => {
    mockApi.getModerationLogs.mockResolvedValue(
      page([
        makeLogEntry({ id: 1, actorId: 3, actorName: "Mod", action: "ban", targetUserId: 9, targetName: "Bob" }),
        makeLogEntry({ id: 2, actorId: 0, actorName: null, action: "purge", targetUserId: null, targetName: null }),
        makeLogEntry({ id: 3, actorId: 4, actorName: null, action: "notify", targetUserId: 10, targetName: null }),
      ]),
    );
    renderPage();
    expect(await screen.findByText("Mod #3")).toBeInTheDocument();
    expect(screen.getByText("→ Bob #9")).toBeInTheDocument();
    expect(screen.getByText("System")).toBeInTheDocument();
    expect(screen.getByText("? #4")).toBeInTheDocument();
    expect(screen.getByText("→ ? #10")).toBeInTheDocument();
    // The action filter (inside the form) renders a hidden native <select>
    // whose <option>s repeat the action names — scope to the badge span.
    expect(screen.getByText("Ban", { selector: "span" })).toBeInTheDocument();
    expect(screen.getByText("Recycle bin purged", { selector: "span" })).toBeInTheDocument();
    expect(screen.getAllByText(new Date("2026-09-01T10:00:00.000Z").toLocaleString())).toHaveLength(3);
    expect(screen.getByText("3 entries")).toBeInTheDocument();
  });

  it("tints badges by action family and falls back to info", async () => {
    mockApi.getModerationLogs.mockResolvedValue(
      page([
        makeLogEntry({ id: 1, action: "ban" }),
        makeLogEntry({ id: 2, action: "timeout" }),
        makeLogEntry({ id: 3, action: "unban" }),
        makeLogEntry({ id: 4, action: "notify" }),
        makeLogEntry({ id: 5, action: "something-new" }),
      ]),
    );
    renderPage();
    await screen.findByText("something-new");
    const badgeOf = (action: string) =>
      screen.getByText(action, { selector: "span" }).parentElement as HTMLElement;
    expect(badgeOf("Ban").className).toContain("bg-danger-bg");
    expect(badgeOf("Timeout").className).toContain("bg-warning-bg");
    expect(badgeOf("Unban").className).toContain("bg-success-bg");
    expect(badgeOf("Announcement").className).toContain("bg-info-bg");
    // An action this page does not know keeps its code.
    expect(badgeOf("something-new").className).toContain("bg-info-bg");
  });

  it("maps each of the 24 listed actions to its badge family", async () => {
    const expected: Record<string, "danger" | "warning" | "success" | "info"> = {
      "wipe-user": "danger",
      "area-wipe": "danger",
      erase: "danger",
      "restore-batch": "success",
      "restore-user": "success",
      purge: "danger",
      ban: "danger",
      unban: "success",
      "ticket-ignore": "info",
      "ticket-timeout": "warning",
      "ticket-ban": "danger",
      "remove-timeout": "success",
      timeout: "warning",
      "set-droplets": "info",
      "set-role": "warning",
      notify: "info",
      "event-end": "info",
      "pfp-delete": "warning",
      "pfp-restore": "success",
      "pfp-reset": "warning",
      "name-reset": "warning",
      "password-reset": "info",
      // Batch 7 (B-69): the appeal decisions the backend logs.
      "appeal-approve": "success",
      "appeal-reject": "danger",
    };
    const actions = Object.keys(expected);
    mockApi.getModerationLogs.mockResolvedValue(
      page(actions.map((action, index) => makeLogEntry({ id: index + 1, action }))),
    );
    renderPage();
    await screen.findByText(t("modlog.action.appeal-reject"), { selector: "span" });
    for (const [action, kind] of Object.entries(expected)) {
      const badge = screen.getByText(t(`modlog.action.${action}` as TranslationKey), { selector: "span" })
        .parentElement as HTMLElement;
      expect(badge.className, action).toContain(`bg-${kind}-bg`);
    }
  });

  it("stringifies booleans, numbers and empty strings; nested objects render as JSON (Batch 4, BUG-50b)", async () => {
    mockApi.getModerationLogs.mockResolvedValue(
      page([
        makeLogEntry({
          id: 1,
          details: { flag: true, delta: -500, box: { minX: 1, minY: 2 }, empty: "" },
        }),
      ]),
    );
    renderPage();
    // Plain objects render as JSON (Batch 4, BUG-50b).
    expect(await screen.findByText('flag: true · delta: -500 · box: {"minX":1,"minY":2} · empty:')).toBeInTheDocument();
  });

  it("treats a zero target id as no target (falsy quirk)", async () => {
    mockApi.getModerationLogs.mockResolvedValue(
      page([makeLogEntry({ id: 1, targetUserId: 0, targetName: "Zero" })]),
    );
    renderPage();
    await screen.findByText("Mod #3");
    expect(screen.queryByText(/Zero/)).toBeNull();
    expect(screen.queryByText(/→/)).toBeNull();
  });

  it("flattens details into key: value pairs, skipping nulls and batchId; object arrays render as JSON or name #id (Batch 4, BUG-50b)", async () => {
    mockApi.getModerationLogs.mockResolvedValue(
      page([
        makeLogEntry({
          id: 1,
          action: "event-payout",
          details: {
            count: 5,
            reason: "griefing",
            batchId: "hidden",
            nothing: null,
            missing: undefined,
            tags: ["a", "b"],
            participants: [{ userId: 1 }, { userId: 2 }],
          },
        }),
      ]),
    );
    renderPage();
    expect(
      await screen.findByText(
        'count: 5 · reason: griefing · tags: a, b · participants: {"userId":1}, {"userId":2}',
      ),
    ).toBeInTheDocument();
  });


  it("omits the details line when there is nothing to show", async () => {
    mockApi.getModerationLogs.mockResolvedValue(page([makeLogEntry({ id: 1, details: { batchId: "x", n: null } })]));
    renderPage();
    await screen.findByText("Mod #3");
    expect(screen.queryByText(/batchId/)).toBeNull();
    expect(document.querySelector("p.text-xs.text-text-muted")).toBeNull();
  });

  it("renders a thumbnail button for entries with an image and expands/collapses it", async () => {
    mockApi.getModerationLogs.mockResolvedValue(
      page([makeLogEntry({ id: 1, hasImage: true }), makeLogEntry({ id: 2, hasImage: true }), makeLogEntry({ id: 3 })]),
    );
    renderPage();
    const buttons = await screen.findAllByRole("button", { name: "Show affected pixels" });
    expect(buttons).toHaveLength(2);
    expect(mockApi.moderationLogImageUrl).toHaveBeenCalledWith(1);
    const thumb = within(buttons[0]!).getByRole("presentation", { hidden: true });
    expect(thumb).toHaveAttribute("src", "/admin/moderation-logs/1/image");
    // Audit P-55: thumbnails below the fold wait until they are near the view.
    expect(thumb).toHaveAttribute("loading", "lazy");

    fireEvent.click(buttons[0]!);
    const preview = await screen.findByAltText("Preview of the affected pixels");
    expect(preview).toHaveAttribute("src", "/admin/moderation-logs/1/image");
    expect(screen.getAllByRole("button", { name: "Show affected pixels" })).toHaveLength(1);

    // Expanding another entry collapses the first.
    fireEvent.click(screen.getByRole("button", { name: "Show affected pixels" }));
    await waitFor(() => expect(screen.getAllByAltText("Preview of the affected pixels")).toHaveLength(1));
    expect(screen.getByAltText("Preview of the affected pixels")).toHaveAttribute(
      "src",
      "/admin/moderation-logs/2/image",
    );

    fireEvent.click(screen.getByAltText("Preview of the affected pixels").closest("button")!);
    await waitFor(() => expect(screen.queryByAltText("Preview of the affected pixels")).toBeNull());
    expect(screen.getAllByRole("button", { name: "Show affected pixels" })).toHaveLength(2);
  });
});

describe("AdminModerationLogsPage filters", () => {
  it("applies positive integer actor/target ids and resets to page 1", async () => {
    mockApi.getModerationLogs.mockResolvedValue(page([makeLogEntry()], 60, 3));
    renderPage();
    await screen.findByText("Mod #3");
    fireEvent.click(screen.getByText("2"));
    await waitFor(() => expect(mockApi.getModerationLogs).toHaveBeenLastCalledWith({ page: 2, limit: 25 }));
    applyFilters(" 7 ", "abc");
    await waitFor(() =>
      expect(mockApi.getModerationLogs).toHaveBeenLastCalledWith({ page: 1, limit: 25, actorId: 7 }),
    );
  });

  it("T-7: ignores mixed input such as '12abc' instead of filtering on user 12", async () => {
    mockApi.getModerationLogs.mockResolvedValue(page([]));
    renderPage();
    await screen.findByText("0 entries");
    applyFilters("12abc", "3.5");
    await waitFor(() => expect(mockApi.getModerationLogs).toHaveBeenCalledTimes(2));
    expect(mockApi.getModerationLogs).toHaveBeenLastCalledWith({ page: 1, limit: 25 });
  });

  it("ignores zero, negative and blank ids", async () => {
    mockApi.getModerationLogs.mockResolvedValue(page([]));
    renderPage();
    await screen.findByText("0 entries");
    applyFilters("0", "-4");
    await waitFor(() => expect(mockApi.getModerationLogs).toHaveBeenCalledTimes(2));
    expect(mockApi.getModerationLogs).toHaveBeenLastCalledWith({ page: 1, limit: 25 });
    applyFilters("", "12");
    await waitFor(() =>
      expect(mockApi.getModerationLogs).toHaveBeenLastCalledWith({ page: 1, limit: 25, targetUserId: 12 }),
    );
  });

  it("filters by action and offers every backend action plus All (Batch 4, BUG-44)", async () => {
    mockApi.getModerationLogs.mockResolvedValue(page([]));
    renderPage();
    await screen.findByText("0 entries");
    const trigger = screen.getByRole("combobox", { name: "Action" });
    expect(trigger).toHaveTextContent("All actions");
    openSelect(trigger);
    const options = await screen.findAllByRole("option");
    // Every backend action (Batch 4, BUG-44/F5-12; Batch 7, B-69: the appeal decisions).
    expect(options).toHaveLength(56);
    expect(options[0]).toHaveTextContent("All actions");
    // Groups in alphabetical order, and the actions inside each one too.
    expect(options.slice(1).map((option) => option.textContent)).toEqual([
      "Display name changed",
      "Display name reset",
      "Droplets changed",
      "Email changed",
      "Link removed",
      "Link request approved",
      "Link request declined",
      "Password reset",
      "Recovery code checked",
      "Role changed",
      "Username changed",
      "VPN allowed",
      "VPN no longer allowed",
      "All members banned",
      "Image deleted",
      "Owner changed",
      "Renamed",
      "Appeal approved",
      "Appeal rejected",
      "Ban",
      "Timeout",
      "Timeout removed",
      "Unban",
      "Event created",
      "Event deleted",
      "Event edited",
      "Event ended",
      "Event payout",
      "Event poll",
      "Area cleared",
      "Area rolled back",
      "Pixels erased",
      "Player's pixels removed",
      "Player's pixels restored",
      "Recycle bin purged",
      "Removal restored",
      "Restored from template",
      "Picture deleted",
      "Picture reset",
      "Picture restored",
      "Announcement",
      "Colour added",
      "Colour edited",
      "Gallery entry removed",
      "Known issue added",
      "Known issue removed",
      "Maintenance banner",
      "Raid alert",
      "Reported player messaged",
      "Ticket claimed",
      "Ticket ignored",
      "Ticket let go",
      "Ticket reopened",
      "Ticket: ban",
      "Ticket: timeout",
    ]);
    expect(screen.getAllByRole("group").map((group) => group.getAttribute("aria-labelledby") && document.getElementById(group.getAttribute("aria-labelledby")!)?.textContent)).toEqual([
      "Accounts",
      "Alliances",
      "Bans and timeouts",
      "Events",
      "Pixels",
      "Profile pictures",
      "Site",
      "Tickets",
    ]);
    fireEvent.click(screen.getByRole("option", { name: "Ban" }));
    await waitFor(() =>
      expect(mockApi.getModerationLogs).toHaveBeenLastCalledWith({ page: 1, limit: 25, action: "ban" }),
    );
    await chooseOption(screen.getByRole("combobox", { name: "Action" }), "All actions");
    await waitFor(() => expect(mockApi.getModerationLogs).toHaveBeenLastCalledWith({ page: 1, limit: 25 }));
  });


  it("combines action and id filters", async () => {
    mockApi.getModerationLogs.mockResolvedValue(page([]));
    renderPage();
    await screen.findByText("0 entries");
    applyFilters("7", "9");
    await chooseOption(screen.getByRole("combobox", { name: "Action" }), "Timeout");
    await waitFor(() =>
      expect(mockApi.getModerationLogs).toHaveBeenLastCalledWith({
        page: 1,
        limit: 25,
        action: "timeout",
        actorId: 7,
        targetUserId: 9,
      }),
    );
  });

  it("resets to page 1 when the action filter changes", async () => {
    mockApi.getModerationLogs.mockResolvedValue(page([makeLogEntry()], 60, 3));
    renderPage();
    await screen.findByText("Mod #3");
    fireEvent.click(screen.getByText("2"));
    await waitFor(() => expect(mockApi.getModerationLogs).toHaveBeenLastCalledWith({ page: 2, limit: 25 }));
    await screen.findByText("Mod #3");
    await chooseOption(screen.getByRole("combobox", { name: "Action" }), "Unban");
    await waitFor(() =>
      expect(mockApi.getModerationLogs).toHaveBeenLastCalledWith({ page: 1, limit: 25, action: "unban" }),
    );
    await screen.findByText("Mod #3");
    expect(screen.getByText("1")).toHaveAttribute("aria-current", "page");
  });
});

describe("AdminModerationLogsPage pagination", () => {
  it("hides the pager for a single page", async () => {
    mockApi.getModerationLogs.mockResolvedValue(page([makeLogEntry()], 1, 1));
    renderPage();
    await screen.findByText("Mod #3");
    expect(screen.queryByText("Go to next page")).toBeNull();
    expect(screen.queryByLabelText("Go to next page")).toBeNull();
  });

  it("changes page and keeps the list, total and pager while the next page loads (Batch 4, F5-13)", async () => {
    mockApi.getModerationLogs.mockResolvedValueOnce(page([makeLogEntry({ id: 1 })], 60, 3));
    renderPage();
    await screen.findByText("Mod #3");
    expect(screen.getByText("60 entries")).toBeInTheDocument();
    const pending = deferred<ModerationLogsResponse>();
    mockApi.getModerationLogs.mockReturnValueOnce(pending.promise);
    fireEvent.click(screen.getByLabelText("Go to next page"));
    expect(mockApi.getModerationLogs).toHaveBeenLastCalledWith({ page: 2, limit: 25 });
    // The current list, total and pager stay until the next page arrives (Batch 4, F5-13).
    expect(screen.queryByText("Loading…")).toBeNull();
    expect(screen.getByText("Mod #3")).toBeInTheDocument();
    expect(screen.getByText("60 entries")).toBeInTheDocument();
    expect(screen.getByLabelText("Go to next page")).toBeInTheDocument();
    pending.resolve(page([makeLogEntry({ id: 40, actorName: "Other" })], 60, 3, 2));
    expect(await screen.findByText("Other #3")).toBeInTheDocument();
    expect(screen.getByText("2")).toHaveAttribute("aria-current", "page");
  });


  it("clamps previous/next at the ends: the clamped page equals the current one, so nothing reloads", async () => {
    mockApi.getModerationLogs.mockResolvedValue(page([makeLogEntry()], 60, 3));
    renderPage();
    await screen.findByText("Mod #3");
    expect(screen.getByLabelText("Go to previous page")).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(screen.getByLabelText("Go to previous page"));
    await flush();
    expect(mockApi.getModerationLogs).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByText("3"));
    await waitFor(() => expect(mockApi.getModerationLogs).toHaveBeenLastCalledWith({ page: 3, limit: 25 }));
    await screen.findByText("Mod #3");
    expect(screen.getByLabelText("Go to next page")).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(screen.getByLabelText("Go to next page"));
    await flush();
    expect(mockApi.getModerationLogs).toHaveBeenCalledTimes(2);
    expect(screen.getByText("3")).toHaveAttribute("aria-current", "page");
  });
});
