/** pages/admin/events/EditEventDialog.tsx: changing a running event. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { AdminGameEvent } from "@/api/types";

const editGameEvent = vi.fn(async () => ({ success: true as const }));
vi.mock("@/api", async (original) => ({
  ...(await original<typeof import("@/api")>()),
  api: { editGameEvent: (...args: unknown[]) => editGameEvent(...(args as [])) },
}));
const toastError = vi.fn();
const toastInfo = vi.fn();
vi.mock("sonner", () => ({ toast: { error: (m: string) => toastError(m), info: (m: string) => toastInfo(m), success: vi.fn() } }));

import { buildEdit, draftOf, EditEventForm, toLocalInput } from "@/pages/admin/events/EditEventDialog";

const ends = new Date(Date.now() + 86_400_000).toISOString();
const event = (over: Partial<AdminGameEvent> = {}): AdminGameEvent => ({
  id: 7,
  title: "Herobrine",
  message: "Build it",
  tiles: [{ x: 1, y: 1 }],
  locationLat: 0,
  locationLng: 0,
  templateCode: null,
  rewardDroplets: 100,
  lowerCooldown: false,
  startsAt: new Date().toISOString(),
  endsAt: ends,
  endedAt: null,
  payouts: null,
  createdBy: 1,
  createdAt: new Date().toISOString(),
  ...over,
});
const build = (reward: number) => ({ title: null, templateCode: null, reward });
const tileBuild = event({
  type: "tilebuild",
  config: { stops: [build(100), build(100), build(100)], completePercent: 95 },
  state: { stop: 1, correct: 0, total: 4, percent: 0 },
});

afterEach(() => {
  editGameEvent.mockClear();
  toastError.mockClear();
});

describe("buildEdit", () => {
  it("sends only what changed, and says so when nothing did", () => {
    const draft = draftOf(event());
    expect(buildEdit(event(), draft)).toEqual({ ok: false, problem: "admin.events.edit.nothing" });
    expect(buildEdit(event(), { ...draft, title: " New ", reward: "250", message: "" })).toEqual({
      ok: true,
      request: { title: "New", rewardDroplets: 250, message: "" },
    });
    expect(buildEdit(event(), { ...draft, templateCode: "ABC123XYZ0", lowerCooldown: true })).toEqual({
      ok: true,
      request: { templateCode: "ABC123XYZ0", lowerCooldown: true },
    });
  });
  it("sends a changed recharge only while the boost is on, and checks it", () => {
    const boosted = event({ lowerCooldown: true, cooldownMs: 5000 });
    const draft = draftOf(boosted);
    expect(draft.cooldown).toBe("5");
    expect(draftOf(event()).cooldown).toBe("2");
    expect(buildEdit(boosted, { ...draft, cooldown: "12" })).toEqual({ ok: true, request: { cooldownMs: 12_000 } });
    expect(buildEdit(boosted, { ...draft, cooldown: "31" })).toEqual({ ok: false, problem: "admin.events.create.badCooldown" });
    expect(buildEdit(boosted, { ...draft, cooldown: "1.5" })).toEqual({ ok: false, problem: "admin.events.create.badCooldown" });
    // Turned off: whatever is typed is ignored.
    expect(buildEdit(boosted, { ...draft, lowerCooldown: false, cooldown: "99" })).toEqual({ ok: true, request: { lowerCooldown: false } });
    // Turned on with another value than the default.
    expect(buildEdit(event(), { ...draftOf(event()), lowerCooldown: true, cooldown: "8" })).toEqual({
      ok: true,
      request: { lowerCooldown: true, cooldownMs: 8000 },
    });
  });
  it("refuses an empty title, a past end and a bad amount", () => {
    const draft = draftOf(event());
    expect(buildEdit(event(), { ...draft, title: " " })).toEqual({ ok: false, problem: "admin.events.edit.needTitle" });
    expect(buildEdit(event(), { ...draft, endsAt: toLocalInput(new Date(Date.now() - 3_600_000).toISOString()) })).toEqual({
      ok: false,
      problem: "admin.events.edit.badEnd",
    });
    expect(buildEdit(event(), { ...draft, reward: "1.5" })).toEqual({ ok: false, problem: "admin.events.create.badReward" });
  });
  it("tile build: one pool for the tiles still to come, paid tiles keep theirs", () => {
    const draft = draftOf(tileBuild);
    expect(draft.stopRewards).toEqual(["100"]);
    expect(buildEdit(tileBuild, { ...draft, stopRewards: ["2000"] })).toEqual({
      ok: true,
      request: { stopRewards: [100, 2000, 2000] },
    });
  });
  it("clash: prizes; no template code for types without one", () => {
    const clash = event({
      type: "clash",
      rewardDroplets: 0,
      config: { teams: [{ colorId: 7 }, { colorId: 12 }], prize: 100, participation: 10, minPixels: 1 },
      state: { scores: [0, 0], sizes: [0, 0] },
    });
    const draft = draftOf(clash);
    expect(buildEdit(clash, { ...draft, prize: "300", templateCode: "ABC123XYZ0" })).toEqual({ ok: true, request: { prize: 300 } });
  });
});

describe("EditEventForm", () => {
  it("shows the event as it is, with paid tour stops locked, and saves the change", async () => {
    const tour = event({
      type: "tour",
      config: { stops: [{ ...build(100), title: "Paris" }, build(200)], completePercent: 95 },
      state: { stop: 1, correct: 0, total: 4, percent: 0 },
    });
    const onSaved = vi.fn();
    const onClose = vi.fn();
    const onDirtyChange = vi.fn();
    render(<EditEventForm event={tour} onClose={onClose} onSaved={onSaved} onDirtyChange={onDirtyChange} />);
    expect(screen.getByLabelText("Title")).toHaveValue("Herobrine");
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
    expect(screen.getByLabelText("Stop 1 (paid)")).toBeDisabled();
    const second = screen.getByLabelText("Stop 2");
    await userEvent.clear(second);
    await userEvent.type(second, "900");
    // The page asks before it drops this.
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(editGameEvent).toHaveBeenCalledWith(7, { stopRewards: [100, 900] }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
  it("says so when nothing changed and sends nothing", async () => {
    render(<EditEventForm event={event()} onClose={vi.fn()} onSaved={vi.fn()} />);
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(toastInfo).toHaveBeenCalledWith("Nothing was changed.");
    expect(toastError).not.toHaveBeenCalled();
    expect(editGameEvent).not.toHaveBeenCalled();
  });

  it("clash: lists the teams with their colours (palettes and one-colour teams)", () => {
    const clash = event({
      type: "clash",
      rewardDroplets: 0,
      config: {
        teams: [{ colorId: 7, colors: [6, 7, 33], name: "Red" }, { colorId: 12 }],
        prize: 100,
        participation: 10,
        minPixels: 1,
      },
      state: { scores: [0, 0], sizes: [0, 0] },
    });
    render(<EditEventForm event={clash} onClose={vi.fn()} onSaved={vi.fn()} />);
    const list = screen.getByText("Teams").parentElement!;
    const rows = within(list).getAllByRole("listitem");
    expect(rows.map((row) => row.textContent)).toEqual(["Red", "Dark Green"]);
    expect(within(rows[0]).getAllByRole("img").map((img) => img.getAttribute("aria-label"))).toEqual(["Deep Red", "Red", "Dark Red"]);
    expect(within(rows[1]).getAllByRole("img")).toHaveLength(1);
    expect(screen.getByLabelText("Prize per winner (droplets)")).toHaveValue("100");
  });
});
