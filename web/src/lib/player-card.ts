/**
 * A player's card: the profile's main numbers as a picture to share, drawn
 * with the Recap summary layout (lib/wrapped-image.ts) in the site's colours.
 */
import type { PublicProfile } from "@/api";
import type { WrappedSummary } from "@/lib/wrapped-image";
import type { TFunction } from "@/i18n";

/** Dark slate with the paint accents: the same in light and dark mode. */
const CARD_THEME = { bg: "#161a22", ink: "#ffffff", a1: "#38bdf8", a2: "#facc15" } as const;

export function playerCardSummary(profile: PublicProfile, t: TFunction, link: string): WrappedSummary {
  const tiers = profile.achievements.reduce((sum, entry) => sum + entry.tier, 0);
  const lines = [
    { label: t("profile.stat.level"), value: profile.level.toLocaleString() },
    { label: t("profile.stat.pixels"), value: profile.pixelsPainted.toLocaleString() },
    ...(profile.rank ? [{ label: t("profile.stat.rank"), value: `#${profile.rank.toLocaleString()}` }] : []),
    { label: t("profile.stat.bestStreak"), value: t("profile.days", { count: profile.streak.best }) },
    { label: t("profile.card.achievements"), value: tiers.toLocaleString() },
  ];
  return {
    title: profile.name,
    subtitle: profile.alliance ? `#${profile.id}  ${profile.alliance.name}` : `#${profile.id}`,
    lines,
    calendar: null,
    footer: link.replace(/^https?:\/\//, ""),
    theme: { ...CARD_THEME },
  };
}
