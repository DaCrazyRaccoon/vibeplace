/**
 * `/admin/events` — site events (tile-scoped painting events).
 *
 * Create an event over a set of game tiles picked from a live tile-preview
 * grid, with an end date, optional template share code, a droplet reward
 * pool split proportionally between contributors at the end, and an
 * optional global 2s recharge while it runs. Ended events list who painted
 * what and who received which share (the moderation log carries the same
 * breakdown). The page opens on the polls and the events log, a box that
 * scrolls by itself with one search field (events/EventsLog.tsx). The event
 * form sits closed behind "New event" in the log's header and opens in
 * place, for a new event or to edit a running one; closing it keeps what was
 * typed. Events are their own thing — they never appear in the
 * notification composer; participants only get the gift notification when
 * the payout runs. Creating an event broadcasts a notification to every
 * player, so it waits for a confirmation (audit B-46).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Crosshair,
  Plus,
  TriangleAlert,
} from "lucide-react";
import { api, ApiError, API_MODE } from "@/api";
import type { AdminGameEvent, CreateGameEventRequest, GameEventConfig, GameEventTile, GameEventType } from "@/api/types";
import { COLOR_LIMIT_TYPES } from "@/api/types";
import { EventColorsField } from "./events/EventColorsField";
import {
  ClashForm,
  EventTypePicker,
  MosaicForm,
  TileBuildForm,
  TourForm,
  TreasureForm,
  BlindForm,
  HillForm,
  buildTypedEvent,
  emptyDrafts,
  type BuiltEvent,
  type TypedDrafts,
  poolsTotal,
  uploadWithRetry,
  withShareCodes,
} from "./events/TypedEventForms";
import { TileBackdrop } from "./events/TilePreview";
import { EditEventForm } from "./events/EditEventDialog";
import { EventBasics, emptyBasics, type EventBasicsValue } from "./events/EventBasics";
import { PollsSection } from "./events/PollsSection";
import { EventsLog } from "./events/EventsLog";
import { TILE_COUNT, lngLatToTilePixel } from "@/game/coords";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { parseWholeNumber } from "@/lib/parse";
import { DEFAULT_EVENT_COOLDOWN_S, eventCooldownMs } from "@/lib/event-cooldown";
import { createTemplateShareCode, ShareServiceError } from "@/lib/template-share";
import { useT } from "@/i18n";

/** A share code could not be made: the check was cancelled or the service failed. */
class ShareFailed extends Error {
  /** The share service's own words, when it refused. */
  readonly reason: string | null;
  constructor(reason: string | null) {
    super("share failed");
    this.reason = reason;
  }
}

/* ------------------------------------------------------------------ */
/* Tile picker                                                        */
/* ------------------------------------------------------------------ */

const GRID_COLS = 7;
const GRID_ROWS = 5;
const MAX_TILES = 100;

/** Overview pyramid level used for the tile previews: 2^3 native tiles per edge. */

/** Adds the colour limit to a new event's config (a classic event's config is the limit alone). */
function withColorLimit<R extends Pick<CreateGameEventRequest, "config">>(request: R, colors: number[]): R {
  if (colors.length === 0) return request;
  return { ...request, config: { ...request.config, paintColors: colors } as GameEventConfig };
}

/** "[1463, 854] · 214, 55", "tile X,Y pixel X,Y", app link, or "lat, lng". */
function parseJumpInput(text: string): { tileX: number; tileY: number } | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const tilePixel = trimmed.match(
    /^(?:tile\s*)?\[?\s*(\d+)\s*[,\s]\s*(\d+)\s*\]?\s*(?:[·•]\s*|pixel\s+)?(\d+)\s*[,\s]\s*(\d+)\s*$/i,
  );
  if (tilePixel) {
    const [tileX, tileY] = tilePixel.slice(1).map(Number);
    if (tileX < TILE_COUNT && tileY < TILE_COUNT) return { tileX, tileY };
    return null;
  }
  let lat = Number.NaN;
  let lng = Number.NaN;
  try {
    const url = new URL(trimmed);
    // A link without lat/lng is no location: Number(null) is 0, which used
    // to jump to 0,0 (audit T-7).
    const latParam = url.searchParams.get("lat")?.trim() ?? "";
    const lngParam = url.searchParams.get("lng")?.trim() ?? "";
    if (latParam !== "" && lngParam !== "") {
      lat = Number(latParam);
      lng = Number(lngParam);
    }
  } catch {
    const match = trimmed.match(/^(-?\d+(?:\.\d+)?)\s*[,;\s]\s*(-?\d+(?:\.\d+)?)/);
    if (match) {
      lat = Number(match[1]);
      lng = Number(match[2]);
    }
  }
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -86 || lat > 86) return null;
  const { tileX, tileY } = lngLatToTilePixel(lng, lat);
  return { tileX, tileY };
}

