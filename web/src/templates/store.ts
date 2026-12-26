/**
 * The player's templates: the list, what is open on screen, the progress of
 * each template, and the two-way copy to the account.
 *
 * - `templates` is what the signed-in player (or a signed-out visitor) sees:
 *   templates not tied to an account, plus those of the current account.
 * - Every change is written to this browser at once and marked `dirty`; a
 *   sync pass (debounced) then creates, updates or deletes the account copy
 *   and pulls what other devices changed. Templates that cannot go to the
 *   account (too large, list full) stay on this device and say so.
 * - Progress comes from analysis.ts and is kept per template id.
 */
import { create } from "zustand";
import { api } from "@/api";
import { ApiError, type TemplateLimits, type TemplateMeta, type TemplateWriteRequest } from "@/api/types";
import {
  TEMPLATE_LIMITS,
  accountBlocker,
  clampPosition,
  fitSize,
  newTemplateId,
  normalizeTemplate,
  type Template,
  type TemplateFields,
  OUTLINE_MODES,
  type OutlineMode,
} from "./model";
import type { ColorProgress } from "./progress";
import { LEGACY_IMPORTED_KEY, memoryStorage, openTemplateStorage, readLegacy, type TemplateStorage } from "./storage";
import { withAllianceTemplate } from "./alliance-sync";

/** What the list shows of a template's progress (the per-pixel mask stays in analysis.ts). */
export interface ProgressSummary {
  total: number;
  correct: number;
  missing: number;
  wrong: number;
  colors: ColorProgress[];
  /** The same for every colour of the image, the left-out ones included (absent: nothing is left out). */
  everyColor?: ColorProgress[];
  /** The outline mode the counts are for (absent: every pixel). */
  outline?: OutlineMode;
  /** When it was measured, ms. */
  at: number;
}

/** A template being placed on the map: its geometry while the player drags. */
export interface Placement {
  id: string;
  gx: number;
  gy: number;
  w: number;
  h: number;
  opacity: number;
  aspectLock: boolean;
  /** Just added: cancelling removes the template. */
  isNew: boolean;
}

export type ColorSort = "left" | "leftAsc" | "total" | "totalAsc" | "id" | "name";
const COLOR_SORTS: readonly string[] = ["left", "leftAsc", "total", "totalAsc", "id", "name"];

export interface TemplateSettings {
  /** Zoomed in, draw each template pixel as a small dot so the canvas shows through. */
  dots: boolean;
  /** Show only the pixels of the selected paint colour. */
  onlySelectedColor: boolean;
  /** Draw every pixel ("off"), the edges of each colour area ("all") or only the outer edge ("outer"). */
  outline: OutlineMode;
  /** Order of a template's colour list. */
  colorSort: ColorSort;
  /** Leave colours with nothing left out of a template's colour list. */
  hideDone: boolean;
  /** Draw only the pixels the canvas does not have yet, marked larger when zoomed out. */
  missingOnly: boolean;
  /** The selected colour's missing pixels in bright pink, the rest dark (highlight.ts). Goes before dots, onlySelectedColor and missingOnly. */
  highlight: boolean;
}

export const TEMPLATE_SETTINGS_KEY = "openplace:templates:settings";
const DEFAULT_SETTINGS: TemplateSettings = { dots: true, onlySelectedColor: false, outline: "off", colorSort: "left", hideDone: false, missingOnly: false, highlight: false };

