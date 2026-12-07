/**
 * Where templates are kept in this browser: one record per template in
 * IndexedDB (images are far too large for localStorage). The account copy
 * (sync.ts) is the one that follows the player between devices; this is the
 * cache that makes templates appear at once, and the only home of the
 * templates of a player who is not signed in.
 *
 * Also reads what the old embedded template tool saved, so nothing a player
 * had is lost: its metadata list in localStorage ("rtpl_templates_v2", or
 * the older "rtpl_templates_v1" with images inline) and its image database
 * ("rtpl-template-images"). The old data is only read, never deleted.
 */
import { normalizeTemplate, type Template } from "./model";

const DB_NAME = "openplace-templates";
const STORE = "templates";
const LEGACY_META_V2 = "rtpl_templates_v2";
const LEGACY_META_V1 = "rtpl_templates_v1";
const LEGACY_SETTINGS = "rtpl_settings_v1";
const LEGACY_IMAGE_DB = "rtpl-template-images";
const LEGACY_IMAGE_STORE = "images";
/** Set once the old tool's templates were copied over. */
export const LEGACY_IMPORTED_KEY = "openplace:templates:legacy-imported";

export interface TemplateStorage {
  /** False when nothing can be kept in this browser (private window, blocked storage). */
  readonly persistent: boolean;
  load(): Promise<Template[]>;
  put(template: Template): Promise<void>;
  remove(id: string): Promise<void>;
}

function openDb(name: string, upgrade?: (db: IDBDatabase) => void, timeoutMs = 4000): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (db: IDBDatabase | null) => {
      if (settled) {
        db?.close();
        return;
      }
      settled = true;
      clearTimeout(timer);
      resolve(db);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    try {
      if (typeof indexedDB === "undefined") return finish(null);
      const request = upgrade ? indexedDB.open(name, 1) : indexedDB.open(name);
      request.onupgradeneeded = () => {
        if (upgrade) upgrade(request.result);
        // Opening the old tool's database when it never existed would create
        // it: abort, so nothing is left behind.
        else request.transaction?.abort();
      };
      request.onsuccess = () => finish(request.result);
      request.onerror = () => finish(null);
      request.onblocked = () => finish(null);
    } catch {
      finish(null);
    }
  });
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("storage write failed"));
    tx.onabort = () => reject(tx.error ?? new Error("storage write aborted"));
  });
}

/** Templates kept in memory only: the fallback, and the store tests use. */
export function memoryStorage(initial: Template[] = [], persistent = false): TemplateStorage {
  const records = new Map(initial.map((t) => [t.id, t]));
  return {
    persistent,
    load: async () => [...records.values()],
    put: async (template) => void records.set(template.id, template),
    remove: async (id) => void records.delete(id),
  };
}

export async function openTemplateStorage(): Promise<TemplateStorage> {
  const db = await openDb(DB_NAME, (fresh) => {
    if (!fresh.objectStoreNames.contains(STORE)) fresh.createObjectStore(STORE, { keyPath: "id" });
  });
  if (!db) return memoryStorage();
  return {
    persistent: true,
    load: () =>
      new Promise((resolve) => {
        const out: Template[] = [];
        try {
          const request = db.transaction(STORE, "readonly").objectStore(STORE).getAll();
          request.onsuccess = () => {
            for (const raw of request.result as unknown[]) {
              const template = normalizeTemplate(raw);
              if (template) out.push(template);
            }
            resolve(out);
          };
          request.onerror = () => resolve(out);
        } catch {
          resolve(out);
        }
      }),
    put: (template) => {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).put(template);
      return done(tx);
    },
    remove: (id) => {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).delete(id);
      return done(tx);
    },
  };
}

/* ------------------------------------------------------------------ */
/* The old template tool's saves                                       */
/* ------------------------------------------------------------------ */

export interface LegacyRead {
  templates: Template[];
  /** The old tool's Easy paint setting (it was one switch for every template). */
  easyPaint: boolean;
  /** Its "small dots when zoomed in" setting; null when it was never saved. */
  dots: boolean | null;
}

function parseList(text: string | null): unknown[] | null {
  try {
    const value: unknown = text ? JSON.parse(text) : null;
    return Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

async function legacyImages(): Promise<Map<number, string>> {
  const images = new Map<number, string>();
  const db = await openDb(LEGACY_IMAGE_DB);
  if (!db) return images;
  try {
    if (!db.objectStoreNames.contains(LEGACY_IMAGE_STORE)) return images;
    await new Promise<void>((resolve) => {
      const cursor = db.transaction(LEGACY_IMAGE_STORE, "readonly").objectStore(LEGACY_IMAGE_STORE).openCursor();
      cursor.onsuccess = () => {
        const at = cursor.result;
        if (!at) return resolve();
        if (typeof at.value === "string" && typeof at.key === "number") images.set(at.key, at.value);
        at.continue();
      };
      cursor.onerror = () => resolve();
    });
  } catch {
    /* unreadable: no images */
  } finally {
    db.close();
  }
  return images;
}

/** The old tool's records as templates. Pure: `images` holds the image of each numeric id. */
export function convertLegacy(records: unknown[], images: ReadonlyMap<number, string>, easyPaint: boolean): Template[] {
  const out: Template[] = [];
  for (const raw of records) {
    if (!raw || typeof raw !== "object") continue;
    const r = raw as Record<string, unknown>;
    const image = typeof r.dataUrl === "string" ? r.dataUrl : typeof r.id === "number" ? images.get(r.id) : undefined;
    const template = normalizeTemplate({
      name: r.name,
      image,
      naturalW: r.naturalW,
      naturalH: r.naturalH,
      gx: r.gx,
      gy: r.gy,
      w: r.w,
      h: r.h,
      opacity: r.opacity,
      // An archived template was off the map: it arrives hidden.
      visible: r.archived === true ? false : r.visible,
      locked: r.locked,
      aspectLock: r.aspectLock,
      disabled: r.disabled,
      easyPaint,
      dirty: true,
      imageDirty: true,
    });
    if (template) out.push(template);
  }
  return out;
}

/** What the old template tool left in this browser; empty when there is nothing. */
export async function readLegacy(): Promise<LegacyRead> {
  let settings: Record<string, unknown> = {};
  let inline: unknown[] | null = null;
  let meta: unknown[] | null = null;
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(LEGACY_SETTINGS) ?? "{}");
    if (parsed && typeof parsed === "object") settings = parsed as Record<string, unknown>;
  } catch {
    /* no settings */
  }
  try {
    inline = parseList(window.localStorage.getItem(LEGACY_META_V1));
    meta = parseList(window.localStorage.getItem(LEGACY_META_V2));
  } catch {
    /* storage blocked */
  }
  const easyPaint = settings.gEasyPaint === true || (settings.gEasyPaint === undefined && settings.gSkipCorrect === true);
  const dots = typeof settings.gShrink === "boolean" ? settings.gShrink : null;
  // Inline saves were written by the oldest copy and are its newest data.
  const records = inline ?? meta ?? [];
  if (records.length === 0) return { templates: [], easyPaint, dots };
  const images = inline ? new Map<number, string>() : await legacyImages();
  return { templates: convertLegacy(records, images, easyPaint), easyPaint, dots };
}
