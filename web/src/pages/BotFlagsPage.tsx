/**
 * `/moderation/bot-flags` — the staff bot review queue (moderator+).
 * The backend's automatic checks (routes/antibot.ts) flag accounts with a
 * machine rhythm, the probe-then-paint pattern, account rings or signup
 * farms. A flag never punishes by itself: the account only has to pass a
 * human check before painting. Staff look at the account here, punish it
 * with the usual profile tools, then mark the flag handled, or clear it.
 */
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { toast } from "sonner";
import { ArrowLeft, Bot, Check, MapPin, ShieldX, UserRoundSearch } from "lucide-react";
import { api, ApiError } from "@/api";
import type { BotFlag, BotFlagList, BotFlagStatus } from "@/api/types";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Pager } from "@/components/ui/pager";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { StatusBadge, type StatusKind } from "@/components/ui/status-badge";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/state";
import { UserProfileModeration } from "@/components/staff/UserProfileModeration";
import { useT, type TFunction } from "@/i18n";
import { groupBotFlags, groupSuspects } from "@/lib/bot-flag-groups";
import { mapPath } from "@/lib/social-links";
import { debounce, LIVE_REFETCH_DEBOUNCE_MS } from "@/lib/debounce";
import { onLive } from "@/lib/live";
import { useLatestRequest } from "@/lib/use-latest-request";

type Filter = BotFlagStatus | "all";

const STATUS_KIND: Record<BotFlagStatus, StatusKind> = { open: "pending", cleared: "success", actioned: "danger" };

function num(details: Record<string, unknown> | null, key: string): string {
  const value = details?.[key];
  return typeof value === "number" ? value.toLocaleString() : "?";
}

/** One sentence that says what the check saw. */
function explain(flag: BotFlag, t: TFunction): string {
  const d = flag.details;
  switch (flag.kind) {
    case "cadence":
      return t("antibot.flags.explain.cadence", {
        requests: num(d, "requests"),
        seconds: num(d, "windowSeconds"),
        gap: num(d, "medianGapMs"),
        share: typeof d?.["sameSizeShare"] === "number" ? Math.round((d["sameSizeShare"] as number) * 100) : "?",
        size: num(d, "commonSize"),
      });
    case "probe":
      return t("antibot.flags.explain.probe", { count: num(d, "probesToday") });
    case "ring":
      return t("antibot.flags.explain.ring", { handoffs: num(d, "handoffs") });
    case "farm":
      return t("antibot.flags.explain.farm", {
        source: d?.["sameSignup"] === "device" ? "device" : "connection",
      });
  }
}