function readSettings(): TemplateSettings {
  try {
    const raw: unknown = JSON.parse(window.localStorage.getItem(TEMPLATE_SETTINGS_KEY) ?? "null");
    if (raw && typeof raw === "object") {
      const r = raw as Record<string, unknown>;
      return {
        dots: typeof r.dots === "boolean" ? r.dots : DEFAULT_SETTINGS.dots,
        onlySelectedColor: typeof r.onlySelectedColor === "boolean" ? r.onlySelectedColor : DEFAULT_SETTINGS.onlySelectedColor,
        hideDone: typeof r.hideDone === "boolean" ? r.hideDone : DEFAULT_SETTINGS.hideDone,
        missingOnly: typeof r.missingOnly === "boolean" ? r.missingOnly : DEFAULT_SETTINGS.missingOnly,
        highlight: typeof r.highlight === "boolean" ? r.highlight : DEFAULT_SETTINGS.highlight,
        outline: OUTLINE_MODES.includes(r.outline as OutlineMode) ? (r.outline as OutlineMode) : DEFAULT_SETTINGS.outline,
        colorSort: typeof r.colorSort === "string" && COLOR_SORTS.includes(r.colorSort) ? (r.colorSort as ColorSort) : DEFAULT_SETTINGS.colorSort,
      };
    }
  } catch {
    /* storage blocked or unreadable: defaults */
  }
  return { ...DEFAULT_SETTINGS };
}

/** Why a template is not on the account. */
export type DeviceOnlyReason = "signedOut" | "format" | "bytes" | "pixels" | "full" | "pending";

interface TemplatesState {
  /** The browser copy is loaded. */
  ready: boolean;
  templates: Template[];
  progress: Record<string, ProgressSummary>;
  panelOpen: boolean;
  /** The template whose details are open in the list. */
  expandedId: string | null;
  placing: Placement | null;
  /** The import dialog, with the code it opens on ("" for an empty field); null: closed. */
  importCode: string | null;
  /** The template the share dialog is open for. */
  sharingId: string | null;
  /**
   * The image editor: open on a template's image (id), or for a new picture
   * (null id). `file` is a picture handed to it (dropped on the page); every
   * opening has its own `session`.
   */
  editing: { id: string | null; file: File | null; session: number } | null;
  settings: TemplateSettings;
  limits: TemplateLimits;
  /** The last sync with the account failed. */
  syncFailed: boolean;
  /** Account templates could not be saved in this browser. */
  storageBlocked: boolean;

  setPanelOpen: (open: boolean) => void;
  setExpanded: (id: string | null) => void;
  openImport: (code?: string) => void;
  closeImport: () => void;
  setSharing: (id: string | null) => void;
  openEditor: (id?: string | null) => void;
  /** Hands a picture to the open editor. */
  editFile: (file: File) => void;
  closeEditor: () => void;
  setSettings: (patch: Partial<TemplateSettings>) => void;
  /** Add a template; resolves with it. */
  add: (fields: Partial<TemplateFields> & Pick<TemplateFields, "name" | "image" | "naturalW" | "naturalH">) => Template;
  update: (id: string, patch: Partial<TemplateFields>) => void;
  remove: (id: string) => void;
  /** The toolbar's Easy paint button: on for every shown template, or off everywhere. */
  setEasyPaintAll: (on: boolean) => void;
  startPlacing: (id: string, isNew?: boolean) => void;
  movePlacing: (patch: Partial<Omit<Placement, "id" | "isNew">>) => void;
  commitPlacing: () => void;
  cancelPlacing: () => void;
  setProgress: (id: string, summary: ProgressSummary | null) => void;
}

/* Everything in this browser, including other accounts' templates. */
let all: Template[] = [];
let storage: TemplateStorage = memoryStorage();
let userId: number | null = null;
/** Account copies to delete: remote id → owner. */
const pendingDeletes = new Map<number, number>();
let accountFull = false;
let editorSession = 0;

/** After placing, a wide screen shows the list again (a phone keeps the map clear). */
const backToPanel = (id: string | null) =>
  typeof window !== "undefined" && window.innerWidth >= 768 ? { panelOpen: true, expandedId: id } : {};