function TilePicker({
  selected,
  onToggle,
  labelledBy,
}: {
  selected: Map<string, GameEventTile>;
  onToggle: (tile: GameEventTile) => void;
  /** Id of the section label: the grid is a labelled group (audit B-73). */
  labelledBy: string;
}) {
  const t = useT();
  // Grid top-left corner (tile coords), centred on the world by default.
  const [corner, setCorner] = useState({ x: 1024 - Math.floor(GRID_COLS / 2), y: 1024 - Math.floor(GRID_ROWS / 2) });
  const [jump, setJump] = useState("");

  // The world wraps left to right, so the grid does too: left of tile 0 is
  // the last tile. Top and bottom are real edges.
  const wrapX = (x: number) => ((x % TILE_COUNT) + TILE_COUNT) % TILE_COUNT;
  const move = (dx: number, dy: number) =>
    setCorner((c) => ({
      x: wrapX(c.x + dx),
      y: Math.max(0, Math.min(TILE_COUNT - GRID_ROWS, c.y + dy)),
    }));

  const jumpTo = () => {
    const target = parseJumpInput(jump);
    if (!target) {
      toast.error(t("admin.events.picker.badLocation"));
      return;
    }
    setCorner({
      x: wrapX(target.tileX - Math.floor(GRID_COLS / 2)),
      y: Math.max(0, Math.min(TILE_COUNT - GRID_ROWS, target.tileY - Math.floor(GRID_ROWS / 2))),
    });
  };

  const rows = useMemo(
    () =>
      Array.from({ length: GRID_ROWS }, (_, r) =>
        Array.from({ length: GRID_COLS }, (_, c) => ({ x: (corner.x + c) % TILE_COUNT, y: corner.y + r })),
      ),
    [corner],
  );

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-end gap-2">
        <div className="flex min-w-56 flex-1 flex-col gap-1.5">
          {/* Sub-label of the "Event tiles" section — muted so the two
              stacked labels read as one hierarchy, not a duplicate. */}
          <Label htmlFor="event-jump" className="text-xs font-normal text-text-muted">
            {t("admin.events.picker.location")}
          </Label>
          <Input
            id="event-jump"
            placeholder="[1463, 854] · 214, 55"
            value={jump}
            onChange={(e) => setJump(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                jumpTo();
              }
            }}
          />
        </div>
        <Button type="button" variant="outline" onClick={jumpTo}>
          <Crosshair className="mr-1.5 size-4" aria-hidden />
          {t("admin.events.picker.jump")}
        </Button>
        <div className="flex items-center gap-1">
          {/* Words, not arrow glyphs, for screen readers (audit B-73). */}
          <Button
            type="button"
            variant="outline"
            size="icon"
            aria-label={t("admin.events.picker.moveLeft")}
            onClick={() => move(-2, 0)}
          >
            <ChevronLeft className="size-4" aria-hidden />
          </Button>
          <Button
            type="button"
            variant="outline"
            size="icon"
            aria-label={t("admin.events.picker.moveUp")}
            onClick={() => move(0, -2)}
          >
            <ChevronUp className="size-4" aria-hidden />
          </Button>
          <Button
            type="button"
            variant="outline"
            size="icon"
            aria-label={t("admin.events.picker.moveDown")}
            onClick={() => move(0, 2)}
          >
            <ChevronDown className="size-4" aria-hidden />
          </Button>
          <Button
            type="button"
            variant="outline"
            size="icon"
            aria-label={t("admin.events.picker.moveRight")}
            onClick={() => move(2, 0)}
          >
            <ChevronRight className="size-4" aria-hidden />
          </Button>
        </div>
      </div>

      {/* Fixed 72 px tiles (the overview offset math depends on it): on a
          phone the 7-wide grid scrolls sideways inside the card. */}
      <div className="max-w-full overflow-x-auto overscroll-x-contain">
        <div
          role="group"
          aria-labelledby={labelledBy}
          className="grid w-fit gap-1 rounded-lg border border-border bg-surface-sunken p-2"
          style={{ gridTemplateColumns: `repeat(${GRID_COLS}, 72px)` }}
        >
          {rows.flat().map((tile) => {
            const key = `${tile.x},${tile.y}`;
            const isSelected = selected.has(key);
            return (
              <button
                key={key}
                type="button"
                onClick={() => onToggle(tile)}
                title={`[${tile.x}, ${tile.y}]`}
                aria-pressed={isSelected}
                className={cn(
                  "relative size-[72px] overflow-hidden rounded-md border transition-shadow",
                  isSelected
                    ? "border-primary ring-2 ring-primary"
                    : "border-border hover:ring-1 hover:ring-primary/60",
                )}
                style={{
                  background:
                    "repeating-conic-gradient(hsl(var(--surface)) 0 25%, hsl(var(--surface-sunken)) 0 50%) 0 0/12px 12px",
                }}
              >
                <TileBackdrop tileX={tile.x} tileY={tile.y} />
                <span className="absolute bottom-0 left-0 right-0 bg-black/55 px-0.5 text-center text-[9px] leading-3 text-white">
                  {tile.x},{tile.y}
                </span>
              </button>
            );
          })}
        </div>
      </div>
      <p className="text-xs text-text-muted">
        {t("admin.events.picker.hint", { count: selected.size, max: MAX_TILES })}
      </p>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Page                                                               */
