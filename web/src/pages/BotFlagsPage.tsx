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
import {
  
  Bot,
  MapPin,
  MessageSquare,
  ShieldX,
  UserRoundSearch,
} from "lucide-react";
import { api, ApiError } from "@/api";
import type { BotFlag, BotFlagList, BotFlagStatus } from "@/api/types";
import { StaffBackLink } from "@/components/staff/StaffBackLink";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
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

const STATUS_KIND: Record<BotFlagStatus, StatusKind> = {
  open: "pending",
  cleared: "success",
  timeout: "timeout",
  actioned: "danger",
};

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
        share:
          typeof d?.["sameSizeShare"] === "number"
            ? Math.round((d["sameSizeShare"] as number) * 100)
            : "?",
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

/** The same finding in a few words, for the row; the full sentence is its tooltip. */
function brief(flag: BotFlag, t: TFunction): string {
  const d = flag.details;
  switch (flag.kind) {
    case "cadence":
      return t("antibot.flags.brief.cadence", {
        requests: num(d, "requests"),
        seconds: num(d, "windowSeconds"),
        gap:
          typeof d?.["medianGapMs"] === "number"
            ? ((d["medianGapMs"] as number) / 1000).toFixed(1)
            : "?",
      });
    case "probe":
      return t("antibot.flags.brief.probe", { count: num(d, "probesToday") });
    case "ring":
      return t("antibot.flags.brief.ring", { handoffs: num(d, "handoffs") });
    case "farm":
      return t("antibot.flags.brief.farm", {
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
  /** The flag whose profile moderation is open under its row. */
  const [inspect, setInspect] = useState<number | null>(null);
  /** The flag whose note field is open. */
  const [noteOpen, setNoteOpen] = useState<number | null>(null);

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

  const resolve = (
    flag: BotFlag,
    status: Exclude<BotFlagStatus, "open">,
    record = false,
  ) => {
    setBusyId(flag.id);
    api
      .resolveBotFlag(
        flag.id,
        status,
        notes[flag.id]?.trim() || undefined,
        record,
      )
      .then(() => {
        toast.success(
          t(
            status === "actioned"
              ? "antibot.flags.actioned"
              : status === "timeout"
                ? "antibot.flags.timedOut"
                : record
                  ? "antibot.flags.clearedRecord"
                  : "antibot.flags.cleared",
          ),
        );
        load();
      })
      .catch((e: unknown) =>
        toast.error(
          e instanceof ApiError ? e.message : t("common.error.title"),
        ),
      )
      .finally(() => setBusyId(null));
  };

  /** The flag whose "Confirm bot" waits for a yes: it bans the account. */
  const [confirming, setConfirming] = useState<BotFlag | null>(null);
  /** The flag whose "Time out" waits for a yes. */
  const [timing, setTiming] = useState<BotFlag | null>(null);
  const [timeoutOpen, setTimeoutOpen] = useState(false);
  /** "Ban all" of a group waits for a yes: one open flag per account of the group. */
  const [confirmingAll, setConfirmingAll] = useState<BotFlag[] | null>(null);
  const [banAllOpen, setBanAllOpen] = useState(false);
  const [banningAll, setBanningAll] = useState(false);

  /** Confirms one flag per account, one after the other; the server closes each account's other flags. */
  const banAll = async (flags: BotFlag[]) => {
    setBanningAll(true);
    let banned = 0;
    let problem: string | null = null;
    for (const flag of flags) {
      try {
        await api.resolveBotFlag(
          flag.id,
          "actioned",
          notes[flag.id]?.trim() || undefined,
        );
        banned++;
      } catch (e: unknown) {
        problem = e instanceof ApiError ? e.message : t("common.error.title");
      }
    }
    if (banned > 0)
      toast.success(t("antibot.flags.banAll.done", { count: banned }));
    if (problem) toast.error(problem);
    setBanningAll(false);
    load();
  };
  /** Apart from the flag, so the name stays in the title while the dialog closes. */
  const [confirmOpen, setConfirmOpen] = useState(false);

  const totalPages = list ? Math.max(1, Math.ceil(list.total / list.limit)) : 1;

  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-6">
      <div className="flex flex-wrap items-center gap-3">
        <StaffBackLink />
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
                {(["open", "cleared", "timeout", "actioned", "all"] as const).map(
                  (status) => (
                    <SelectItem key={status} value={status}>
                      {t(`antibot.flags.status.${status}`)}
                    </SelectItem>
                  ),
                )}
              </SelectContent>
            </Select>
          </div>
        </CardContent>
      </Card>

      {/* Shown with the list: on its own it arrived late and pushed rows down. */}
      {enabled === false && list !== null ? (
        <p className="rounded-lg bg-warning-bg px-3 py-2 text-sm">
          {t("antibot.flags.off")}
        </p>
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
            <FlagGroup
              key={group[0]!.id}
              group={group}
              busy={banningAll}
              onBanAll={(flags) => {
                setConfirmingAll(flags);
                setBanAllOpen(true);
              }}
            >
              {group.map((flag) => {
                const inGroup = new Set(group.map((row) => row.user.id));
                // A linked account with a row of its own in this group is not named twice.
                const others = flag.partners.filter(
                  (partner): partner is { id: number; name: string } =>
                    partner !== null && !inGroup.has(partner.id),
                );
                const noteShown = noteOpen === flag.id || !!notes[flag.id];
                return (
                  <li
                    key={flag.id}
                    data-testid="bot-flag"
                    className="flex flex-col gap-2 px-3 py-2.5"
                  >
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                      <div className="min-w-0 flex-1 basis-64">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                          <span className="min-w-0 truncate text-sm font-semibold">
                            {flag.user.name}
                          </span>
                          <StatusBadge kind="info">
                            {t(`antibot.flags.kind.${flag.kind}`)}
                          </StatusBadge>
                          {flag.status === "open" ? null : (
                            <StatusBadge kind={STATUS_KIND[flag.status]}>
                              {t(`antibot.flags.status.${flag.status}`)}
                            </StatusBadge>
                          )}
                          {flag.user.banned ? (
                            <StatusBadge kind="banned">
                              {t("common.banned")}
                            </StatusBadge>
                          ) : null}
                          {flag.user.timedOut ? (
                            <StatusBadge kind="timeout">
                              {t("common.timedOut")}
                            </StatusBadge>
                          ) : null}
                        </div>
                        <p className="text-sm" title={explain(flag, t)}>
                          {brief(flag, t)}
                          {others.length > 0 ? (
                            <span className="text-text-muted">
                              {" · "}
                              {t("antibot.flags.partners")}:{" "}
                              {others
                                .map(
                                  (partner) =>
                                    `${partner.name} (#${partner.id})`,
                                )
                                .join(", ")}
                            </span>
                          ) : null}
                        </p>
                        <p className="text-xs text-text-muted">
                          {t("antibot.flags.account", {
                            id: flag.user.id,
                            pixels: (
                              flag.user.pixelsPainted ?? 0
                            ).toLocaleString(),
                            date: flag.user.createdAt
                              ? new Date(
                                  flag.user.createdAt,
                                ).toLocaleDateString()
                              : "?",
                          })}
                          {" · "}
                          {t("antibot.flags.hits", { count: flag.hits })}
                          {" · "}
                          {new Date(flag.updatedAt).toLocaleString()}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Button
                          variant="outline"
                          size="icon-sm"
                          className="max-sm:size-11"
                          aria-label={t("antibot.flags.lookup")}
                          title={t("antibot.flags.lookup")}
                          aria-expanded={inspect === flag.id}
                          onClick={() =>
                            setInspect(inspect === flag.id ? null : flag.id)
                          }
                        >
                          <UserRoundSearch className="size-4" aria-hidden />
                        </Button>
                        {flag.location ? (
                          <Button
                            asChild
                            variant="outline"
                            size="icon-sm"
                            className="max-sm:size-11"
                          >
                            <Link
                              to={mapPath(
                                flag.location.latitude,
                                flag.location.longitude,
                              )}
                              data-testid="bot-flag-location"
                              aria-label={t("antibot.flags.location")}
                              title={t("antibot.flags.location")}
                            >
                              <MapPin className="size-4" aria-hidden />
                            </Link>
                          </Button>
                        ) : null}
                        {flag.status === "open" ? (
                          <>
                            <Button
                              variant="outline"
                              size="icon-sm"
                              className="max-sm:size-11"
                              aria-label={t("antibot.flags.note")}
                              title={t("antibot.flags.note")}
                              aria-expanded={noteShown}
                              onClick={() =>
                                setNoteOpen(
                                  noteOpen === flag.id ? null : flag.id,
                                )
                              }
                            >
                              <MessageSquare className="size-4" aria-hidden />
                            </Button>
                            <div className="flex flex-wrap gap-1.5 max-sm:grid max-sm:w-full max-sm:grid-cols-2">
                              <Button
                                size="sm"
                                variant="outline"
                                className="max-sm:h-11 max-sm:flex-1"
                                disabled={busyId === flag.id}
                                onClick={() => resolve(flag, "cleared")}
                              >
                                {t("antibot.flags.clear")}
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                className="max-sm:h-11 max-sm:flex-1"
                                title={t("antibot.flags.clearRecord.hint")}
                                disabled={busyId === flag.id}
                                onClick={() => resolve(flag, "cleared", true)}
                              >
                                {t("antibot.flags.clearRecord")}
                              </Button>
                              <Button
                                size="sm"
                                variant="secondary"
                                className="max-sm:h-11 max-sm:flex-1"
                                disabled={busyId === flag.id}
                                onClick={() => {
                                  setTiming(flag);
                                  setTimeoutOpen(true);
                                }}
                              >
                                {t("antibot.flags.timeout")}
                              </Button>
                              <Button
                                size="sm"
                                variant="destructive"
                                className="max-sm:h-11 max-sm:flex-1"
                                disabled={busyId === flag.id}
                                onClick={() => {
                                  setConfirming(flag);
                                  setConfirmOpen(true);
                                }}
                              >
                                {t("antibot.flags.action")}
                              </Button>
                            </div>
                          </>
                        ) : null}
                      </div>
                    </div>
                    {flag.status === "open" ? null : (
                      <p className="text-xs text-text-muted">
                        {t("antibot.flags.resolvedBy", {
                          status: t(`antibot.flags.status.${flag.status}`),
                          name: flag.resolvedBy?.name ?? "?",
                        })}
                        {flag.resolvedAt
                          ? ` · ${new Date(flag.resolvedAt).toLocaleString()}`
                          : ""}
                        {flag.note ? ` · “${flag.note}”` : ""}
                      </p>
                    )}
                    {flag.status === "open" && noteShown ? (
                      <Textarea
                        aria-label={t("antibot.flags.note")}
                        placeholder={t("antibot.flags.note")}
                        maxLength={500}
                        rows={2}
                        value={notes[flag.id] ?? ""}
                        onChange={(event) =>
                          setNotes((all) => ({
                            ...all,
                            [flag.id]: event.target.value,
                          }))
                        }
                      />
                    ) : null}
                    {inspect === flag.id ? (
                      <UserProfileModeration
                        key={flag.user.id}
                        userId={flag.user.id}
                      />
                    ) : null}
                  </li>
                );
              })}
            </FlagGroup>
          ))}
          {totalPages > 1 ? (
            <Pager page={page} totalPages={totalPages} onPageChange={setPage} />
          ) : null}
        </div>
      )}
      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title={t("antibot.flags.confirm.title", {
          name: confirming?.user.name ?? "",
        })}
        description={t("antibot.flags.confirm.body")}
        confirmLabel={t("antibot.flags.confirm.yes")}
        destructive
        onConfirm={() => {
          if (confirming) resolve(confirming, "actioned");
          setConfirmOpen(false);
        }}
      />
      <ConfirmDialog
        open={timeoutOpen}
        onOpenChange={setTimeoutOpen}
        title={t("antibot.flags.timeout.title", {
          name: timing?.user.name ?? "",
        })}
        description={t("antibot.flags.timeout.body")}
        confirmLabel={t("antibot.flags.timeout")}
        destructive
        onConfirm={() => {
          if (timing) resolve(timing, "timeout");
          setTimeoutOpen(false);
        }}
      />
      <ConfirmDialog
        open={banAllOpen}
        onOpenChange={setBanAllOpen}
        title={t("antibot.flags.banAll.title", {
          count: confirmingAll?.length ?? 0,
        })}
        description={
          <>
            <span className="block break-words font-medium text-text">
              {(confirmingAll ?? []).map((flag) => flag.user.name).join(", ")}
            </span>
            {t("antibot.flags.confirm.body")}
          </>
        }
        confirmLabel={t("antibot.flags.banAll.yes")}
        destructive
        onConfirm={() => {
          if (confirmingAll) void banAll(confirmingAll);
          setBanAllOpen(false);
        }}
      />
    </div>
  );
}

