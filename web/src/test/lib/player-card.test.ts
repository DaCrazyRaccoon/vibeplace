import { describe, expect, it } from "vitest";
import { translate as t } from "@/i18n";
import { playerCardSummary } from "@/lib/player-card";
import type { PublicProfile } from "@/api";

const base = {
  id: 42,
  name: "Aleksandra Wiśniewska-Kowalczyk",
  level: 12,
  pixelsPainted: 123456,
  rank: 7,
  streak: { current: 3, best: 30 },
  alliance: { id: 5, name: "Northwind" },
  achievements: [
    { code: "pixels", tiers: [1, 2], tier: 2, unlockedAt: null },
    { code: "streak", tiers: [1], tier: 1, unlockedAt: null },
  ],
} as unknown as PublicProfile;

describe("playerCardSummary", () => {
  it("puts the name, alliance and main numbers on the card", () => {
    const card = playerCardSummary(base, t, "https://vibe.test/profile/42");
    expect(card.title).toBe(base.name);
    expect(card.subtitle).toContain("Northwind");
    expect(card.lines.map((l) => l.value)).toEqual(["12", (123456).toLocaleString(), "#7", t("profile.days", { count: 30 }), "3"]);
    expect(card.footer).toBe("vibe.test/profile/42");
  });

  it("leaves the rank out when there is none", () => {
    const card = playerCardSummary({ ...base, rank: null, alliance: null } as unknown as PublicProfile, t, "http://x/p/1");
    expect(card.lines).toHaveLength(4);
    expect(card.subtitle).toBe("#42");
  });
});
