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
import { useCallback, useEffect, useRef, useState, type ComponentProps, type FormEvent, type ReactNode } from "react";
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
import { LinkNotice, showedLinkRefusal, useSocialNeedsLink } from "@/components/account/social-link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DropletCost } from "@/components/ui/droplet-cost";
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
const HEADING = "text-xs font-medium text-text-muted";

const count = (value: number) => value.toLocaleString();

/** "1 droplet", "2 droplets". */
function useDroplets() {
  const t = useT();
  return (value: number) => (value === 1 ? t("alliance.droplets.one") : t("alliance.droplets", { count: count(value) }));
}

/** The server's sentence when it sent one, else ours. */
function messageOf(error: unknown, fallback: string): string {
  return error instanceof ApiError && error.message ? error.message : fallback;
}

/** Rows of the height the list will have (an entry of the treasury, a goal): the first rows do not resize when they arrive. */
function ListSkeleton({ row }: { row: string }) {
  const t = useT();
  return (
    <div className="space-y-1" aria-label={t("common.loading")}>
      {Array.from({ length: 3 }, (_, i) => (
        <Skeleton key={i} className={cn("w-full", row)} />
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Avatar and banner                                                   */
/* ------------------------------------------------------------------ */

/** The hash of the image that did not load (deleted, offline): a new image gets its own try. */
function useBrokenImage(hash: string | null) {
  const [broken, setBroken] = useState<string | null>(null);
  return { broken: hash != null && broken === hash, onError: () => setBroken(hash) };
}

export function AllianceAvatar({ name, hash, className }: { name: string; hash: string | null; className?: string }) {
  const t = useT();
  const { broken, onError } = useBrokenImage(hash);
  const box = cn("size-12 shrink-0 rounded-lg border border-border bg-surface-sunken", className);
  // No avatar, or one that does not load: the shield, in the same box.
  if (!hash || broken) {
    return (
      <span className={cn(box, "flex items-center justify-center text-text-muted")} aria-hidden>
        <Shield className="size-1/2" />
      </span>
    );
  }
  return (
    <img
      src={api.allianceImageUrl(hash)}
      alt={t("alliance.avatar.alt", { name })}
      draggable={false}
      onError={onError}
      className={cn(box, "object-cover")}
    />
  );
}

const BANNER = "aspect-[3/1] w-full shrink-0 rounded-lg border border-border bg-surface-sunken";

export function AllianceBanner({ hash }: { hash: string | null }) {
  const { broken, onError } = useBrokenImage(hash);
  if (!hash) return null;
  // A banner that does not load keeps its place (nothing under it moves) as a plain panel.
  if (broken) return <div aria-hidden data-testid="alliance-banner-missing" className={BANNER} />;
  // Decorative: the name is the heading right under it.
  return (
    <img
      src={api.allianceImageUrl(hash)}
      alt=""
      draggable={false}
      onError={onError}
      data-testid="alliance-banner"
      className={cn(BANNER, "object-cover")}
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
  const droplets = useDroplets();
  const { broken: currentBroken, onError: onCurrentError } = useBrokenImage(current);
  /** The image of now, when it loads. */
  const shown = current && !currentBroken ? current : null;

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
            <dd className="text-sm font-semibold">
              <span aria-hidden>
                <DropletCost amount={cost} />
              </span>
              <span className="sr-only">{droplets(cost)}</span>
            </dd>
          </div>
          <div className={cn(ROW, "min-w-0")}>
            <dt className="text-xs text-text-muted">{t("alliance.treasury")}</dt>
            <dd className="text-sm font-semibold">
              <span aria-hidden>
                <DropletCost amount={alliance.treasury} />
              </span>
              <span className="sr-only">{droplets(alliance.treasury)}</span>
            </dd>
            {!affordable ? (
              <p role="status" className="text-xs font-medium tabular-nums text-danger">
                {t("alliance.image.low", { count: count(cost - alliance.treasury) })}
              </p>
            ) : null}
          </div>
        </dl>
        {/* The frame is there from the start, with the image of now (or empty):
            choosing a file fills it and moves nothing. */}
        <div
          data-testid="alliance-image-frame"
          className={cn(
            "flex items-center justify-center overflow-hidden rounded-lg border border-border bg-surface-sunken text-text-muted",
            kind === "avatar" ? "mx-auto size-24" : "aspect-[3/1] w-full",
            !image && !shown && "border-dashed",
          )}
        >
          {image ? (
            <img src={image} alt={t("alliance.image.preview")} draggable={false} className="size-full object-cover" />
          ) : shown ? (
            <img src={api.allianceImageUrl(shown)} alt="" draggable={false} onError={onCurrentError} className="size-full object-cover" />
          ) : (
            <ImagePlus className="size-6" aria-hidden />
          )}
        </div>
        {/* Both buttons from the start: Pay waits for an image, and no button moves when one is chosen.
            On a phone they stack at full width, Pay on top. */}
        <div className="flex flex-wrap justify-end gap-2 max-sm:flex-col-reverse max-sm:flex-nowrap max-sm:[&>*]:w-full">
          {current ? (
            <Button variant="outline" className="mr-auto text-danger max-sm:h-11" disabled={busy} onClick={() => setRemoveOpen(true)}>
              {t(`alliance.image.remove.${kind}`)}
            </Button>
          ) : null}
          <Button variant="outline" className="max-sm:h-11" disabled={busy || !affordable} onClick={() => fileInput.current?.click()}>
            <ImagePlus className="size-4" aria-hidden />
            {t("alliance.image.choose")}
          </Button>
          <Button
            className="max-sm:h-11"
            disabled={busy || !affordable || !image}
            aria-label={t("alliance.image.pay.label", { cost: droplets(cost) })}
            onClick={pay}
          >
            {t("alliance.image.pay")}
            <DropletCost amount={cost} />
          </Button>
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
          description={t("alliance.image.remove.body", { cost: droplets(cost) })}
          confirmLabel={t(`alliance.image.remove.${kind}`)}
          destructive
          busy={busy}
          onConfirm={remove}
        />
      </DialogContent>
    </Dialog>
  );
}

/** One line of the settings: what it is, then its action with the price on the button. */
const SETTING_ROW = "flex min-h-12 flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2 max-sm:py-1.5";
const SETTING_NAME = "flex-[1_0_auto] text-left text-sm font-medium";

/** The settings rows as one bordered list. */
export function AllianceSettingsList({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={label} className="divide-y divide-border rounded-lg border border-border bg-surface-sunken">
      {children}
    </div>
  );
}

/**
 * A paid action: a short word and the price ("Change", droplet, "500"). Read
 * aloud in full ("Change avatar, 500 droplets"). A price the treasury cannot
 * pay is red; the button still answers and says what is missing.
 */
function PriceButton({
  text,
  name,
  cost,
  treasury,
  ...props
}: { text: string; name: string; cost: number; treasury: number } & Omit<ComponentProps<typeof Button>, "children">) {
  const t = useT();
  const droplets = useDroplets();
  const short = treasury < cost;
  return (
    <Button
      variant="outline"
      size="sm"
      className="max-sm:h-11 max-sm:px-2.5"
      aria-label={cost > 0 ? t("alliance.hq.withCost", { label: name, cost: droplets(cost) }) : name}
      title={short ? t("alliance.image.low", { count: count(cost - treasury) }) : name}
      data-short={short || undefined}
      {...props}
    >
      {text}
      {cost > 0 ? <DropletCost amount={cost} className={short ? "text-danger" : undefined} /> : null}
    </Button>
  );
}

/** Leader: a row for the avatar and one for the banner. Each opens its dialog. */
export function AllianceImageControls({ alliance, onChanged }: { alliance: Alliance; onChanged: () => void }) {
  const t = useT();
  const [open, setOpen] = useState<AllianceImageKind | null>(null);
  return (
    <>
      {IMAGE_KINDS.map((kind) => (
        <div key={kind} className={SETTING_ROW}>
          <span className={SETTING_NAME}>{t(`alliance.manage.${kind}`)}</span>
          <PriceButton
            text={t("alliance.image.change")}
            name={t(`alliance.image.${kind}`)}
            cost={alliance.costs[kind]}
            treasury={alliance.treasury}
            onClick={() => setOpen(kind)}
          />
        </div>
      ))}
      {open ? <ImageDialog kind={open} alliance={alliance} onClose={() => setOpen(null)} onChanged={onChanged} /> : null}
    </>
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
/** Server refusals of a rename, as sentences. */
const RENAME_ERRORS: Record<string, TranslationKey> = {
  empty_name: "alliance.error.name",
  max_characters: "alliance.error.name",
  name_taken: "alliance.error.taken",
  rename_wait: "alliance.rename.wait",
};

/** Leaders rename the alliance, once every 7 days (the server keeps the time). */
export function AllianceRenameControls({ alliance, onChanged }: { alliance: Alliance; onChanged: () => void }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(alliance.name);
  const [busy, setBusy] = useState(false);
  // The server sends a time only while the wait lasts.
  const nextAt = alliance.renameFrom ? new Date(alliance.renameFrom) : null;
  const waiting = nextAt != null;
  const name = draft.trim();

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!name || name === alliance.name) return;
    setBusy(true);
    api
      .renameMyAlliance(name)
      .then(() => {
        toast.success(t("alliance.rename.done", { name }));
        setOpen(false);
        onChanged();
      })
      .catch((error: unknown) => {
        const key = error instanceof ApiError ? RENAME_ERRORS[error.message] : undefined;
        toast.error(key ? t(key) : messageOf(error, t("alliance.error.action")));
      })
      .finally(() => setBusy(false));
  };

  return (
    <div className={SETTING_ROW}>
      <span className={SETTING_NAME}>{t("alliance.rename.label")}</span>
      <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
        {waiting ? <span className="text-xs text-text-muted">{t("alliance.rename.next", { when: formatRelativeTime(nextAt) })}</span> : null}
        <Button
          variant="outline"
          size="sm"
          className="max-sm:h-11"
          disabled={waiting}
          onClick={() => {
            setDraft(alliance.name);
            setOpen(true);
          }}
        >
          {t("alliance.rename.open")}
        </Button>
      </div>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>{t("alliance.rename.title")}</DialogTitle>
            <DialogDescription>{t("alliance.rename.body")}</DialogDescription>
          </DialogHeader>
          <form onSubmit={submit} className="space-y-3">
            <Label htmlFor="alliance-rename" className="sr-only">
              {t("alliance.rename.label")}
            </Label>
            <Input id="alliance-rename" value={draft} maxLength={16} autoComplete="off" onChange={(e) => setDraft(e.target.value)} />
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                {t("common.cancel")}
              </Button>
              <Button type="submit" disabled={busy || !name || name === alliance.name}>
                {t("alliance.rename.save")}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export function AllianceHqControls({ alliance, onChanged }: { alliance: Alliance; onChanged: () => void }) {
  const t = useT();
  const { map } = useMap();
  // The region chip of the map already knows the name of the centre.
  const region = useMapUi((s) => s.centerRegion);
  const [confirm, setConfirm] = useState<"move" | "show" | "hide" | null>(null);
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

  const hide = () => {
    setBusy(true);
    api
      .hideAllianceHeadquarters()
      .then(() => {
        toast.success(t("alliance.hq.hide.done"));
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

  const country = region ? countryById(region.countryId) : undefined;
  const regionName = region ? `${region.name}${country ? ` · ${country.name}` : ""}` : null;
  const balance = t("alliance.hq.balance", { treasury: count(treasury) });
  const place = target
    ? regionName
      ? t("alliance.hq.place.region", { coords: coordsOf(target), region: regionName })
      : t("alliance.hq.place", { coords: coordsOf(target) })
    : "";

  return (
    <div className={SETTING_ROW}>
      <span className={SETTING_NAME}>{t("alliance.manage.hq")}</span>
      <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
        {hq ? (
          <PriceButton
            text={t("alliance.hq.move.short")}
            name={t("alliance.hq.move")}
            cost={costs.hqMove}
            treasury={treasury}
            onClick={() => ask("move")}
            disabled={busy || !map}
          />
        ) : (
          // The first headquarters is free; a move is paid and asks first.
          <Button
            variant="outline"
            size="sm"
            className="max-sm:h-11"
            aria-label={t("alliance.hq.set")}
            onClick={() => setHeadquarters(map?.getCenter())}
            disabled={busy || !map}
          >
            {t("alliance.hq.set.short")}
          </Button>
        )}
        {hq && alliance.hqPublic ? (
          <Button variant="outline" size="sm" className="max-sm:h-11" onClick={() => setConfirm("hide")} disabled={busy}>
            {t("alliance.hq.hide")}
          </Button>
        ) : hq && alliance.hqPaid ? (
          <Button variant="outline" size="sm" className="max-sm:h-11" onClick={() => setConfirm("show")} disabled={busy}>
            {t("alliance.hq.show")}
          </Button>
        ) : hq ? (
          <PriceButton text={t("alliance.hq.show")} name={t("alliance.hq.show")} cost={costs.hqShow} treasury={treasury} onClick={() => ask("show")} disabled={busy} />
        ) : null}
      </div>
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
        description={alliance.hqPaid ? t("alliance.hq.show.free") : `${t("alliance.hq.show.body", { cost: count(costs.hqShow) })} ${balance}`}
        confirmLabel={t("alliance.hq.show")}
        busy={busy}
        onConfirm={show}
      />
      <ConfirmDialog
        open={confirm === "hide"}
        onOpenChange={(open) => !open && setConfirm(null)}
        title={t("alliance.hq.hide.title")}
        description={t("alliance.hq.hide.body")}
        confirmLabel={t("alliance.hq.hide")}
        busy={busy}
        onConfirm={hide}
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
        toast.success(t(amount === 1 ? "alliance.treasury.given.one" : "alliance.treasury.given", { count: count(amount) }));
        setText("");
        setConfirmOpen(false);
        onChanged();
      })
      .catch((e: unknown) => {
        setConfirmOpen(false);
        if (!showedLinkRefusal(e)) toast.error(messageOf(e, t("alliance.error.action")));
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
          enterKeyHint="done"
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
        {t(Math.floor(mine) === 1 ? "alliance.treasury.note.one" : "alliance.treasury.note", { count: count(Math.floor(mine)) })}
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

/** The height of one treasury entry (two lines of text in its padding). */
const ENTRY_SKELETON = "h-[3.375rem]";

export function AllianceTreasuryTab({ alliance, onChanged }: { alliance: Alliance; onChanged: () => void }) {
  const t = useT();
  const needsLink = useSocialNeedsLink();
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
      {needsLink ? <LinkNotice text="linking.social.donate" /> : <GiveForm onChanged={onChanged} />}
      <div className="space-y-1.5">
        <h3 className={HEADING}>{t("alliance.treasury.entries")}</h3>
        {failed ? (
          <ErrorState
            description={t("alliance.treasury.error")}
            onRetry={() => setAttempt((n) => n + 1)}
            retryLabel={t("common.retry")}
          />
        ) : entries == null ? (
          <ListSkeleton row={ENTRY_SKELETON} />
        ) : entries.length === 0 ? (
          <EmptyState title={t("alliance.treasury.empty")} />
        ) : (
          <ul className="space-y-1">
            {entries.map((entry) => (
              <li key={entry.id} className={cn(ROW, "flex items-center gap-3")}>
                <div className="min-w-0 flex-1">
                  {/* text-left: a right-to-left name stays over its own line of details. */}
                  <p dir="auto" className="text-left text-sm font-medium [overflow-wrap:anywhere]">{entry.name}</p>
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

/** The keys of all goals in the order they are first shown. */
const goalOrder = (progress: AllianceProgress): string[] =>
  [...sortGoals(progress.missions), ...sortGoals(progress.achievements)].map((goal) => goal.key);

/** The rows in the order of the first view (a goal that is new since then goes last). */
function inOrder<T extends Goal>(goals: T[], order: string[]): T[] {
  const place = (goal: T) => {
    const at = order.indexOf(goal.key);
    return at === -1 ? order.length : at;
  };
  return [...goals].sort((a, b) => place(a) - place(b));
}

function GoalRow({
  goal,
  busy,
  onClaim,
  claimFrom,
}: {
  goal: Goal;
  busy: boolean;
  onClaim: (goal: Goal, name: string) => void;
  claimFrom: string | null;
}) {
  const t = useT();
  // A new member waits 24 hours: the button shows, greyed out, with when it opens.
  // The server sends a time only while the wait lasts.
  const opensAt = claimFrom ? new Date(claimFrom) : null;
  const waiting = opensAt != null;
  const mission = isMission(goal) ? goal : null;
  const name = mission
    ? t(`alliance.goals.mission.${mission.period}`, { goal: count(goal.goal) })
    : t(`alliance.goals.kind.${(goal as AllianceAchievement).kind}`, { goal: count(goal.goal) });
  const percent = goal.goal > 0 ? Math.min(100, Math.floor((goal.progress / goal.goal) * 100)) : 0;
  const shareShort = mission != null && mission.myPixels < mission.minPixels;

  return (
    <li className={cn(ROW, "space-y-1.5")} data-claimed={goal.claimed || undefined}>
      <div className="flex items-start justify-between gap-2">
        <p className={cn("min-w-0 text-sm font-medium [overflow-wrap:anywhere]", goal.claimed && "text-text-muted")}>{name}</p>
        <span className={cn("shrink-0 text-sm font-semibold tabular-nums", goal.claimed ? "text-text-muted" : "text-primary")}>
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
        {/* Slides in from the left (not scaled): the round end keeps its shape at every value. */}
        <div
          className={cn(
            "h-full rounded-full transition-transform duration-300 ease-out",
            goal.claimed ? "bg-text-muted" : goal.done ? "bg-success" : "bg-primary",
          )}
          style={{ transform: `translateX(${percent - 100}%)` }}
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
            disabled={busy || waiting}
            aria-label={t("alliance.goals.claim.label", { count: count(goal.reward), name })}
            onClick={() => onClaim(goal, name)}
          >
            {t("alliance.goals.claim")}
          </Button>
        ) : null}
      </div>
      {waiting && isClaimable(goal) && !goal.claimed ? (
        <p className="text-right text-xs text-text-muted">{t("alliance.goals.claim.wait", { when: formatRelativeTime(opensAt) })}</p>
      ) : null}
    </li>
  );
}

export interface AllianceGoals {
  progress: AllianceProgress | null;
  /** Goal keys in the order of the first view: a claimed row stays where it was. */
  order: string[];
  failed: boolean;
  reload: () => void;
  /** A reward was paid: its row says so at once, before the next read. */
  markClaimed: (key: string) => void;
}

/** The goals, read when the dialog opens: the tab shows how many rewards wait. */
export function useAllianceGoals(): AllianceGoals {
  const [progress, setProgress] = useState<AllianceProgress | null>(null);
  const [order, setOrder] = useState<string[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let stale = false;
    api
      .getAllianceProgress()
      .then((view) => {
        if (stale) return;
        setProgress(view);
        // Sorted once (claimable first, claimed last). After a claim the rows
        // keep their places: the next Claim button does not slide under the finger.
        setOrder((current) => current ?? goalOrder(view));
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
  const markClaimed = useCallback((key: string) => {
    const claim = <T extends Goal>(goal: T): T => (goal.key === key ? { ...goal, claimed: true } : goal);
    setProgress((view) => view && { missions: view.missions.map(claim), achievements: view.achievements.map(claim) });
  }, []);
  return { progress, order: order ?? [], failed, reload, markClaimed };
}

/** The height of one goal row: name, bar and the line with the Claim button. */
const GOAL_SKELETON = "h-[5.625rem] max-sm:h-[6.375rem]";

export function AllianceGoalsTab({
  goals: { progress, order, failed, reload, markClaimed },
  onChanged,
}: {
  goals: AllianceGoals;
  onChanged: () => void;
}) {
  const t = useT();
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const claim = (goal: Goal) => {
    setBusyKey(goal.key);
    api
      .claimAllianceReward(goal.key)
      .then(({ reward }) => {
        toast.success(t("alliance.goals.claim.done", { count: count(reward) }));
        markClaimed(goal.key);
        reload();
        onChanged();
      })
      .catch((e: unknown) => toast.error(messageOf(e, t("alliance.error.action"))))
      .finally(() => setBusyKey(null));
  };

  if (failed) {
    return <ErrorState description={t("alliance.goals.error")} onRetry={reload} retryLabel={t("common.retry")} />;
  }
  if (progress == null) {
    // The shape of the loaded tab: the note, a heading, rows.
    return (
      <div className="space-y-4">
        <Skeleton className="h-4 w-2/3" />
        <div className="space-y-1.5">
          <Skeleton className="h-4 w-20" />
          <ListSkeleton row={GOAL_SKELETON} />
        </div>
      </div>
    );
  }

  const sections: Array<{ title: TranslationKey; goals: Goal[] }> = [
    { title: "alliance.goals.missions", goals: inOrder(progress.missions, order) },
    { title: "alliance.goals.achievements", goals: inOrder(progress.achievements, order) },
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
                <GoalRow key={goal.key} goal={goal} busy={busyKey != null} onClaim={claim} claimFrom={progress.claimFrom ?? null} />
              ))}
            </ul>
          </section>
        ) : null,
      )}
    </div>
  );
}
