/** game/badges.ts and components/PlayerBadges.tsx: the label, the tier and what a card shows. */
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { badgeTier, milestoneLabel } from "@/game/badges";
import { PlayerBadges } from "@/components/PlayerBadges";

describe("milestoneLabel", () => {
  it("writes a step as a short label", () => {
    expect(milestoneLabel(1_000)).toBe("1K");
    expect(milestoneLabel(10_000)).toBe("10K");
    expect(milestoneLabel(500_000)).toBe("500K");
    expect(milestoneLabel(1_000_000)).toBe("1M");
    expect(milestoneLabel(2_500_000)).toBe("2.5M");
    expect(milestoneLabel(100_000_000)).toBe("100M");
    expect(milestoneLabel(1_000_000_000)).toBe("1B");
    expect(milestoneLabel(500)).toBe("500");
  });
});

describe("badgeTier", () => {
  it("rises with the step, also for a step the client has never seen", () => {
    expect(badgeTier(1_000)).toBe(0);
    expect(badgeTier(10_000)).toBe(0);
    expect(badgeTier(100_000)).toBe(1);
    expect(badgeTier(500_000)).toBe(1);
    expect(badgeTier(1_000_000)).toBe(2);
    expect(badgeTier(5_000_000)).toBe(2);
    expect(badgeTier(10_000_000)).toBe(3);
    expect(badgeTier(250_000_000)).toBe(3);
  });
});

describe("PlayerBadges", () => {
  it("renders nothing for a player without badges", () => {
    const { container } = render(<PlayerBadges />);
    expect(container).toBeEmptyDOMElement();
  });

  it("shows the milestone as a short label with the full words for a screen reader", () => {
    render(<PlayerBadges milestone={2_500_000} />);
    expect(screen.getByText("2.5M")).toHaveAttribute("aria-hidden", "true");
    expect(screen.getByText("2,500,000+ pixels painted")).toHaveClass("sr-only");
    expect(screen.queryByText("Top painter")).toBeNull();
  });

  it("shows the top painter badge, with or without a milestone", () => {
    render(<PlayerBadges topPainter />);
    expect(screen.getByText("Top painter")).not.toHaveClass("sr-only");
  });

  it("compact: the top painter badge keeps its words for a screen reader only", () => {
    render(<PlayerBadges topPainter milestone={10_000_000} compact />);
    expect(screen.getByText("Top painter")).toHaveClass("max-sm:sr-only");
    expect(screen.getByText("10M")).toBeInTheDocument();
  });

  it("the top tiers look different from the low ones", () => {
    const { rerender } = render(<PlayerBadges milestone={1_000} />);
    const low = screen.getByTitle("1,000+ pixels painted").className;
    rerender(<PlayerBadges milestone={10_000_000} />);
    const high = screen.getByTitle("10,000,000+ pixels painted").className;
    expect(high).not.toBe(low);
    // Flat colour: a gradient under a see-through border showed a wrong colour at both ends.
    expect(high).toContain("bg-violet-600");
    expect(high).not.toContain("gradient");
  });
});
