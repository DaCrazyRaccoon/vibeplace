/**
 * Group F: the "Link your account" card of the account page (id "link", the
 * target of /account#link). It says whether the account is linked and by
 * which of the ways this server offers. Where the server has the link form
 * (a server without email or Discord), the questions are answered here and
 * staff decide; the card then shows Pending review, Approved or Declined.
 * Server contract: GET /me (linked, linkMethods, linkForm, paintRequiresLink),
 * GET and POST /me/link-form.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { useLocation } from "react-router";
import { toast } from "sonner";
import { CheckCircle2, Circle, Link2 } from "lucide-react";
import { api, ApiError } from "@/api";
import type { MeProfile } from "@/api/types";
import type { LinkFormStatus, LinkFormView } from "@/api/types-link";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { ErrorState } from "@/components/ui/state";
import { StatusBadge, type StatusKind } from "@/components/ui/status-badge";
import { Textarea } from "@/components/ui/textarea";
import { useT } from "@/i18n";
import { formatDateTime } from "@/lib/format-time";
import { useSiteConfig } from "@/lib/site-config";
import { useLatestRequest } from "@/lib/use-latest-request";
import { useAuthStore } from "@/stores/auth";

const FORM_STATE: Record<"pending" | "approved" | "declined", { kind: StatusKind; key: "linking.state.pending" | "linking.state.approved" | "linking.state.declined" }> = {
  pending: { kind: "pending", key: "linking.state.pending" },
  approved: { kind: "success", key: "linking.state.approved" },
  declined: { kind: "danger", key: "linking.state.declined" },
};

/**
 * What the part under the list looked like on the last visit: how many
 * questions, and how tall it was in this status at this window width. The
 * placeholder takes that shape, so the cards below do not move.
 */
const SHAPE_KEY = "openplace:link-form:shape";
interface DetailShape {
  questions: number;
  status?: LinkFormStatus;
  width?: number;
  height?: number;
}
function rememberedShape(): DetailShape {
  try {
    const shape = JSON.parse(window.localStorage.getItem(SHAPE_KEY) ?? "null") as Partial<DetailShape> | null;
    const questions = Number(shape?.questions);
    return { ...shape, questions: Number.isInteger(questions) && questions >= 1 && questions <= 5 ? questions : 1 };
  } catch {
    return { questions: 1 };
  }
}
function rememberShape(shape: DetailShape): void {
  try {
    window.localStorage.setItem(SHAPE_KEY, JSON.stringify(shape));
  } catch {
    /* storage blocked */
  }
}

/**
 * Stands in for the part under the list while the form loads, shaped like
 * what the profile's status says will come, so the card keeps its height.
 */
function DetailSkeleton({ status }: { status: LinkFormStatus }) {
  const [shape] = useState(rememberedShape);
  const rows = Array.from({ length: shape.questions }, (_, i) => i);
  const height =
    shape.status === status && shape.width === window.innerWidth && typeof shape.height === "number" ? shape.height : undefined;
  return (
    <div className="flex flex-col gap-3 overflow-hidden border-t border-border pt-4" style={{ height }} aria-hidden>
      {status === "approved" ? (
        <Skeleton className="h-5 w-48 max-w-full" />
      ) : status === "pending" ? (
        <>
          <Skeleton className="h-5 w-full" />
          <div className="flex flex-col gap-2">
            <Skeleton className="h-4 w-40" />
            <Skeleton className="h-5 w-28" />
            {rows.map((i) => (
              <Skeleton key={i} className="h-10 w-full" />
            ))}
          </div>
        </>
      ) : status === "declined" ? (
        <div className="flex flex-col gap-1">
          <Skeleton className="h-5 w-full" />
          <Skeleton className="h-5 w-2/3" />
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          <Skeleton className="h-10 w-full sm:h-5" />
          {rows.map((i) => (
            <div key={i} className="flex flex-col gap-1.5">
              <Skeleton className="h-[19px] w-2/3" />
              <Skeleton className="h-[90px] w-full md:h-[78px]" />
              <Skeleton className="h-4 w-12 self-end" />
            </div>
          ))}
          <Skeleton className="h-9 w-16 max-sm:h-11" />
        </div>
      )}
    </div>
  );
}

