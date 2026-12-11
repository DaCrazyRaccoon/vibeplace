/** /wrapped: owner only, one number per card, a summary that saves as a picture. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import WrappedPage from "@/pages/WrappedPage";
import { ApiError } from "@/api";
import { translate as t } from "@/i18n";
import { maySeeWrapped, WRAPPED_AUDIENCE } from "@/lib/wrapped";
import { wrappedCards, wrappedSummary } from "@/lib/wrapped-cards";
import { drawWrappedSummary, WRAPPED_IMAGE, type SummaryContext } from "@/lib/wrapped-image";
import { apiMock, resetApiMock } from "./helpers/api-mock";
import { installPointerPolyfills } from "./helpers/dom";
import { makeUserWithRole } from "./helpers/fixtures";
import { makeWrapped } from "./helpers/social";
import { resetStores, signIn } from "./helpers/stores";
import { resetToastMock, toastMock } from "./helpers/ui-mocks";

vi.mock("@/api", async () => (await import("./helpers/api-mock")).apiModule());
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

describe("wrap-up audience", () => {
  it("is the owner alone", () => {
    expect(WRAPPED_AUDIENCE).toBe("owner");
    expect(maySeeWrapped("owner")).toBe(true);
    for (const role of ["user", "moderator", "admin", null, undefined]) expect(maySeeWrapped(role)).toBe(false);
  });

  it.each(["user", "moderator", "admin"] as const)("a %s gets the forbidden page and no request is made", (role) => {
    signIn(makeUserWithRole(role));
    open();
    expect(screen.getByText(t("guards.forbidden.title"))).toBeInTheDocument();
    expect(apiMock.getWrapped).not.toHaveBeenCalled();
  });
});

describe("WrappedPage", () => {
  beforeEach(() => signIn(makeUserWithRole("owner", { name: "Site Owner" })));

  it("walks through the cards and ends on the summary", async () => {
    apiMock.getWrapped.mockResolvedValue(makeWrapped());
    open();
    expect(await screen.findByText("Site Owner, your year on openplace")).toBeInTheDocument();
    expect(apiMock.getWrapped).toHaveBeenCalledWith(new Date().getUTCFullYear());
    const previous = screen.getByRole("button", { name: "Previous" });
    const next = screen.getByRole("button", { name: "Next" });
    expect(previous).toBeDisabled();
    await userEvent.click(next);
    expect(screen.getByText("7,000")).toBeInTheDocument();
    expect(screen.getByText("pixels painted")).toBeInTheDocument();
    await userEvent.click(next);
    expect(screen.getByText("58")).toBeInTheDocument();
    await userEvent.click(previous);
    expect(screen.getByText("7,000")).toBeInTheDocument();
    const cards = wrappedCards(makeWrapped(), t);
    for (let i = 1; i < cards.length + 1; i++) await userEvent.click(next);
    expect(next).toBeDisabled();
    expect(screen.getByRole("heading", { name: "Wrapped 2026" })).toBeInTheDocument();
    expect(screen.getByText(`${cards.length + 2} of ${cards.length + 2}`)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Save as PNG" }));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("Picture saved."));
    expect(save.fn).toHaveBeenCalledWith(wrappedSummary(makeWrapped(), t), "wrapped-2026.png");
  });

  it("says when the picture could not be saved", async () => {
    save.fn.mockResolvedValue(false);
    apiMock.getWrapped.mockResolvedValue(makeWrapped({ bestDay: null, busiestMonth: null, topRegions: [], countries: 0, rank: null, events: { joined: 0, droplets: 0 }, friendsMade: 0, longestStreak: 0 }));
    open();
    await screen.findByText(/your year on/);
    const next = screen.getByRole("button", { name: "Next" });
    // Only the two cards that always exist, then the summary.
    await userEvent.click(next);
    await userEvent.click(next);
    await userEvent.click(next);
    expect(next).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "Save as PNG" }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("Couldn't save the picture."));
  });

  it("shows the share of the year on the days slide, and Replay goes back to the start", async () => {
    apiMock.getWrapped.mockResolvedValue(makeWrapped());
    open();
    await screen.findByText(/your year on/);
    const next = screen.getByRole("button", { name: "Next" });
    await userEvent.click(next);
    await userEvent.click(next);
    expect(screen.getByText("of 365")).toBeInTheDocument();
    // Without motion nothing plays on its own, so there is nothing to pause.
    expect(screen.queryByRole("button", { name: "Pause" })).not.toBeInTheDocument();
    while (!next.hasAttribute("disabled")) await userEvent.click(next);
    await userEvent.click(screen.getByRole("button", { name: "Replay" }));
    expect(screen.getByText(/your year on/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Previous" })).toBeDisabled();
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

describe("the saved picture", () => {
  it("has at most seven lines and uses singular captions for one", () => {
    const summary = wrappedSummary(makeWrapped({ countries: 1 }), t);
    expect(summary.title).toBe("Wrapped 2026");
    expect(summary.lines.length).toBeLessThanOrEqual(7);
    expect(summary.lines[0]).toEqual({ label: "Pixels", value: "7,000" });
    expect(wrappedCards(makeWrapped({ countries: 1 }), t).find((c) => c.key === "countries")!.caption).toBe("country painted in");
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
    const summary = { title: "Wrapped 2026", subtitle: "Owner", lines: [{ label: "Pixels", value: "7,000" }, { label: "x".repeat(200), value: "1" }], footer: "site" };
    drawWrappedSummary(ctx, summary);
    expect(ctx.fillRect).toHaveBeenCalledWith(0, 0, WRAPPED_IMAGE.width, WRAPPED_IMAGE.height);
    expect(texts).toEqual(expect.arrayContaining(["Wrapped 2026", "Owner", "Pixels", "7,000", "1", "site"]));
    // A label that is too wide is cut, not drawn over the value.
    expect(texts.some((text) => text.endsWith("...") && text.length < 200)).toBe(true);
  });
});
