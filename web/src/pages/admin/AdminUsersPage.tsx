/**
 * `/admin/users` — user lookup + account actions.
 * Server contract: GET /admin/users?id → AdminUserDetail (snake_case quirks:
 * timeout_until, ban_reason, pixels_painted, same_ip_accounts…),
 * GET/POST /admin/users/notes, GET /admin/users/tickets?id,
 * GET /admin/users/purchases?userId, POST /admin/users/set-user-droplets
 * (droplets is a DELTA), POST /admin/remove-ban, POST /admin/remove-timeout.
 *
 * Audit B-39: answers for a user who is no longer shown are dropped (a
 * background wipe or restore can end minutes after the admin moved on).
 * Audit B-67: each card shows its own load error with a retry.
 */
import { useEffect, useRef, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { ArchiveRestore, Ban, Clock3, Droplets, Eraser, KeyRound, MailCheck, Search, StickyNote } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { api, ApiError } from "@/api";
import { trackPixelOpProgress, withPixelOpProgress } from "@/components/staff/pixel-op-progress";
import { useAuthStore } from "@/stores/auth";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  BAN_REASON_MESSAGES,
  type AdminUserDetail,
  type AdminUserNote,
  type AdminUserTicketStats,
  type BanReason,
  type PasswordResetResult,
  type PixelDeletionsResponse,
  type PurchaseRecord,
} from "@/api/types";
import { UserChip } from "@/components/staff/UserChip";
import { SameIpAccountsDialog } from "@/components/staff/SameIpAccountsDialog";
import { AccountRow } from "@/components/staff/AccountRow";
import type { AdminUserSearchResult } from "@/api/types";
import { UserProfileModeration } from "@/components/staff/UserProfileModeration";
import { mayActOn } from "@/lib/roles";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { FormLinkAction } from "@/components/staff/FormLinkAction";
import { VpnAllowSwitch } from "@/components/staff/VpnAllowSwitch";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { StatusBadge, AccountStandingBadge } from "@/components/ui/status-badge";
import { Textarea } from "@/components/ui/textarea";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/state";
import { useT, type TranslationKey } from "@/i18n";
import { writeClipboard } from "@/lib/clipboard";
import { BAN_REASONS } from "@/lib/moderation";
import { NAME_MAX_LENGTH, NAME_PATTERN } from "@/lib/names";
import { parsePositiveId, parseWholeNumber } from "@/lib/parse";
import { useLatestRequest } from "@/lib/use-latest-request";

/** GET /moderator/pixels/deletions answers at most this many batches (backend default limit). */
const BIN_LIST_CAP = 50;

function Fact({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5 rounded-lg border border-border p-2.5">
      <span className="text-xs text-text-muted">{label}</span>
      <span className="text-sm font-medium">{value}</span>
    </div>
  );
}

/** The sign-up rule for a login name (server services/user.ts usernameRegex). */

/** Role names for the badge; an unknown stored role shows as it is. */
const ROLE_LABELS: Partial<Record<string, TranslationKey>> = {
  user: "admin.users.role.user",
  moderator: "admin.users.role.moderator",
  admin: "admin.users.role.admin",
  owner: "admin.users.role.owner",
};

