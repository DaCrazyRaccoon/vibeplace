/**
 * The parts of the alliance dialog built on the treasury: the avatar and
 * banner, the treasury tab (give droplets, recent entries), the goals tab
 * (achievements and missions with their rewards) and the headquarters parts
 * (painting bonus for every member; paid move and "make public" for a leader).
 *
 * Prices come from `alliance.costs` and the bonus from `alliance.hqBonus`
 * (GET /alliance): nothing is hard-coded here. The server's own message is
 * shown when it refuses a payment or a claim.
 */
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { Check, ImagePlus, MapPin, Shield } from "lucide-react";
import {
  api,
  ApiError,
  type Alliance,
  type AllianceAchievement,
  type AllianceImageKind,
  type AllianceMission,
  type AllianceProgress,
  type AllianceTreasuryEntry,
} from "@/api";
import { useAuthStore } from "@/stores/auth";
import { useMap } from "@/map";
import { countryById } from "@/game/countries";
import { useMapUi } from "./map-ui-store";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState, ErrorState } from "@/components/ui/state";
import { cn } from "@/lib/utils";
import { formatRelativeTime } from "@/lib/format-time";
import { useT, type TranslationKey } from "@/i18n";
import {
  ALLIANCE_IMAGE_ACCEPT,
  ALLIANCE_IMAGE_SIZE,
  AllianceImageReadError,
  readAllianceImage,
} from "@/game/alliance-image";

const ROW = "rounded-lg border border-border bg-surface-sunken px-3 py-2";
const HEADING = "text-xs font-semibold uppercase tracking-wide text-text-muted";

const count = (value: number) => value.toLocaleString();

/** The server's sentence when it sent one, else ours. */
function messageOf(error: unknown, fallback: string): string {
  return error instanceof ApiError && error.message ? error.message : fallback;
}