const visibleTo = (t: Template, user: number | null) => t.owner == null || t.owner === user;
const byOrder = (a: Template, b: Template) => a.sortOrder - b.sortOrder || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
// Group A hook: the alliance template is shown after the player's own, and is not in `all` (never saved or synced).
const shown = () => withAllianceTemplate(all.filter((t) => visibleTo(t, userId)).sort(byOrder));
const nextOrder = () => all.reduce((max, t) => Math.max(max, t.sortOrder), -1) + 1;

export const useTemplates = create<TemplatesState>((set, get) => ({
  ready: false,
  templates: [],
  progress: {},
  panelOpen: false,
  expandedId: null,
  placing: null,
  importCode: null,
  sharingId: null,
  editing: null,
  settings: typeof window === "undefined" ? { ...DEFAULT_SETTINGS } : readSettings(),
  limits: {
    maxTemplates: TEMPLATE_LIMITS.maxTemplates,
    maxImageBytes: TEMPLATE_LIMITS.maxImageBytes,
    maxImagePixels: TEMPLATE_LIMITS.maxPixels,
    maxSide: TEMPLATE_LIMITS.maxSide,
  },
  syncFailed: false,
  storageBlocked: false,

  setPanelOpen: (panelOpen) => set({ panelOpen }),
  setExpanded: (expandedId) => set({ expandedId }),
  openImport: (code = "") => set({ importCode: code }),
  closeImport: () => set({ importCode: null }),
  setSharing: (sharingId) => set({ sharingId }),
  openEditor: (id = null) => set({ editing: { id, file: null, session: ++editorSession } }),
  editFile: (file) => set((s) => (s.editing ? { editing: { ...s.editing, file } } : {})),
  closeEditor: () => set({ editing: null }),
  setSettings: (patch) => {
    const settings = { ...get().settings, ...patch };
    set({ settings });
    try {
      window.localStorage.setItem(TEMPLATE_SETTINGS_KEY, JSON.stringify(settings));
    } catch {
      /* not saved: the setting holds for this visit */
    }
  },

  add: (fields) => {
    const template = normalizeTemplate({ ...fields, id: newTemplateId(), sortOrder: nextOrder(), dirty: true, imageDirty: true, updatedAt: Date.now() });
    if (!template) throw new Error("invalid template");
    write([...all, template], [template]);
    scheduleSync();
    return template;
  },

  update: (id, patch) => {
    const current = all.find((t) => t.id === id);
    if (!current) return;
    const next = normalizeTemplate({
      ...current,
      ...patch,
      dirty: true,
      imageDirty: current.imageDirty || (patch.image !== undefined && patch.image !== current.image),
      updatedAt: Date.now(),
    });
    if (!next) return;
    write(
      all.map((t) => (t.id === id ? next : t)),
      [next],
    );
    // A template that moved or changed shape has no measured progress yet.
    const moved = next.gx !== current.gx || next.gy !== current.gy || next.w !== current.w || next.h !== current.h;
    if (moved || next.image !== current.image || next.disabled.join() !== current.disabled.join()) get().setProgress(id, null);
    scheduleSync();
  },

  remove: (id) => {
    const current = all.find((t) => t.id === id);
    if (!current) return;
    if (current.remoteId != null && current.owner != null) pendingDeletes.set(current.remoteId, current.owner);
    all = all.filter((t) => t.id !== id);
    void storage.remove(id).catch(() => {});
    const { [id]: _gone, ...progress } = get().progress;
    set((s) => ({
      templates: shown(),
      progress,
      expandedId: s.expandedId === id ? null : s.expandedId,
      placing: s.placing?.id === id ? null : s.placing,
      sharingId: s.sharingId === id ? null : s.sharingId,
    }));
    scheduleSync();
  },

  setEasyPaintAll: (on) => {
    const changed: Template[] = [];
    const next = all.map((t) => {
      if (!visibleTo(t, userId) || t.easyPaint === on || (on && !t.visible)) return t;
      const updated = { ...t, easyPaint: on, dirty: true, updatedAt: Date.now() };
      changed.push(updated);
      return updated;
    });
    if (changed.length === 0) return;
    write(next, changed);
    scheduleSync();
  },

  startPlacing: (id, isNew = false) => {
    const t = get().templates.find((entry) => entry.id === id);
    if (!t) return;
    set({ placing: { id, gx: t.gx, gy: t.gy, w: t.w, h: t.h, opacity: t.opacity, aspectLock: t.aspectLock, isNew } });
  },

  movePlacing: (patch) => {
    const placing = get().placing;
    if (!placing) return;
    const size = fitSize(Math.max(1, Math.round(patch.w ?? placing.w)), Math.max(1, Math.round(patch.h ?? placing.h)));
    const position = clampPosition(patch.gx ?? placing.gx, patch.gy ?? placing.gy, size.h);
    set({
      placing: {
        ...placing,
        ...size,
        ...position,
        opacity: Math.min(1, Math.max(0.05, patch.opacity ?? placing.opacity)),
        aspectLock: patch.aspectLock ?? placing.aspectLock,
      },
    });
  },

  commitPlacing: () => {
    const placing = get().placing;
    if (!placing) return;
    const { id, isNew: _isNew, ...geometry } = placing;
    set({ placing: null, ...backToPanel(id) });
    get().update(id, geometry);
  },

  cancelPlacing: () => {
    const placing = get().placing;
    if (!placing) return;
    set({ placing: null, ...backToPanel(placing.isNew ? null : placing.id) });
    if (placing.isNew) get().remove(placing.id);
  },

  setProgress: (id, summary) =>
    set((s) => {
      if (summary) return { progress: { ...s.progress, [id]: summary } };
      if (!(id in s.progress)) return s;
      const { [id]: _gone, ...progress } = s.progress;
      return { progress };
    }),
}));

