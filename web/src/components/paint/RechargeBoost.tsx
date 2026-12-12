/**
 * The chip beside the charges while they come back faster than the
 * account's own interval (quiet-server and streak boosts, config/cooldown.ts
 * on the server). It opens a short explanation.
 */
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useT } from "@/i18n";
import { rechargeBoostView } from "@/lib/recharge-boost";
import { useAuthStore } from "@/stores/auth";

export function RechargeBoost() {
  const t = useT();
  const charges = useAuthStore((s) => s.user?.charges);
  const view = rechargeBoostView(charges);
  if (!view) return null;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-testid="recharge-boost"
          aria-label={t("paint.boost.aria", { factor: view.factor })}
          className="relative touch-manipulation select-none rounded-full after:absolute after:-inset-2.5 after:content-[''] bg-success/15 px-1.5 text-xs font-semibold tabular-nums leading-5 text-success transition-colors hover:bg-success/25 data-[state=open]:bg-success/25"
        >
          {t("paint.boost.chip", { factor: view.factor })}
        </button>
      </PopoverTrigger>
      <PopoverContent side="top" align="center" sideOffset={10} className="w-64 space-y-2 p-3 text-sm">
        <p className="font-semibold">{t("paint.boost.title")}</p>
        <p className="text-text-muted">{t("paint.boost.rate", { now: view.nowSeconds, base: view.baseSeconds })}</p>
        {view.reasons.length > 0 ? (
          <ul className="space-y-1">
            {view.reasons.map((reason) => (
              <li key={reason.kind} className="flex items-baseline justify-between gap-3">
                <span>{reason.kind === "quiet" ? t("paint.boost.quiet") : t("paint.boost.streak", { days: reason.days ?? 0 })}</span>
                <span className="shrink-0 tabular-nums text-success">{t("paint.boost.off", { percent: reason.percent })}</span>
              </li>
            ))}
          </ul>
        ) : null}
        {view.streakRule ? <p className="text-xs text-text-muted">{t("paint.boost.streakRule", view.streakRule)}</p> : null}
      </PopoverContent>
    </Popover>
  );
}
