/**
 * Alliance dialog for players: my alliance in four sections (Overview, Chat,
 * Members, Manage; see SECTIONS), create one, join with an invite, leave.
 * Goals and treasury are in AlliancePerks.tsx, the shared template in
 * AllianceTemplate.tsx. A leader also edits the description, and gets the
 * roster (make leader, remove, join requests, removed players) and the
 * settings: avatar and banner, headquarters, invite link.
 * Group A (AllianceSocial.tsx): chat, activity feed, contribution table,
 * level, join requests, invite limits and the link to the public page.
 *
 * Only what the server routes do (src/routes/alliance.ts): there is no
 * rename for players, a removed player is on the alliance ban list until a
 * leader allows them back, and the member list is for leaders only (members
 * see the ranking, which lists members who painted since they joined).
 */
import { LinkNotice, showedLinkRefusal, useSocialNeedsLink } from "@/components/account/social-link";
import { AllianceCrest } from "@/components/map/AllianceCrest";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { toast } from "sonner";
import { ChevronDown, MapPin, Pencil, UsersRound } from "lucide-react";
import {
  AllianceAvatar,
  AllianceBanner,
  AllianceGoalsTab,
  AllianceHeadquarters,
  AllianceHqControls,
  AllianceImageControls,
  AllianceRenameControls,
  AllianceSettingsList,
  AllianceTreasuryTab,
  claimableCount,
  useAllianceGoals,
} from "./AlliancePerks";
import {
  api,
  ApiError,
  type Alliance,
  type AllianceBannedMember,
  type AllianceLeaderboardEntry,
  type AllianceMember,
  type LeaderboardMode,
  type Page,
} from "@/api";
import { useAuthStore } from "@/stores/auth";
import { useMap } from "@/map";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState, ErrorState } from "@/components/ui/state";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/utils";
import { useT, type TranslationKey } from "@/i18n";
import { PlayerBadges } from "@/components/PlayerBadges";
import { parseInvite, unescapeDescription } from "@/game/alliance";
import { useMapUi, type AllianceSection } from "./map-ui-store";
import { markChatSeen, setChatLatest, useChatUnreadOf } from "./alliance-chat-unread";
import { AllianceTemplateSection } from "./AllianceTemplate";
import {
  AllianceActivity,
  AllianceChat,
  AllianceContributionTable,
  AllianceInviteControls,
  AllianceLevelBadge,
  AllianceLevelCard,
  AllianceRequests,
  COUNT_BADGE,
  compactNumber,
} from "./AllianceSocial";
import { alliancePagePath } from "@/game/alliance";
import { onLive } from "@/lib/live";
import { Flag } from "./Flag";

/** Server limits (AllianceService): name 1-16 characters, description 500. */
export const ALLIANCE_NAME_MAX = 16;
export const ALLIANCE_DESCRIPTION_MAX = 500;

const PERIODS: LeaderboardMode[] = ["today", "week", "month", "all-time"];
const PERIOD_KEYS: Record<LeaderboardMode, TranslationKey> = {
  today: "lb.period.today",
  week: "lb.period.week",
  month: "lb.period.month",
  "all-time": "lb.period.all-time",
};

/** Server error texts (kept for legacy clients) as sentences. */
const ERROR_KEYS: Record<string, TranslationKey> = {
  empty_name: "alliance.error.name",
  max_characters: "alliance.error.name",
  name_taken: "alliance.error.taken",
  "Already in alliance": "alliance.error.already",
  "Already Reported": "alliance.error.already",
  "Invalid invite": "alliance.error.invite",
  "Not Found": "alliance.error.invite",
  "This invite link has expired": "join.error.expired",
  "This invite link has no uses left": "join.error.used",
};

function errorKey(error: unknown, fallback: TranslationKey): TranslationKey {
  return (error instanceof ApiError ? ERROR_KEYS[error.message] : undefined) ?? fallback;
}

const ROW = "flex items-center gap-2.5 rounded-lg border border-border bg-surface-sunken px-3 py-2";