/** One card per set of linked accounts, a compact row per flag; the heading shows only when the set has more than one flag. */
function FlagGroup({
  group,
  busy,
  onBanAll,
  children,
}: {
  group: BotFlag[];
  busy: boolean;
  onBanAll: (flags: BotFlag[]) => void;
  children: ReactNode;
}) {
  const t = useT();
  const suspects = groupSuspects(group);
  // One open flag per account that is not banned yet: confirming it bans the account.
  const toBan: BotFlag[] = [];
  for (const flag of group) {
    if (
      flag.status === "open" &&
      !flag.user.banned &&
      !toBan.some((kept) => kept.user.id === flag.user.id)
    )
      toBan.push(flag);
  }
  const title =
    suspects.length > 1
      ? t("antibot.flags.group", { count: suspects.length })
      : t("antibot.flags.groupOne");
  return (
    <section
      data-testid={group.length > 1 ? "bot-flag-group" : undefined}
      aria-label={group.length > 1 ? title : undefined}
      className="overflow-hidden rounded-xl border border-border bg-surface-raised"
    >
      {group.length > 1 ? (
        <div className="flex items-center gap-2 border-b border-border bg-surface-sunken px-3 py-1.5">
          <h2 className="text-xs font-semibold">{title}</h2>
          <span className="ml-auto text-xs tabular-nums text-text-muted">
            {t("antibot.flags.groupFlags", { count: group.length })}
          </span>
          {toBan.length > 1 ? (
            <Button
              size="sm"
              variant="destructive"
              className="h-7 px-2.5 text-xs max-sm:h-11"
              disabled={busy}
              onClick={() => onBanAll(toBan)}
            >
              <ShieldX className="mr-1.5 size-3.5" aria-hidden />
              {t("antibot.flags.banAll")}
            </Button>
          ) : null}
        </div>
      ) : null}
      <ul className="divide-y divide-border">{children}</ul>
    </section>
  );
}
