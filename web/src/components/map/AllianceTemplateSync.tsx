/**
 * Keeps the alliance template on a member's map (group A). Mounted with the
 * map: while the player is in an alliance it reads where the template goes
 * (GET /alliance/template/placement) and its image, and hands the entry to
 * templates/alliance-sync.ts, which the templates store shows after the
 * player's own. It reads again when the server signals a change
 * ("alliance-template"), when the page becomes visible and when the alliance
 * dialog asks (`refreshAllianceTemplate`).
 *
 * The entry is not the player's: hiding it (the eye in the templates panel,
 * or deleting it there) is stored on the server per account; opacity is
 * remembered in this browser; Easy paint and left-out colours last until the
 * page is closed; it cannot be moved, renamed or uploaded.
 */
import { useEffect } from "react";
import { api, type AllianceTemplatePlacement } from "@/api";
import { useT } from "@/i18n";
import { onLive } from "@/lib/live";
import { useAuthStore } from "@/stores/auth";
import { ALLIANCE_TEMPLATE_ID, allianceTemplateEntry, setAllianceTemplateEntry, withAllianceTemplate } from "@/templates/alliance-sync";
import type { Template } from "@/templates/model";
import { useTemplates } from "@/templates/store";

type Placed = NonNullable<AllianceTemplatePlacement["template"]>;

const listeners = new Set<() => void>();

/** Ask for the placement again (the alliance dialog set, changed or removed the template). */
export function refreshAllianceTemplate() {
  for (const listener of listeners) listener();
}

/** Put the current entry (or none) into the shown list. */
function publish() {
  useTemplates.setState((s) => ({ templates: withAllianceTemplate(s.templates) }));
}

const OPACITY_KEY = "openplace.allianceTemplate.opacity";

/** The opacity this browser last chose for the alliance template, or null. */
export function savedAllianceOpacity(): number | null {
  try {
    const value = Number(localStorage.getItem(OPACITY_KEY));
    return Number.isFinite(value) && value >= 0.1 && value <= 1 ? value : null;
  } catch {
    return null;
  }
}

function saveOpacity(opacity: number) {
  try {
    localStorage.setItem(OPACITY_KEY, String(opacity));
  } catch {
    /* not saved: the setting holds for this visit */
  }
}

function setEntry(next: Template | null) {
  const before = allianceTemplateEntry();
  setAllianceTemplateEntry(next);
  publish();
  if (before && (!next || before.image !== next.image || before.gx !== next.gx || before.gy !== next.gy || before.w !== next.w || before.h !== next.h)) {
    useTemplates.getState().setProgress(ALLIANCE_TEMPLATE_ID, null);
  }
}

/** Show or hide the alliance template on my map; the server remembers it. False when there is none. */
export function setAllianceTemplateVisible(visible: boolean): boolean {
  const entry = allianceTemplateEntry();
  if (!entry) return false;
  if (entry.visible === visible) return true;
  setEntry({ ...entry, visible, easyPaint: visible ? entry.easyPaint : false });
  api.setAllianceTemplateHidden(!visible).catch(() => {
    // Not saved: the map goes back to what the server has.
    const current = allianceTemplateEntry();
    if (current && current.visible === visible) setEntry({ ...current, visible: !visible });
  });
  return true;
}

function patchEntry(patch: Partial<Template>) {
  const entry = allianceTemplateEntry();
  if (!entry) return;
  const next: Template = {
    ...entry,
    ...(typeof patch.opacity === "number" ? { opacity: Math.min(1, Math.max(0, patch.opacity)) } : {}),
    ...(typeof patch.easyPaint === "boolean" ? { easyPaint: patch.easyPaint } : {}),
    ...(Array.isArray(patch.disabled) ? { disabled: patch.disabled } : {}),
  };
  setEntry(next);
  if (typeof patch.opacity === "number") saveOpacity(next.opacity);
  if (Array.isArray(patch.disabled)) useTemplates.getState().setProgress(ALLIANCE_TEMPLATE_ID, null);
  if (typeof patch.visible === "boolean") setAllianceTemplateVisible(patch.visible);
}

export function AllianceTemplateSync() {
  const t = useT();
  const userId = useAuthStore((s) => s.user?.id ?? null);
  const allianceId = useAuthStore((s) => s.user?.allianceId ?? null);

  // The store's own update and remove do not know the entry: route its id here.
  useEffect(() => {
    const { update, remove } = useTemplates.getState();
    const wrappedUpdate: typeof update = (id, patch) => (id === ALLIANCE_TEMPLATE_ID ? patchEntry(patch) : update(id, patch));
    const wrappedRemove: typeof remove = (id) => {
      if (id === ALLIANCE_TEMPLATE_ID) setAllianceTemplateVisible(false);
      else remove(id);
    };
    useTemplates.setState({ update: wrappedUpdate, remove: wrappedRemove });
    return () => {
      const now = useTemplates.getState();
      if (now.update === wrappedUpdate && now.remove === wrappedRemove) useTemplates.setState({ update, remove });
    };
  }, []);

  useEffect(() => {
    if (userId == null || allianceId == null) {
      setEntry(null);
      return;
    }
    let stale = false;
    let turn = 0;
    const load = () => {
      const mine = ++turn;
      api
        .getAllianceTemplatePlacement()
        .then(async ({ template, hidden }) => {
          if (stale || mine !== turn) return;
          if (!template) {
            setEntry(null);
            return;
          }
          const before = allianceTemplateEntry();
          const image = before && before.remoteImageHash === template.imageHash ? before.image : await api.getAllianceTemplateImage(template);
          if (stale || mine !== turn) return;
          setEntry(entryOf(template, image, hidden, userId, t("alliance.tpl.mapName", { name: template.name }), before));
        })
        .catch(() => {
          // Kept as it is: the next signal or visit asks again.
        });
    };
    load();
    const offLive = onLive("alliance-template", load);
    const onVisible = () => {
      if (document.visibilityState === "visible") load();
    };
    document.addEventListener("visibilitychange", onVisible);
    listeners.add(load);
    return () => {
      stale = true;
      offLive();
      document.removeEventListener("visibilitychange", onVisible);
      listeners.delete(load);
      setEntry(null);
    };
  }, [userId, allianceId, t]);

  return null;
}

function entryOf(template: Placed, image: string, hidden: boolean, owner: number, name: string, before: Template | null): Template {
  return {
    id: ALLIANCE_TEMPLATE_ID,
    // Not an account template: these two only tell the panel it is not "on this device only".
    remoteId: -1,
    owner,
    name,
    image,
    naturalW: template.naturalW,
    naturalH: template.naturalH,
    gx: template.gx,
    gy: template.gy,
    w: template.w,
    h: template.h,
    opacity: before?.opacity ?? savedAllianceOpacity() ?? 0.7,
    visible: !hidden,
    locked: true,
    aspectLock: true,
    easyPaint: hidden ? false : (before?.easyPaint ?? false),
    disabled: before && before.remoteImageHash === template.imageHash ? before.disabled : [],
    sortOrder: 1_000_001,
    updatedAt: Date.parse(template.setAt) || 0,
    remoteUpdatedAt: template.setAt,
    remoteImageHash: template.imageHash,
    dirty: false,
    imageDirty: false,
  };
}
