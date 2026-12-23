/**
 * `/admin/moderation-logs` — the staff-action audit trail.
 * Server contract: GET /admin/moderation-logs?page&limit&action&actorId&targetUserId,
 * GET /admin/moderation-logs/:id/image (PNG preview for pixel wipes/restores).
 * Every moderation action lands here: droplet adjustments, role changes,
 * bans/unbans, timeouts, ticket resolutions, pixel wipes/restores (with a
 * rendered preview of the affected pixels) and automatic purges.
 */
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api } from "@/api";
import type { ModerationLogEntry, ModerationLogFilters, ModerationLogsResponse } from "@/api/types";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Pager } from "@/components/ui/pager";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { StatusBadge, type StatusKind } from "@/components/ui/status-badge";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/state";
import { useT } from "@/i18n";
import { parsePositiveId } from "@/lib/parse";
import { useLatestRequest } from "@/lib/use-latest-request";

// Every action the backend logs (services/moderation-log.ts callers), by
// subject (audit BUG-44/F5-12). The filter shows the groups, and the actions
// inside each, in alphabetical order of their shown names.
const ACTION_GROUPS = {
  accounts: [
    "email-set", "login-name-set", "name-reset", "name-set", "password-reset", "recovery-code-check",
    "set-droplets", "set-role", "link-approve", "link-decline", "link-remove",
    "vpn-allow", "vpn-disallow",
  ],
  alliances: ["alliance-ban-all", "alliance-image-delete", "alliance-rename", "alliance-set-owner"],
  bans: ["ban", "unban", "timeout", "remove-timeout", "appeal-approve", "appeal-reject"],
  events: ["event-create", "event-edit", "event-end", "event-payout", "event-delete", "event-poll"],
  pixels: [
    "wipe-user", "area-wipe", "area-rollback", "template-restore",
    "erase", "restore-batch", "restore-user", "purge",
  ],
  pictures: ["pfp-delete", "pfp-restore", "pfp-reset"],
  site: ["notify", "maintenance", "raid-alert", "palette-add", "palette-edit", "gallery-remove", "known-issue-add", "known-issue-remove"],
  tickets: ["ticket-ban", "ticket-claim", "ticket-ignore", "ticket-release", "ticket-reopen", "ticket-timeout", "ticket-warn"],
} as const;

type ActionGroup = keyof typeof ACTION_GROUPS;
type LoggedAction = (typeof ACTION_GROUPS)[ActionGroup][number];

function actionKind(action: string): StatusKind {
  if (["ban", "ticket-ban", "wipe-user", "area-wipe", "area-rollback", "erase", "purge", "appeal-reject"].includes(action)) return "danger";
  if (["template-restore", "timeout", "ticket-timeout", "set-role", "pfp-delete", "pfp-reset", "name-reset"].includes(action)) return "warning";
  if (["unban", "restore-batch", "restore-user", "remove-timeout", "pfp-restore", "appeal-approve"].includes(action)) return "success";
  return "info";
}

/** One array element or scalar: objects with a name show as "name #id", others as JSON (audit BUG-50b). */
function detailItem(value: unknown): string {
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    if (typeof record.name === "string" && (typeof record.id === "number" || typeof record.userId === "number")) {
      return `${record.name} #${record.id ?? record.userId}`;
    }
    return JSON.stringify(value);
  }
  return String(value);
}

/** Human line out of the JSON payload — falls back to raw key: value pairs. */
function detailsText(entry: ModerationLogEntry): string {
  const d = entry.details;
  const parts: string[] = [];
  for (const [key, value] of Object.entries(d)) {
    if (value === null || value === undefined || key === "batchId") continue;
    parts.push(`${key}: ${Array.isArray(value) ? value.map(detailItem).join(", ") : detailItem(value)}`);
  }
  return parts.join(" · ");
}

