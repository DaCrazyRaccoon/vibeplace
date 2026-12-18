/**
 * The achievements of a profile: one card per kind with the tier reached.
 * A locked kind is greyed and says what it needs; the owner also sees the
 * way to the next tier.
 */
import { Brush, CalendarDays, Coins, Flame, Globe2, Lock, PartyPopper, Puzzle, Trophy, Users, Award, type LucideIcon, Palette, Droplet, HandHeart } from "lucide-react";
import type { AchievementView } from "@/api/types";
import { en, useT, type TranslationKey } from "@/i18n";
import { cn } from "@/lib/utils";

const ICONS: Record<string, LucideIcon> = {
  pixels: Brush,
  streak: Flame,
  days: CalendarDays,
  regions: Globe2,
  events: PartyPopper,
  "event-wins": Trophy,
  donations: Coins,
  friends: Users,
  templates: Puzzle,
  colors: Palette,
  "color-master": Droplet,
  kudos: HandHeart,
};

/** Tier 1 to 5: bronze, silver, gold, platinum, diamond. */
const TIER_STYLE = [
  "border-border bg-surface-sunken text-text-muted",
  "border-orange-700/60 bg-orange-700/15 text-orange-800 dark:text-orange-300",
  "border-slate-400 bg-slate-400/20 text-slate-700 dark:text-slate-200",
  "border-amber-500/70 bg-amber-400/20 text-amber-800 dark:text-amber-300",
  "border-cyan-500/60 bg-cyan-500/15 text-cyan-800 dark:text-cyan-300",
  "border-violet-600 bg-violet-600 text-white",
] as const;

const known = (key: string): key is TranslationKey => Object.hasOwn(en, key);

export function AchievementsGrid({ achievements, own }: { achievements: AchievementView[]; own: boolean }) {
  const t = useT();
  return (
    <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
      {achievements.map((item) => {
        const Icon = ICONS[item.code] ?? Award;
        const nameKey = `ach.name.${item.code}`;
        const needKey = `ach.need.${item.code}`;
        const name = known(nameKey) ? t(nameKey) : item.code;
        const locked = item.tier <= 0;
        const top = item.tier >= item.tiers.length;
        const next = top ? null : item.tiers[item.tier]!;
        const need = next == null ? "" : known(needKey) ? t(needKey, { count: next === 1 ? 1 : next.toLocaleString() }) : next.toLocaleString();
        const tierKey = `ach.tier.${Math.min(item.tier, 5)}`;
        const tierName = locked ? t("ach.locked") : known(tierKey) ? t(tierKey) : String(item.tier);
        const progress = item.progress;
        return (
          <li
            key={item.code}
            className={cn(
              "flex min-w-0 items-start gap-3 rounded-lg border border-border bg-surface-raised p-3",
              locked && "opacity-70",
            )}
          >
            <span
              className={cn(
                "flex size-10 shrink-0 items-center justify-center rounded-full border",
                TIER_STYLE[Math.min(Math.max(item.tier, 0), 5)],
              )}
              aria-hidden
            >
              {locked ? <Lock className="size-4" /> : <Icon className="size-5" />}
            </span>
            <div className="min-w-0 flex-1 space-y-1">
              <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm font-medium">
                <span className="min-w-0 break-words">{name}</span>
                <span
                  className={cn(
                    "inline-flex h-5 shrink-0 items-center rounded-full border px-1.5 text-[11px] font-semibold leading-none",
                    TIER_STYLE[Math.min(Math.max(item.tier, 0), 5)],
                  )}
                >
                  {tierName}
                </span>
              </p>
              {top ? (
                <p className="text-xs text-text-muted">{t("ach.top")}</p>
              ) : locked ? (
                <p className="break-words text-xs text-text-muted">{need}</p>
              ) : own ? (
                <p className="break-words text-xs text-text-muted">{t("ach.next", { need })}</p>
              ) : null}
              {own && progress != null && next != null ? (
                <div className="space-y-0.5">
                  <div
                    className="h-1.5 overflow-hidden rounded-full bg-surface-sunken"
                    role="progressbar"
                    aria-valuemin={0}
                    aria-valuemax={next}
                    aria-valuenow={Math.min(progress, next)}
                    aria-label={t("ach.progress", { name })}
                  >
                    <div className="h-full rounded-full bg-primary" style={{ width: `${Math.min(100, (progress / next) * 100)}%` }} />
                  </div>
                  <p className="text-xs tabular-nums text-text-muted">
                    {progress.toLocaleString()} / {next.toLocaleString()}
                  </p>
                </div>
              ) : null}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
