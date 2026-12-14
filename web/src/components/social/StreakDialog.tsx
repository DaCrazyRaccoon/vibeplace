/**
 * The daily streak: a chip (flame and number) and the dialog it opens, with
 * the seven day ladder, today's state and the claim. The day changes at
 * midnight UTC; the dialog says when that is on the player's own clock.
 */
import { useState } from "react";
import { toast } from "sonner";
import { Check, Flame } from "lucide-react";
import { api, ApiError, type StreakView } from "@/api";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useT } from "@/i18n";
import { cn } from "@/lib/utils";
import { useAuthStore } from "@/stores/auth";
import { useSocialUi } from "@/stores/social-ui";

/** Flame and number; the words are for screen readers. */
export function StreakChip({ streak, className }: { streak: StreakView; className?: string }) {
  const t = useT();
  const waiting = streak.paintedToday && !streak.claimedToday;
  return (
    <span
      className={cn(
        "inline-flex h-5 shrink-0 items-center gap-0.5 rounded-full border px-1.5 text-[11px] font-semibold leading-none tabular-nums",
        streak.current > 0 ? "border-orange-500/60 bg-orange-500/15 text-orange-700 dark:text-orange-300" : "border-border bg-surface-sunken text-text-muted",
        className,
      )}
    >
      <Flame className="size-3" aria-hidden />
      <span aria-hidden>{streak.current}</span>
      <span className="sr-only">{t("streak.chip", { count: streak.current })}</span>
      {waiting ? (
        <>
          <span className="ml-0.5 size-1.5 rounded-full bg-danger" aria-hidden />
          <span className="sr-only">{t("streak.chip.claim")}</span>
        </>
      ) : null}
    </span>
  );
}

/** "19:00" on the player's clock. */
function localTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "-";
  return date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}

function StreakBody({ streak }: { streak: StreakView }) {
  const t = useT();
  const patchUser = useAuthStore((s) => s.patchUser);
  const [busy, setBusy] = useState(false);
  const steps = streak.rewards.length;
  // The step of today: the streak once today counts, the next one before the first pixel.
  const todayStep = Math.min(streak.paintedToday ? Math.max(streak.current, 1) : streak.current + 1, steps);
  const doneSteps = streak.claimedToday ? todayStep : todayStep - 1;

  const claim = () => {
    setBusy(true);
    api
      .claimStreak()
      .then((result) => {
        patchUser({ droplets: result.droplets, streak: result.streak });
        toast.success(t("streak.claimed", { count: result.reward.toLocaleString() }));
      })
      .catch((e: unknown) => toast.error(e instanceof ApiError ? e.message : t("common.error.title")))
      .finally(() => setBusy(false));
  };

  return (
    <div className="space-y-4">
      <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="text-3xl font-semibold tabular-nums">{t("streak.days", { count: streak.current })}</span>
        <span className="text-sm text-text-muted">{t("streak.best", { count: streak.best })}</span>
      </p>
      <ol className="grid grid-cols-7 gap-1" aria-label={t("streak.ladder")}>
        {streak.rewards.map((reward, i) => {
          const step = i + 1;
          const done = step <= doneSteps;
          const today = step === todayStep;
          return (
            <li
              key={step}
              aria-current={today ? "step" : undefined}
              className={cn(
                "flex min-w-0 flex-col items-center gap-0.5 rounded-md border py-1.5 text-center",
                done ? "border-success/50 bg-success-bg text-success" : "border-border bg-surface-sunken",
                today && !done && "border-primary ring-2 ring-primary/30",
              )}
            >
              <span className="whitespace-nowrap text-[11px] text-text-muted">
                {step === steps ? t("streak.dayLast", { day: step }) : t("streak.day", { day: step })}
              </span>
              <span className="text-xs font-semibold tabular-nums">{reward}</span>
              {done ? <Check className="size-3.5" aria-hidden /> : <span className="size-3.5" aria-hidden />}
              <span className="sr-only">{t(done ? "streak.step.done" : today ? "streak.step.today" : "streak.step.open")}</span>
            </li>
          );
        })}
      </ol>
      <p className="text-xs text-text-muted">{t("streak.rewardsUnit")}</p>
      <div className="space-y-2 rounded-lg border border-border bg-surface-sunken p-3">
        <p className="text-sm font-medium" role="status">
          {streak.claimedToday
            ? t("streak.today.claimed", { count: streak.nextReward.toLocaleString() })
            : streak.paintedToday
              ? t("streak.today.ready", { count: streak.nextReward.toLocaleString() })
              : t("streak.today.paint", { count: streak.nextReward.toLocaleString() })}
        </p>
        <p className="text-xs text-text-muted">{t("streak.resets", { time: localTime(streak.resetsAt) })}</p>
        <Button
          className="w-full touch-manipulation select-none max-sm:h-11"
          disabled={busy || !streak.paintedToday || streak.claimedToday}
          onClick={claim}
        >
          {t("streak.claim")}
        </Button>
      </div>
    </div>
  );
}

export function StreakDialog() {
  const t = useT();
  const open = useSocialUi((s) => s.streakOpen);
  const setOpen = useSocialUi((s) => s.setStreakOpen);
  const streak = useAuthStore((s) => s.user?.streak);
  return (
    <Dialog open={open && !!streak} onOpenChange={setOpen}>
      <DialogContent className="max-h-[85dvh] max-w-sm overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t("streak.title")}</DialogTitle>
          <DialogDescription>{t("streak.description")}</DialogDescription>
        </DialogHeader>
        {streak ? <StreakBody streak={streak} /> : null}
      </DialogContent>
    </Dialog>
  );
}
