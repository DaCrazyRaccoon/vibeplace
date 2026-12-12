import { describe, expect, it, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Charges } from "@/api/types";
import { RechargeBoost } from "@/components/paint/RechargeBoost";
import { rechargeBoostView } from "@/lib/recharge-boost";
import { useAuthStore } from "@/stores/auth";

const BOOSTED: Charges = {
  cooldownMs: 6000,
  count: 3,
  max: 30,
  boost: null,
  boosts: { baseMs: 15_000, quietPercent: 50, streakPercent: 20, streakDays: 4, streakStepPercent: 5, streakMaxDays: 6 },
};

function signIn(charges: Charges): void {
  useAuthStore.setState({ user: { id: 1, charges } as unknown as NonNullable<ReturnType<typeof useAuthStore.getState>["user"]> });
}

describe("rechargeBoostView", () => {
  it("is null for the plain interval and for an older server", () => {
    expect(rechargeBoostView(null)).toBeNull();
    expect(rechargeBoostView({ cooldownMs: 15_000, count: 1, max: 30, boost: null })).toBeNull();
    expect(rechargeBoostView({ ...BOOSTED, cooldownMs: 15_000, boosts: { ...BOOSTED.boosts!, quietPercent: 0, streakPercent: 0 } })).toBeNull();
  });

  it("gives the factor, both intervals, the reasons and the streak rule", () => {
    expect(rechargeBoostView(BOOSTED)).toEqual({
      factor: "2.5",
      nowSeconds: "6",
      baseSeconds: "15",
      reasons: [
        { kind: "quiet", percent: 50 },
        { kind: "streak", percent: 20, days: 4 },
      ],
      streakRule: { step: 5, max: 30 },
    });
  });

  it("leaves the streak rule out when the server has none", () => {
    const view = rechargeBoostView({ ...BOOSTED, boosts: { ...BOOSTED.boosts!, streakPercent: 0, streakDays: 0, streakStepPercent: 0 } });
    expect(view?.streakRule).toBeNull();
    expect(view?.reasons).toEqual([{ kind: "quiet", percent: 50 }]);
  });
});

describe("RechargeBoost", () => {
  beforeEach(() => {
    useAuthStore.setState({ user: null });
  });

  it("shows nothing at the plain interval", () => {
    signIn({ cooldownMs: 15_000, count: 1, max: 30, boost: null });
    render(<RechargeBoost />);
    expect(screen.queryByTestId("recharge-boost")).toBeNull();
  });

  it("shows the factor and explains it on click", async () => {
    signIn(BOOSTED);
    render(<RechargeBoost />);
    const chip = screen.getByRole("button", { name: "Charges come back 2.5 times faster" });
    expect(chip.textContent).toBe("2.5×");
    await userEvent.click(chip);
    expect(screen.getByText("1 charge every 6 s, normally 15 s.")).toBeTruthy();
    expect(screen.getByText("Few players online")).toBeTruthy();
    expect(screen.getByText("−50%")).toBeTruthy();
    expect(screen.getByText("4-day streak")).toBeTruthy();
    expect(screen.getByText("Paint every day: −5% per streak day, up to −30%.")).toBeTruthy();
  });
});