/** Replace the list and save the changed records to this browser. */
function write(next: Template[], changed: Template[]) {
  all = next;
  useTemplates.setState({ templates: shown() });
  for (const template of changed) {
    void storage.put(template).catch(() => useTemplates.setState({ storageBlocked: true }));
  }
}

/** Why a shown template is on this device only; null when it is on the account. */
export function deviceOnlyReason(t: Template): DeviceOnlyReason | null {
  if (t.remoteId != null && t.owner != null) return null;
  if (userId == null) return "signedOut";
  return accountBlocker(t) ?? (accountFull ? "full" : "pending");
}

/* ------------------------------------------------------------------ */
/* Start-up                                                            */
/* ------------------------------------------------------------------ */

let initPromise: Promise<void> | null = null;

/**
 * Load the templates saved in this browser, bringing over what the old
 * template tool left on the first run. Safe to call often.
 */
export function initTemplates(custom?: TemplateStorage): Promise<void> {
  initPromise ??= (async () => {
    storage = custom ?? (await openTemplateStorage());
    all = await storage.load();
    let imported = true;
    try {
      imported = window.localStorage.getItem(LEGACY_IMPORTED_KEY) === "1";
    } catch {
      /* storage blocked: there is nothing old to read either */
    }
    if (!imported) {
      const legacy = await readLegacy();
      let saved = true;
      // The old list's order is kept, after what is already here.
      const first = nextOrder();
      legacy.templates.forEach((template, index) => {
        template.sortOrder = first + index;
      });
      for (const template of legacy.templates) {
        try {
          await storage.put(template);
        } catch {
          saved = false;
        }
      }
      all = [...all, ...legacy.templates];
      if (legacy.dots != null) useTemplates.getState().setSettings({ dots: legacy.dots });
      // Marked only once every template is safely in the new store (or on its
      // way to the account): otherwise the next visit reads them again.
      if (saved && (storage.persistent || legacy.templates.length === 0)) {
        try {
          window.localStorage.setItem(LEGACY_IMPORTED_KEY, "1");
        } catch {
          /* read again next time */
        }
      }
    }
    useTemplates.setState({ ready: true, templates: shown(), storageBlocked: !storage.persistent });
    scheduleSync(0);
  })();
  return initPromise;
}

