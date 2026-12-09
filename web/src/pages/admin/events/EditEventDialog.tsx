/**
 * Events tab: change an event while it runs. Only what can change safely is
 * here: the texts, the end time and the droplet amounts. Where the event is
 * and its template stay as they were created.
 */
import { useState } from "react";
import { Zap } from "lucide-react";
import { toast } from "sonner";
import { api, ApiError } from "@/api";
import type { AdminGameEvent, ClashEventConfig, EditGameEventRequest, StopsEventConfig } from "@/api/types";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { parseWholeNumber } from "@/lib/parse";
import { eventCooldownMs, eventCooldownSeconds } from "@/lib/event-cooldown";
import { getColor } from "@/game/palette";
import { clashTeamColors, clashTeamLabel } from "@/game/clash";
import { useT, type TranslationKey } from "@/i18n";

const MAX_DROPLETS = 100_000_000;

/** An ISO time as the value of a datetime-local input (local time, to the minute). */
export function toLocalInput(iso: string): string {
  const date = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export interface EditDraft {
  title: string;
  message: string;
  endsAt: string;
  reward: string;
  lowerCooldown: boolean;
  /** Seconds, as typed. */
  cooldown: string;
  templateCode: string;
  /** Tour: one pool per stop. Tile build: one pool for every tile still to come. */
  stopRewards: string[];
  prize: string;
  participation: string;
}

/** Stops of a tour or tile build already complete (and paid). */
function stopsDone(event: AdminGameEvent): number {
  const state = event.state as { stop?: unknown } | null | undefined;
  return typeof state?.stop === "number" ? state.stop : 0;
}

export function draftOf(event: AdminGameEvent): EditDraft {
  const type = event.type ?? "classic";
  const stops = type === "tour" || type === "tilebuild" ? ((event.config as StopsEventConfig | null)?.stops ?? []) : [];
  const clash = type === "clash" ? (event.config as ClashEventConfig | null) : null;
  return {
    title: event.title,
    message: event.message ?? "",
    endsAt: toLocalInput(event.endsAt),
    reward: String(event.rewardDroplets),
    lowerCooldown: event.lowerCooldown,
    cooldown: String(eventCooldownSeconds(event)),
    templateCode: event.templateCode ?? "",
    stopRewards:
      type === "tilebuild"
        ? [String(stops[Math.min(stopsDone(event), stops.length - 1)]?.reward ?? 0)]
        : stops.map((stop) => String(stop.reward)),
    prize: String(clash?.prize ?? 0),
    participation: String(clash?.participation ?? 0),
  };
}

/** The request holding only what the draft changes, or what is wrong with it. */
export function buildEdit(
  event: AdminGameEvent,
  draft: EditDraft,
): { ok: true; request: EditGameEventRequest } | { ok: false; problem: TranslationKey } {
  const type = event.type ?? "classic";
  const before = draftOf(event);
  const request: EditGameEventRequest = {};
  const droplets = (text: string) => {
    const n = parseWholeNumber(text.trim() === "" ? "0" : text);
    return n !== null && n <= MAX_DROPLETS ? n : null;
  };
  if (draft.title.trim() === "") return { ok: false, problem: "admin.events.edit.needTitle" };
  if (draft.title.trim() !== event.title) request.title = draft.title.trim();
  if (draft.message.trim() !== before.message.trim()) request.message = draft.message.trim();
  if (draft.endsAt !== before.endsAt) {
    const ends = new Date(draft.endsAt);
    if (Number.isNaN(ends.getTime()) || ends <= new Date()) return { ok: false, problem: "admin.events.edit.badEnd" };
    request.endsAt = ends.toISOString();
  }
  const reward = droplets(draft.reward);
  if (reward === null) return { ok: false, problem: "admin.events.create.badReward" };
  if (reward !== event.rewardDroplets) request.rewardDroplets = reward;
  if (draft.lowerCooldown !== event.lowerCooldown) request.lowerCooldown = draft.lowerCooldown;
  // The seconds only count, and are only checked, while the boost is on.
  if (draft.lowerCooldown) {
    const cooldownMs = eventCooldownMs(draft.cooldown);
    if (cooldownMs === null) return { ok: false, problem: "admin.events.create.badCooldown" };
    if (cooldownMs !== eventCooldownSeconds(event) * 1000) request.cooldownMs = cooldownMs;
  }
  if ((type === "classic" || type === "mosaic") && draft.templateCode.trim() !== before.templateCode) {
    request.templateCode = draft.templateCode.trim();
  }
  if (type === "tour" || type === "tilebuild") {
    const stops = (event.config as StopsEventConfig | null)?.stops ?? [];
    const done = stopsDone(event);
    const rewards: number[] = [];
    for (const [index, stop] of stops.entries()) {
      if (index < done) {
        rewards.push(stop.reward);
        continue;
      }
      const value = droplets(type === "tilebuild" ? draft.stopRewards[0] ?? "" : draft.stopRewards[index] ?? "");
      if (value === null) return { ok: false, problem: "admin.events.create.badReward" };
      rewards.push(value);
    }
    if (rewards.some((value, index) => value !== stops[index].reward)) request.stopRewards = rewards;
  }
  if (type === "clash") {
    const clash = event.config as ClashEventConfig | null;
    const prize = droplets(draft.prize);
    const participation = droplets(draft.participation);
    if (prize === null || participation === null) return { ok: false, problem: "admin.events.create.badReward" };
    if (prize !== clash?.prize) request.prize = prize;
    if (participation !== clash?.participation) request.participation = participation;
  }
  if (Object.keys(request).length === 0) return { ok: false, problem: "admin.events.edit.nothing" };
  return { ok: true, request };
}

export function EditEventDialog({
  event,
  onClose,
  onSaved,
}: {
  event: AdminGameEvent | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  return (
    <Dialog open={event !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90dvh] max-w-lg overflow-y-auto">
        {/* The form lives inside the content Radix unmounts on close, so every
            edit starts from the event as it is now. */}
        {event ? <EditForm event={event} onClose={onClose} onSaved={onSaved} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function EditForm({ event, onClose, onSaved }: { event: AdminGameEvent; onClose: () => void; onSaved: () => void }) {
  const t = useT();
  const [draft, setDraft] = useState(() => draftOf(event));
  const [busy, setBusy] = useState(false);
  const set = (patch: Partial<EditDraft>) => setDraft((d) => ({ ...d, ...patch }));
  const type = event.type ?? "classic";
  const clashConfig = type === "clash" ? (event.config as ClashEventConfig | null) : null;
  const stops = type === "tour" ? ((event.config as StopsEventConfig | null)?.stops ?? []) : [];
  const done = stopsDone(event);

  const save = () => {
    const built = buildEdit(event, draft);
    if (!built.ok) {
      // Nothing to save is no mistake.
      if (built.problem === "admin.events.edit.nothing") toast.info(t(built.problem));
      else toast.error(t(built.problem));
      return;
    }
    setBusy(true);
    api
      .editGameEvent(event.id, built.request)
      .then(() => {
        toast.success(t("admin.events.edit.saved"));
        onSaved();
        onClose();
      })
      .catch((e: unknown) => toast.error(e instanceof ApiError ? e.message : t("common.error.title")))
      .finally(() => setBusy(false));
  };

  const number = (id: string, label: string, value: string, onChange: (value: string) => void, disabled = false) => (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input id={id} inputMode="numeric" value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)} />
    </div>
  );

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <DialogHeader>
        <DialogTitle>{t("admin.events.edit.title", { title: event.title })}</DialogTitle>
      </DialogHeader>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="edit-event-title">{t("common.titleField")}</Label>
        <Input id="edit-event-title" maxLength={120} value={draft.title} onChange={(e) => set({ title: e.target.value })} />
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="edit-event-message">{t("admin.events.field.message")}</Label>
        <Textarea
          id="edit-event-message"
          rows={3}
          maxLength={4000}
          value={draft.message}
          onChange={(e) => set({ message: e.target.value })}
        />
      </div>
      <div className="grid grid-cols-1 items-end gap-4 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="edit-event-ends">{t("admin.events.field.endsAt")}</Label>
          <Input
            id="edit-event-ends"
            type="datetime-local"
            value={draft.endsAt}
            onChange={(e) => set({ endsAt: e.target.value })}
          />
        </div>
        {type !== "clash" && type !== "treasure"
          ? number(
              "edit-event-reward",
              t(
                type === "classic"
                  ? "admin.events.field.reward"
                  : type === "mosaic"
                    ? "admin.events.field.finalPool"
                    : "admin.events.edit.bonus",
              ),
              draft.reward,
              (reward) => set({ reward }),
            )
          : null}
        {type === "tilebuild"
          ? number("edit-event-tile-pool", t("admin.events.edit.tilePool"), draft.stopRewards[0] ?? "", (value) =>
              set({ stopRewards: [value] }),
            )
          : null}
        {type === "clash" ? (
          <>
            {/* The teams of a running clash cannot change: shown for reference. */}
            <div className="flex flex-col gap-1.5">
              <p className="text-sm font-medium">{t("admin.events.clash.teams")}</p>
              <ul className="flex flex-wrap gap-x-4 gap-y-1.5 text-sm">
                {(clashConfig?.teams ?? []).map((team, index) => (
                  <li key={team.colorId} className="flex items-center gap-1.5">
                    <span className="flex gap-0.5">
                      {clashTeamColors(team).map((colorId) => (
                        <span
                          key={colorId}
                          role="img"
                          aria-label={getColor(colorId)?.name ?? String(colorId)}
                          title={getColor(colorId)?.name ?? String(colorId)}
                          className="size-4 rounded-sm border border-text/20"
                          style={{ backgroundColor: getColor(colorId)?.hex }}
                        />
                      ))}
                    </span>
                    {clashTeamLabel(team, index)}
                  </li>
                ))}
              </ul>
            </div>
            {number("edit-event-prize", t("admin.events.clash.prize"), draft.prize, (prize) => set({ prize }))}
            {number("edit-event-participation", t("admin.events.clash.participation"), draft.participation, (participation) =>
              set({ participation }),
            )}
          </>
        ) : null}
        {type === "classic" || type === "mosaic" ? (
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="edit-event-code">{t("admin.events.field.template")}</Label>
            <Input
              id="edit-event-code"
              placeholder="ABC123XYZ0"
              value={draft.templateCode}
              onChange={(e) => set({ templateCode: e.target.value })}
            />
          </div>
        ) : null}
      </div>
      {stops.length > 0 ? (
        <fieldset className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          <legend className="mb-1.5 text-sm font-medium">{t("admin.events.edit.stopPools")}</legend>
          {stops.map((stop, index) =>
            number(
              `edit-event-stop-${index}`,
              index < done
                ? t("admin.events.edit.stopPaid", { n: index + 1 })
                : (stop.title ?? t("admin.events.tour.stop", { n: index + 1 })),
              draft.stopRewards[index] ?? "",
              (value) => set({ stopRewards: draft.stopRewards.map((old, i) => (i === index ? value : old)) }),
              index < done,
            ),
          )}
        </fieldset>
      ) : null}
      <div className="flex w-fit items-center gap-2">
        <Checkbox
          id="edit-event-cooldown"
          checked={draft.lowerCooldown}
          onCheckedChange={(checked) => set({ lowerCooldown: checked === true })}
        />
        <Label htmlFor="edit-event-cooldown" className="flex cursor-pointer items-center gap-2 font-normal leading-snug">
          <Zap className="size-4 shrink-0 text-warning" aria-hidden />
          {t("admin.events.field.lowerCooldown")}
        </Label>
      </div>
      {draft.lowerCooldown ? number("edit-event-cooldown-seconds", t("admin.events.field.cooldownSeconds"), draft.cooldown, (cooldown) => set({ cooldown })) : null}
      <p className="text-xs text-text-muted">{t("admin.events.edit.hint")}</p>
      <DialogFooter>
        <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
          {t("common.cancel")}
        </Button>
        <Button type="submit" disabled={busy}>
          {t("admin.events.edit.save")}
        </Button>
      </DialogFooter>
    </form>
  );
}