export default function AdminModerationLogsPage() {
  const t = useT();
  const [data, setData] = useState<ModerationLogsResponse | null>(null);
  const [failed, setFailed] = useState(false);
  const [page, setPage] = useState(1);
  const [action, setAction] = useState("all");
  const [actorQuery, setActorQuery] = useState("");
  const [targetQuery, setTargetQuery] = useState("");
  const [applied, setApplied] = useState<{ actorId?: number; targetUserId?: number }>({});
  const [expandedImage, setExpandedImage] = useState<number | null>(null);

  // The current list, total and pager stay visible until the next page
  // arrives; a stale answer is ignored (audit F5-13, BUG-40).
  const latest = useLatestRequest();
  const load = useCallback(() => {
    const filters: ModerationLogFilters = { page, limit: 25 };
    if (action !== "all") filters.action = action;
    if (applied.actorId) filters.actorId = applied.actorId;
    if (applied.targetUserId) filters.targetUserId = applied.targetUserId;
    latest.run(
      api.getModerationLogs(filters),
      (result) => {
        setData(result);
        setFailed(false);
      },
      () => setFailed(true),
    );
  }, [page, action, applied, latest]);

  useEffect(() => {
    load();
  }, [load]);

  const onApply = (event: FormEvent) => {
    event.preventDefault();
    // "12abc" is not user 12 (audit T-7): an invalid id filters nothing.
    const actorId = parsePositiveId(actorQuery);
    const targetUserId = parsePositiveId(targetQuery);
    setPage(1);
    setApplied({
      ...(actorId !== null ? { actorId } : {}),
      ...(targetUserId !== null ? { targetUserId } : {}),
    });
  };

  const groups = (Object.keys(ACTION_GROUPS) as ActionGroup[])
    .map((id) => ({
      id,
      label: t(`modlog.group.${id}`),
      actions: (ACTION_GROUPS[id] as readonly LoggedAction[])
        .map((value) => ({ value, label: t(`modlog.action.${value}`) }))
        .sort((x, y) => x.label.localeCompare(y.label)),
    }))
    .sort((x, y) => x.label.localeCompare(y.label));
  // The same names on the entries; an action this page does not know keeps its code.
  const names = new Map<string, string>(
    groups.flatMap((group) => group.actions.map((entry) => [entry.value, entry.label] as [string, string])),
  );

  return (
    <div className="flex flex-col gap-6">
      <Card>
        <CardContent className="pt-6">
          <form onSubmit={onApply} className="flex flex-wrap items-end gap-3">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="log-action">{t("modlog.filter.action")}</Label>
              <Select
                value={action}
                onValueChange={(value) => {
                  setPage(1);
                  setAction(value);
                }}
              >
                <SelectTrigger id="log-action" className="w-56">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{t("modlog.filter.allActions")}</SelectItem>
                  {groups.map((group) => (
                    <SelectGroup key={group.id}>
                      <SelectLabel>{group.label}</SelectLabel>
                      {group.actions.map((entry) => (
                        <SelectItem key={entry.value} value={entry.value}>
                          {entry.label}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="log-actor">{t("modlog.filter.actor")}</Label>
              <Input
                id="log-actor"
                inputMode="numeric"
                placeholder={t("modlog.filter.idPlaceholder")}
                value={actorQuery}
                onChange={(e) => setActorQuery(e.target.value)}
                className="w-28"
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="log-target">{t("modlog.filter.target")}</Label>
              <Input
                id="log-target"
                inputMode="numeric"
                placeholder={t("modlog.filter.idPlaceholder")}
                value={targetQuery}
                onChange={(e) => setTargetQuery(e.target.value)}
                className="w-28"
              />
            </div>
            <Button type="submit" variant="outline">
              {t("common.filter")}
            </Button>
            {data ? (
              <p className="text-sm text-text-muted">{t("modlog.total", { count: data.pagination.total })}</p>
            ) : null}
          </form>
        </CardContent>
      </Card>

      {failed ? (
        <ErrorState onRetry={load} />
      ) : data === null ? (
        <LoadingState />
      ) : data.logs.length === 0 ? (
        <EmptyState title={t("modlog.empty")} />
      ) : (
        <div className="flex flex-col gap-2">
          {data.logs.map((entry) => {
            // Once per row, not once per check and once per text (audit P-55).
            const details = detailsText(entry);
            return (
              <Card key={entry.id}>
                <CardContent className="flex flex-col gap-2 py-3">
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <StatusBadge kind={actionKind(entry.action)}>{names.get(entry.action) ?? entry.action}</StatusBadge>
                    <span className="min-w-0 font-medium [overflow-wrap:anywhere]">
                      {entry.actorId > 0
                        ? `${entry.actorName ?? "?"} #${entry.actorId}`
                        : t("modlog.system")}
                    </span>
                    {entry.targetUserId ? (
                      <span className="text-text-muted">
                        → {entry.targetName ?? "?"} #{entry.targetUserId}
                      </span>
                    ) : null}
                    <span className="ml-auto text-xs tabular-nums text-text-muted">
                      {new Date(entry.createdAt).toLocaleString()}
                    </span>
                  </div>
                  {details ? <p className="text-xs text-text-muted [overflow-wrap:anywhere]">{details}</p> : null}
                  {entry.hasImage ? (
                    <div>
                      {expandedImage === entry.id ? (
                        <button type="button" onClick={() => setExpandedImage(null)} className="block">
                          <img
                            src={api.moderationLogImageUrl(entry.id)}
                            alt={t("modlog.preview")}
                            className="max-h-64 rounded-md border border-border"
                            style={{ imageRendering: "pixelated" }}
                          />
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setExpandedImage(entry.id)}
                          className="inline-flex items-center gap-2 rounded-md border border-border px-2 py-1 text-xs text-text-muted hover:bg-surface-sunken"
                        >
                          {/* Lazy: rows below the fold do not fetch their thumbnail yet (audit P-55). */}
                          <img
                            src={api.moderationLogImageUrl(entry.id)}
                            alt=""
                            loading="lazy"
                            className="size-8 rounded-sm border border-border object-contain"
                            style={{ imageRendering: "pixelated" }}
                          />
                          {t("modlog.showPreview")}
                        </button>
                      )}
                    </div>
                  ) : null}
                </CardContent>
              </Card>
            );
          })}
          <Pager page={page} totalPages={data.pagination.totalPages} onPageChange={setPage} />
        </div>
      )}
    </div>
  );
}