function MethodRow({ label, done, children }: { label: string; done: boolean; children?: React.ReactNode }) {
  const t = useT();
  return (
    <li className="flex min-h-9 flex-wrap items-center gap-x-3 gap-y-1 text-sm">
      {done ? (
        <CheckCircle2 className="size-4 shrink-0 text-success" aria-hidden />
      ) : (
        <Circle className="size-4 shrink-0 text-text-muted" aria-hidden />
      )}
      <span className="min-w-0 flex-1 font-medium">{label}</span>
      {children ?? <span className="text-text-muted">{t(done ? "linking.state.done" : "linking.state.open")}</span>}
    </li>
  );
}

export function LinkAccountCard({ user }: { user: MeProfile }) {
  const t = useT();
  const refresh = useAuthStore((s) => s.refresh);
  const siteEmail = useSiteConfig((s) => s.config.email);
  const location = useLocation();
  const anchor = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<LinkFormView | null>(null);
  const [failed, setFailed] = useState(false);
  const [answers, setAnswers] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const latest = useLatestRequest();

  const formEnabled = user.linkForm?.enabled === true;
  const formStatus = user.linkForm?.status ?? "none";

  // The form is read only where the server has one. The profile's status is a
  // dependency: a decision of staff (live signal "link") reads it again.
  const load = useCallback(() => {
    if (!formEnabled) return;
    latest.run(
      api.getLinkForm(),
      (next) => {
        setView(next);
        setFailed(false);
      },
      () => setFailed(true),
    );
  }, [formEnabled, latest]);
  useEffect(() => {
    load();
  }, [load, formStatus]);

  // Remembers the shape of the loaded part for the placeholder of the next visit.
  const detail = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!view || !detail.current) return;
    rememberShape({
      questions: view.questions.length || rememberedShape().questions,
      status: view.status,
      width: window.innerWidth,
      height: detail.current.offsetHeight,
    });
  }, [view]);

  // /account#link opens on this card.
  useEffect(() => {
    if (location.hash === "#link") anchor.current?.scrollIntoView?.({ block: "start" });
  }, [location.hash]);

  // An older server sends none of this: nothing to show.
  if (user.linked === undefined) return null;

  const methods = user.linkMethods ?? { email: false, discord: false, form: false };
  const offered = view?.offered;
  const emailOffered = siteEmail && offered?.email !== false;
  const showForm = formEnabled || methods.form;
  const questions = view?.questions ?? [];
  const max = view?.maxAnswerLength ?? 500;
  const retryAt = view?.retryAt ? new Date(view.retryAt) : null;
  const canSend = formEnabled && !user.linked && view !== null && view.status !== "pending" && retryAt === null;
  const complete = questions.length > 0 && questions.every((_, i) => (answers[i] ?? "").trim().length > 0);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!complete || busy) return;
    setBusy(true);
    api
      .submitLinkForm(questions.map((_, i) => (answers[i] ?? "").trim()))
      .then(async (next) => {
        setView(next);
        setAnswers([]);
        toast.success(t("linking.form.sent"));
        await refresh();
      })
      .catch((e: unknown) => {
        toast.error(e instanceof ApiError ? e.message : t("common.error.title"));
        load();
      })
      .finally(() => setBusy(false));
  };

  const request = view?.request ?? null;
  // Nothing under the list for an account that is linked another way.
  const hasDetail = canSend || (view !== null && view.status !== "none");

  return (
    <div id="link" ref={anchor} className="scroll-mt-20">
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2 text-base">
          <Link2 className="size-4 text-primary" aria-hidden />
          {t("linking.title")}
          {user.linked ? (
            <StatusBadge kind="success">{t("linking.badge.linked")}</StatusBadge>
          ) : (
            <StatusBadge kind="warning">{t("linking.badge.unlinked")}</StatusBadge>
          )}
        </CardTitle>
        <CardDescription>{t(user.paintRequiresLink ? "linking.body.required" : user.socialRequiresLink && !user.linked ? "linking.body.social" : "linking.body")}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {!user.linked && user.heldDroplets ? (
          <p className="text-sm font-medium">{t("linking.held", { count: user.heldDroplets.toLocaleString() })}</p>
        ) : null}
        <ul className="flex flex-col">
          {methods.email || emailOffered ? <MethodRow label={t("linking.method.email")} done={methods.email} /> : null}
          {methods.discord || offered?.discord !== false ? (
            <MethodRow label={t("linking.method.discord")} done={methods.discord} />
          ) : null}
          {showForm ? (
            <MethodRow label={t("linking.method.form")} done={methods.form}>
              {formStatus === "none" ? undefined : (
                <StatusBadge kind={FORM_STATE[formStatus].kind}>{t(FORM_STATE[formStatus].key)}</StatusBadge>
              )}
            </MethodRow>
          ) : null}
        </ul>

        {!formEnabled ? null : failed && view === null ? (
          <ErrorState description={t("linking.loadFailed")} onRetry={load} />
        ) : view === null ? (
          // A linked account without a request gets nothing here: no placeholder either.
          user.linked && formStatus === "none" ? null : <DetailSkeleton status={formStatus} />
        ) : !hasDetail ? null : (
          <div ref={detail} className="flex flex-col gap-3 border-t border-border pt-4">
            {view.status === "approved" ? <p className="text-sm">{t("linking.approved.body")}</p> : null}
            {view.status === "pending" ? <p className="text-sm">{t("linking.pending.body")}</p> : null}
            {view.status === "declined" && request ? (
              <div className="flex flex-col gap-1 text-sm">
                {request.staffNote ? (
                  <p dir="auto" className="[overflow-wrap:anywhere]">{t("linking.declined.note", { note: request.staffNote })}</p>
                ) : null}
                {retryAt ? (
                  <p className="text-text-muted">{t("linking.declined.retry", { date: formatDateTime(retryAt) })}</p>
                ) : null}
              </div>
            ) : null}

            {request && view.status === "pending" ? (
              <div className="flex flex-col gap-2">
                <p className="text-xs text-text-muted">{t("linking.sent", { date: formatDateTime(new Date(request.createdAt)) })}</p>
                <h3 className="text-sm font-medium">{t("linking.answers")}</h3>
                <dl className="flex flex-col gap-2 text-sm">
                  {request.answers.map((row, i) => (
                    <div key={i} className="min-w-0">
                      <dt dir="auto" className="text-text-muted [overflow-wrap:anywhere]">{row.question}</dt>
                      <dd dir="auto" className="whitespace-pre-wrap [overflow-wrap:anywhere]">{row.answer}</dd>
                    </div>
                  ))}
                </dl>
              </div>
            ) : null}

            {canSend ? (
              <form onSubmit={submit} className="flex flex-col gap-3">
                <p className="text-sm text-text-muted">{t("linking.form.intro")}</p>
                {questions.map((question, i) => {
                  const value = answers[i] ?? "";
                  return (
                    <div key={i} className="flex flex-col gap-1.5">
                      <Label htmlFor={`link-answer-${i}`} dir="auto" className="block leading-snug [overflow-wrap:anywhere]">
                        {question}
                      </Label>
                      <Textarea
                        id={`link-answer-${i}`}
                        required
                        rows={3}
                        dir="auto"
                        maxLength={max}
                        value={value}
                        disabled={busy}
                        aria-describedby={`link-answer-${i}-count`}
                        onChange={(e) =>
                          setAnswers((prev) => {
                            const next = questions.map((_, n) => prev[n] ?? "");
                            next[i] = e.target.value;
                            return next;
                          })
                        }
                      />
                      <span id={`link-answer-${i}-count`} className="self-end text-xs tabular-nums text-text-muted">
                        {t("linking.form.counter", { count: value.length, max })}
                      </span>
                    </div>
                  );
                })}
                <Button
                  type="submit"
                  className="touch-manipulation select-none self-start max-sm:h-11"
                  disabled={busy || !complete}
                >
                  {t("linking.form.submit")}
                </Button>
              </form>
            ) : null}
          </div>
        )}
      </CardContent>
    </Card>
    </div>
  );
}
