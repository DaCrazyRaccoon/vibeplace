/** /wrapped: owner only, a few slides of grouped numbers, a summary that saves as a picture. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import WrappedPage from "@/pages/WrappedPage";
import { ApiError } from "@/api";
import { translate as t } from "@/i18n";
import { latestWrappedYear, maySeeWrapped, WRAPPED_AUDIENCE } from "@/lib/wrapped";
import { wrappedSlides, wrappedSummary } from "@/lib/wrapped-cards";
import { weekGrid } from "@/lib/wrapped-facts";
import { drawWrappedSummary, WRAPPED_IMAGE, type SummaryContext } from "@/lib/wrapped-image";
import { wrappedPalette } from "@/lib/wrapped-palettes";
import { apiMock, resetApiMock } from "./helpers/api-mock";
import { installPointerPolyfills } from "./helpers/dom";
import { makeUserWithRole } from "./helpers/fixtures";
import { makeWrapped } from "./helpers/social";
import { resetStores, signIn } from "./helpers/stores";
import { resetToastMock, toastMock } from "./helpers/ui-mocks";

vi.mock("@/api", async () => (await import("./helpers/api-mock")).apiModule());
// No canvas in the test DOM: the picture of the top region never arrives and the slide keeps its emblem.
vi.mock("@/lib/wrapped-picture", () => ({ regionPicture: vi.fn(() => Promise.resolve(null)) }));
vi.mock("sonner", async () => (await import("./helpers/ui-mocks")).sonnerModule());

const save = vi.hoisted(() => ({ fn: vi.fn() }));
vi.mock("@/lib/wrapped-image", async () => ({
  ...(await vi.importActual<typeof import("@/lib/wrapped-image")>("@/lib/wrapped-image")),
  saveWrappedSummary: save.fn,
}));

installPointerPolyfills();

function open() {
  return render(
    <MemoryRouter>
      <WrappedPage />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  resetStores();
  resetApiMock();
  resetToastMock();
  save.fn.mockReset().mockResolvedValue(true);
});

describe("which year is open", () => {
  it("opens a year on December 1 (UTC) and never goes before the first year", () => {
    const at = (iso: string) => latestWrappedYear(new Date(iso));
    expect([at("2026-11-30T23:59:59Z"), at("2026-12-01T00:00:00Z"), at("2027-06-15T12:00:00Z"), at("2027-12-01T00:00:00Z"), at("2025-02-01T00:00:00Z")]).toEqual([2025, 2026, 2026, 2027, 2025]);
  });
});

describe("wrap-up audience", () => {
  it("is every signed-in player", () => {
    expect(WRAPPED_AUDIENCE).toBe("everyone");
    for (const role of ["owner", "user", "moderator", "admin", null, undefined]) expect(maySeeWrapped(role)).toBe(true);
  });

  it.each(["user", "moderator", "admin"] as const)("a %s gets their own recap", async (role) => {
    apiMock.getWrapped.mockResolvedValue(makeWrapped());
    signIn(makeUserWithRole(role));
    open();
    await waitFor(() => expect(apiMock.getWrapped).toHaveBeenCalled());
    expect(screen.queryByText(t("guards.forbidden.title"))).not.toBeInTheDocument();
  });
});

describe("WrappedPage", () => {
  beforeEach(() => signIn(makeUserWithRole("owner", { name: "Site Owner" })));

  it("walks through the slides and ends on the summary", async () => {
    apiMock.getWrapped.mockResolvedValue(makeWrapped());
    open();
    expect(await screen.findByText("Site Owner, your year on openplace")).toBeInTheDocument();
    expect(apiMock.getWrapped).toHaveBeenCalledWith(latestWrappedYear());
    const previous = screen.getByRole("button", { name: "Previous" });
    const next = screen.getByRole("button", { name: "Next" });
    expect(previous).toBeDisabled();
    await userEvent.click(next);
    // One slide: a sentence, the big number, a smaller one and a fact.
    expect(screen.getByText("You left your mark on the map.")).toBeInTheDocument();
    expect(screen.getByText("7,000")).toBeInTheDocument();
    expect(screen.getByText("pixels painted")).toBeInTheDocument();
    expect(screen.getByText("Average painting day")).toBeInTheDocument();
    expect(screen.getByText("121 px")).toBeInTheDocument();
    // (The query reads the non-breaking spaces around the sign as plain ones.)
    expect(screen.getByText("Side by side they would fill a 83 × 83 square.")).toBeInTheDocument();
    await userEvent.click(next);
    expect(screen.getByText("58")).toBeInTheDocument();
    expect(screen.getByText("9 days")).toBeInTheDocument();
    expect(screen.getByText("410 px on June 14")).toBeInTheDocument();
    expect(screen.getByText("That is about 1 day in 6.")).toBeInTheDocument();
    await userEvent.click(previous);
    expect(screen.getByText("7,000")).toBeInTheDocument();
    const slides = wrappedSlides(makeWrapped(), t);
    expect(slides.map((slide) => slide.key)).toEqual(["pixels", "days", "month", "region", "rank", "community"]);
    for (let i = 1; i < slides.length + 1; i++) await userEvent.click(next);
    expect(next).toBeDisabled();
    expect(screen.getByRole("heading", { name: "Recap 2026" })).toBeInTheDocument();
    expect(screen.getByText(`${slides.length + 2} of ${slides.length + 2}`)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Save as PNG" }));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("Picture saved."));
    expect(save.fn).toHaveBeenCalledWith(wrappedSummary(makeWrapped(), t), "recap-2026.png");
  });

  it("each year has its own colours: the intro and the summary share the cover, and another year looks different", async () => {
    apiMock.getWrapped.mockImplementation((year?: number) => Promise.resolve(makeWrapped({ year: year ?? 2026 })));
    open();
    await screen.findByText(/your year on/);
    const stage = () => document.querySelector<HTMLElement>('[aria-roledescription="slide"]')!.parentElement!;
    const next = screen.getByRole("button", { name: "Next" });
    const now = wrappedPalette(latestWrappedYear());
    const cover = stage().style.background;
    expect(cover).not.toBe("");
    await userEvent.click(next);
    const first = stage().style.background;
    expect(first).not.toBe(cover);
    while (!next.hasAttribute("disabled")) await userEvent.click(next);
    expect(stage().style.background).toBe(cover);
    await userEvent.click(screen.getByRole("radio", { name: String(latestWrappedYear() - 1) }));
    await screen.findByText(/your year on/);
    expect(wrappedPalette(latestWrappedYear() - 1)).not.toBe(now);
    expect(stage().style.background).not.toBe(cover);
  });

  it("says when the picture could not be saved", async () => {
    save.fn.mockResolvedValue(false);
    apiMock.getWrapped.mockResolvedValue(
      makeWrapped({ bestDay: null, busiestMonth: null, topRegions: [], countries: 0, rank: null, rankedPlayers: null, events: { joined: 0, droplets: 0 }, friendsMade: 0, longestStreak: 0, streakDroplets: 0 }),
    );
    open();
    await screen.findByText(/your year on/);
    const next = screen.getByRole("button", { name: "Next" });
    // Only the two slides that always exist, then the summary.
    await userEvent.click(next);
    await userEvent.click(next);
    await userEvent.click(next);
    expect(next).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "Save as PNG" }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("Couldn't save the picture."));
  });

  it("without motion nothing plays on its own, and Replay goes back to the start", async () => {
    apiMock.getWrapped.mockResolvedValue(makeWrapped());
    open();
    await screen.findByText(/your year on/);
    const next = screen.getByRole("button", { name: "Next" });
    await userEvent.click(next);
    expect(screen.queryByRole("button", { name: "Pause" })).not.toBeInTheDocument();
    while (!next.hasAttribute("disabled")) await userEvent.click(next);
    await userEvent.click(screen.getByRole("button", { name: "Replay" }));
    expect(screen.getByText(/your year on/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Previous" })).toBeDisabled();
  });

  it("the region slide keeps its box when no picture of the canvas arrives", async () => {
    apiMock.getWrapped.mockResolvedValue(makeWrapped());
    open();
    await screen.findByText(/your year on/);
    const next = screen.getByRole("button", { name: "Next" });
    for (let i = 0; i < 4; i++) await userEvent.click(next);
    expect(screen.getByText("Berlin")).toBeInTheDocument();
    expect(screen.getByText("your top region")).toBeInTheDocument();
    expect(screen.getByText("50% of everything you painted is there.")).toBeInTheDocument();
    expect(screen.queryByRole("img", { name: "The canvas there today" })).not.toBeInTheDocument();
  });

  it("an answer of an older server (no days, no total, no coordinates) still tells the story", async () => {
    const old = makeWrapped() as unknown as Record<string, unknown>;
    delete old["days"];
    delete old["rankedPlayers"];
    apiMock.getWrapped.mockResolvedValue({ ...old, topRegions: [{ cityId: 1, name: "Berlin", countryCode: "DE", pixels: 3500 }] } as never);
    open();
    await screen.findByText(/your year on/);
    const next = screen.getByRole("button", { name: "Next" });
    while (!next.hasAttribute("disabled")) await userEvent.click(next);
    expect(screen.getByRole("heading", { name: "Recap 2026" })).toBeInTheDocument();
  });

  it("a year without a pixel shows the empty state", async () => {
    apiMock.getWrapped.mockResolvedValue(makeWrapped({ pixels: 0 }));
    open();
    expect(await screen.findByText("Nothing painted in 2026")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Next" })).not.toBeInTheDocument();
  });

  it("a failed load offers a retry", async () => {
    apiMock.getWrapped.mockRejectedValueOnce(new ApiError(500, "boom", {}));
    apiMock.getWrapped.mockResolvedValue(makeWrapped());
    open();
    expect(await screen.findByText("Couldn't load your year.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText(/your year on/)).toBeInTheDocument();
  });
});

describe("wrapped slides: what each one says", () => {
  const slide = (data: ReturnType<typeof makeWrapped>, key: string) => wrappedSlides(data, t).find((entry) => entry.key === key);

  it("groups the year into six slides with a sentence, a hero and a fact each", () => {
    const slides = wrappedSlides(makeWrapped({ alliance: { id: 1, name: "Owls" }, donated: 40 }), t);
    expect(slides.map((entry) => [entry.key, entry.headline, entry.hero, entry.caption, entry.fact])).toEqual([
      ["pixels", "You left your mark on the map.", "7,000", "pixels painted", "Side by side they would fill a 83\u00a0×\u00a083 square."],
      ["days", "You kept coming back.", "58", "days painted", "That is about 1 day in 6."],
      ["month", "You painted all year, and one month stood out.", "June", "your busiest month", "16% of your pixels landed in that month."],
      ["region", "You got around.", "Berlin", "your top region", "50% of everything you painted is there."],
      ["rank", "You are among the very best.", "#6", "your rank this year", "That puts you in the top 3%."],
      ["community", "You did not paint alone.", "1", "new friend", "Events and streaks paid you 1,050 droplets."],
    ]);
    expect(slide(makeWrapped({ alliance: { id: 1, name: "Owls" }, donated: 40 }), "community")!.stats).toEqual([
      { label: "Events with a reward", value: "2" },
      { label: "Droplets given", value: "40" },
      { label: "Alliance", value: "Owls" },
    ]);
  });

  it("uses singular forms for one", () => {
    const one = makeWrapped({ pixels: 1, activeDays: 1, days: [{ date: "2026-06-14", pixels: 1 }], bestDay: { date: "2026-06-14", pixels: 1 }, longestStreak: 1, months: [0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0], busiestMonth: { month: 6, pixels: 1 }, rank: 240 });
    expect(slide(one, "pixels")).toMatchObject({ headline: "Every big picture starts small.", caption: "pixel painted", stats: [], fact: null });
    expect(slide(one, "days")).toMatchObject({ caption: "day painted", stats: [], fact: null });
    // One painted day: the month would only repeat it.
    expect(slide(one, "month")).toBeUndefined();
    expect(slide(makeWrapped({ rank: 239, rankedPlayers: 240 }), "rank")!.fact).toBe("You painted more than 1 other player.");
    expect(slide(makeWrapped({ friendsMade: 0, events: { joined: 1, droplets: 1 }, streakDroplets: 0 }), "community")).toMatchObject({ hero: "1", caption: "event with a reward", fact: "Events paid you 1 droplet." });
  });

  it("leaves a fact out when it would be silly", () => {
    // The whole year in one region, first place, and a single month.
    const all = makeWrapped({ topRegions: [{ cityId: 1, name: "Berlin", countryCode: "DE", latitude: 52.52, longitude: 13.405, pixels: 7000 }], countries: 1, rank: 1, months: [0, 0, 0, 0, 0, 7000, 0, 0, 0, 0, 0, 0], busiestMonth: { month: 6, pixels: 7000 } });
    expect(slide(all, "region")).toMatchObject({ fact: null, stats: [] });
    expect(slide(all, "rank")).toMatchObject({ headline: "Nobody painted more than you this year.", fact: null });
    expect(slide(all, "month")).toMatchObject({ headline: "You packed your year into one month.", fact: null, stats: [] });
    // Every day of the year: the share is dropped and the best day speaks.
    const days = Array.from({ length: 365 }, (_, i) => ({ date: new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10), pixels: i === 100 ? 500 : 100 }));
    const full = makeWrapped({ activeDays: 365, days, pixels: 36_900, bestDay: { date: days[100]!.date, pixels: 500 }, longestStreak: 365 });
    expect(slide(full, "days")).toMatchObject({ headline: "You did not miss a single day.", fact: "Your best day was 5 times your average day." });
    // Nothing social at all: no slide.
    expect(slide(makeWrapped({ friendsMade: 0, events: { joined: 0, droplets: 0 }, streakDroplets: 0, donated: 0 }), "community")).toBeUndefined();
    // Only streak rewards: they are the big number, so no fact repeats them.
    expect(slide(makeWrapped({ friendsMade: 0, events: { joined: 0, droplets: 0 }, streakDroplets: 150 }), "community")).toMatchObject({ headline: "Your streaks paid off.", hero: "150", caption: "droplets earned", fact: null });
  });

  it("words a year by its size", () => {
    expect([5, 5000, 50_000, 5_000_000].map((pixels) => slide(makeWrapped({ pixels }), "pixels")!.headline)).toEqual([
      "Every big picture starts small.",
      "You left your mark on the map.",
      "You put a lot of colour on the map.",
      "That is a serious amount of paint.",
    ]);
    expect([4, 58, 150, 320].map((activeDays) => slide(makeWrapped({ activeDays }), "days")!.headline)).toEqual([
      "You dropped by to paint.",
      "You kept coming back.",
      "Painting became a habit.",
      "You barely missed a day.",
    ]);
    expect([1, 3, 12].map((countries) => slide(makeWrapped({ countries }), "region")!.headline)).toEqual(["You found your spot and stayed.", "You got around.", "You painted all over the world."]);
    expect([[6, 10], [20, 240], [200, 240], [6, null]].map(([rank, total]) => slide(makeWrapped({ rank, rankedPlayers: total! }), "rank")!.headline)).toEqual([
      "Every pixel moved you up the board.",
      "You are up near the top.",
      "Every pixel moved you up the board.",
      "You are among the very best.",
    ]);
  });
});

describe("the saved picture of the wrapped summary", () => {
  it("has at most seven lines and the year's calendar", () => {
    const summary = wrappedSummary(makeWrapped({ countries: 3 }), t);
    expect(summary.title).toBe("Recap 2026");
    expect(summary.lines.length).toBeLessThanOrEqual(7);
    expect(summary.lines[0]).toEqual({ label: "Pixels", value: "7,000" });
    expect(summary.lines.map((line) => line.label)).toEqual(["Pixels", "Days painted", "Best streak", "Best day", "Top month", "Top region", "Rank"]);
    expect(summary.calendar).toHaveLength(53);
    expect(wrappedSummary(makeWrapped({ days: [] }), t).calendar).toBeNull();
  });

  it("draws the background, the title, every line and the footer", () => {
    const texts: string[] = [];
    const ctx = {
      fillRect: vi.fn(),
      fillText: vi.fn((text: string) => void texts.push(text)),
      createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
      measureText: vi.fn((text: string) => ({ width: text.length * 20 })),
      fillStyle: "",
      font: "",
      textAlign: "left",
      textBaseline: "alphabetic",
      globalAlpha: 1,
    } as unknown as SummaryContext;
    const summary = { title: "Recap 2026", subtitle: "Owner", lines: [{ label: "Pixels", value: "7,000" }, { label: "x".repeat(200), value: "1" }], footer: "site", theme: wrappedPalette(2026).cover };
    drawWrappedSummary(ctx, summary);
    expect(ctx.fillRect).toHaveBeenCalledWith(0, 0, WRAPPED_IMAGE.width, WRAPPED_IMAGE.height);
    expect(ctx.font).toContain("Mona Sans Variable");
    expect(texts).toEqual(expect.arrayContaining(["Recap 2026", "Owner", "Pixels", "7,000", "1", "site"]));
    // A label that is too wide is cut, not drawn over the value.
    expect(texts.some((text) => text.endsWith("...") && text.length < 200)).toBe(true);
    // The calendar adds one square per day of the year and nothing outside it.
    const before = vi.mocked(ctx.fillRect).mock.calls.length;
    drawWrappedSummary(ctx, { ...summary, calendar: weekGrid([{ date: "2026-06-14", pixels: 5 }], 2026) });
    expect(vi.mocked(ctx.fillRect).mock.calls.length - before).toBe(before + 365);
  });
});
