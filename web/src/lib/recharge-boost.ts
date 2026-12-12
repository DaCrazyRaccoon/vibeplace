import type { Charges } from "@/api/types";

export interface BoostReason {
  kind: "quiet" | "streak";
  percent: number;
  /** Streak days, for the streak reason. */
  days?: number;
}

export interface RechargeBoostView {
  /** How many times faster than the account's own interval, e.g. "2" or "1.5". */
  factor: string;
  nowSeconds: string;
  baseSeconds: string;
  reasons: BoostReason[];
  /** The streak rule as a hint, when the server has one: percent per day and the most it gives. */
  streakRule: { step: number; max: number } | null;
}

function oneDecimal(value: number): string {
  return String(Math.round(value * 10) / 10);
}

/** What the paint bar shows about a faster recharge, or null when it is the plain one. */
export function rechargeBoostView(charges: Charges | null | undefined): RechargeBoostView | null {
  const boosts = charges?.boosts;
  if (!charges || !boosts || !(charges.cooldownMs > 0) || charges.cooldownMs >= boosts.baseMs) return null;
  const reasons: BoostReason[] = [];
  if (boosts.quietPercent > 0) reasons.push({ kind: "quiet", percent: boosts.quietPercent });
  if (boosts.streakPercent > 0) reasons.push({ kind: "streak", percent: boosts.streakPercent, days: boosts.streakDays });
  return {
    factor: oneDecimal(boosts.baseMs / charges.cooldownMs),
    nowSeconds: oneDecimal(charges.cooldownMs / 1000),
    baseSeconds: oneDecimal(boosts.baseMs / 1000),
    reasons,
    streakRule: boosts.streakStepPercent > 0 ? { step: boosts.streakStepPercent, max: boosts.streakStepPercent * boosts.streakMaxDays } : null,
  };
}
