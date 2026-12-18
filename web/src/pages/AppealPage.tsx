/**
 * `/appeal` — suspension status + on-site appeal.
 *
 * Suspended players submit their appeal HERE (no external channels): the
 * backend exposes eligibility (ONE appeal per suspension — a rejection is
 * final for that ban, and only one pending appeal at a time), submission,
 * and the player's own appeal history. Staff resolve appeals at
 * /moderation/appeals; the decision arrives as an in-app notification,
 * and an approval lifts the suspension live (SSE → /me refetch) — this
 * page flips to "good standing" without a reload.
 */
import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router";
import { toast } from "sonner";
import { CheckCircle2, Hourglass, ShieldAlert } from "lucide-react";
import { StatusScreen } from "@/components/StatusScreen";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { StatusBadge } from "@/components/ui/status-badge";
import { LoadingState } from "@/components/ui/state";
import { useAuthStore, useAuthReady } from "@/stores/auth";
import { onLive } from "@/lib/live";
import { api, ApiError } from "@/api";
import {
  BAN_REASON_MESSAGES,
  type Appeal,
  type AppealEligibility,
  type BanReason,
} from "@/api/types";
import { useT } from "@/i18n";

const MIN_LENGTH = 10;
const MAX_LENGTH = 2000;
/** setTimeout cannot wait longer than this (about 24.8 days). */
const MAX_TIMER_MS = 2 ** 31 - 1;

