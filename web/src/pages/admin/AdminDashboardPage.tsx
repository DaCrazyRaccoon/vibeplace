/**
 * `/admin/dashboard` — open-ticket totals and per-reason breakdowns.
 * Server contract: GET /admin/open-tickets-count,
 * POST /admin/severe-open-tickets-count, GET /admin/count-all-tickets,
 * GET /admin/count-all-reports (both return an object keyed by
 * underscored reasons + a total_* field).
 * The tiles and reason rows deep-link into the unified ticket browser
 * (/moderation/tickets) with the matching filters pre-selected.
 */
import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router";
import {
  AlertTriangle,
  Gift,
  Inbox,
  Info,
  Megaphone,
  Scale,
  MessagesSquare,
  Shield,
  ShieldAlert,
  ShieldHalf,
  Trash2,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";
import { api, ApiError } from "@/api";
import { onLive } from "@/lib/live";
import { debounce, LIVE_REFETCH_DEBOUNCE_MS } from "@/lib/debounce";
import type { AdminNotificationIcon, MaintenanceState, TicketCountsByReason } from "@/api/types";
import { setMaintenanceState } from "@/lib/maintenance";
import { Switch } from "@/components/ui/switch";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { parsePositiveId } from "@/lib/parse";
import { useT, type TranslationKey } from "@/i18n";

/** Same icons + colors the player-side NotificationsPanel renders. */
const NOTIFICATION_ICONS: Array<{
  value: AdminNotificationIcon;
  labelKey: TranslationKey;
  Icon: LucideIcon;
  className: string;
}> = [
  { value: "info", labelKey: "admin.notify.icon.info", Icon: Info, className: "text-primary" },
  { value: "warning", labelKey: "admin.notify.icon.warning", Icon: AlertTriangle, className: "text-warning" },
  { value: "maintenance", labelKey: "admin.notify.icon.maintenance", Icon: Wrench, className: "text-text-muted" },
  { value: "moderation", labelKey: "admin.notify.icon.moderation", Icon: Shield, className: "text-danger" },
  { value: "gift", labelKey: "admin.notify.icon.gift", Icon: Gift, className: "text-success" },
];

const REASON_ROWS: Array<{ key: string; labelKey: TranslationKey }> = [
  { key: "griefing", labelKey: "banReason.griefing" },
  { key: "inappropriate_content", labelKey: "banReason.inappropriate-content" },
  { key: "hate_speech", labelKey: "banReason.hate-speech" },
  { key: "doxxing", labelKey: "banReason.doxxing" },
  { key: "bot", labelKey: "banReason.bot" },
  { key: "other", labelKey: "banReason.other" },
];

function ReasonCard({
  title,
  counts,
  total,
}: {
  title: string;
  counts: TicketCountsByReason | null;
  total: number | null;
}) {
  const t = useT();
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{title}</CardTitle>
      </CardHeader>
      <CardContent>
        {/* The table is there from the first paint (dashes until the counts
            land), so nothing below it moves when they do. */}
        <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("moderation.resolve.banReason")}</TableHead>
                <TableHead className="text-right">{t("admin.stats.total")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {REASON_ROWS.map(({ key, labelKey }) => (
                <TableRow key={key}>
                  <TableCell className="p-0">
                    <Link
                      to={`/moderation/tickets?status=open&reason=${key.replaceAll("_", "-")}`}
                      className="block px-2 py-2 text-primary underline-offset-4 hover:underline"
                    >
                      {t(labelKey)}
                    </Link>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {counts === null ? "-" : ((counts as unknown as Record<string, number>)[key] ?? 0)}
                  </TableCell>
                </TableRow>
              ))}
              <TableRow className="font-semibold">
                <TableCell>{t("admin.stats.total")}</TableCell>
                <TableCell className="text-right tabular-nums">{counts === null ? "-" : (total ?? 0)}</TableCell>
              </TableRow>
            </TableBody>
          </Table>
      </CardContent>
    </Card>
  );
}

