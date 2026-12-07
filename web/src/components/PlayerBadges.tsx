/**
 * PlayerBadges: the milestone badge and the top painter badge beside a
 * player's name. Higher steps look more special (game/badges.ts).
 */
import { Award, Crown, Gem, Medal, Trophy, type LucideIcon } from "lucide-react";
import { badgeTier, milestoneLabel, type BadgeTier, type PlayerBadgeFields } from "@/game/badges";
import { cn } from "@/lib/utils";
import { useT } from "@/i18n";

const CHIP =
  "inline-flex h-5 shrink-0 select-none items-center gap-0.5 whitespace-nowrap rounded-full border px-1.5 text-[11px] font-semibold leading-none tabular-nums";

const TIER: Record<BadgeTier, { icon: LucideIcon; className: string }> = {
  0: { icon: Medal, className: "border-border bg-surface-raised text-text" },
  1: { icon: Award, className: "border-sky-500/60 bg-sky-500/15 text-sky-700 dark:text-sky-300" },
  2: { icon: Trophy, className: "border-amber-500/70 bg-amber-400/20 text-amber-800 dark:text-amber-300" },
  3: {
    icon: Gem,
    className:
      "border-transparent bg-gradient-to-r from-fuchsia-600 via-violet-600 to-indigo-600 text-white shadow-[0_0_8px_rgb(167_139_250/0.7)]",
  },
};

interface PlayerBadgesProps extends PlayerBadgeFields {
  /** In a tight row the top painter badge is the crown alone, and on a phone the milestone is its icon alone. */
  compact?: boolean;
  className?: string;
}

export function PlayerBadges({ milestone, topPainter, compact = false, className }: PlayerBadgesProps) {
  const t = useT();
  if (!milestone && !topPainter) return null;
  const tier = milestone ? TIER[badgeTier(milestone)] : null;
  const milestoneText = milestone ? t("badge.milestone", { count: milestone.toLocaleString() }) : "";
  return (
    <span className={cn("inline-flex shrink-0 items-center gap-1 align-middle", className)}>
      {topPainter ? (
        <span
          className={cn(
            CHIP,
            "border-transparent bg-gradient-to-r from-amber-300 to-orange-400 text-black shadow-[0_0_8px_rgb(251_191_36/0.8)]",
            compact && "max-sm:px-1",
          )}
          title={compact ? t("badge.top") : undefined}
        >
          <Crown className="size-3" aria-hidden />
          <span className={cn(compact && "max-sm:sr-only")}>{t("badge.top")}</span>
        </span>
      ) : null}
      {milestone && tier ? (
        <span className={cn(CHIP, tier.className, compact && "max-sm:px-1")} title={milestoneText}>
          <tier.icon className="size-3" aria-hidden />
          <span aria-hidden className={cn(compact && "max-sm:hidden")}>
            {milestoneLabel(milestone)}
          </span>
          <span className="sr-only">{milestoneText}</span>
        </span>
      ) : null}
    </span>
  );
}