/** The signed-in account changed (null: signed out). */
export function setTemplatesUser(id: number | null) {
  if (id === userId) return;
  userId = id;
  accountFull = false;
  const state = useTemplates.getState();
  const templates = shown();
  const ids = new Set(templates.map((t) => t.id));
  useTemplates.setState({
    templates,
    syncFailed: false,
    placing: state.placing && ids.has(state.placing.id) ? state.placing : null,
    expandedId: state.expandedId && ids.has(state.expandedId) ? state.expandedId : null,
    sharingId: state.sharingId && ids.has(state.sharingId) ? state.sharingId : null,
  });
  if (state.ready) scheduleSync(0);
}

/* ------------------------------------------------------------------ */
/* Account sync                                                        */
/* ------------------------------------------------------------------ */

const SYNC_DELAY_MS = 900;
let syncTimer: ReturnType<typeof setTimeout> | null = null;
let syncing: Promise<void> | null = null;
let syncAgain = false;

export function scheduleSync(delay = SYNC_DELAY_MS) {
  if (userId == null) return;
  if (syncTimer) clearTimeout(syncTimer);
  syncTimer = setTimeout(() => {
    syncTimer = null;
    void syncTemplates();
  }, delay);
}

const writeFields = (t: Template): TemplateWriteRequest => ({
  name: t.name,
  image: t.image,
  gx: t.gx,
  gy: t.gy,
  w: t.w,
  h: t.h,
  opacity: t.opacity,
  visible: t.visible,
  locked: t.locked,
  aspectLock: t.aspectLock,
  easyPaint: t.easyPaint,
  disabled: t.disabled,
  sortOrder: t.sortOrder,
});

const fromMeta = (meta: TemplateMeta, image: string, owner: number, id: string): Template | null =>
  normalizeTemplate({
    ...meta,
    id,
    remoteId: meta.id,
    owner,
    image,
    remoteUpdatedAt: meta.updatedAt,
    remoteImageHash: meta.imageHash,
    updatedAt: Date.parse(meta.updatedAt) || Date.now(),
    dirty: false,
    imageDirty: false,
  });

const current = (id: string) => all.find((t) => t.id === id);
const replace = (next: Template) => write(all.map((t) => (t.id === next.id ? next : t)), [next]);