/** Composer: notify one user or broadcast to everyone, with icon presets. */
function NotificationComposer() {
  const t = useT();
  const [target, setTarget] = useState<"all" | "user">("all");
  const [userId, setUserId] = useState("");
  const [icon, setIcon] = useState<AdminNotificationIcon>("info");
  const [title, setTitle] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  /** A broadcast reaches every player: it waits for a confirmation (audit B-46). */
  const [confirmAll, setConfirmAll] = useState(false);

  const deliver = (id: number | null) => {
    setBusy(true);
    api
      .sendAdminNotification({
        target,
        ...(target === "user" && id !== null ? { userId: id } : {}),
        icon,
        title: title.trim(),
        message: message.trim(),
      })
      .then(() => {
        toast.success(target === "all" ? t("admin.notify.sent.all") : t("admin.notify.sent.user"));
        setTitle("");
        setMessage("");
        setConfirmAll(false);
      })
      .catch((e: unknown) => toast.error(e instanceof ApiError ? e.message : t("common.error.title")))
      .finally(() => setBusy(false));
  };

  const send = () => {
    if (target === "all") {
      setConfirmAll(true);
      return;
    }
    // "4x" is not user 4 (audit T-7).
    const id = parsePositiveId(userId);
    if (id === null) {
      toast.error(t("admin.notify.badUser"));
      return;
    }
    deliver(id);
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Megaphone className="size-4 text-primary" aria-hidden />
          {t("admin.notify.title")}
        </CardTitle>
        <CardDescription>{t("admin.notify.body")}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <div className="flex flex-wrap items-end gap-3">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="notify-target">{t("admin.notify.target")}</Label>
            <Select value={target} onValueChange={(value) => setTarget(value as "all" | "user")}>
              <SelectTrigger id="notify-target" className="w-40">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{t("admin.notify.target.all")}</SelectItem>
                <SelectItem value="user">{t("admin.notify.target.user")}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {target === "user" ? (
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="notify-user">{t("common.userId")}</Label>
              <Input
                id="notify-user"
                inputMode="numeric"
                placeholder="42"
                value={userId}
                onChange={(e) => setUserId(e.target.value)}
                className="w-28"
              />
            </div>
          ) : null}
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="notify-icon">{t("admin.notify.icon")}</Label>
            <Select value={icon} onValueChange={(value) => setIcon(value as AdminNotificationIcon)}>
              <SelectTrigger id="notify-icon" className="w-44">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {NOTIFICATION_ICONS.map(({ value, labelKey, Icon, className }) => (
                  <SelectItem key={value} value={value}>
                    <span className="flex items-center gap-2">
                      <Icon className={cn("size-4", className)} aria-hidden />
                      {t(labelKey)}
                    </span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="notify-title">{t("common.titleField")}</Label>
          <Input
            id="notify-title"
            maxLength={120}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="notify-message">{t("admin.notify.message")}</Label>
          <Textarea
            id="notify-message"
            rows={3}
            maxLength={4000}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
          />
        </div>
        <Button
          className="self-end"
          disabled={busy || title.trim().length === 0 || message.trim().length === 0}
          onClick={send}
        >
          <Megaphone className="mr-2 size-4" aria-hidden />
          {t("admin.notify.send")}
        </Button>
      </CardContent>
      <ConfirmDialog
        open={confirmAll}
        onOpenChange={(open) => !open && setConfirmAll(false)}
        destructive
        busy={busy}
        title={t("admin.notify.confirmAll.title")}
        description={
          <span className="flex flex-col gap-2">
            <span>{t("admin.notify.confirmAll.body")}</span>
            <span className="font-medium text-text">{title.trim()}</span>
          </span>
        }
        confirmLabel={t("admin.notify.send")}
        onConfirm={() => deliver(null)}
      />
    </Card>
  );
}

/** The maintenance banner: on or off, and its text. The Discord bot has the same switch. */
function MaintenanceCard() {
  const t = useT();
  const [live, setLive] = useState<MaintenanceState | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    api
      .getMaintenance()
      .then((state) => {
        if (!alive) return;
        setLive(state);
        setMessage(state.message ?? "");
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  const save = (on: boolean, done: TranslationKey) => {
    setBusy(true);
    api
      // The expected end is kept when only the text changes.
      .setMaintenance({ on, message: message.trim() || null, ...(on && live?.on ? { endsAt: live.endsAt } : {}) })
      .then((state) => {
        setLive(state);
        setMessage(state.message ?? "");
        setMaintenanceState(state);
        toast.success(t(done));
      })
      .catch((e: unknown) => toast.error(e instanceof ApiError ? e.message : t("common.error.title")))
      .finally(() => setBusy(false));
  };

  const on = live?.on ?? false;
  const textChanged = on && message.trim() !== (live?.message ?? "");

  return (
    <Card className="lg:col-span-2">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Wrench className="size-4 text-warning" aria-hidden />
          {t("admin.maintenance.title")}
        </CardTitle>
        <CardDescription>{t("admin.maintenance.body")}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-wrap items-end gap-3">
        <div className="flex min-w-0 flex-1 basis-64 flex-col gap-1.5">
          <Label htmlFor="maintenance-message">{t("admin.maintenance.message")}</Label>
          <Input
            id="maintenance-message"
            maxLength={160}
            placeholder={t("maintenance.default")}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
          />
        </div>
        {textChanged ? (
          <Button variant="outline" disabled={busy} onClick={() => save(true, "admin.maintenance.saved")}>
            {t("admin.maintenance.save")}
          </Button>
        ) : null}
        <div className="flex h-10 items-center gap-2">
          <Label htmlFor="maintenance-on">{t("admin.maintenance.switch")}</Label>
          <Switch
            id="maintenance-on"
            checked={on}
            disabled={busy || live === null}
            onCheckedChange={(next) => save(next, next ? "admin.maintenance.turnedOn" : "admin.maintenance.turnedOff")}
          />
        </div>
      </CardContent>
    </Card>
  );
}

export default function AdminDashboardPage() {
  const t = useT();
  const [open, setOpen] = useState<number | null>(null);
  const [severe, setSevere] = useState<number | null>(null);
  const [appeals, setAppeals] = useState<number | null>(null);
  /** Open Discord tickets: null on a site without the bot. */
  const [discord, setDiscord] = useState<number | null>(null);
  useEffect(() => {
    const read = () => {
      api.getDiscordTicketCount().then(({ enabled, open: count }) => setDiscord(enabled ? count : null)).catch(() => {});
    };
    read();
    return onLive("discord-ticket", read);
  }, []);
  const [ticketCounts, setTicketCounts] = useState<TicketCountsByReason | null>(null);

  const loadTicketCounts = useCallback(() => {
    api.getAdminOpenTicketsCount().then(({ tickets }) => setOpen(tickets)).catch(() => {});
    api.getAdminSevereOpenTicketsCount().then(({ tickets }) => setSevere(tickets)).catch(() => {});
    api.countAllTickets().then(setTicketCounts).catch(() => {});
  }, []);
  const loadAppealCount = useCallback(() => {
    api.getPendingAppealCount().then(({ count }) => setAppeals(count)).catch(() => {});
  }, []);
  const load = useCallback(() => {
    loadTicketCounts();
    loadAppealCount();
  }, [loadTicketCounts, loadAppealCount]);
  useEffect(load, [load]);
  // Live push: the tiles track new reports/appeals without a reload. Each
  // signal refetches only the counts it can change, and a burst refetches
  // once (audit P24/F5-5).
  useEffect(() => {
    const refetch = debounce(loadTicketCounts, LIVE_REFETCH_DEBOUNCE_MS);
    const off = onLive("ticket", refetch);
    return () => {
      off();
      refetch.cancel();
    };
  }, [loadTicketCounts]);
  useEffect(() => {
    const refetch = debounce(loadAppealCount, LIVE_REFETCH_DEBOUNCE_MS);
    const off = onLive("appeal", refetch);
    return () => {
      off();
      refetch.cancel();
    };
  }, [loadAppealCount]);

  return (
    <div className="flex flex-col gap-6">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 sm:gap-3">
        <Card className="py-0 transition-colors hover:bg-surface-sunken/50">
          <Link to="/moderation" aria-label={t("moderation.title")}>
            <CardContent className="flex items-center gap-2.5 p-3 sm:gap-3 sm:p-4">
              <div className="flex size-8 shrink-0 items-center justify-center rounded-lg sm:size-10 bg-info-bg text-primary">
                <ShieldHalf className="size-5" aria-hidden />
              </div>
              <div className="flex flex-col">
                <span className="text-sm font-semibold">{t("moderation.title")}</span>
                <span className="text-xs leading-tight text-text-muted">{t("admin.stats.moderation.hint")}</span>
              </div>
            </CardContent>
          </Link>
        </Card>
        {/* Clicking the tile opens the full browser filtered to open tickets. */}
        <Card className="py-0 transition-colors hover:bg-surface-sunken/50">
          <Link to="/moderation/tickets?status=open" aria-label={t("moderation.stats.open")}>
            <CardContent className="flex items-center gap-2.5 p-3 sm:gap-3 sm:p-4">
              <div className="flex size-8 shrink-0 items-center justify-center rounded-lg sm:size-10 bg-info-bg text-primary">
                <Inbox className="size-5" aria-hidden />
              </div>
              <div className="flex flex-col">
                <span className="text-2xl font-semibold tabular-nums">{open ?? "-"}</span>
                <span className="text-xs leading-tight text-text-muted">{t("moderation.stats.open")}</span>
              </div>
            </CardContent>
          </Link>
        </Card>
        <Card className="py-0 transition-colors hover:bg-surface-sunken/50">
          <Link to="/moderation/tickets?status=open" aria-label={t("moderation.stats.severe")}>
            <CardContent className="flex items-center gap-2.5 p-3 sm:gap-3 sm:p-4">
              <div className="flex size-8 shrink-0 items-center justify-center rounded-lg sm:size-10 bg-danger-bg text-danger">
                <ShieldAlert className="size-5" aria-hidden />
              </div>
              <div className="flex flex-col">
                <span className="text-2xl font-semibold tabular-nums">{severe ?? "-"}</span>
                <span className="text-xs leading-tight text-text-muted">{t("moderation.stats.severe")}</span>
              </div>
            </CardContent>
          </Link>
        </Card>
        {/* Pending appeals live on the moderation side — without this card
            an admin landing here would never see the queue filling up. */}
        <Card className="py-0 transition-colors hover:bg-surface-sunken/50">
          <Link to="/moderation/appeals" aria-label={t("admin.stats.pendingAppeals")}>
            <CardContent className="flex items-center gap-2.5 p-3 sm:gap-3 sm:p-4">
              <div className="flex size-8 shrink-0 items-center justify-center rounded-lg sm:size-10 bg-info-bg text-primary">
                <Scale className="size-5" aria-hidden />
              </div>
              <div className="flex flex-col">
                <span className="text-2xl font-semibold tabular-nums">{appeals ?? "-"}</span>
                <span className="text-xs leading-tight text-text-muted">{t("admin.stats.pendingAppeals")}</span>
              </div>
            </CardContent>
          </Link>
        </Card>
        <Card className="py-0 transition-colors hover:bg-surface-sunken/50">
          <Link to="/moderation/recycle-bin" aria-label={t("pixelbin.title")}>
            <CardContent className="flex items-center gap-2.5 p-3 sm:gap-3 sm:p-4">
              <div className="flex size-8 shrink-0 items-center justify-center rounded-lg sm:size-10 bg-warning-bg text-warning">
                <Trash2 className="size-5" aria-hidden />
              </div>
              <div className="flex flex-col">
                <span className="text-sm font-semibold">{t("pixelbin.title")}</span>
                <span className="text-xs leading-tight text-text-muted">{t("admin.stats.recycleBin.hint")}</span>
              </div>
            </CardContent>
          </Link>
        </Card>
        {/* Hidden on a site without the Discord bot. Last, so it moves no other tile when it loads. */}
        {discord !== null ? (
          <Card className="py-0 transition-colors hover:bg-surface-sunken/50">
            <Link to="/moderation/discord-tickets" aria-label={t("discordTickets.title")}>
              <CardContent className="flex items-center gap-2.5 p-3 sm:gap-3 sm:p-4">
                <div className="flex size-8 shrink-0 items-center justify-center rounded-lg sm:size-10 bg-info-bg text-primary">
                  <MessagesSquare className="size-5" aria-hidden />
                </div>
                <div className="flex flex-col">
                  <span className="text-2xl font-semibold tabular-nums">{discord}</span>
                  <span className="text-xs leading-tight text-text-muted">{t("discordTickets.title")}</span>
                </div>
              </CardContent>
            </Link>
          </Card>
        ) : null}
      </div>

      {/* One reason card only — in this backend every report IS a ticket
          (count-all-reports runs the identical query), so the old second
          card was a duplicate. Its slot hosts the notification composer. */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <ReasonCard
          title={t("admin.stats.byReason.tickets")}
          counts={ticketCounts}
          total={ticketCounts?.total_open_tickets ?? null}
        />
        <NotificationComposer />
        <MaintenanceCard />
      </div>
    </div>
  );
}