function RowSkeleton() {
  const t = useT();
  return (
    <div className="space-y-2" aria-label={t("common.loading")}>
      {Array.from({ length: 4 }, (_, i) => (
        <Skeleton key={i} className="h-10 w-full" />
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* No alliance: create or join                                         */
/* ------------------------------------------------------------------ */

function NoAlliance({ onJoined }: { onJoined: () => void }) {
  const t = useT();
  const needsLink = useSocialNeedsLink();
  const [name, setName] = useState("");
  const [invite, setInvite] = useState("");
  const [busy, setBusy] = useState(false);

  const run = (request: Promise<unknown>, done: TranslationKey, failed: TranslationKey) => {
    setBusy(true);
    request
      .then(() => {
        toast.success(t(done));
        onJoined();
      })
      .catch((e: unknown) => {
        if (showedLinkRefusal(e)) return;
        const forbidden = e instanceof ApiError && e.status === 403;
        toast.error(t(forbidden ? "alliance.error.banned" : errorKey(e, failed)));
      })
      .finally(() => setBusy(false));
  };

  const create = (event: FormEvent) => {
    event.preventDefault();
    run(api.createAlliance(name.trim()), "alliance.created", "alliance.error.create");
  };
  const join = (event: FormEvent) => {
    event.preventDefault();
    run(api.joinAlliance(parseInvite(invite)), "join.success", "join.error");
  };

  return (
    <div className="space-y-5">
      <p className="text-sm text-text-muted">{t("alliance.none")}</p>
      <form onSubmit={join} className="space-y-1.5">
        <Label htmlFor="alliance-invite">{t("alliance.join.label")}</Label>
        <div className="flex gap-2">
          <Input
            id="alliance-invite"
            value={invite}
            onChange={(e) => setInvite(e.target.value)}
            placeholder={t("alliance.join.placeholder")}
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="go"
            className="h-10 min-w-0 flex-1 max-sm:h-11"
          />
          <Button type="submit" className="h-10 max-sm:h-11" disabled={busy || parseInvite(invite).length === 0}>
            {t("alliance.join")}
          </Button>
        </div>
      </form>
      {needsLink ? (
        <LinkNotice text="linking.social.alliance" />
      ) : (
        <form onSubmit={create} className="space-y-1.5">
          <Label htmlFor="alliance-name">{t("alliance.create.label")}</Label>
          <div className="flex gap-2">
            <Input
              id="alliance-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={ALLIANCE_NAME_MAX}
              placeholder={t("alliance.create.placeholder")}
              autoComplete="off"
              enterKeyHint="done"
              className="h-10 min-w-0 flex-1 max-sm:h-11"
            />
            <Button type="submit" variant="outline" className="h-10 max-sm:h-11" disabled={busy || name.trim().length === 0}>
              {t("alliance.create")}
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Ranking (every member)                                              */
/* ------------------------------------------------------------------ */

function Ranking({ onFly }: { onFly: (lat: number, lng: number) => void }) {
  const t = useT();
  const [mode, setMode] = useState<LeaderboardMode>("all-time");
  const [loaded, setLoaded] = useState<{ mode: LeaderboardMode; rows: AllianceLeaderboardEntry[] } | null>(null);
  const [failed, setFailed] = useState<LeaderboardMode | null>(null);
  const [attempt, setAttempt] = useState(0);
  // While another period loads, the rows of the last one stay (dimmed): a
  // skeleton of another height made the dialog, and the toggle under the
  // finger, jump.
  const rows = loaded?.rows ?? null;
  const busy = loaded != null && loaded.mode !== mode && failed !== mode;

  useEffect(() => {
    let stale = false;
    api
      .getAllianceLeaderboard(mode)
      .then((entries) => {
        if (stale) return;
        setLoaded({ mode, rows: entries });
        setFailed(null);
      })
      .catch(() => {
        if (!stale) setFailed(mode);
      });
    return () => {
      stale = true;
    };
  }, [mode, attempt]);

  return (
    <div className="space-y-3">
      <ToggleGroup
        type="single"
        value={mode}
        onValueChange={(value) => value && setMode(value as LeaderboardMode)}
        aria-label={t("lb.period")}
        variant="outline"
        size="sm"
        className="grid w-full grid-cols-4"
      >
        {PERIODS.map((period) => (
          <ToggleGroupItem key={period} value={period} className="px-0.5 text-xs max-sm:h-11 max-[359px]:text-[11px] sm:px-1 sm:text-sm">
            {t(PERIOD_KEYS[period])}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      {failed === mode ? (
        <ErrorState
          description={t("lb.error")}
          onRetry={() => setAttempt((n) => n + 1)}
          retryLabel={t("common.retry")}
        />
      ) : rows == null ? (
        <RowSkeleton />
      ) : rows.length === 0 ? (
        <EmptyState title={t("alliance.ranking.empty")} />
      ) : (
        <ol className={cn("space-y-1 transition-opacity", busy && "pointer-events-none opacity-50")} aria-busy={busy}>
          {rows.map((row, i) => {
            const canFly = row.lastLatitude != null && row.lastLongitude != null;
            return (
              <li key={row.userId} className={cn(ROW, "max-[359px]:flex-wrap")}>
                <span
                  className="w-7 shrink-0 text-center text-sm font-semibold tabular-nums text-text-muted"
                  aria-label={t("lb.rank", { rank: i + 1 })}
                >
                  {i + 1}
                </span>
                {row.equippedFlag ? <Flag id={row.equippedFlag} /> : null}
                <span className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-sm font-medium">
                  <span dir="auto" className="min-w-0 [overflow-wrap:anywhere]">{row.name}</span>
                  <PlayerBadges milestone={row.milestone} topPainter={row.topPainter} compact />
                </span>
                {/* On the narrowest phones the count goes under the name: neither is cut. */}
                <span className="shrink-0 text-sm font-semibold tabular-nums max-[359px]:order-last max-[359px]:basis-full max-[359px]:text-right">
                  {t("common.pixelCount", { count: row.pixelsPainted.toLocaleString() })}
                </span>
                {canFly ? (
                  <button
                    type="button"
                    onClick={() => onFly(row.lastLatitude!, row.lastLongitude!)}
                    aria-label={t("common.flyTo", { name: row.name })}
                    title={t("common.flyTo", { name: row.name })}
                    className="flex size-8 shrink-0 max-sm:size-11 items-center justify-center rounded-md text-primary active:bg-surface-raised [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-raised touch-manipulation select-none transition-[transform,background-color,color] duration-150 ease-out active:scale-[0.97]"
                  >
                    <MapPin className="size-4" aria-hidden />
                  </button>
                ) : null}
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Leader lists: members and removed players                           */
/* ------------------------------------------------------------------ */

function PageNav({ page, hasNext, onPage }: { page: number; hasNext: boolean; onPage: (page: number) => void }) {
  const t = useT();
  if (page === 0 && !hasNext) return null;
  return (
    <div className="flex items-center justify-between pt-2">
      <Button variant="outline" size="sm" className="max-sm:h-11" disabled={page === 0} onClick={() => onPage(page - 1)}>
        {t("common.previous")}
      </Button>
      <Button variant="outline" size="sm" className="max-sm:h-11" disabled={!hasNext} onClick={() => onPage(page + 1)}>
        {t("common.next")}
      </Button>
    </div>
  );
}

/** One page of a leader list, reloaded after every action. */
function usePagedList<T>(fetchPage: (page: number) => Promise<Page<T>>) {
  const [page, setPage] = useState(0);
  const [loaded, setLoaded] = useState<{ page: number; data: Page<T> } | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let stale = false;
    fetchPage(page)
      .then((data) => {
        if (stale) return;
        setLoaded({ page, data });
        setFailed(false);
      })
      .catch(() => {
        if (!stale) setFailed(true);
      });
    return () => {
      stale = true;
    };
  }, [fetchPage, page, attempt]);

  return {
    page,
    setPage,
    data: loaded?.page === page ? loaded.data : null,
    failed,
    reload: () => setAttempt((n) => n + 1),
  };
}

type MemberAction = { kind: "promote" | "remove"; member: AllianceMember };

const fetchMembers = (page: number) => api.getAllianceMembers(page);
const fetchRemoved = (page: number) => api.getAllianceBannedMembers(page);

function Members({ myId, onChanged }: { myId: number; onChanged: () => void }) {
  const t = useT();
  const list = usePagedList<AllianceMember>(fetchMembers);
  const [action, setAction] = useState<MemberAction | null>(null);
  const [busy, setBusy] = useState(false);

  const confirm = () => {
    if (!action) return;
    const { kind, member } = action;
    setBusy(true);
    (kind === "promote" ? api.giveAllianceAdmin(member.id) : api.banAllianceMember(member.id))
      .then(() => {
        toast.success(t(kind === "promote" ? "alliance.promote.done" : "alliance.remove.done", { name: member.name }));
        setAction(null);
        list.reload();
        onChanged();
      })
      .catch(() => toast.error(t("alliance.error.action")))
      .finally(() => setBusy(false));
  };

  if (list.failed) {
    return <ErrorState description={t("alliance.error.load")} onRetry={list.reload} retryLabel={t("common.retry")} />;
  }
  if (list.data == null) return <RowSkeleton />;

  return (
    <>
      <ul className="space-y-1">
        {list.data.data.map((member) => (
          <li key={member.id} className={cn(ROW, "flex-wrap")}>
            <span dir="auto" className="min-w-32 flex-1 text-left text-sm font-medium [overflow-wrap:anywhere]">{member.name}</span>
            {member.role === "admin" ? <Badge variant="secondary">{t("alliance.role.leader")}</Badge> : null}
            {member.id !== myId ? (
              <div className="ml-auto flex gap-2">
                {member.role !== "admin" ? (
                  <Button
                    variant="outline"
                    size="sm" className="max-sm:h-11"
                    aria-label={t("alliance.promote.label", { name: member.name })}
                    onClick={() => setAction({ kind: "promote", member })}
                  >
                    {t("alliance.promote")}
                  </Button>
                ) : null}
                <Button
                  variant="outline"
                  size="sm"
                  className="text-danger max-sm:h-11"
                  aria-label={t("alliance.remove.label", { name: member.name })}
                  onClick={() => setAction({ kind: "remove", member })}
                >
                  {t("alliance.remove")}
                </Button>
              </div>
            ) : null}
          </li>
        ))}
      </ul>
      <PageNav page={list.page} hasNext={list.data.hasNext} onPage={list.setPage} />
      <ConfirmDialog
        open={action != null}
        onOpenChange={(open) => !open && setAction(null)}
        title={t(action?.kind === "promote" ? "alliance.promote.title" : "alliance.remove.title", {
          name: action?.member.name ?? "",
        })}
        description={t(action?.kind === "promote" ? "alliance.promote.body" : "alliance.remove.body")}
        confirmLabel={t(action?.kind === "promote" ? "alliance.promote" : "alliance.remove")}
        destructive={action?.kind === "remove"}
        busy={busy}
        onConfirm={confirm}
      />
    </>
  );
}

function Removed() {
  const t = useT();
  const list = usePagedList<AllianceBannedMember>(fetchRemoved);
  const [busyId, setBusyId] = useState<number | null>(null);

  const allowBack = (player: AllianceBannedMember) => {
    setBusyId(player.id);
    api
      .unbanAllianceMember(player.id)
      .then(() => {
        toast.success(t("alliance.allow.done", { name: player.name }));
        list.reload();
      })
      .catch(() => toast.error(t("alliance.error.action")))
      .finally(() => setBusyId(null));
  };

  if (list.failed) {
    return <ErrorState description={t("alliance.error.load")} onRetry={list.reload} retryLabel={t("common.retry")} />;
  }
  if (list.data == null) return <RowSkeleton />;
  if (list.data.data.length === 0 && list.page === 0) {
    return <EmptyState title={t("alliance.removed.empty")} />;
  }

  return (
    <>
      <ul className="space-y-1">
        {list.data.data.map((player) => (
          <li key={player.id} className={ROW}>
            <span dir="auto" className="min-w-0 flex-1 text-left text-sm font-medium [overflow-wrap:anywhere]">{player.name}</span>
            <Button
              variant="outline"
              size="sm" className="max-sm:h-11"
              disabled={busyId === player.id}
              aria-label={t("alliance.allow.label", { name: player.name })}
              onClick={() => allowBack(player)}
            >
              {t("alliance.allow")}
            </Button>
          </li>
        ))}
      </ul>
      <PageNav page={list.page} hasNext={list.data.hasNext} onPage={list.setPage} />
    </>
  );
}

/* ------------------------------------------------------------------ */
/* My alliance                                                         */
/* ------------------------------------------------------------------ */

/**
 * Four sections, the same for everyone. What used to be ten tabs sits one
 * level down: Members holds the ranking, the contributions, the activity and
 * (leaders) the roster with join requests and removed players; the last
 * section holds the treasury, the template and (leaders) the settings.
 */
const SECTIONS: readonly AllianceSection[] = ["overview", "chat", "members", "manage"];

type MembersView = "ranking" | "contrib" | "activity" | "roster";
type ManageView = "treasury" | "template" | "settings";

const SECTION_HEADING = "text-xs font-medium text-text-muted";

/** On a phone a count or the unread dot sits in the tab's corner: beside the label it cut "Overview" short. */
const TAB_MARK = "max-sm:absolute max-sm:right-0.5 max-sm:top-0.5";

const STAT = "flex min-w-0 flex-col justify-between rounded-lg border border-border bg-surface-sunken px-3 py-2 max-sm:px-2";

/**
 * One number of the alliance. A number is never broken over two lines: a
 * phone shows a large one short ("2.1B"; the exact number is its title and
 * what a screen reader reads), a wider screen shows every digit.
 */
export function AllianceStat({ label, value }: { label: string; value: number }) {
  const full = value.toLocaleString();
  const short = compactNumber(value);
  return (
    <div className={STAT}>
      <dt className="whitespace-nowrap text-xs text-text-muted">{label}</dt>
      <dd className="whitespace-nowrap text-base font-semibold tabular-nums">
        {short === full ? (
          full
        ) : (
          <>
            <span className="max-sm:sr-only">{full}</span>
            <span className="sm:hidden" aria-hidden title={full}>
              {short}
            </span>
          </>
        )}
      </dd>
    </div>
  );
}

/**
 * The numbers of the alliance in one line under its name: "2 members · 124K px
 * · 12,500 droplets". A large number is short, with the exact one as its title
 * and for a screen reader. A dot never starts a line: each sits in the left
 * padding of its item, and the padding of a line's first item is cut off.
 */
function AllianceStatLine({ alliance }: { alliance: Alliance }) {
  const t = useT();
  const items: Array<{ key: string; value: number; text: (count: string) => string; title?: string }> = [
    { key: "members", value: alliance.members, text: (count) => (alliance.members === 1 ? t("alliance.stat.members.one") : t("alliance.stat.members", { count })) },
    { key: "pixels", value: alliance.pixelsPainted, text: (count) => t("common.pixelCount", { count }) },
    {
      key: "treasury",
      value: alliance.treasury,
      text: (count) => (alliance.treasury === 1 ? t("alliance.droplets.one") : t("alliance.droplets", { count })),
      title: t("alliance.treasury"),
    },
  ];
  return (
    <p data-testid="alliance-stats" className="overflow-hidden text-xs tabular-nums text-text-muted">
      <span className="-ml-3.5 flex flex-wrap">
        {items.map(({ key, value, text, title }) => {
          const full = text(value.toLocaleString());
          const short = text(compactNumber(value));
          return (
            <span
              key={key}
              data-stat={key}
              title={title ? `${title}: ${full}` : full}
              className="relative whitespace-nowrap pl-3.5 before:absolute before:left-0 before:w-3.5 before:text-center before:content-['·']"
            >
              {short === full ? (
                full
              ) : (
                <>
                  <span aria-hidden>{short}</span>
                  <span className="sr-only">{full}</span>
                </>
              )}
            </span>
          );
        })}
      </span>
    </p>
  );
}

/** The dialog while GET /alliance is on its way, for a player the profile says is in an alliance: the shape of what comes. */
function MyAllianceSkeleton() {
  const t = useT();
  return (
    <div data-alliance-mine className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden" aria-label={t("common.loading")}>
      <div className="flex shrink-0 items-center gap-3">
        <Skeleton className="size-12 shrink-0 rounded-lg" />
        {/* The name, then the line of numbers under it. */}
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="flex h-7 items-center max-sm:h-12">
            <Skeleton className="h-6 w-40" />
          </div>
          {/* Two lines on the narrowest phones. */}
          <div className="flex h-4 items-center max-[359px]:h-8">
            <Skeleton className="h-3 w-48 max-w-full max-[359px]:h-7" />
          </div>
        </div>
      </div>
      {/* The four sections: one row at every width. The margin is the padding under the stuck tab list. */}
      <Skeleton className="mb-1 h-[2.375rem] w-full shrink-0 rounded-lg max-sm:h-[3.125rem]" />
      <Skeleton className="h-5 w-3/4 shrink-0" />
      {/* The level row, folded. */}
      <Skeleton className="h-[3.875rem] w-full shrink-0 rounded-lg max-sm:h-20" />
      <RowSkeleton />
    </div>
  );
}

/**
 * The second level of a section: one row of choices (two rows of two on a
 * phone when there are four). Apart, not joined like the period and sort
 * toggles under it, so the two levels do not read as one control.
 */
function SubNav<T extends string>({
  label,
  value,
  onChange,
  items,
}: {
  label: string;
  value: T;
  onChange: (value: T) => void;
  items: ReadonlyArray<{ value: T; label: string; count?: number; countLabel?: string; testId?: string }>;
}) {
  return (
    <ToggleGroup
      type="single"
      value={value}
      onValueChange={(next) => next && onChange(next as T)}
      aria-label={label}
      variant="outline"
      size="sm"
      spacing={1.5}
      className={cn("grid w-full", items.length === 4 ? "grid-cols-4 max-sm:grid-cols-2" : items.length === 3 ? "grid-cols-3" : "grid-cols-2")}
    >
      {items.map((item) => (
        <ToggleGroupItem
          key={item.value}
          value={item.value}
          aria-label={item.count ? item.countLabel : undefined}
          className="gap-1.5 px-1 text-xs data-[state=on]:border-primary/50 data-[state=on]:bg-primary/10 data-[state=on]:text-text max-sm:h-11 sm:text-sm"
        >
          <span className="min-w-0 truncate">{item.label}</span>
          {item.count ? (
            <span aria-hidden data-testid={item.testId} className={COUNT_BADGE}>
              {item.count.toLocaleString()}
            </span>
          ) : null}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

function DescriptionEditor({
  value,
  onSaved,
  onCancel,
}: {
  value: string;
  onSaved: () => void;
  onCancel: () => void;
}) {
  const t = useT();
  const [text, setText] = useState(value);
  const [busy, setBusy] = useState(false);

  const save = (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    api
      .updateAllianceDescription(text)
      .then(() => {
        toast.success(t("alliance.description.saved"));
        onSaved();
      })
      .catch(() => toast.error(t("alliance.error.description")))
      .finally(() => setBusy(false));
  };

  return (
    <form onSubmit={save} className="space-y-2">
      <Textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        maxLength={ALLIANCE_DESCRIPTION_MAX}
        rows={3}
        aria-label={t("alliance.description")}
      />
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" size="sm" className="max-sm:h-11" onClick={onCancel} disabled={busy}>
          {t("common.cancel")}
        </Button>
        <Button type="submit" size="sm" className="max-sm:h-11" disabled={busy}>
          {t("alliance.save")}
        </Button>
      </div>
    </form>
  );
}

/** The description with "More" for a long one and, for a leader, the pencil that edits it. */
function Description({ alliance, leader, reload }: { alliance: Alliance; leader: boolean; reload: () => void }) {
  const t = useT();
  const [editing, setEditing] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);
  const descriptionRef = useRef<HTMLParagraphElement>(null);
  const description = unescapeDescription(alliance.description);

  // "More" shows only when the four-line clamp really cuts the text (measured:
  // a character count is wrong for short lines and for narrow phones).
  useLayoutEffect(() => {
    const el = descriptionRef.current;
    if (!el || expanded) return;
    const measure = () => setOverflows(el.scrollHeight > el.clientHeight + 1);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [description, expanded, editing]);

  if (editing) {
    return (
      <DescriptionEditor
        value={description}
        onCancel={() => setEditing(false)}
        onSaved={() => {
          setEditing(false);
          reload();
        }}
      />
    );
  }
  if (!description && !leader) return null;
  return (
    <div className="flex items-start gap-2">
      <div className="min-w-0 flex-1">
        <p ref={descriptionRef} dir="auto" className={cn("whitespace-pre-wrap text-sm [overflow-wrap:anywhere]", !expanded && "line-clamp-4")}>
          {description || <span className="text-text-muted">{t("alliance.description.none")}</span>}
        </p>
        {overflows || expanded ? (
          <button
            type="button"
            onClick={() => setExpanded(!expanded)}
            aria-expanded={expanded}
            className="text-left text-sm font-medium text-primary max-sm:min-w-11 sm:mt-1 touch-manipulation select-none active:underline [@media(hover:hover)_and_(pointer:fine)]:hover:underline max-sm:min-h-11"
          >
            {t(expanded ? "alliance.description.less" : "alliance.description.more")}
          </button>
        ) : null}
      </div>
      {leader ? (
        <button
          type="button"
          onClick={() => setEditing(true)}
          aria-label={t("alliance.description.edit")}
          title={t("alliance.description.edit")}
          className="flex size-8 shrink-0 max-sm:size-11 items-center justify-center rounded-md text-text-muted active:bg-surface-sunken active:text-text [@media(hover:hover)_and_(pointer:fine)]:hover:bg-surface-sunken [@media(hover:hover)_and_(pointer:fine)]:hover:text-text touch-manipulation select-none transition-[transform,background-color,color] duration-150 ease-out active:scale-[0.97]"
        >
          <Pencil className="size-4" aria-hidden />
        </button>
      ) : null}
    </div>
  );
}

/**
 * Leaders: who is in, who asks to come in, who was removed. The removed
 * players wait folded: the list is rarely needed and is read when opened.
 */
function Roster({ myId, openRequests, onChanged }: { myId: number; openRequests: number; onChanged: () => void }) {
  const t = useT();
  const [removedOpen, setRemovedOpen] = useState(false);
  return (
    <div className="space-y-4">
      <section aria-label={t("alliance.roster.requests")}>
        {/* The heading row is inside: it holds the switch too. */}
        <AllianceRequests openCount={openRequests} onChanged={onChanged} />
      </section>
      <section className="space-y-1.5" aria-label={t("alliance.members")}>
        <h3 className={SECTION_HEADING}>{t("alliance.members")}</h3>
        <Members myId={myId} onChanged={onChanged} />
      </section>
      <section className="space-y-1.5" aria-label={t("alliance.roster.removed")}>
        <h3>
          <button
            type="button"
            onClick={() => setRemovedOpen(!removedOpen)}
            aria-expanded={removedOpen}
            aria-controls="alliance-removed"
            className={cn(
              SECTION_HEADING,
              "flex w-full items-center justify-between gap-2 rounded-md py-1 text-left outline-none touch-manipulation select-none focus-visible:ring-[3px] focus-visible:ring-ring/50 active:text-text max-sm:min-h-11 [@media(hover:hover)_and_(pointer:fine)]:hover:text-text",
            )}
          >
            {t("alliance.roster.removed")}
            <ChevronDown className={cn("size-4 transition-transform duration-150 ease-out motion-reduce:transition-none", removedOpen && "rotate-180")} aria-hidden />
          </button>
        </h3>
        {removedOpen ? (
          <div id="alliance-removed">
            <Removed />
          </div>
        ) : null}
      </section>
    </div>
  );
}

function MyAlliance({
  alliance,
  myId,
  reload,
  onLeft,
  close,
}: {
  alliance: Alliance;
  myId: number;
  reload: () => void;
  onLeft: () => void;
  close: () => void;
}) {
  const t = useT();
  const { flyTo } = useMap();
  const leader = alliance.role === "admin";
  const [leaveOpen, setLeaveOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const goals = useAllianceGoals();
  const toClaim = claimableCount(goals.progress);
  // The section is in the map's store: the alliance button of the map opens the dialog on the chat.
  const tab = useMapUi((s) => s.allianceSection) ?? "overview";
  const [membersView, setMembersView] = useState<MembersView>("ranking");
  const [manageView, setManageView] = useState<ManageView>("treasury");
  // Chat: a dot on the tab while a message newer than the last one shown here waits.
  const latestId = alliance.chatLatestId ?? 0;
  useEffect(() => setChatLatest(alliance.id, latestId), [alliance.id, latestId]);
  const onChatSeen = useCallback((id: number) => markChatSeen(alliance.id, id), [alliance.id]);
  const chatUnread = useChatUnreadOf(alliance.id) && tab !== "chat";
  const openRequests = leader ? (alliance.requests ?? 0) : 0;
  // A message while another tab is open: the alliance view has the newest id.
  useEffect(() => {
    if (tab === "chat") return;
    return onLive("alliance-chat", reload);
  }, [tab, reload]);
  const scroller = useRef<HTMLDivElement>(null);
  const tabsBlock = useRef<HTMLDivElement>(null);

  // With the tab list stuck to the top, a new view starts at its first line:
  // the scroll position of the view before it means nothing here.
  const toTabTop = useCallback((always = false) => {
    const area = scroller.current;
    const block = tabsBlock.current;
    if (area && block && (always || area.scrollTop > block.offsetTop)) area.scrollTop = block.offsetTop;
  }, []);
  const changeTab = (next: string) => {
    useMapUi.setState({ allianceSection: next as AllianceSection });
    // The chat goes to the top too: its message box sits under the list and must be in view.
    toTabTop(next === "chat");
  };
  // A tab that swaps what it shows (the template for the list to choose from) starts at its first line too.
  const viewChanged = useCallback(() => toTabTop(), [toTabTop]);

  const fly = (lat: number, lng: number) => {
    flyTo({ lng, lat }, 12);
    close();
  };

  // A gift, a claim or a payment moves droplets: the profile has mine, the alliance its treasury.
  const paid = () => {
    void useAuthStore.getState().refresh();
    reload();
  };

  const leave = () => {
    setBusy(true);
    api
      .leaveAlliance()
      .then(() => {
        toast.success(t("alliance.left"));
        setLeaveOpen(false);
        onLeft();
      })
      .catch(() => toast.error(t("alliance.error.action")))
      .finally(() => setBusy(false));
  };

  const sectionLabel: Record<AllianceSection, string> = {
    overview: t("alliance.tab.overview"),
    chat: t("alliance.tab.chat"),
    members: t("alliance.members"),
    // A member has nothing to manage there: the treasury, the template and the way out.
    manage: t(leader ? "alliance.tab.manage" : "alliance.tab.more"),
  };
  const sectionCount: Record<AllianceSection, number> = { overview: toClaim, chat: 0, members: openRequests, manage: 0 };
  const sectionAria = (section: AllianceSection): string | undefined => {
    if (section === "overview" && toClaim > 0) return t("alliance.goals.tab.ready", { label: sectionLabel.overview, count: toClaim.toLocaleString() });
    if (section === "chat" && chatUnread) return t("alliance.tab.unread", { label: sectionLabel.chat });
    if (section === "members" && openRequests > 0) return t("alliance.tab.count", { label: sectionLabel.members, count: openRequests.toLocaleString() });
    return undefined;
  };

  const requestsLabel = t("alliance.tab.count", { label: t("alliance.members.roster"), count: openRequests.toLocaleString() });

  return (
    // relative: the screen-reader-only texts inside (position: absolute) stay in
    // this scroll area. Without it they hang from the dialog and give it a
    // second scrollbar.
    <div ref={scroller} data-alliance-mine className="relative -ml-1 -mr-2 flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain pb-1 pl-1 pr-2">
      <AllianceBanner hash={alliance.bannerHash} />
      <div className="flex items-center gap-3">
        <AllianceAvatar name={alliance.name} hash={alliance.avatarHash} />
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="flex items-center gap-3">
            <h2 dir="auto" className="min-w-0 flex-1 text-lg font-semibold [overflow-wrap:anywhere]">
              <Link
                to={alliancePagePath(alliance.id)}
                onClick={close}
                title={t("alliance.page.open", { name: alliance.name })}
                className="rounded-sm underline-offset-4 outline-none focus-visible:underline active:underline max-sm:inline-flex max-sm:min-h-11 max-sm:min-w-11 max-sm:items-center [@media(hover:hover)_and_(pointer:fine)]:hover:underline"
              >
                {alliance.name}
              </Link>
              <AllianceCrest id={alliance.id} className="ml-1.5 [&_svg]:size-4" />
            </h2>
            {/* One over the other on a phone: side by side they left a long name four short lines. */}
            <div className="flex shrink-0 gap-2 self-start max-sm:flex-col max-sm:items-end max-sm:gap-1">
              <AllianceLevelBadge level={alliance.level} />
              <Badge variant="secondary">{t(leader ? "alliance.role.leader" : "alliance.role.member")}</Badge>
            </div>
          </div>
          <AllianceStatLine alliance={alliance} />
        </div>
      </div>

      {/* At least as tall as the scroll area: with the tab list stuck to the
          top, a shorter tab cannot pull the scroll position back up. */}
      <div ref={tabsBlock} className="flex min-h-full shrink-0 flex-col gap-3">
        <Tabs value={tab} onValueChange={changeTab} className="flex-1 gap-3">
          {/* Stays in view while the tab scrolls. The solid strip hides the rows passing under it. */}
          <div className="sticky top-0 z-10 -mx-1 bg-background px-1 pb-1">
            <TabsList className="grid h-auto w-full grid-cols-4">
              {SECTIONS.map((section) => (
                <TabsTrigger key={section} value={section} className="relative h-8 min-w-0 gap-1 px-1 max-sm:h-11 max-sm:text-xs max-[359px]:px-0 max-[359px]:text-[11px]" aria-label={sectionAria(section)}>
                  <span className="min-w-0 truncate">{sectionLabel[section]}</span>
                  {sectionCount[section] > 0 ? (
                    <span aria-hidden data-testid={section === "overview" ? "goals-to-claim" : "requests-open"} className={cn(COUNT_BADGE, TAB_MARK)}>
                      {sectionCount[section].toLocaleString()}
                    </span>
                  ) : null}
                  {section === "chat" && chatUnread ? <span aria-hidden data-testid="chat-unread" className={cn("size-2 shrink-0 rounded-full bg-primary", TAB_MARK)} /> : null}
                </TabsTrigger>
              ))}
            </TabsList>
          </div>

          <TabsContent value="overview" className="mt-0 space-y-3">
            <Description alliance={alliance} leader={leader} reload={reload} />
            <AllianceHeadquarters alliance={alliance} onFly={fly} />
            <AllianceLevelCard alliance={alliance} />
            <AllianceGoalsTab goals={goals} onChanged={paid} />
          </TabsContent>

          <TabsContent value="chat" className="mt-0 data-[state=active]:flex data-[state=active]:flex-col">
            <AllianceChat myId={myId} onSeen={onChatSeen} />
          </TabsContent>

          <TabsContent value="members" className="mt-0 space-y-3">
            <SubNav<MembersView>
              label={t("alliance.ranking.view")}
              value={leader || membersView !== "roster" ? membersView : "ranking"}
              onChange={(next) => {
                setMembersView(next);
                viewChanged();
              }}
              items={[
                { value: "ranking", label: t("alliance.tab.ranking") },
                { value: "contrib", label: t("alliance.ranking.view.contrib") },
                { value: "activity", label: t("alliance.tab.activity") },
                ...(leader
                  ? [{ value: "roster" as const, label: t("alliance.members.roster"), count: openRequests, countLabel: requestsLabel, testId: "roster-requests-open" }]
                  : []),
              ]}
            />
            {membersView === "contrib" ? (
              <AllianceContributionTable myId={myId} />
            ) : membersView === "activity" ? (
              <AllianceActivity />
            ) : membersView === "roster" && leader ? (
              <Roster myId={myId} openRequests={openRequests} onChanged={reload} />
            ) : (
              <Ranking onFly={fly} />
            )}
          </TabsContent>

          <TabsContent value="manage" className="mt-0 data-[state=active]:flex data-[state=active]:flex-col data-[state=active]:gap-3">
            <SubNav<ManageView>
              label={t("alliance.manage.view")}
              value={leader || manageView !== "settings" ? manageView : "treasury"}
              onChange={(next) => {
                setManageView(next);
                viewChanged();
              }}
              items={[
                { value: "treasury", label: t("alliance.tab.treasury") },
                { value: "template", label: t("alliance.tab.template") },
                ...(leader ? [{ value: "settings" as const, label: t("alliance.manage.settings") }] : []),
              ]}
            />
            {manageView === "template" ? (
              <AllianceTemplateSection summary={alliance.template} leader={leader} myId={myId} close={close} onChanged={reload} onViewChanged={viewChanged} />
            ) : manageView === "settings" && leader ? (
              <div className="space-y-4">
                <AllianceSettingsList label={t("alliance.manage.settings")}>
                  <AllianceRenameControls alliance={alliance} onChanged={reload} />
                  <AllianceImageControls alliance={alliance} onChanged={paid} />
                  <AllianceHqControls alliance={alliance} onChanged={paid} />
                </AllianceSettingsList>
                <AllianceInviteControls allianceId={alliance.id} />
              </div>
            ) : (
              <>
                {/* The balance, next to where it is given to and spent from (the Overview has it too). */}
                <p className={cn(ROW, "justify-between text-sm")}>
                  <span className="text-text-muted">{t("alliance.treasury")}</span>
                  <span className="font-semibold tabular-nums" data-testid="treasury-balance">
                    {alliance.treasury.toLocaleString()}
                  </span>
                </p>
                <AllianceTreasuryTab alliance={alliance} onChanged={paid} />
              </>
            )}
            {/* The way out is here only, under whatever this section shows. */}
            <div className="mt-auto flex justify-end border-t border-border pt-3">
              <Button variant="outline" size="sm" className="text-danger max-sm:h-11" onClick={() => setLeaveOpen(true)}>
                {t("alliance.leave")}
              </Button>
            </div>
          </TabsContent>
        </Tabs>
      </div>
      <ConfirmDialog
        open={leaveOpen}
        onOpenChange={setLeaveOpen}
        title={t("alliance.leave.title", { name: alliance.name })}
        description={t(
          alliance.members <= 1 ? "alliance.leave.last" : leader ? "alliance.leave.leader" : "alliance.leave.body",
        )}
        confirmLabel={t("alliance.leave")}
        destructive
        busy={busy}
        onConfirm={leave}
      />
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Dialog                                                              */
/* ------------------------------------------------------------------ */

function AllianceBody({ userId, close }: { userId: number; close: () => void }) {
  const t = useT();
  // The profile knows whether there is an alliance to wait for: the dialog opens at its final size.
  const inAlliance = useAuthStore((s) => s.user?.allianceId != null);
  // undefined: loading. null: in no alliance.
  const [alliance, setAlliance] = useState<Alliance | null | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const reload = useCallback(() => setAttempt((n) => n + 1), []);

  useEffect(() => {
    let stale = false;
    api
      .getMyAlliance()
      .then((mine) => {
        if (stale) return;
        setAlliance(mine);
        setFailed(false);
      })
      .catch((e: unknown) => {
        if (stale) return;
        // 404 "No Alliance" is the answer for a player in none.
        if (e instanceof ApiError && e.status === 404) {
          setAlliance(null);
          setFailed(false);
        } else {
          setFailed(true);
        }
      });
    return () => {
      stale = true;
    };
  }, [attempt]);

  // The profile carries the alliance too (pixel info, leaderboards).
  const membershipChanged = () => {
    void useAuthStore.getState().refresh();
    reload();
  };

  if (failed) {
    return <ErrorState description={t("alliance.error.load")} onRetry={reload} retryLabel={t("common.retry")} />;
  }
  if (alliance === undefined) return inAlliance ? <MyAllianceSkeleton /> : <RowSkeleton />;
  if (alliance === null) return <NoAlliance onJoined={membershipChanged} />;
  return (
    <MyAlliance
      // A new alliance starts from a clean view (editor closed, first tab).
      key={alliance.id}
      alliance={alliance}
      myId={userId}
      reload={reload}
      onLeft={membershipChanged}
      close={close}
    />
  );
}

export function AllianceDialog() {
  const t = useT();
  const open = useMapUi((s) => s.allianceOpen);
  const setOpen = useMapUi((s) => s.setAllianceOpen);
  const userId = useAuthStore((s) => s.user?.id);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent
        // Hung from the top, not centred: the content loads in steps and
        // changes with the tab, and a centred box moves its title, its
        // tabs and the control under the finger each time its height changes.
        // One height on every tab, on a phone and on a desktop: a tab with
        // less in it does not shrink the box (and move "Leave alliance").
        // The slide values follow the box's own position (no vertical centring).
        className="top-[7dvh] flex max-h-[86dvh] max-w-lg translate-y-0 flex-col has-[[data-alliance-mine]]:h-[86dvh] sm:has-[[data-alliance-mine]]:h-[min(86dvh,46rem)] data-[state=closed]:!slide-out-to-top-0 data-[state=open]:!slide-in-from-top-0"
      >
        <DialogHeader>
          <DialogTitle>{t("alliance.title")}</DialogTitle>
          <DialogDescription className="sr-only">{t("alliance.title")}</DialogDescription>
        </DialogHeader>
        {userId == null ? (
          <EmptyState
            icon={<UsersRound />}
            title={t("alliance.signedOut")}
            action={
              <Button asChild>
                <Link to="/login">{t("common.signIn")}</Link>
              </Button>
            }
          />
        ) : open ? (
          <AllianceBody userId={userId} close={() => setOpen(false)} />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