export default function AppealPage() {
  const t = useT();
  const ready = useAuthReady();
  const user = useAuthStore((s) => s.user);
  const [eligibility, setEligibility] = useState<AppealEligibility | null>(null);
  /** True once the first eligibility answer (or its failure) arrived (audit B-72). */
  const [eligibilityReady, setEligibilityReady] = useState(false);
  const [appeals, setAppeals] = useState<Appeal[] | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  // Re-checked when a timeout ends on screen, so the form does not stay
  // for an appeal the server would refuse (audit B-72).
  const [now, setNow] = useState(() => Date.now());
  const timeoutUntil = user?.timeoutUntil ?? null;

  useEffect(() => {
    if (timeoutUntil == null) return;
    const left = new Date(timeoutUntil).getTime() - Date.now();
    if (!(left > 0)) return;
    const timer = window.setTimeout(() => setNow(Date.now()), Math.min(left + 50, MAX_TIMER_MS));
    return () => window.clearTimeout(timer);
  }, [timeoutUntil, now]);

  const timedOut = timeoutUntil != null && new Date(timeoutUntil).getTime() > now;
  const suspended = !!user && (user.banned || timedOut);

  const load = useCallback(() => {
    if (!suspended) return;
    api
      .getMyAppealEligibility()
      .then(setEligibility)
      .catch(() => setEligibility(null))
      .finally(() => setEligibilityReady(true));
    api.getMyAppeals().then(setAppeals).catch(() => setAppeals([]));
  }, [suspended]);

  useEffect(() => {
    load();
    // The decision notification and the suspension change both stream in
    // live — refresh the history/eligibility the moment either lands.
    const offNotification = onLive("notification", load);
    const offSuspension = onLive("suspension", load);
    return () => {
      offNotification();
      offSuspension();
    };
  }, [load]);

  if (!ready) {
    return (
      <div className="flex min-h-[60dvh] items-center justify-center">
        <LoadingState label={t("appeal.title")} />
      </div>
    );
  }

  if (!user) {
    return (
      <StatusScreen
        className="min-h-[60dvh] justify-center"
        title={t("appeal.title")}
        body={t("appeal.signedOut")}
        action={
          <Button asChild>
            <Link to="/login">{t("common.signIn")}</Link>
          </Button>
        }
      />
    );
  }

  if (!suspended) {
    return (
      <StatusScreen
        className="min-h-[60dvh] justify-center"
        tone="success"
        icon={<CheckCircle2 className="size-7" aria-hidden />}
        title={t("appeal.goodStanding.title")}
        body={t("appeal.goodStanding.body")}
        action={
          <Button asChild>
            <Link to="/">{t("common.backToMap")}</Link>
          </Button>
        }
      />
    );
  }

  const reason =
    BAN_REASON_MESSAGES[(user.suspensionReason ?? "other") as BanReason] ??
    BAN_REASON_MESSAGES.other;
  const pending = appeals?.some((a) => a.status === "pending") ?? false;

  const submit = () => {
    const text = message.trim();
    if (text.length < MIN_LENGTH) {
      toast.error(t("appeal.form.tooShort", { min: MIN_LENGTH }));
      return;
    }
    setBusy(true);
    api
      .submitAppeal(text)
      .then(() => {
        toast.success(t("appeal.form.submitted"));
        setMessage("");
        load();
      })
      .catch((e: unknown) =>
        toast.error(e instanceof ApiError ? e.message : t("common.error.title")),
      )
      .finally(() => setBusy(false));
  };

  return (
    <div className="mx-auto flex max-w-lg flex-col gap-5 py-6">
      <StatusScreen
        className="gap-3"
        tone="warning"
        icon={<ShieldAlert className="size-7" aria-hidden />}
        title={t("appeal.title")}
        // The two lines use the full card width (no `max-w-md` body), so
        // they go in the content slot below the title.
        action={
          <>
            <p className="text-text-muted">
              {user.banned
                ? t("appeal.suspended.ban")
                : t("appeal.suspended.timeout", {
                    until: new Date(user.timeoutUntil as string).toLocaleString(),
                  })}
            </p>
            <p className="font-medium">{t("appeal.suspended.reason", { reason })}</p>
          </>
        }
      />

      {!eligibilityReady || appeals === null ? (
        // No form that flips to "not eligible" or "pending" a moment later (audit B-72).
        <LoadingState className="min-h-32" />
      ) : pending ? (
        <Card>
          <CardContent className="flex items-center gap-3 pt-6">
            <Hourglass className="size-5 shrink-0 text-warning" aria-hidden />
            <p className="text-sm text-text-muted">{t("appeal.pending.body")}</p>
          </CardContent>
        </Card>
      ) : eligibility && !eligibility.canAppeal ? (
        <Card>
          <CardContent className="pt-6">
            <p className="text-sm text-text-muted">
              {eligibility.reason ?? t("appeal.notEligible.body")}
            </p>
          </CardContent>
        </Card>
      ) : (
        <Card>
          <CardContent className="flex flex-col gap-3 pt-6">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="appeal-message">{t("appeal.form.label")}</Label>
              <Textarea
                id="appeal-message"
                rows={6}
                maxLength={MAX_LENGTH}
                value={message}
                placeholder={t("appeal.form.placeholder")}
                onChange={(e) => setMessage(e.target.value)}
              />
              <p className="text-right text-xs text-text-muted">
                {message.trim().length}/{MAX_LENGTH}
              </p>
            </div>
            <Button disabled={busy || message.trim().length < MIN_LENGTH} onClick={submit}>
              {t("appeal.form.submit")}
            </Button>
          </CardContent>
        </Card>
      )}

      {appeals && appeals.length > 0 ? (
        <div className="flex flex-col gap-2">
          <h2 className="text-sm font-semibold text-text-muted">{t("appeal.history.title")}</h2>
          {appeals.map((appeal) => (
            <Card key={appeal.id}>
              <CardContent className="flex flex-col gap-2 pt-4">
                <div className="flex flex-wrap items-center gap-2">
                  <StatusBadge
                    kind={
                      appeal.status === "approved"
                        ? "success"
                        : appeal.status === "rejected"
                          ? "danger"
                          : "warning"
                    }
                  >
                    {t(`appeal.status.${appeal.status}`)}
                  </StatusBadge>
                  <span className="ml-auto text-xs text-text-muted">
                    {new Date(appeal.createdAt).toLocaleString()}
                  </span>
                </div>
                <p className="whitespace-pre-line rounded-lg bg-surface-sunken px-3 py-2 text-sm [overflow-wrap:anywhere]">
                  {appeal.message}
                </p>
                {appeal.status !== "pending" && appeal.reviewedAt ? (
                  <p className="text-xs text-text-muted">
                    {t("appeal.history.reviewed", { date: new Date(appeal.reviewedAt).toLocaleString() })}
                  </p>
                ) : null}
                {appeal.reviewNote ? (
                  <p className="text-sm text-text-muted">
                    {t("appeal.history.note", { note: appeal.reviewNote })}
                  </p>
                ) : null}
              </CardContent>
            </Card>
          ))}
        </div>
      ) : null}
    </div>
  );
}