export default function AdminUsersPage() {
  const t = useT();
  const [query, setQuery] = useState(() => String(parsePositiveId(new URLSearchParams(window.location.search).get("user") ?? "") ?? ""));
  const [loading, setLoading] = useState(false);
  const [notFound, setNotFound] = useState(false);
  const [user, setUser] = useState<AdminUserDetail | null>(null);
  const [notes, setNotes] = useState<AdminUserNote[] | null>(null);
  const [stats, setStats] = useState<AdminUserTicketStats | null>(null);
  const [statsFailed, setStatsFailed] = useState(false);
  const [purchases, setPurchases] = useState<PurchaseRecord[] | null>(null);
  const [notesFailed, setNotesFailed] = useState(false);
  const [sameIpOpen, setSameIpOpen] = useState(false);
  const [found, setFound] = useState<
    | { state: "loading" | "short" | "error" }
    | { state: "done"; results: AdminUserSearchResult[] }
    | null
  >(null);
  const nameSearch = useLatestRequest();
  const [purchasesFailed, setPurchasesFailed] = useState(false);
  const [binFailed, setBinFailed] = useState(false);
  const [noteDraft, setNoteDraft] = useState("");
  const [dropletDelta, setDropletDelta] = useState("");
  const [nameDraft, setNameDraft] = useState("");
  const [emailDraft, setEmailDraft] = useState("");
  const [loginDraft, setLoginDraft] = useState("");
  const [loginConfirm, setLoginConfirm] = useState(false);
  const [punish, setPunish] = useState<"timeout" | "ban" | null>(null);
  const [punishReason, setPunishReason] = useState<BanReason>("inappropriate-content");
  const [confirm, setConfirm] = useState<"ban" | "timeout" | null>(null);
  const [busy, setBusy] = useState(false);
  const me = useAuthStore((s) => s.user);
  const [pendingRole, setPendingRole] = useState<"user" | "moderator" | "admin" | null>(null);
  const [bin, setBin] = useState<PixelDeletionsResponse | null>(null);
  const [resetConfirm, setResetConfirm] = useState(false);
  const [resetResult, setResetResult] = useState<PasswordResetResult | null>(null);
  const [recoveryDraft, setRecoveryDraft] = useState("");
  const [recoveryResult, setRecoveryResult] = useState<{ match: boolean; hasCode: boolean } | null>(
    null,
  );
  const [binAction, setBinAction] = useState<
    | { type: "wipe" }
    | { type: "restore-all" }
    | { type: "restore-batch"; batchId: string }
    | null
  >(null);

  // The user whose data the page shows: answers for anyone else are dropped
  // (audit B-39). Written only in event handlers, never during render.
  const shownUserRef = useRef<number | null>(null);
  // One "latest request wins" line per card (audit S-22, B-39).
  const lookup = useLatestRequest();
  const binRequest = useLatestRequest();
  const notesRequest = useLatestRequest();
  const purchasesRequest = useLatestRequest();
  const headerRequest = useLatestRequest();

  const loadBin = (id: number) => {
    // A late "op finished" callback for a user who is no longer shown must
    // not replace (or even race) the shown user's bin.
    if (shownUserRef.current !== id) return;
    setBinFailed(false);
    binRequest.run(api.getPixelDeletions(id), setBin, () => setBinFailed(true));
  };

  const loadNotes = (id: number) => {
    if (shownUserRef.current !== id) return;
    setNotesFailed(false);
    notesRequest.run(
      api.getAdminUserNotes(id),
      ({ notes }) => setNotes(notes),
      () => setNotesFailed(true),
    );
  };

  const loadPurchases = (id: number) => {
    if (shownUserRef.current !== id) return;
    setPurchasesFailed(false);
    purchasesRequest.run(
      api.getAdminUserPurchases(id),
      ({ purchases }) => setPurchases(purchases ?? []),
      () => setPurchasesFailed(true),
    );
  };

  // Answers of a superseded lookup are dropped (audit F5-11).
  const load = (id: number) => {
    const current = lookup.begin();
    shownUserRef.current = id;
    headerRequest.cancel();
    setLoading(true);
    setNotFound(false);
    nameSearch.cancel();
    setFound(null);
    setSameIpOpen(false);
    setUser(null);
    setNotes(null);
    setNotesFailed(false);
    setStats(null);
    setStatsFailed(false);
    setPurchases(null);
    setPurchasesFailed(false);
    setBin(null);
    setBinFailed(false);
    api
      .getAdminUser(id)
      .then((detail) => {
        if (!current()) return;
        setUser(detail);
        loadNotes(id);
        // A failed history fetch shows an error line instead of an endless spinner (audit F5-10).
        api.getAdminUserTickets(id).then((result) => current() && setStats(result)).catch(() => current() && setStatsFailed(true));
        loadPurchases(id);
        loadBin(id);
      })
      .catch(() => current() && setNotFound(true))
      .finally(() => current() && setLoading(false));
  };

  // Group F: /admin/users?user=12 opens that account (the link requests page links here).
  useEffect(() => {
    const id = parsePositiveId(new URLSearchParams(window.location.search).get("user") ?? "");
    if (id === null) return;
    // After the first paint: the lookup sets state.
    const timer = window.setTimeout(() => load(id), 0);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the page opens
  }, []);

  /** Refreshes the header (standing, name, role) in place after a panel action (audit B-68). */
  const refreshHeader = (id: number) => {
    if (shownUserRef.current !== id) return;
    headerRequest.run(api.getAdminUser(id), (detail) => {
      if (shownUserRef.current === id) setUser(detail);
    });
  };

  const onSearch = (event: FormEvent) => {
    event.preventDefault();
    // "12abc" is not user 12 (audit T-7).
    const id = parsePositiveId(query);
    if (id !== null) {
      load(id);
    } else {
      // Text that is not an ID searches names; the previous user is cleared (audit F5-15).
      lookup.cancel();
      shownUserRef.current = null;
      setUser(null);
      setNotFound(false);
      const text = query.trim();
      // "0" or "-5" is a bad ID, not a name.
      if (/^[+-]?\d+$/.test(text)) {
        setFound(null);
        setNotFound(true);
        return;
      }
      if (text.length < 2) {
        setFound({ state: "short" });
        return;
      }
      setFound({ state: "loading" });
      nameSearch.run(
        api.searchAdminUsers(text),
        ({ results }) => setFound({ state: "done", results }),
        () => setFound({ state: "error" }),
      );
    }
  };

  const userId = user?.userId ?? user?.id;

  /** Busy flag + error toast around one mutation (audit S4: nine handlers repeated it). */
  const run = <T,>(call: Promise<T>, onSuccess: (result: T) => void) => {
    setBusy(true);
    call
      .then(onSuccess)
      .catch((e: unknown) => toast.error(e instanceof ApiError ? e.message : t("common.error.title")))
      .finally(() => setBusy(false));
  };

  const applyDroplets = () => {
    // "12abc" or "1.9" sends nothing (audit T-7: parseInt sent 12 and 1).
    const delta = parseWholeNumber(dropletDelta);
    if (!userId || delta === null || delta === 0) return;
    run(api.setAdminUserDroplets(userId, delta), () => {
      toast.success(t("admin.users.adjustDroplets.success"));
      setDropletDelta("");
      load(userId);
    });
  };

  const removeSuspension = () => {
    if (!userId || !confirm) return;
    // Unbans restore the user's binned pixels in the background — track it.
    const unbanOpId = confirm === "ban" ? crypto.randomUUID() : undefined;
    const action = confirm === "ban" ? api.removeBan(userId, unbanOpId) : api.removeTimeout(userId);
    run(action, () => {
      toast.success(t("common.done"));
      setConfirm(null);
      load(userId);
      if (unbanOpId) {
        // The bin card refetches once the background restore is done (audit F5-A-4).
        trackPixelOpProgress(t("pixelops.restore.label"), unbanOpId, t("pixelops.restore.unbanDone"), () => loadBin(userId));
      }
    });
  };

  const runPunish = () => {
    if (!userId || !punish) return;
    // Bans wipe pixels in the background — track with the progress toast.
    const banOpId = punish === "ban" ? crypto.randomUUID() : undefined;
    run(api.staffPunish(userId, punish, punishReason, banOpId), () => {
      toast.success(t("common.done"));
      setPunish(null);
      load(userId);
      if (banOpId) {
        trackPixelOpProgress(t("pixelops.wipe.label"), banOpId, t("pixelops.wipe.banDone"), () => loadBin(userId));
      }
    });
  };

  const applyEmail = () => {
    if (!userId || emailDraft.trim().length === 0) return;
    run(api.setAdminUserEmail(userId, emailDraft.trim()), () => {
      toast.success(t("admin.users.setEmail.success"));
      setEmailDraft("");
      load(userId);
    });
  };

  const nameDraftInvalid = nameDraft.trim().length > 0 && !NAME_PATTERN.test(nameDraft.trim());
  const applyName = () => {
    if (!userId || !NAME_PATTERN.test(nameDraft.trim())) return;
    run(api.setAdminUserName(userId, nameDraft.trim()), ({ name }) => {
      toast.success(t("admin.users.setName.success", { name }));
      setNameDraft("");
      load(userId);
    });
  };

  const applyLoginName = () => {
    if (!userId || !NAME_PATTERN.test(loginDraft.trim())) return;
    run(api.setAdminUserLoginName(userId, loginDraft.trim()), ({ loginName }) => {
      toast.success(t("admin.users.setLoginName.success", { name: loginName }));
      setLoginDraft("");
      setLoginConfirm(false);
      load(userId);
    });
  };

  const checkRecoveryCode = () => {
    if (!userId || recoveryDraft.trim().length === 0) return;
    setRecoveryResult(null);
    run(api.verifyRecoveryCode(userId, recoveryDraft.trim()), setRecoveryResult);
  };

  const applyRole = () => {
    if (!userId || !pendingRole) return;
    run(api.setAdminUserRole(userId, pendingRole), () => {
      toast.success(t("admin.users.role.success"));
      setPendingRole(null);
      load(userId);
    });
  };

  const addNote = () => {
    if (!userId || noteDraft.trim().length === 0) return;
    run(api.addAdminUserNote(userId, noteDraft.trim()), () => {
      setNoteDraft("");
      // Only while this user is still shown (audit B-39).
      loadNotes(userId);
    });
  };

  const runBinAction = () => {
    if (!userId || !binAction) return;
    const action = binAction;
    // The dialog closes right away — progress lives in a bottom-right toast.
    setBinAction(null);
    const op =
      action.type === "wipe"
        ? withPixelOpProgress(
            t("pixelops.wipe.label"),
            (opId) => api.wipeUserPixels(userId, opId),
            ({ deleted }) => t("moderation.wipe.success", { count: deleted }),
          )
        : withPixelOpProgress(
            t("pixelops.restore.label"),
            (opId) =>
              action.type === "restore-batch"
                ? api.restorePixelBatch(action.batchId, opId)
                : api.restoreUserPixels(userId, opId),
            ({ restored, skipped }) => t("pixelbin.restore.success", { count: restored, skipped }),
          );
    void op.finally(() => loadBin(userId));
  };

  const sendReset = () => {
    if (!userId) return;
    run(api.adminSendPasswordReset(userId), (result) => {
      setResetConfirm(false);
      if (result.delivery === "manual") {
        setResetResult(result);
      } else {
        toast.success(
          result.delivery === "email"
            ? t("admin.users.sendReset.delivered.email")
            : result.delivery === "discord"
              ? t("admin.users.sendReset.delivered.discord")
              : t("admin.users.sendReset.delivered.notification"),
        );
      }
    });
  };

  const causeLabel = (cause: string): string => {
    switch (cause) {
      case "user-wipe":
        return t("pixelbin.cause.user-wipe");
      case "area-wipe":
        return t("pixelbin.cause.area-wipe");
      case "ban":
        return t("pixelbin.cause.ban");
      case "erase":
        return t("pixelbin.cause.erase");
      case "template-restore":
        return t("pixelbin.cause.template-restore");
      default:
        return cause;
    }
  };

  // Mirrors the server: only the owner changes the owner.
  const ownerLocked = !!user && !mayActOn(me?.role, user.role);
  const roleLabel = user ? ROLE_LABELS[user.role] : undefined;
  const banned = !!user?.ban_reason;
  // eslint-disable-next-line react-hooks/purity -- "now" is intrinsic to a standing check
  const timedOut = !!user?.timeout_until && new Date(user.timeout_until).getTime() > Date.now();

  return (
    <div className="flex flex-col gap-6">
      <Card>
        <CardContent className="pt-6">
          <form onSubmit={onSearch} className="flex flex-wrap items-end gap-3">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="user-id">{t("admin.users.searchLabel")}</Label>
              <Input
                id="user-id"
                maxLength={32}
                autoComplete="off"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                enterKeyHint="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                className="w-56 max-w-full"
                required
              />
            </div>
            <Button type="submit" disabled={loading}>
              <Search className="mr-2 size-4" aria-hidden />
              {t("common.lookUp")}
            </Button>
            <p className="basis-full text-xs text-text-muted">{t("admin.users.searchHint")}</p>
          </form>
        </CardContent>
      </Card>

      {loading ? <LoadingState /> : null}
      {notFound ? <ErrorState title={t("admin.users.notFound")} /> : null}
      {found?.state === "loading" ? <LoadingState /> : null}
      {found?.state === "short" ? <EmptyState title={t("admin.users.search.tooShort")} /> : null}
      {found?.state === "error" ? <ErrorState title={t("admin.users.search.error")} /> : null}
      {found?.state === "done" && found.results.length === 0 ? <EmptyState title={t("admin.users.search.none")} /> : null}
      {found?.state === "done" && found.results.length > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle>{t("admin.users.search.results")}</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-2">
            <ul className="grid grid-cols-1 gap-2 lg:grid-cols-2">
              {found.results.map((account) => (
                <li key={account.id}>
                  <AccountRow
                    account={account}
                    onOpen={(id) => {
                      setQuery(String(id));
                      load(id);
                    }}
                  />
                </li>
              ))}
            </ul>
            {found.results.length >= 20 ? <p className="text-xs text-text-muted">{t("admin.users.search.capped")}</p> : null}
          </CardContent>
        </Card>
      ) : null}
      {user && sameIpOpen ? (
        <SameIpAccountsDialog
          userId={user.id}
          userName={user.name}
          count={user.same_ip_accounts ?? 0}
          onClose={() => setSameIpOpen(false)}
          onOpenUser={(id) => {
            setQuery(String(id));
            load(id);
          }}
        />
      ) : null}

      {user ? (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <Card className="lg:col-span-2">
            <CardHeader>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <UserChip user={{ id: userId, name: user.name, picture: user.picture }} />
                <div className="flex flex-wrap items-center gap-2">
                  <StatusBadge kind="info">{roleLabel ? t(roleLabel) : user.role}</StatusBadge>
                  <AccountStandingBadge banned={banned} timeoutUntil={user.timeout_until} />
                  {user.email_verified ? (
                    <Badge
                      variant="outline"
                      className="gap-1.5 border-transparent bg-success-bg font-medium text-success"
                      title={t("admin.users.emailVerified.title")}
                    >
                      <MailCheck className="size-3.5" aria-hidden />
                      <span aria-hidden>{t("admin.users.emailVerified")}</span>
                      <span className="sr-only">{t("admin.users.emailVerified.title")}</span>
                    </Badge>
                  ) : null}
                  {banned && user.ban_reason ? (
                    <StatusBadge kind="danger">
                      {BAN_REASON_MESSAGES[user.ban_reason as BanReason] ?? user.ban_reason}
                    </StatusBadge>
                  ) : null}
                </div>
              </div>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <Fact label={t("admin.users.droplets")} value={user.droplets.toLocaleString()} />
                <Fact label={t("admin.users.pixels")} value={(user.pixels_painted ?? 0).toLocaleString()} />
                <Fact label={t("admin.users.reported")} value={user.reported_times ?? 0} />
                <Fact label={t("admin.users.timeouts")} value={user.timeouts_count ?? 0} />
                <Fact
                  label={t("admin.users.sameIp")}
                  value={
                    (user.same_ip_accounts ?? 0) > 0 ? (
                      <span className="flex items-center justify-between gap-2">
                        <span className="tabular-nums">{user.same_ip_accounts.toLocaleString()}</span>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="h-7 max-sm:h-11"
                          aria-label={t("admin.users.sameIp.viewLabel", { count: user.same_ip_accounts.toLocaleString() })}
                          onClick={() => setSameIpOpen(true)}
                        >
                          {t("admin.users.sameIp.view")}
                        </Button>
                      </span>
                    ) : (
                      0
                    )
                  }
                />
                <Fact label={t("admin.users.discord")} value={user.discord || "-"} />
                <Fact label={t("admin.users.alliance")} value={user.alliance_name ?? (user.alliance_id ? `#${user.alliance_id}` : "-")} />
                <Fact label={t("admin.users.phone")} value={user.phone_validated ? "✓" : "-"} />
              </div>

              {ownerLocked ? (
                <p className="border-t border-border pt-4 text-sm text-text-muted">{t("staffProfile.ownerProtected")}</p>
              ) : (
              <div className="flex flex-wrap items-end gap-3 border-t border-border pt-4">
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="droplet-delta">{t("admin.users.adjustDroplets")}</Label>
                  <Input
                    id="droplet-delta"
                    inputMode="numeric"
                    placeholder="+1000 / -1000"
                    value={dropletDelta}
                    onChange={(e) => setDropletDelta(e.target.value)}
                    className="w-36"
                  />
                </div>
                <Button variant="outline" onClick={applyDroplets} disabled={busy}>
                  <Droplets className="mr-2 size-4" aria-hidden />
                  {t("common.apply")}
                </Button>
                <Button variant="outline" onClick={() => setResetConfirm(true)} disabled={busy}>
                  <KeyRound className="mr-2 size-4" aria-hidden />
                  {t("admin.users.sendReset")}
                </Button>
                {/* Group F: only for an account linked from its link form */}
                <FormLinkAction user={user} disabled={busy} onRemoved={() => refreshHeader(user.id)} />
                {banned ? (
                  <Button variant="destructive" onClick={() => setConfirm("ban")} disabled={busy}>
                    {t("admin.users.removeBan")}
                  </Button>
                ) : null}
                {timedOut ? (
                  <Button variant="destructive" onClick={() => setConfirm("timeout")} disabled={busy}>
                    {t("admin.users.removeTimeout")}
                  </Button>
                ) : null}
                {/* Direct punish — the same actions as the moderation panel
                    below, surfaced here where suspensions are managed. */}
                {!banned || !timedOut ? (
                  <div className="flex flex-col gap-1.5">
                    <Label htmlFor="admin-punish-reason">{t("moderation.resolve.banReason")}</Label>
                    <Select
                      value={punishReason}
                      onValueChange={(value) => setPunishReason(value as BanReason)}
                    >
                      <SelectTrigger id="admin-punish-reason" className="w-full sm:w-52" disabled={busy}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {/* The one staff list: doxxing and multi-accounting too (audit B-69). */}
                        {BAN_REASONS.map((value) => (
                          <SelectItem key={value} value={value}>
                            {BAN_REASON_MESSAGES[value]}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                ) : null}
                {!timedOut ? (
                  <Button variant="secondary" onClick={() => setPunish("timeout")} disabled={busy}>
                    <Clock3 className="mr-2 size-4" aria-hidden />
                    {t("moderation.resolve.timeout")}
                  </Button>
                ) : null}
                {!banned ? (
                  <Button variant="destructive" onClick={() => setPunish("ban")} disabled={busy}>
                    <Ban className="mr-2 size-4" aria-hidden />
                    {t("moderation.resolve.ban")}
                  </Button>
                ) : null}
                {/* Name management — set a chosen display name (the softer
                    sibling of the moderation card's "Reset name"). */}
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="user-name">{t("admin.users.setName")}</Label>
                  <div className="flex items-center gap-2">
                    <Input
                      id="user-name"
                      className="w-44"
                      maxLength={NAME_MAX_LENGTH}
                      autoCapitalize="none"
                      autoCorrect="off"
                      spellCheck={false}
                      placeholder={user.name}
                      value={nameDraft}
                      onChange={(e) => setNameDraft(e.target.value)}
                      disabled={busy}
                      aria-invalid={nameDraftInvalid}
                      aria-describedby="user-name-hint"
                    />
                    <Button
                      variant="outline"
                      disabled={busy || !NAME_PATTERN.test(nameDraft.trim())}
                      onClick={applyName}
                    >
                      {t("admin.users.setName.apply")}
                    </Button>
                  </div>
                  <p id="user-name-hint" className={`text-xs ${nameDraftInvalid ? "text-danger" : "text-text-muted"}`}>
                    {t("account.username.rules")}
                  </p>
                </div>
                {/* The name the player signs in with (sign-up rules, unique). */}
                <div className="flex w-full flex-col gap-1.5 sm:w-auto">
                  <Label htmlFor="user-login-name">{t("admin.users.setLoginName")}</Label>
                  <div className="flex items-center gap-2">
                    <Input
                      id="user-login-name"
                      className="min-w-0 flex-1 sm:w-44 sm:flex-none"
                      maxLength={NAME_MAX_LENGTH}
                      placeholder={user.login_name ?? ""}
                      value={loginDraft}
                      onChange={(e) => setLoginDraft(e.target.value)}
                      disabled={busy}
                    />
                    <Button
                      variant="outline"
                      disabled={busy || !NAME_PATTERN.test(loginDraft.trim())}
                      onClick={() => setLoginConfirm(true)}
                      className="shrink-0"
                    >
                      {t("admin.users.setLoginName.apply")}
                    </Button>
                  </div>
                </div>
                {/* Email management — players choose their email ONCE; all
                    changes after that go through this control. Setting a new
                    address restarts click-link verification. */}
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="user-email">{t("admin.users.setEmail")}</Label>
                  <div className="flex items-center gap-2">
                    <Input
                      id="user-email"
                      type="email"
                      className="min-w-0 flex-1 sm:w-56 sm:flex-none"
                      placeholder={t("admin.users.setEmail.placeholder")}
                      value={emailDraft}
                      onChange={(e) => setEmailDraft(e.target.value)}
                      disabled={busy}
                    />
                    <Button
                      variant="outline"
                      disabled={busy || emailDraft.trim().length === 0}
                      onClick={applyEmail}
                      className="shrink-0"
                    >
                      {t("admin.users.setEmail.apply")}
                    </Button>
                  </div>
                </div>
                {/* Account recovery: match a code the player supplied against
                    the hash stored at signup — proves account ownership. */}
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="user-recovery">{t("admin.users.recovery")}</Label>
                  <div className="flex flex-wrap items-center gap-2">
                    <Input
                      id="user-recovery"
                      className="min-w-0 flex-1 font-mono uppercase sm:w-56 sm:flex-none"
                      placeholder="XXXX-XXXX-XXXX-XXXX"
                      value={recoveryDraft}
                      onChange={(e) => {
                        setRecoveryDraft(e.target.value);
                        setRecoveryResult(null);
                      }}
                      disabled={busy}
                    />
                    <Button
                      variant="outline"
                      disabled={busy || recoveryDraft.trim().length === 0}
                      onClick={checkRecoveryCode}
                      className="shrink-0"
                    >
                      <KeyRound className="mr-1.5 size-4" aria-hidden />
                      {t("admin.users.recovery.check")}
                    </Button>
                    {recoveryResult ? (
                      <StatusBadge
                        kind={
                          !recoveryResult.hasCode
                            ? "timeout"
                            : recoveryResult.match
                              ? "success"
                              : "danger"
                        }
                      >
                        {!recoveryResult.hasCode
                          ? t("admin.users.recovery.noCode")
                          : recoveryResult.match
                            ? t("admin.users.recovery.match")
                            : t("admin.users.recovery.noMatch")}
                      </StatusBadge>
                    ) : null}
                  </div>
                  <p className="text-xs text-text-muted">{t("admin.users.recovery.hint")}</p>
                </div>
                {/* Role management — admins only reach this page; the server
                    additionally rejects changing your own role. */}
                {me && userId !== me.id && user.role !== "owner" ? (
                  <div className="flex flex-col gap-1.5">
                    <Label htmlFor="user-role">{t("admin.users.role")}</Label>
                    <Select
                      value={user.role}
                      onValueChange={(value) => {
                        if (value !== user.role) setPendingRole(value as "user" | "moderator" | "admin");
                      }}
                    >
                      <SelectTrigger id="user-role" className="w-40" disabled={busy}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="user">{t("admin.users.role.user")}</SelectItem>
                        <SelectItem value="moderator">{t("admin.users.role.moderator")}</SelectItem>
                        <SelectItem value="admin">{t("admin.users.role.admin")}</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                ) : null}
              </div>
              )}
              {ownerLocked ? null : (
                <VpnAllowSwitch key={user.id} user={user} disabled={busy} onChanged={() => refreshHeader(user.id)} />
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">{t("admin.users.tickets.title")}</CardTitle>
            </CardHeader>
            <CardContent>
              {stats ? (
                <div className="grid grid-cols-2 gap-2">
                  <Fact label={t("admin.users.tickets.closed")} value={stats.closedTotal} />
                  <Fact label={t("admin.users.tickets.ignored")} value={stats.ignored} />
                  <Fact label={t("admin.users.tickets.timeouts")} value={stats.timeouts} />
                  <Fact label={t("admin.users.tickets.bans")} value={stats.bans} />
                  <Fact label={t("admin.users.tickets.filed")} value={stats.rclosedTotal} />
                </div>
              ) : statsFailed ? (
                <ErrorState title={t("common.error.title")} className="min-h-24" />
              ) : (
                <LoadingState className="min-h-24" />
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">{t("admin.users.notes")}</CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              {notesFailed ? (
                <ErrorState className="min-h-24" onRetry={() => userId && loadNotes(userId)} />
              ) : notes === null ? (
                <LoadingState className="min-h-24" />
              ) : notes.length === 0 ? (
                <EmptyState title={t("admin.users.notes.empty")} className="min-h-24" />
              ) : (
                <ul className="flex flex-col gap-2">
                  {notes.map((note) => (
                    <li key={note.id} className="rounded-lg border border-border p-2.5">
                      <p className="whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{note.note}</p>
                      <p className="mt-1 text-xs text-text-muted">
                        {note.author.name} ({note.author.role}) · {new Date(note.createdAt).toLocaleString()}
                      </p>
                    </li>
                  ))}
                </ul>
              )}
              <div className="flex flex-col gap-2">
                <Textarea
                  value={noteDraft}
                  onChange={(e) => setNoteDraft(e.target.value)}
                  placeholder={t("admin.users.notes.placeholder")}
                  rows={2}
                />
                <Button variant="outline" size="sm" className="self-end" onClick={addNote} disabled={busy || !noteDraft.trim()}>
                  <StickyNote className="mr-2 size-4" aria-hidden />
                  {t("admin.users.notes.add")}
                </Button>
              </div>
            </CardContent>
          </Card>

          <Card className="lg:col-span-2">
            <CardHeader>
              <CardTitle className="text-base">{t("admin.users.purchases")}</CardTitle>
            </CardHeader>
            <CardContent>
              {purchasesFailed ? (
                <ErrorState className="min-h-16" onRetry={() => userId && loadPurchases(userId)} />
              ) : purchases === null ? (
                <LoadingState className="min-h-16" />
              ) : purchases.length === 0 ? (
                <EmptyState title={t("admin.users.purchases.empty")} className="min-h-16" />
              ) : (
                <ul className="flex flex-col gap-1.5">
                  {purchases.map((purchase) => (
                    <li key={purchase.id} className="flex items-center justify-between rounded-lg border border-border px-3 py-2 text-sm">
                      <span>
                        #{purchase.productId}
                        {purchase.variant !== undefined ? ` · variant ${purchase.variant}` : ""} × {purchase.amount}
                      </span>
                      <span className="text-text-muted">
                        {purchase.dropletsSpent.toLocaleString()} · {new Date(purchase.createdAt).toLocaleDateString()}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
          <Card className="lg:col-span-2">
            <CardHeader>
              <CardTitle className="text-base">{t("staffProfile.title")}</CardTitle>
            </CardHeader>
            <CardContent>
              {userId ? <UserProfileModeration userId={userId} onChanged={() => refreshHeader(userId)} /> : null}
            </CardContent>
          </Card>

          <Card className="lg:col-span-2">
            <CardHeader>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <CardTitle className="text-base">{t("pixelbin.title")}</CardTitle>
                <div className="flex flex-wrap gap-2">
                  {ownerLocked ? null : (
                    <Button
                      variant="destructive"
                      size="sm"
                      disabled={busy}
                      onClick={() => setBinAction({ type: "wipe" })}
                    >
                      <Eraser className="mr-2 size-4" aria-hidden />
                      {t("moderation.wipe")}
                    </Button>
                  )}
                  {bin && bin.batches.length > 0 ? (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={busy}
                      onClick={() => setBinAction({ type: "restore-all" })}
                    >
                      <ArchiveRestore className="mr-2 size-4" aria-hidden />
                      {t("pixelbin.restoreAll")}
                    </Button>
                  ) : null}
                </div>
              </div>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              <p className="text-xs text-text-muted">
                {t("pixelbin.description", { days: bin?.appealDays ?? 90 })}
              </p>
              {bin && bin.batches.length >= BIN_LIST_CAP ? (
                <p className="text-xs text-text-muted">{t("common.showingNewest", { count: bin.batches.length })}</p>
              ) : null}
              {binFailed ? (
                // A failed load is not "No deleted pixels": the admin could skip a restore (audit B-67).
                <ErrorState className="min-h-16" onRetry={() => userId && loadBin(userId)} />
              ) : bin === null ? (
                <LoadingState className="min-h-16" />
              ) : bin.batches.length === 0 ? (
                <EmptyState title={t("pixelbin.empty")} className="min-h-16" />
              ) : (
                <ul className="flex flex-col gap-1.5">
                  {bin.batches.map((batch) => (
                    <li
                      key={batch.batchId}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border px-3 py-2 text-sm"
                    >
                      <span className="flex flex-wrap items-center gap-2">
                        <StatusBadge kind={batch.cause === "ban" ? "danger" : "warning"}>
                          {causeLabel(batch.cause)}
                        </StatusBadge>
                        <span className="font-medium tabular-nums">
                          {t("common.pixelCount", { count: batch.count.toLocaleString() })}
                        </span>
                        <span className="text-xs text-text-muted">
                          {batch.deletedBy > 0
                            ? t("pixelbin.deletedBy", { name: batch.deletedByName ?? `#${batch.deletedBy}` })
                            : t("pixelbin.deletedBySystem")}
                          {" · "}
                          {new Date(batch.deletedAt).toLocaleString()}
                          {" · "}
                          {t("pixelbin.expires", { date: new Date(batch.expiresAt).toLocaleDateString() })}
                        </span>
                      </span>
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={busy}
                        onClick={() => setBinAction({ type: "restore-batch", batchId: batch.batchId })}
                      >
                        <ArchiveRestore className="mr-1.5 size-4" aria-hidden />
                        {t("pixelbin.restore")}
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        </div>
      ) : null}

      <ConfirmDialog
        open={confirm !== null}
        onOpenChange={(open) => !open && setConfirm(null)}
        destructive
        busy={busy}
        title={
          confirm === "ban"
            ? t("admin.users.removeBan.confirm", { name: user?.name ?? "" })
            : t("admin.users.removeTimeout.confirm", { name: user?.name ?? "" })
        }
        onConfirm={removeSuspension}
      />

      <ConfirmDialog
        open={punish !== null}
        onOpenChange={(open) => !open && setPunish(null)}
        destructive
        busy={busy}
        title={
          punish === "ban"
            ? t("moderation.resolve.confirm.ban.title", { name: user?.name ?? "" })
            : t("moderation.resolve.confirm.timeout.title", { name: user?.name ?? "" })
        }
        description={
          punish === "ban"
            ? t("moderation.resolve.confirm.ban.body")
            : t("moderation.resolve.confirm.timeout.body")
        }
        confirmLabel={punish === "ban" ? t("moderation.resolve.ban") : t("moderation.resolve.timeout")}
        onConfirm={runPunish}
      />

      {/* Password reset: confirm + manual-link fallback */}
      <ConfirmDialog
        open={resetConfirm}
        onOpenChange={setResetConfirm}
        busy={busy}
        title={t("admin.users.sendReset.confirm", { name: user?.name ?? "" })}
        description={t("admin.users.sendReset.body")}
        confirmLabel={t("admin.users.sendReset")}
        onConfirm={sendReset}
      />
      <ConfirmDialog
        open={resetResult !== null}
        onOpenChange={(next) => !next && setResetResult(null)}
        title={t("admin.users.sendReset.manual.title")}
        description={
          <span className="flex flex-col gap-2">
            <span>{t("admin.users.sendReset.manual.body")}</span>
            <code className="break-all rounded bg-surface-sunken px-2 py-1 text-xs">
              {resetResult?.url}
            </code>
          </span>
        }
        confirmLabel={t("admin.users.sendReset.copy")}
        onConfirm={() => {
          if (!resetResult?.url) {
            setResetResult(null);
            return;
          }
          // The one-time link is shown only here: a failed copy keeps the
          // dialog open so the admin can still select it (audit R-68).
          void writeClipboard(resetResult.url).then((ok) => {
            if (ok) {
              toast.success(t("admin.users.sendReset.copied"));
              setResetResult(null);
            } else {
              toast.error(t("admin.users.sendReset.copyFailed"));
            }
          });
        }}
      />

      {/* Recycle-bin actions (wipe / restore) */}
      <ConfirmDialog
        open={binAction !== null}
        onOpenChange={(open) => !open && setBinAction(null)}
        destructive={binAction?.type === "wipe"}
        busy={busy}
        title={
          binAction?.type === "wipe"
            ? t("moderation.wipe.confirm.title", { name: user?.name ?? "" })
            : binAction?.type === "restore-all"
              ? t("pixelbin.restoreAll.confirm.title")
              : t("pixelbin.restore.confirm.title")
        }
        description={
          binAction?.type === "wipe"
            ? t("moderation.wipe.confirm.body")
            : binAction?.type === "restore-all"
              ? t("pixelbin.restoreAll.confirm.body")
              : t("pixelbin.restore.confirm.body")
        }
        confirmLabel={binAction?.type === "wipe" ? t("moderation.wipe") : t("pixelbin.restore")}
        onConfirm={runBinAction}
      />

      <ConfirmDialog
        open={loginConfirm}
        onOpenChange={(open) => !open && setLoginConfirm(false)}
        busy={busy}
        title={t("admin.users.setLoginName.confirm.title", { name: loginDraft.trim() })}
        description={t("admin.users.setLoginName.confirm.body")}
        onConfirm={applyLoginName}
      />

      <ConfirmDialog
        open={pendingRole !== null}
        onOpenChange={(open) => !open && setPendingRole(null)}
        destructive={pendingRole === "admin"}
        busy={busy}
        title={t("admin.users.role.confirm.title", {
          name: user?.name ?? "",
          role: pendingRole ?? "",
        })}
        description={
          pendingRole === "admin"
            ? t("admin.users.role.confirm.adminWarning")
            : t("admin.users.role.confirm.body")
        }
        onConfirm={applyRole}
      />
    </div>
  );
}