async function syncPass(user: number) {
  // 1. Deletes first, so a deleted template is not pulled back.
  for (const [remoteId, owner] of [...pendingDeletes]) {
    if (owner !== user) continue;
    try {
      await api.deleteTemplate(remoteId);
      pendingDeletes.delete(remoteId);
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) pendingDeletes.delete(remoteId);
      else throw error;
    }
  }
  if (userId !== user) return;

  // 2. Pull: what the account has that this browser does not, or has newer.
  const { templates: metas, limits } = await api.getTemplates();
  if (userId !== user) return;
  useTemplates.setState({ limits });
  const remoteIds = new Set(metas.map((m) => m.id));
  for (const meta of metas) {
    if (pendingDeletes.has(meta.id)) continue;
    const local = all.find((t) => t.owner === user && t.remoteId === meta.id);
    if (local && (local.dirty || local.remoteUpdatedAt === meta.updatedAt)) continue;
    const image = local && local.remoteImageHash === meta.imageHash ? local.image : await api.getTemplateImage(meta);
    if (userId !== user) return;
    const next = fromMeta(meta, image, user, local?.id ?? newTemplateId());
    if (!next) continue;
    // Changed here while the image was on its way: the local edit wins.
    const now = local ? current(local.id) : undefined;
    if (local && (!now || now.dirty)) continue;
    if (local) replace(next);
    else write([...all, next], [next]);
  }
  // Deleted on another device: gone here too, unless it was changed here since.
  for (const local of all.filter((t) => t.owner === user && t.remoteId != null && !remoteIds.has(t.remoteId))) {
    if (local.dirty) replace({ ...local, remoteId: null, remoteUpdatedAt: null, remoteImageHash: null, imageDirty: true });
    else {
      all = all.filter((t) => t.id !== local.id);
      void storage.remove(local.id).catch(() => {});
      useTemplates.getState().setProgress(local.id, null);
      useTemplates.setState((s) => ({ templates: shown(), expandedId: s.expandedId === local.id ? null : s.expandedId }));
    }
  }

  // 3. Push: new templates (this is also how the old tool's templates reach
  //    the account) and local changes.
  let count = all.filter((t) => t.owner === user && t.remoteId != null).length;
  accountFull = count >= limits.maxTemplates;
  const order = shown();
  for (const queued of order) {
    const local = current(queued.id);
    if (!local || accountBlocker(local)) continue;
    const stamp = local.updatedAt;
    let meta: TemplateMeta;
    if (local.remoteId == null || local.owner == null) {
      if (count >= limits.maxTemplates) {
        accountFull = true;
        continue;
      }
      try {
        ({ template: meta } = await api.createTemplate(writeFields(local)));
      } catch (error) {
        if (error instanceof ApiError && error.status === 409) {
          accountFull = true;
          continue;
        }
        // The server refuses this one (too large for it, bad image): it stays on this device.
        if (error instanceof ApiError && (error.status === 400 || error.status === 413)) continue;
        throw error;
      }
      count++;
    } else if (local.dirty) {
      const { image, ...rest } = writeFields(local);
      try {
        ({ template: meta } = await api.updateTemplate(local.remoteId, local.imageDirty ? { image, ...rest } : rest));
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) {
          // Deleted elsewhere meanwhile: the next pass creates it again.
          replace({ ...local, remoteId: null, remoteUpdatedAt: null, remoteImageHash: null, imageDirty: true });
          syncAgain = true;
          continue;
        }
        if (error instanceof ApiError && (error.status === 400 || error.status === 413)) continue;
        throw error;
      }
    } else continue;
    if (userId !== user) return;
    const now = current(local.id);
    if (!now) {
      // Removed here while it was being saved.
      pendingDeletes.set(meta.id, user);
      syncAgain = true;
      continue;
    }
    const unchanged = now.updatedAt === stamp;
    replace({
      ...now,
      remoteId: meta.id,
      owner: user,
      remoteUpdatedAt: unchanged ? meta.updatedAt : now.remoteUpdatedAt,
      remoteImageHash: meta.imageHash,
      dirty: !unchanged,
      imageDirty: unchanged ? false : now.image !== local.image,
    });
    if (!unchanged) syncAgain = true;
  }
  // Re-render the "this device only" notes that depend on accountFull.
  useTemplates.setState({ templates: shown() });
}

/** One sync pass with the account; passes never overlap. */
export function syncTemplates(): Promise<void> {
  if (syncing) {
    syncAgain = true;
    return syncing;
  }
  const user = userId;
  if (user == null || !useTemplates.getState().ready) return Promise.resolve();
  syncing = (async () => {
    try {
      await syncPass(user);
      useTemplates.setState({ syncFailed: false });
    } catch {
      useTemplates.setState({ syncFailed: true });
    } finally {
      syncing = null;
      if (syncAgain) {
        syncAgain = false;
        scheduleSync();
      }
    }
  })();
  return syncing;
}

/** Test hook: forget everything held in the module. */
export function resetTemplatesForTests() {
  all = [];
  storage = memoryStorage();
  userId = null;
  pendingDeletes.clear();
  accountFull = false;
  initPromise = null;
  if (syncTimer) clearTimeout(syncTimer);
  syncTimer = null;
  syncing = null;
  syncAgain = false;
  useTemplates.setState(useTemplates.getInitialState(), true);
}