/* ------------------------------------------------------------------ */

export default function AdminEventsPage() {
  const t = useT();
  const [events, setEvents] = useState<AdminGameEvent[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [endTarget, setEndTarget] = useState<AdminGameEvent | null>(null);
  const [endNoRewards, setEndNoRewards] = useState(false);
  const [editTarget, setEditTarget] = useState<AdminGameEvent | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<AdminGameEvent | null>(null);
  /** A valid draft waiting for the admin's confirmation (audit B-46). */
  const [confirmCreate, setConfirmCreate] = useState<{
    rewardDroplets: number;
    endsAt: string;
    built: Extract<BuiltEvent, { ok: true }> | null;
  } | null>(null);
  /** The new-event form is open. It stays mounted once opened, so closing it loses nothing. */
  const [formOpen, setFormOpen] = useState(false);
  const [formMounted, setFormMounted] = useState(false);
  /** Something was entered in the new-event form and not sent yet. */
  const [touched, setTouched] = useState(false);
  const [editDirty, setEditDirty] = useState(false);
  /** What to do once the admin agrees to drop unsaved changes of the edit form. */
  const [leaveEdit, setLeaveEdit] = useState<{ run: () => void } | null>(null);
  const formPanel = useRef<HTMLElement>(null);
  const formButton = useRef<HTMLButtonElement>(null);
  const [type, setTypeRaw] = useState<GameEventType>("classic");
  /** The optional colour limit (classic, treasure, hill, blind); empty: any colour. */
  const [paintColors, setPaintColors] = useState<number[]>([]);
  const limitsColors = COLOR_LIMIT_TYPES.includes(type);
  const [drafts, setDrafts] = useState<TypedDrafts>(emptyDrafts);
  const setType = (next: GameEventType) => {
    setTouched(true);
    setTypeRaw(next);
  };
  /** False when the server's anti-bot checks are off: clash and treasure are then easy to farm. */
  const [botChecks, setBotChecks] = useState(true);
  const setDraft = <K extends keyof TypedDrafts>(key: K, value: TypedDrafts[K]) => {
    setTouched(true);
    setDrafts((current) => ({ ...current, [key]: value }));
  };
  const picksTiles = type === "classic" || type === "clash";
  const hasReward = type !== "clash" && type !== "treasure" && type !== "hill" && type !== "blind";
  // The types with an uploaded template get their share code made from it.
  const hasCode = type === "classic";
  const pools = poolsTotal(type, drafts);

  const [basics, setBasics] = useState<EventBasicsValue>(emptyBasics);
  const { title, message, endsAt, templateCode, reward, lowerCooldown, cooldown } = basics;
  const patchBasics = (patch: Partial<EventBasicsValue>) => {
    setTouched(true);
    setBasics((current) => ({ ...current, ...patch }));
  };
  const [selected, setSelected] = useState<Map<string, GameEventTile>>(new Map());

  /** True when the server makes template share codes itself: no check in the browser. */
  const serverCodes = useRef(false);

  const load = useCallback(() => {
    api
      .getAdminGameEvents()
      .then(({ events, shareCodes }) => {
        serverCodes.current = shareCodes === "server";
        setEvents(events);
        setFailed(false);
      })
      .catch(() => setFailed(true));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    if (API_MODE !== "real") return;
    api
      .getAntibotConfig()
      .then((config) => setBotChecks(config.stepUp))
      .catch(() => {});
  }, []);

  // Unsaved changes of the edit form are only dropped after a yes.
  const editing = editTarget !== null;
  const guard = useRef({ editing, editDirty });
  useEffect(() => {
    guard.current = { editing, editDirty };
  });
  const leaving = useCallback((run: () => void) => {
    if (guard.current.editing && guard.current.editDirty) setLeaveEdit({ run });
    else run();
  }, []);
  const startEdit = useCallback(
    (event: AdminGameEvent) =>
      leaving(() => {
        setEditDirty(false);
        setEditTarget(event);
      }),
    [leaving],
  );
  const closeEdit = () => {
    setEditDirty(false);
    setEditTarget(null);
  };
  const toggleForm = () => {
    if (editing) {
      leaving(() => {
        closeEdit();
        setFormMounted(true);
        setFormOpen(true);
      });
      return;
    }
    setFormMounted(true);
    setFormOpen((open) => !open);
  };

  // An opened form takes the focus and comes into view; a closed one gives
  // the focus back to its button.
  const panelKey = editTarget ? `edit-${editTarget.id}` : formOpen ? "new" : null;
  const lastPanel = useRef<string | null>(null);
  useEffect(() => {
    if (panelKey === lastPanel.current) return;
    const hadPanel = lastPanel.current !== null;
    lastPanel.current = panelKey;
    if (panelKey !== null) {
      formPanel.current?.focus({ preventScroll: true });
      formPanel.current?.scrollIntoView?.({ block: "nearest" });
    } else if (hadPanel && (document.activeElement === document.body || formPanel.current?.contains(document.activeElement))) {
      formButton.current?.focus();
    }
  }, [panelKey]);

  const toggleTile = (tile: GameEventTile) => {
    setTouched(true);
    setSelected((current) => {
      const next = new Map(current);
      const key = `${tile.x},${tile.y}`;
      if (next.has(key)) next.delete(key);
      else if (next.size < MAX_TILES) next.set(key, tile);
      return next;
    });
  };

  /** Validates the draft; a valid one opens the confirmation. */
  const create = () => {
    if (lowerCooldown && eventCooldownMs(cooldown) === null) {
      toast.error(t("admin.events.create.badCooldown"));
      return;
    }
    if (type !== "classic") {
      if (title.trim() === "" || !endsAt) {
        toast.error(t("admin.events.problem.basics"));
        return;
      }
      // The pool or bonus of a typed event may stay empty: none.
      const rewardValue = hasReward && reward.trim() !== "" ? parseWholeNumber(reward) : 0;
      if (rewardValue === null || rewardValue < 0) {
        toast.error(t("admin.events.create.badReward"));
        return;
      }
      const built = buildTypedEvent(type, drafts, [...selected.values()]);
      if (!built.ok) {
        toast.error(t(built.problem));
        return;
      }
      setConfirmCreate({ rewardDroplets: rewardValue, endsAt: new Date(endsAt).toISOString(), built });
      return;
    }
    if (title.trim() === "" || selected.size === 0 || !endsAt || reward.trim() === "") {
      toast.error(t("admin.events.create.incomplete"));
      return;
    }
    // "12.9" or "12abc" is no droplet amount (audit T-7: parseInt truncated it).
    const rewardValue = parseWholeNumber(reward);
    if (rewardValue === null) {
      toast.error(t("admin.events.create.badReward"));
      return;
    }
    setConfirmCreate({ rewardDroplets: rewardValue, endsAt: new Date(endsAt).toISOString(), built: null });
  };

  const startEvent = () => {
    if (!confirmCreate) return;
    const draft = confirmCreate;
    setBusy(true);
    const built = draft.built;
    // The template tiles go up first, one request per tile, under one upload id.
    const uploadId = built && built.uploads.length > 0 ? crypto.randomUUID() : undefined;
    const sendTemplate = async () => {
      if (!built || !uploadId) return;
      const progress = toast.loading(t("admin.events.uploading", { done: 0, total: built.uploads.length }));
      try {
        for (const [index, { stop, tile }] of built.uploads.entries()) {
          await uploadWithRetry(() => api.uploadGameEventTarget(uploadId, stop, tile.tileX, tile.tileY, tile.grid));
          toast.loading(t("admin.events.uploading", { done: index + 1, total: built.uploads.length }), { id: progress });
        }
      } finally {
        toast.dismiss(progress);
      }
    };
    // One share code per uploaded image, made before anything is sent: the
    // share service shows its check for each, and cancelling it stops here.
    const makeCodes = async () => {
      if (!built || built.shares.length === 0 || serverCodes.current) return built?.request;
      const codes: (string | null)[] = [];
      // The check takes the screen: the confirmation has done its part.
      setConfirmCreate(null);
      for (const [index, share] of built.shares.entries()) {
        const name = share.label ? `${title.trim()}: ${share.label}` : title.trim();
        const labels = { title: t("admin.events.share.creating", { done: index + 1, total: built.shares.length }), cancel: t("common.cancel") };
        const busy = () => toast.loading(t("admin.events.share.busy"), { id: "share-busy" });
        try {
          codes.push(await createTemplateShareCode(name, share.tiles, labels, busy));
        } catch (error) {
          throw new ShareFailed(error instanceof ShareServiceError ? error.message : null);
        } finally {
          toast.dismiss("share-busy");
        }
      }
      if (codes.includes(null)) toast.info(t("admin.events.share.tooLarge"));
      return withShareCodes(built.request, built.shares, codes);
    };
    makeCodes()
      .then(async (request) => {
        await sendTemplate();
        return request;
      })
      .then((request) =>
        api.createGameEvent({
          type,
          title: title.trim(),
          message: message.trim() || undefined,
          templateCode: hasCode ? templateCode.trim() || undefined : undefined,
          ...withColorLimit(request ?? { tiles: [...selected.values()] }, limitsColors ? paintColors : []),
          endsAt: draft.endsAt,
          rewardDroplets: draft.rewardDroplets,
          lowerCooldown,
          ...(lowerCooldown ? { cooldownMs: eventCooldownMs(cooldown) ?? DEFAULT_EVENT_COOLDOWN_S * 1000 } : {}),
          ...(uploadId ? { uploadId } : {}),
        }),
      )
      .then(({ shareCodes }) => {
        setConfirmCreate(null);
        if (shareCodes && shareCodes.made < shareCodes.wanted) toast.info(t("admin.events.share.partial"));
        toast.success(t(type === "treasure" || type === "hill" || type === "blind" ? "admin.events.create.successPlain" : "admin.events.create.success"));
        setBasics(emptyBasics());
        setSelected(new Map());
        setDrafts(emptyDrafts());
        setPaintColors([]);
        setTouched(false);
        setFormOpen(false);
        load();
      })
      .catch((e: unknown) =>
        toast.error(
          e instanceof ShareFailed
            ? e.reason
              ? t("admin.events.share.refused", { reason: e.reason })
              : t("admin.events.share.failed")
            : e instanceof ApiError ? e.message : t("common.error.title")),
      )
      .finally(() => setBusy(false));
  };

  const askEnd = useCallback((event: AdminGameEvent) => {
    setEndNoRewards(false);
    setEndTarget(event);
  }, []);

  const endNow = () => {
    if (!endTarget) return;
    setBusy(true);
    api
      .endGameEvent(endTarget.id, ...(endNoRewards ? [{ rewards: false as const }] : []))
      .then(() => {
        toast.success(t(endNoRewards ? "admin.events.endedNoRewards" : "admin.events.ended"));
        // An ended event cannot be edited: its form closes with it.
        if (editTarget?.id === endTarget.id) closeEdit();
        setEndTarget(null);
        load();
      })
      .catch((e: unknown) => toast.error(e instanceof ApiError ? e.message : t("common.error.title")))
      .finally(() => setBusy(false));
  };

  const deleteEvent = () => {
    if (!deleteTarget) return;
    setBusy(true);
    api
      .deleteGameEvent(deleteTarget.id)
      .then(() => {
        toast.success(t("admin.events.deleted"));
        setDeleteTarget(null);
        load();
      })
      .catch((e: unknown) => toast.error(e instanceof ApiError ? e.message : t("common.error.title")))
      .finally(() => setBusy(false));
  };

  return (
    <div className="flex flex-col gap-6">
      {/* Polls come first: the log under them can be long. */}
      <PollsSection />

      <EventsLog
        events={events}
        failed={failed}
        onRetry={load}
        busy={busy}
        onEdit={startEdit}
        onEnd={askEnd}
        onDelete={setDeleteTarget}
        action={
          <div className="flex items-center gap-3">
            {touched && !formOpen ? <span className="text-xs text-text-muted">{t("admin.events.draftKept")}</span> : null}
            <Button
              ref={formButton}
              size="sm"
              variant={formOpen && !editing ? "outline" : "default"}
              className="touch-manipulation select-none max-sm:h-11"
              aria-expanded={formOpen && !editing}
              aria-controls="event-form"
              onClick={toggleForm}
            >
              <Plus
                className={cn("size-4 transition-transform duration-150 ease-out", formOpen && !editing && "rotate-45")}
                aria-hidden
              />
              {t("admin.events.new")}
            </Button>
          </div>
        }
      >
        <section
          id="event-form"
          ref={formPanel}
          tabIndex={-1}
          aria-labelledby="event-form-title"
          hidden={!formOpen && !editing}
          className={cn(
            "scroll-mt-20 flex-col gap-4 rounded-lg border border-border p-3 focus-visible:outline-none sm:p-4",
            formOpen || editing ? "flex" : "hidden",
          )}
        >
          <h3 id="event-form-title" className="text-sm font-semibold [overflow-wrap:anywhere]">
            {editTarget ? t("admin.events.edit.title", { title: editTarget.title }) : t("admin.events.new")}
          </h3>
          {editTarget ? (
            <EditEventForm
              key={editTarget.id}
              event={editTarget}
              onClose={() => leaving(closeEdit)}
              onSaved={() => {
                closeEdit();
                load();
              }}
              onDirtyChange={setEditDirty}
            />
          ) : null}
          {formMounted ? (
            <div hidden={editing} className={cn("flex-col gap-4", editing ? "hidden" : "flex")}>
              <EventTypePicker value={type} onChange={setType} />
              {!botChecks && (type === "clash" || type === "treasure" || type === "hill") ? (
                <p className="flex items-start gap-1.5 rounded-md border border-warning/40 bg-warning/10 px-2.5 py-1.5 text-xs">
                  <TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-warning" aria-hidden />
                  {t("admin.events.botChecksOff")}
                </p>
              ) : null}
              <EventBasics
                idPrefix="event"
                value={basics}
                onChange={patchBasics}
                rewardLabel={
                  hasReward
                    ? t(
                        type === "classic"
                          ? "admin.events.field.reward"
                          : type === "mosaic"
                            ? "admin.events.field.finalPool"
                            : "admin.events.field.bonus",
                      )
                    : null
                }
                showCode={hasCode}
              />

              {type === "mosaic" ? <MosaicForm value={drafts.mosaic} onChange={(next) => setDraft("mosaic", next)} /> : null}
              {type === "tour" ? <TourForm value={drafts.tour} onChange={(next) => setDraft("tour", next)} /> : null}
              {type === "tilebuild" ? (
                <TileBuildForm value={drafts.tilebuild} onChange={(next) => setDraft("tilebuild", next)} />
              ) : null}
              {type === "clash" ? <ClashForm value={drafts.clash} onChange={(next) => setDraft("clash", next)} /> : null}
              {type === "treasure" ? (
                <TreasureForm value={drafts.treasure} onChange={(next) => setDraft("treasure", next)} />
              ) : null}
              {type === "hill" ? <HillForm value={drafts.hill} onChange={(next) => setDraft("hill", next)} /> : null}
              {type === "blind" ? <BlindForm value={drafts.blind} onChange={(next) => setDraft("blind", next)} /> : null}
              {limitsColors ? <EventColorsField value={paintColors} onChange={setPaintColors} /> : null}

              {picksTiles ? (
                <div className="flex flex-col gap-1.5">
                  <Label id="event-tiles-label">{t("admin.events.picker.title")}</Label>
                  <TilePicker selected={selected} onToggle={toggleTile} labelledBy="event-tiles-label" />
                </div>
              ) : null}

              {pools !== null ? (
                <p className="text-sm text-text-muted" aria-live="polite">
                  {t(type === "tour" ? "admin.events.total.tour" : "admin.events.total.build", {
                    total: (pools + (parseWholeNumber(reward) ?? 0)).toLocaleString(),
                    pools: pools.toLocaleString(),
                    bonus: (parseWholeNumber(reward) ?? 0).toLocaleString(),
                  })}
                </p>
              ) : null}

              <div className="flex flex-wrap items-center gap-2">
                <Button
                  className="touch-manipulation max-sm:h-11"
                  disabled={busy || (picksTiles && selected.size === 0)}
                  onClick={create}
                >
                  {t("admin.events.create.submit")}
                </Button>
                {picksTiles && selected.size > 0 ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="touch-manipulation max-sm:h-11"
                    disabled={busy}
                    onClick={() => setSelected(new Map())}
                  >
                    {t("admin.events.picker.clear")}
                  </Button>
                ) : null}
              </div>
            </div>
          ) : null}
        </section>
      </EventsLog>

      <ConfirmDialog
        open={leaveEdit !== null}
        onOpenChange={(open) => !open && setLeaveEdit(null)}
        destructive
        title={t("admin.events.edit.discard.title", { title: editTarget?.title ?? "" })}
        confirmLabel={t("admin.events.edit.discard.confirm")}
        cancelLabel={t("admin.events.edit.discard.keep")}
        onConfirm={() => {
          const next = leaveEdit;
          setLeaveEdit(null);
          next?.run();
        }}
      />

      <ConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => !open && setDeleteTarget(null)}
        destructive
        busy={busy}
        title={t("admin.events.delete.confirm.title", { title: deleteTarget?.title ?? "" })}
        description={t("admin.events.delete.confirm.body")}
        confirmLabel={t("common.delete")}
        onConfirm={deleteEvent}
      />

      <ConfirmDialog
        open={confirmCreate !== null}
        onOpenChange={(open) => !open && setConfirmCreate(null)}
        busy={busy}
        title={t("admin.events.create.confirm.title", { title: title.trim() })}
        description={
          !confirmCreate
            ? ""
            : confirmCreate.built
              ? t("admin.events.create.confirm.typed", {
                  type: t(`event.type.${type}`),
                  endsAt: new Date(confirmCreate.endsAt).toLocaleString(),
                })
              : t("admin.events.create.confirm.body", {
                  reward: confirmCreate.rewardDroplets.toLocaleString(),
                  tiles: selected.size,
                  endsAt: new Date(confirmCreate.endsAt).toLocaleString(),
                })
        }
        confirmLabel={t("admin.events.create.submit")}
        onConfirm={startEvent}
      />

      <ConfirmDialog
        open={endTarget !== null}
        onOpenChange={(open) => !open && setEndTarget(null)}
        destructive
        busy={busy}
        title={t("admin.events.endNow.confirm.title", { title: endTarget?.title ?? "" })}
        description={
          // Both texts share one grid cell, so the dialog keeps its height and
          // the controls stay put when the box is ticked.
          <span className="grid">
            <span className={cn("col-start-1 row-start-1", endNoRewards && "invisible")} aria-hidden={endNoRewards}>
              {t("admin.events.endNow.confirm.body")}
            </span>
            <span className={cn("col-start-1 row-start-1", !endNoRewards && "invisible")} aria-hidden={!endNoRewards}>
              {t("admin.events.endNow.noRewards.hint")}
            </span>
          </span>
        }
        confirmLabel={t("admin.events.endNow")}
        onConfirm={endNow}
      >
        <div className="flex min-h-11 w-fit items-center gap-2">
          <Checkbox
            id="event-end-no-rewards"
            checked={endNoRewards}
            onCheckedChange={(checked) => setEndNoRewards(checked === true)}
          />
          <Label htmlFor="event-end-no-rewards" className="flex min-h-11 cursor-pointer items-center font-normal">
            {t("admin.events.endNow.noRewards")}
          </Label>
        </div>
      </ConfirmDialog>
    </div>
  );
}