function ListSkeleton() {
  const t = useT();
  return (
    <div className="space-y-2" aria-label={t("common.loading")}>
      {Array.from({ length: 3 }, (_, i) => (
        <Skeleton key={i} className="h-14 w-full" />
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Avatar and banner                                                   */
/* ------------------------------------------------------------------ */

export function AllianceAvatar({ name, hash, className }: { name: string; hash: string | null; className?: string }) {
  const t = useT();
  const box = cn("size-12 shrink-0 rounded-lg border border-border bg-surface-sunken", className);
  if (!hash) {
    return (
      <span className={cn(box, "flex items-center justify-center text-text-muted")} aria-hidden>
        <Shield className="size-1/2" />
      </span>
    );
  }
  return <img src={api.allianceImageUrl(hash)} alt={t("alliance.avatar.alt", { name })} className={cn(box, "object-cover")} />;
}

export function AllianceBanner({ hash }: { hash: string | null }) {
  if (!hash) return null;
  // Decorative: the name is the heading right under it.
  return (
    <img
      src={api.allianceImageUrl(hash)}
      alt=""
      data-testid="alliance-banner"
      className="aspect-[3/1] w-full shrink-0 rounded-lg border border-border bg-surface-sunken object-cover"
    />
  );
}

const IMAGE_KINDS: AllianceImageKind[] = ["avatar", "banner"];
const IMAGE_ERRORS: Record<AllianceImageReadError["reason"], TranslationKey> = {
  type: "alliance.image.error.type",
  read: "alliance.image.error.read",
  size: "alliance.image.error.size",
};

function ImageDialog({
  kind,
  alliance,
  onClose,
  onChanged,
}: {
  kind: AllianceImageKind;
  alliance: Alliance;
  onClose: () => void;
  onChanged: () => void;
}) {
  const t = useT();
  const fileInput = useRef<HTMLInputElement>(null);
  const [image, setImage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [removeOpen, setRemoveOpen] = useState(false);
  const cost = alliance.costs[kind];
  const affordable = alliance.treasury >= cost;
  const current = kind === "avatar" ? alliance.avatarHash : alliance.bannerHash;
  const size = ALLIANCE_IMAGE_SIZE[kind];

  const pick = (file: File) => {
    setBusy(true);
    readAllianceImage(file, kind)
      .then(setImage)
      .catch((e: unknown) =>
        toast.error(t(e instanceof AllianceImageReadError ? IMAGE_ERRORS[e.reason] : "alliance.image.error.read")),
      )
      .finally(() => setBusy(false));
  };

  const pay = () => {
    if (!image) return;
    setBusy(true);
    api
      .setAllianceImage(kind, image)
      .then(() => {
        toast.success(t(`alliance.image.saved.${kind}`));
        onChanged();
        onClose();
      })
      .catch((e: unknown) => toast.error(messageOf(e, t("alliance.error.action"))))
      .finally(() => setBusy(false));
  };

  const remove = () => {
    setBusy(true);
    api
      .removeAllianceImage(kind)
      .then(() => {
        toast.success(t(`alliance.image.removed.${kind}`));
        onChanged();
        onClose();
      })
      .catch((e: unknown) => toast.error(messageOf(e, t("alliance.error.action"))))
      .finally(() => setBusy(false));
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>{t(`alliance.image.${kind}`)}</DialogTitle>
          <DialogDescription>{t("alliance.image.hint", { w: size.w, h: size.h })}</DialogDescription>
        </DialogHeader>
        <dl className="grid grid-cols-2 gap-2">
          <div className={cn(ROW, "min-w-0")}>
            <dt className="text-xs text-text-muted">{t("alliance.image.cost")}</dt>
            <dd className="text-sm font-semibold tabular-nums">{t("alliance.droplets", { count: count(cost) })}</dd>
          </div>
          <div className={cn(ROW, "min-w-0")}>
            <dt className="text-xs text-text-muted">{t("alliance.treasury")}</dt>
            <dd className="text-sm font-semibold tabular-nums [overflow-wrap:anywhere]">
              {t("alliance.droplets", { count: count(alliance.treasury) })}
            </dd>
            {!affordable ? (
              <p role="status" className="text-xs font-medium tabular-nums text-danger">
                {t("alliance.image.low", { count: count(cost - alliance.treasury) })}
              </p>
            ) : null}
          </div>
        </dl>
        {image ? (
          <img
            src={image}
            alt={t("alliance.image.preview")}
            className={cn(
              "rounded-lg border border-border bg-surface-sunken object-cover",
              kind === "avatar" ? "mx-auto size-24" : "aspect-[3/1] w-full",
            )}
          />
        ) : null}
        <div className="flex flex-wrap justify-end gap-2">
          {current ? (
            <Button variant="outline" className="mr-auto text-danger max-sm:h-11" disabled={busy} onClick={() => setRemoveOpen(true)}>
              {t(`alliance.image.remove.${kind}`)}
            </Button>
          ) : null}
          <Button
            variant={image ? "outline" : "default"}
            className="max-sm:h-11"
            disabled={busy || !affordable}
            onClick={() => fileInput.current?.click()}
          >
            <ImagePlus className="size-4" aria-hidden />
            {t("alliance.image.choose")}
          </Button>
          {image ? (
            <Button className="max-sm:h-11" disabled={busy || !affordable} onClick={pay}>
              {t("alliance.image.pay", { cost: count(cost) })}
            </Button>
          ) : null}
        </div>
        <input
          ref={fileInput}
          type="file"
          accept={ALLIANCE_IMAGE_ACCEPT}
          className="sr-only"
          tabIndex={-1}
          aria-hidden
          data-testid="alliance-image-file"
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) pick(file);
          }}
        />
        <ConfirmDialog
          open={removeOpen}
          onOpenChange={setRemoveOpen}
          title={t(`alliance.image.remove.title.${kind}`)}
          description={t("alliance.image.remove.body", { cost: count(cost) })}
          confirmLabel={t(`alliance.image.remove.${kind}`)}
          destructive
          busy={busy}
          onConfirm={remove}
        />
      </DialogContent>
    </Dialog>
  );
}

/** Leader: the two buttons that open the avatar and banner dialogs. */
export function AllianceImageControls({ alliance, onChanged }: { alliance: Alliance; onChanged: () => void }) {
  const t = useT();
  const [open, setOpen] = useState<AllianceImageKind | null>(null);
  return (
    <div className="flex flex-wrap gap-2">
      {IMAGE_KINDS.map((kind) => (
        <Button key={kind} variant="outline" size="sm" className="max-sm:h-11" onClick={() => setOpen(kind)}>
          {t(`alliance.image.${kind}`)}
        </Button>
      ))}
      {open ? <ImageDialog kind={open} alliance={alliance} onClose={() => setOpen(null)} onChanged={onChanged} /> : null}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Headquarters                                                        */
/* ------------------------------------------------------------------ */

/** Every member: the way to the headquarters and what painting near it pays. */
export function AllianceHeadquarters({ alliance, onFly }: { alliance: Alliance; onFly: (lat: number, lng: number) => void }) {
  const t = useT();
  const { hq } = alliance;
  if (!hq) return null;
  return (
    <div className="space-y-1.5">
      <Button variant="outline" size="sm" className="max-sm:h-11" onClick={() => onFly(hq.latitude, hq.longitude)}>
        <MapPin className="size-4" aria-hidden />
        {t("alliance.hq.go")}
      </Button>
      <p className="text-xs text-text-muted">
        {t("alliance.hq.bonus", {
          pixels: count(alliance.hqBonus.pixelsPerDroplet),
          radius: count(alliance.hqBonus.radius),
        })}
      </p>
    </div>
  );
}

const coordsOf = (place: { lat: number; lng: number }) => `${place.lat.toFixed(4)}, ${place.lng.toFixed(4)}`;

/** Leader: set or move the headquarters (to the centre of the map) and make it public. */
export function AllianceHqControls({ alliance, onChanged }: { alliance: Alliance; onChanged: () => void }) {
  const t = useT();
  const { map } = useMap();
  // The region chip of the map already knows the name of the centre.
  const region = useMapUi((s) => s.centerRegion);
  const [confirm, setConfirm] = useState<"move" | "show" | null>(null);
  // The centre when the question opened: the place it names is the place paid for.
  const [target, setTarget] = useState<{ lat: number; lng: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const { hq, costs, treasury } = alliance;

  const fail = (e: unknown) => toast.error(messageOf(e, t("alliance.error.action")));

  const setHeadquarters = (place: { lat: number; lng: number } | null | undefined) => {
    if (!place) return;
    setBusy(true);
    api
      .updateAllianceHeadquarters(place.lat, place.lng)
      .then(() => {
        toast.success(t("alliance.hq.saved"));
        setConfirm(null);
        onChanged();
      })
      .catch(fail)
      .finally(() => setBusy(false));
  };

  const show = () => {
    setBusy(true);
    api
      .showAllianceHeadquarters()
      .then(() => {
        toast.success(t("alliance.hq.show.done"));
        setConfirm(null);
        onChanged();
      })
      .catch(fail)
      .finally(() => setBusy(false));
  };

  /** A paid step opens its question, or says what the treasury lacks. */
  const ask = (step: "move" | "show") => {
    const cost = step === "move" ? costs.hqMove : costs.hqShow;
    if (treasury < cost) {
      toast.error(t(`alliance.hq.${step}.low`, { cost: count(cost), treasury: count(treasury) }));
      return;
    }
    if (step === "move") {
      const center = map?.getCenter();
      if (!center) return;
      setTarget({ lat: center.lat, lng: center.lng });
    }
    setConfirm(step);
  };

  const withCost = (label: string, cost: number) => (cost > 0 ? t("alliance.hq.withCost", { label, cost: count(cost) }) : label);
  const country = region ? countryById(region.countryId) : undefined;
  const regionName = region ? `${region.name}${country ? ` · ${country.name}` : ""}` : null;
  const balance = t("alliance.hq.balance", { treasury: count(treasury) });
  const place = target
    ? regionName
      ? t("alliance.hq.place.region", { coords: coordsOf(target), region: regionName })
      : t("alliance.hq.place", { coords: coordsOf(target) })
    : "";

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        variant="outline"
        size="sm"
        className="tabular-nums max-sm:h-11"
        // The first headquarters is free; a move is paid and asks first.
        onClick={hq ? () => ask("move") : () => setHeadquarters(map?.getCenter())}
        disabled={busy || !map}
      >
        {hq ? withCost(t("alliance.hq.move"), costs.hqMove) : t("alliance.hq.set")}
      </Button>
      {hq && alliance.hqPublic ? (
        // As tall as the button it replaces: nothing moves after the payment.
        <span className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-surface-sunken px-3 text-sm font-medium text-text-muted max-sm:h-11">
          <Check className="size-4" aria-hidden />
          {t("alliance.hq.public")}
        </span>
      ) : hq ? (
        <Button variant="outline" size="sm" className="tabular-nums max-sm:h-11" onClick={() => ask("show")} disabled={busy}>
          {withCost(t("alliance.hq.show"), costs.hqShow)}
        </Button>
      ) : null}
      <ConfirmDialog
        open={confirm === "move"}
        onOpenChange={(open) => !open && setConfirm(null)}
        title={t("alliance.hq.replace.title")}
        description={`${place} ${t("alliance.hq.replace.body", { cost: count(costs.hqMove) })} ${balance}`}
        confirmLabel={t("alliance.hq.replace")}
        busy={busy}
        onConfirm={() => setHeadquarters(target)}
      />
      <ConfirmDialog
        open={confirm === "show"}
        onOpenChange={(open) => !open && setConfirm(null)}
        title={t("alliance.hq.show.title")}
        description={`${t("alliance.hq.show.body", { cost: count(costs.hqShow) })} ${balance}`}
        confirmLabel={t("alliance.hq.show")}
        busy={busy}
        onConfirm={show}
      />
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Treasury                                                            */
/* ------------------------------------------------------------------ */

function GiveForm({ onChanged }: { onChanged: () => void }) {
  const t = useT();
  const mine = useAuthStore((s) => s.user?.droplets ?? 0);
  const [text, setText] = useState("");
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const trimmed = text.trim();
  const amount = /^\d+$/.test(trimmed) ? Number(trimmed) : NaN;
  const error: TranslationKey | null =
    trimmed === ""
      ? null
      : !Number.isSafeInteger(amount) || amount < 1
        ? "alliance.treasury.error.amount"
        : amount > mine
          ? "alliance.treasury.error.over"
          : null;
  const valid = trimmed !== "" && error == null;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (valid) setConfirmOpen(true);
  };

  const give = () => {
    setBusy(true);
    api
      .donateToAllianceTreasury(amount)
      .then(() => {
        toast.success(t("alliance.treasury.given", { count: count(amount) }));
        setText("");
        setConfirmOpen(false);
        onChanged();
      })
      .catch((e: unknown) => {
        setConfirmOpen(false);
        toast.error(messageOf(e, t("alliance.error.action")));
      })
      .finally(() => setBusy(false));
  };

  return (
    <form onSubmit={submit} className="space-y-1.5">
      <Label htmlFor="alliance-give">{t("alliance.treasury.give.label")}</Label>
      <div className="flex gap-2">
        <Input
          id="alliance-give"
          value={text}
          // Digits only: a pasted "1,200" or "12.5" cannot become another amount.
          onChange={(e) => setText(e.target.value.replace(/\D/g, ""))}
          inputMode="numeric"
          pattern="[0-9]*"
          autoComplete="off"
          aria-invalid={error != null}
          aria-describedby="alliance-give-note"
          className="h-10 min-w-0 flex-1 tabular-nums max-sm:h-11"
        />
        <Button
          type="button"
          variant="outline"
          className="h-10 max-sm:h-11"
          disabled={mine < 1 || busy}
          onClick={() => setText(String(Math.floor(mine)))}
        >
          {t("alliance.treasury.max")}
        </Button>
        <Button type="submit" className="h-10 max-sm:h-11" disabled={!valid || busy}>
          {t("alliance.treasury.give")}
        </Button>
      </div>
      <p id="alliance-give-note" className="text-xs text-text-muted">
        {t("alliance.treasury.note", { count: count(Math.floor(mine)) })}
      </p>
      {/* The line is always there: an error does not push the list down. */}
      <div className="min-h-4">
        {error ? (
          <p role="alert" className="text-xs font-medium text-danger">
            {t(error)}
          </p>
        ) : null}
      </div>
      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title={t("alliance.treasury.confirm.title", { count: valid ? count(amount) : "" })}
        confirmLabel={t("alliance.treasury.give")}
        busy={busy}
        onConfirm={give}
      />
    </form>
  );
}

export function AllianceTreasuryTab({ alliance, onChanged }: { alliance: Alliance; onChanged: () => void }) {
  const t = useT();
  const [entries, setEntries] = useState<AllianceTreasuryEntry[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  // The balance (shown above the tabs) changes with every gift and payment:
  // the list is read again whenever it does.
  useEffect(() => {
    let stale = false;
    api
      .getAllianceTreasury()
      .then((view) => {
        if (stale) return;
        setEntries(view.entries);
        setFailed(false);
      })
      .catch(() => {
        if (!stale) setFailed(true);
      });
    return () => {
      stale = true;
    };
  }, [alliance.treasury, attempt]);

  return (
    <div className="space-y-4">
      <GiveForm onChanged={onChanged} />
      <div className="space-y-1.5">
        <h3 className={HEADING}>{t("alliance.treasury.entries")}</h3>
        {failed ? (
          <ErrorState
            description={t("alliance.treasury.error")}
            onRetry={() => setAttempt((n) => n + 1)}
            retryLabel={t("common.retry")}
          />
        ) : entries == null ? (
          <ListSkeleton />
        ) : entries.length === 0 ? (
          <EmptyState title={t("alliance.treasury.empty")} />
        ) : (
          <ul className="space-y-1">
            {entries.map((entry) => (
              <li key={entry.id} className={cn(ROW, "flex items-center gap-3")}>
                <div className="min-w-0 flex-1">
                  <p dir="auto" className="text-sm font-medium [overflow-wrap:anywhere]">{entry.name}</p>
                  <p className="text-xs text-text-muted">
                    {t(`alliance.treasury.kind.${entry.kind}`)}, {formatRelativeTime(new Date(entry.createdAt))}
                  </p>
                </div>
                <span className={cn("shrink-0 text-sm font-semibold tabular-nums", entry.amount > 0 ? "text-success" : "text-text-muted")}>
                  {entry.amount > 0 ? "+" : "-"}
                  {count(Math.abs(entry.amount))}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Goals                                                               */
/* ------------------------------------------------------------------ */

type Goal = AllianceAchievement | AllianceMission;

function isMission(goal: Goal): goal is AllianceMission {
  return "period" in goal;
}

/** Reached, not claimed, and (a mission) with my share of the painting. */
function isClaimable(goal: Goal): boolean {
  return goal.done && !goal.claimed && !(isMission(goal) && goal.myPixels < goal.minPixels);
}

/** How many rewards wait for me (the count on the Goals tab). */
export function claimableCount(progress: AllianceProgress | null): number {
  return progress ? [...progress.missions, ...progress.achievements].filter(isClaimable).length : 0;
}

/** Claimable first, claimed last; the server's order inside each group. */
const goalRank = (goal: Goal) => (isClaimable(goal) ? 0 : goal.claimed ? 2 : 1);
const sortGoals = <T extends Goal>(goals: T[]): T[] => [...goals].sort((a, b) => goalRank(a) - goalRank(b));

function GoalRow({ goal, busy, onClaim }: { goal: Goal; busy: boolean; onClaim: (goal: Goal, name: string) => void }) {
  const t = useT();
  const mission = isMission(goal) ? goal : null;
  const name = mission
    ? t(`alliance.goals.mission.${mission.period}`, { goal: count(goal.goal) })
    : t(`alliance.goals.kind.${(goal as AllianceAchievement).kind}`, { goal: count(goal.goal) });
  const percent = goal.goal > 0 ? Math.min(100, Math.floor((goal.progress / goal.goal) * 100)) : 0;
  const shareShort = mission != null && mission.myPixels < mission.minPixels;

  return (
    <li className={cn(ROW, "space-y-1.5")}>
      <div className="flex items-start justify-between gap-2">
        <p className="min-w-0 text-sm font-medium [overflow-wrap:anywhere]">{name}</p>
        <span className="shrink-0 text-sm font-semibold tabular-nums text-primary">
          {t("alliance.goals.reward", { count: count(goal.reward) })}
        </span>
      </div>
      <div
        role="progressbar"
        aria-label={name}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        className="h-2 overflow-hidden rounded-full bg-text-muted/30"
      >
        <div
          className={cn("h-full origin-left rounded-full transition-transform duration-300 ease-out", goal.done ? "bg-success" : "bg-primary")}
          style={{ transform: `scaleX(${percent / 100})` }}
        />
      </div>
      {/* As tall as the Claim button in every state: a claim does not resize the card. */}
      <div className="flex min-h-8 flex-wrap items-center justify-between gap-x-3 gap-y-1.5 max-sm:min-h-11">
        <div className="min-w-0 text-xs tabular-nums text-text-muted">
          <p>
            {t("alliance.goals.count", { progress: count(goal.progress), goal: count(goal.goal) })}
            {mission ? `. ${t("alliance.goals.left", { when: formatRelativeTime(new Date(mission.endsAt)) })}` : ""}
          </p>
          {mission ? (
            <p className={cn(mission.done && !mission.claimed && shareShort && "text-danger")}>
              {t("alliance.goals.share", { mine: count(mission.myPixels), min: count(mission.minPixels) })}
            </p>
          ) : null}
        </div>
        {goal.claimed ? (
          <Badge variant="secondary" className="ml-auto gap-1">
            <Check className="size-3.5" aria-hidden />
            {t("alliance.goals.claimed")}
          </Badge>
        ) : isClaimable(goal) ? (
          <Button
            size="sm"
            className="ml-auto max-sm:h-11"
            disabled={busy}
            aria-label={t("alliance.goals.claim.label", { count: count(goal.reward), name })}
            onClick={() => onClaim(goal, name)}
          >
            {t("alliance.goals.claim")}
          </Button>
        ) : null}
      </div>
    </li>
  );
}

export interface AllianceGoals {
  progress: AllianceProgress | null;
  failed: boolean;
  reload: () => void;
}

/** The goals, read when the dialog opens: the tab shows how many rewards wait. */
export function useAllianceGoals(): AllianceGoals {
  const [progress, setProgress] = useState<AllianceProgress | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let stale = false;
    api
      .getAllianceProgress()
      .then((view) => {
        if (stale) return;
        setProgress(view);
        setFailed(false);
      })
      .catch(() => {
        if (!stale) setFailed(true);
      });
    return () => {
      stale = true;
    };
  }, [attempt]);

  const reload = useCallback(() => setAttempt((n) => n + 1), []);
  return { progress, failed, reload };
}

export function AllianceGoalsTab({ goals: { progress, failed, reload }, onChanged }: { goals: AllianceGoals; onChanged: () => void }) {
  const t = useT();
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const claim = (goal: Goal) => {
    setBusyKey(goal.key);
    api
      .claimAllianceReward(goal.key)
      .then(({ reward }) => {
        toast.success(t("alliance.goals.claim.done", { count: count(reward) }));
        reload();
        onChanged();
      })
      .catch((e: unknown) => toast.error(messageOf(e, t("alliance.error.action"))))
      .finally(() => setBusyKey(null));
  };

  if (failed) {
    return <ErrorState description={t("alliance.goals.error")} onRetry={reload} retryLabel={t("common.retry")} />;
  }
  if (progress == null) return <ListSkeleton />;

  const sections: Array<{ title: TranslationKey; goals: Goal[] }> = [
    { title: "alliance.goals.missions", goals: sortGoals(progress.missions) },
    { title: "alliance.goals.achievements", goals: sortGoals(progress.achievements) },
  ];
  return (
    <div className="space-y-4">
      <p className="text-xs text-text-muted">{t("alliance.goals.payout")}</p>
      {sections.map(({ title, goals }) =>
        goals.length > 0 ? (
          <section key={title} className="space-y-1.5" aria-label={t(title)}>
            <h3 className={HEADING}>{t(title)}</h3>
            <ul className="space-y-1">
              {goals.map((goal) => (
                <GoalRow key={goal.key} goal={goal} busy={busyKey != null} onClaim={claim} />
              ))}
            </ul>
          </section>
        ) : null,
      )}
    </div>
  );
}