export default function BotFlagsPage() {
  const t = useT();
  const [filter, setFilter] = useState<Filter>("open");
  const [page, setPage] = useState(1);
  const [list, setList] = useState<BotFlagList | null>(null);
  const [failed, setFailed] = useState(false);
  // null until the count answers, so the "off" note and the list arrive together.
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [notes, setNotes] = useState<Record<number, string>>({});
  const [busyId, setBusyId] = useState<number | null>(null);
  const [inspect, setInspect] = useState<number | null>(null);

  const latest = useLatestRequest();
  const load = useCallback(() => {
    latest.run(
      api.getBotFlags(filter, page),
      (rows) => {
        setList(rows);
        setFailed(false);
      },
      () => setFailed(true),
    );
  }, [filter, page, latest]);

  useEffect(() => {
    load();
  }, [load]);
  useEffect(() => {
    void api
      .getBotFlagCount()
      .then((count) => setEnabled(count.enabled))
      .catch(() => {
        // The list shows its own error.
        setEnabled(true);
      });
  }, []);
  // New flags appear without a reload; a burst refetches once.
  useEffect(() => {
    const refetch = debounce(load, LIVE_REFETCH_DEBOUNCE_MS);
    const off = onLive("botflag", refetch);
    return () => {
      off();
      refetch.cancel();
    };
  }, [load]);

  const resolve = (flag: BotFlag, status: "cleared" | "actioned") => {
    setBusyId(flag.id);
    api
      .resolveBotFlag(flag.id, status, notes[flag.id]?.trim() || undefined)
      .then(() => {
        toast.success(t(status === "cleared" ? "antibot.flags.cleared" : "antibot.flags.actioned"));
        load();
      })
      .catch((e: unknown) => toast.error(e instanceof ApiError ? e.message : t("common.error.title")))
      .finally(() => setBusyId(null));
  };

  const totalPages = list ? Math.max(1, Math.ceil(list.total / list.limit)) : 1;

  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-6">
      <div className="flex flex-wrap items-center gap-3">
        <Button asChild variant="ghost" size="icon" aria-label={t("common.back")}>
          <Link to="/moderation">
            <ArrowLeft className="size-4" aria-hidden />
          </Link>
        </Button>
        <h1 className="flex items-center gap-2 text-2xl font-semibold">
          <Bot className="size-6 text-primary" aria-hidden />
          {t("antibot.flags.title")}
        </h1>
      </div>
      <p className="text-sm text-text-muted">{t("antibot.flags.subtitle")}</p>

      <Card>
        <CardContent className="flex flex-wrap items-end gap-4">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="botflag-status">{t("tickets.filter.status")}</Label>
            <Select
              value={filter}
              onValueChange={(value) => {
                setFilter(value as Filter);
                setPage(1);
              }}
            >
              <SelectTrigger id="botflag-status" className="w-40">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(["open", "cleared", "actioned", "all"] as const).map((status) => (
                  <SelectItem key={status} value={status}>
                    {t(`antibot.flags.status.${status}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </CardContent>
      </Card>

      {/* Shown with the list: on its own it arrived late and pushed rows down. */}
      {enabled === false && list !== null ? (
        <p className="rounded-lg bg-warning-bg px-3 py-2 text-sm">{t("antibot.flags.off")}</p>
      ) : null}

      {failed ? (
        <ErrorState onRetry={load} />
      ) : list === null || enabled === null ? (
        <LoadingState />
      ) : list.flags.length === 0 ? (
        <EmptyState title={t("antibot.flags.empty")} />
      ) : (
        <div className="flex flex-col gap-3">
          {groupBotFlags(list.flags).map((group) => (
            <FlagGroup key={group[0]!.id} group={group}>
              {group.map((flag) => (
            <Card key={flag.id} data-testid="bot-flag">
              <CardContent className="flex flex-col gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-base font-semibold">{flag.user.name}</span>
                  <StatusBadge kind="info">{t(`antibot.flags.kind.${flag.kind}`)}</StatusBadge>
                  <StatusBadge kind={STATUS_KIND[flag.status]}>{t(`antibot.flags.status.${flag.status}`)}</StatusBadge>
                  {flag.user.banned ? <StatusBadge kind="banned">{t("common.banned")}</StatusBadge> : null}
                  {flag.user.timedOut ? <StatusBadge kind="timeout">{t("common.timedOut")}</StatusBadge> : null}
                  <span className="ml-auto text-xs text-text-muted">{new Date(flag.updatedAt).toLocaleString()}</span>
                </div>
                <p className="text-xs text-text-muted">
                  {t("antibot.flags.account", {
                    id: flag.user.id,
                    pixels: (flag.user.pixelsPainted ?? 0).toLocaleString(),
                    date: flag.user.createdAt ? new Date(flag.user.createdAt).toLocaleDateString() : "?",
                  })}
                  {" · "}
                  {t("antibot.flags.hits", { count: flag.hits })}
                </p>
                <p className="text-sm">{explain(flag, t)}</p>
                {flag.partners.length > 0 ? (
                  <p className="text-sm">
                    <span className="text-text-muted">{t("antibot.flags.partners")}: </span>
                    {flag.partners
                      .filter((partner): partner is { id: number; name: string } => partner !== null)
                      .map((partner) => `${partner.name} (#${partner.id})`)
                      .join(", ")}
                  </p>
                ) : null}

                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    className="max-sm:h-11"
                    onClick={() => setInspect(inspect === flag.user.id ? null : flag.user.id)}
                  >
                    <UserRoundSearch className="mr-2 size-4" aria-hidden />
                    {t("antibot.flags.lookup")}
                  </Button>
                  {flag.location ? (
                    <Button asChild variant="outline" size="sm" className="max-sm:h-11">
                      <Link to={mapPath(flag.location.latitude, flag.location.longitude)} data-testid="bot-flag-location">
                        <MapPin className="mr-2 size-4" aria-hidden />
                        {t("antibot.flags.location")}
                      </Link>
                    </Button>
                  ) : null}
                </div>
                {inspect === flag.user.id ? <UserProfileModeration key={flag.user.id} userId={flag.user.id} /> : null}

                {flag.status === "open" ? (
                  <div className="flex flex-col gap-2 border-t border-border pt-3">
                    <Label htmlFor={`botflag-note-${flag.id}`}>{t("antibot.flags.note")}</Label>
                    <Textarea
                      id={`botflag-note-${flag.id}`}
                      maxLength={500}
                      rows={2}
                      value={notes[flag.id] ?? ""}
                      onChange={(event) => setNotes((all) => ({ ...all, [flag.id]: event.target.value }))}
                    />
                    <div className="flex flex-wrap gap-2">
                      <Button size="sm" variant="outline" className="max-sm:h-11" disabled={busyId === flag.id} onClick={() => resolve(flag, "cleared")}>
                        <Check className="mr-2 size-4" aria-hidden />
                        {t("antibot.flags.clear")}
                      </Button>
                      <Button size="sm" variant="destructive" className="max-sm:h-11" disabled={busyId === flag.id} onClick={() => resolve(flag, "actioned")}>
                        <ShieldX className="mr-2 size-4" aria-hidden />
                        {t("antibot.flags.action")}
                      </Button>
                    </div>
                  </div>
                ) : (
                  <p className="text-xs text-text-muted">
                    {t("antibot.flags.resolvedBy", {
                      status: t(`antibot.flags.status.${flag.status}`),
                      name: flag.resolvedBy?.name ?? "?",
                    })}
                    {flag.resolvedAt ? ` · ${new Date(flag.resolvedAt).toLocaleString()}` : ""}
                    {flag.note ? ` · “${flag.note}”` : ""}
                  </p>
                )}
              </CardContent>
            </Card>
              ))}
            </FlagGroup>
          ))}
          {totalPages > 1 ? <Pager page={page} totalPages={totalPages} onPageChange={setPage} /> : null}
        </div>
      )}
    </div>
  );
}

/** Flags on linked accounts sit in one frame that names the suspects; a lone flag has no frame. */
function FlagGroup({ group, children }: { group: BotFlag[]; children: ReactNode }) {
  const t = useT();
  if (group.length < 2) return <>{children}</>;
  const suspects = groupSuspects(group);
  return (
    <section
      data-testid="bot-flag-group"
      aria-label={t("antibot.flags.group", { count: suspects.length })}
      className="flex flex-col gap-3 rounded-xl border border-border bg-surface-sunken p-3"
    >
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-sm font-semibold">
          {suspects.length > 1 ? t("antibot.flags.group", { count: suspects.length }) : t("antibot.flags.groupOne")}
        </h2>
        {suspects.map((suspect) => (
          <span key={suspect.id} className="max-w-48 truncate rounded-full border border-border bg-surface-raised px-2 py-0.5 text-xs">
            {suspect.name}
          </span>
        ))}
        <span className="ml-auto text-xs tabular-nums text-text-muted">{t("antibot.flags.groupFlags", { count: group.length })}</span>
      </div>
      {children}
    </section>
  );
}
