/** templates/storage.ts: the in-memory store and what the old template tool left behind. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { normalizeTemplate, type Template } from "@/templates/model";
import { LEGACY_IMPORTED_KEY, convertLegacy, memoryStorage, readLegacy } from "@/templates/storage";
import { installLocalStorage } from "../components/helpers/dom";

// A working Storage (the test runtime's global localStorage can be a stub).
installLocalStorage();

beforeEach(() => {
  window.localStorage.clear();
});

/**
 * Just enough of IndexedDB for the old tool's image database: one "images"
 * store read with a cursor. `opened` collects the database names asked for.
 */
function stubLegacyImageDb(images: Array<[key: unknown, value: unknown]>, opened: string[] = []) {
  const open = (name: string) => {
    opened.push(name);
    const request: { result?: unknown; onsuccess?: () => void; onupgradeneeded?: () => void; onerror?: () => void; onblocked?: () => void } = {};
    const db = {
      close: () => {},
      objectStoreNames: { contains: (store: string) => store === "images" },
      transaction: (_store: string, mode: string) => {
        if (mode !== "readonly") throw new Error("the old image database must only be read");
        return {
          objectStore: () => ({
            openCursor: () => {
              const cursor: { result?: unknown; onsuccess?: () => void; onerror?: () => void } = {};
              let at = 0;
              const step = () => {
                const entry = images[at];
                cursor.result = entry ? { key: entry[0], value: entry[1], continue: () => (at++, queueMicrotask(step)) } : null;
                cursor.onsuccess?.();
              };
              queueMicrotask(step);
              return cursor;
            },
          }),
        };
      },
    };
    queueMicrotask(() => {
      request.result = db;
      request.onsuccess?.();
    });
    return request;
  };
  vi.stubGlobal("indexedDB", { open });
  return opened;
}

const PNG = "data:image/png;base64,iVBORw0KGgo=";
const PNG2 = "data:image/png;base64,AAAA";

const template = (id: string, overrides: Partial<Template> = {}): Template =>
  normalizeTemplate({ id, name: id, image: PNG, naturalW: 4, naturalH: 4, w: 4, h: 4, updatedAt: 1, ...overrides })!;

describe("memoryStorage", () => {
  it("starts with the given templates and is not persistent by default", async () => {
    const storage = memoryStorage([template("a"), template("b")]);
    expect(storage.persistent).toBe(false);
    expect((await storage.load()).map((t) => t.id)).toEqual(["a", "b"]);
    expect(memoryStorage([], true).persistent).toBe(true);
    expect(await memoryStorage().load()).toEqual([]);
  });

  it("puts, replaces and removes by id", async () => {
    const storage = memoryStorage([template("a")]);
    await storage.put(template("b"));
    await storage.put(template("a", { name: "renamed" }));
    expect((await storage.load()).map((t) => [t.id, t.name])).toEqual([
      ["a", "renamed"],
      ["b", "b"],
    ]);
    await storage.remove("a");
    await storage.remove("missing");
    expect((await storage.load()).map((t) => t.id)).toEqual(["b"]);
  });
});

describe("convertLegacy", () => {
  const record = { id: 5, name: "Old castle", naturalW: 40, naturalH: 30, gx: 1500, gy: 2500, w: 80, h: 60, opacity: 0.4, visible: true, locked: true, aspectLock: false, disabled: [9, 7] };

  it("turns a v2 record and its stored image into a template waiting for the account", () => {
    const [t, ...rest] = convertLegacy([record], new Map([[5, PNG]]), false);
    expect(rest).toEqual([]);
    expect(t).toMatchObject({
      remoteId: null,
      owner: null,
      name: "Old castle",
      image: PNG,
      naturalW: 40,
      naturalH: 30,
      gx: 1500,
      gy: 2500,
      w: 80,
      h: 60,
      opacity: 0.4,
      visible: true,
      locked: true,
      aspectLock: false,
      easyPaint: false,
      disabled: [7, 9],
      dirty: true,
      imageDirty: true,
    });
    // The old numeric id is not reused: the template gets an id of its own.
    expect(typeof t!.id).toBe("string");
    expect(t!.id).not.toBe("5");
  });

  it("brings an archived template over hidden", () => {
    const out = convertLegacy([{ ...record, archived: true }, { ...record, id: 6, archived: false, visible: false }, { ...record, id: 7 }], new Map([[5, PNG], [6, PNG], [7, PNG]]), false);
    expect(out.map((t) => t.visible)).toEqual([false, false, true]);
  });

  it("gives every template the old tool's one easy paint switch", () => {
    const records = [record, { ...record, id: 6 }];
    const images = new Map([[5, PNG], [6, PNG2]]);
    expect(convertLegacy(records, images, true).map((t) => t.easyPaint)).toEqual([true, true]);
    expect(convertLegacy(records, images, false).map((t) => t.easyPaint)).toEqual([false, false]);
  });

  it("uses an inline image (v1) before the image store", () => {
    const [t] = convertLegacy([{ ...record, dataUrl: PNG2 }], new Map([[5, PNG]]), false);
    expect(t!.image).toBe(PNG2);
  });

  it("skips records without an image and what is not a record", () => {
    const out = convertLegacy([null, "text", 3, { ...record, id: 99 }, { ...record, id: "5" }, { ...record, dataUrl: "not an image" }, record], new Map([[5, PNG]]), false);
    expect(out).toHaveLength(1);
    expect(out[0]!.name).toBe("Old castle");
  });

  it("keeps the order of the old list", () => {
    const out = convertLegacy([{ ...record, id: 2, name: "second" }, { ...record, id: 1, name: "first" }], new Map([[1, PNG], [2, PNG]]), false);
    expect(out.map((t) => t.name)).toEqual(["second", "first"]);
  });
});

describe("readLegacy", () => {
  const inline = (name: string) => ({ id: 1, name, dataUrl: PNG, naturalW: 4, naturalH: 4, gx: 10, gy: 20, w: 8, h: 8 });

  it("is empty when the old tool never ran here", async () => {
    expect(await readLegacy()).toEqual({ templates: [], easyPaint: false, dots: null });
  });

  it("reads the inline v1 list and leaves the old data exactly as it was", async () => {
    const v1 = JSON.stringify([inline("One"), inline("Two")]);
    const settings = JSON.stringify({ gEasyPaint: true, gShrink: false });
    window.localStorage.setItem("rtpl_templates_v1", v1);
    window.localStorage.setItem("rtpl_settings_v1", settings);
    const legacy = await readLegacy();
    expect(legacy.templates.map((t) => t.name)).toEqual(["One", "Two"]);
    expect(legacy.templates.every((t) => t.easyPaint && t.dirty && t.imageDirty)).toBe(true);
    expect(legacy.easyPaint).toBe(true);
    expect(legacy.dots).toBe(false);
    expect(window.localStorage.getItem("rtpl_templates_v1")).toBe(v1);
    expect(window.localStorage.getItem("rtpl_settings_v1")).toBe(settings);
    // Reading alone never marks the import as done.
    expect(window.localStorage.getItem(LEGACY_IMPORTED_KEY)).toBeNull();
    expect(window.localStorage.length).toBe(2);
  });

  it("reads the v2 list with the images of the old image database, read-only", async () => {
    const opened = stubLegacyImageDb([
      [7, PNG],
      [8, PNG2],
      ["9", PNG],
      [10, { not: "a data URL" }],
    ]);
    const v2 = JSON.stringify([
      { id: 8, name: "Second", naturalW: 4, naturalH: 4, w: 4, h: 4, archived: true },
      { id: 7, name: "First", naturalW: 4, naturalH: 4, w: 4, h: 4 },
      { id: 9, name: "Image under a text key", naturalW: 4, naturalH: 4, w: 4, h: 4 },
      { id: 10, name: "Image is not text", naturalW: 4, naturalH: 4, w: 4, h: 4 },
      { id: 11, name: "No image at all", naturalW: 4, naturalH: 4, w: 4, h: 4 },
    ]);
    window.localStorage.setItem("rtpl_templates_v2", v2);
    const legacy = await readLegacy();
    expect(legacy.templates.map((t) => [t.name, t.image, t.visible])).toEqual([
      ["Second", PNG2, false],
      ["First", PNG, true],
    ]);
    expect(opened).toEqual(["rtpl-template-images"]);
    expect(window.localStorage.getItem("rtpl_templates_v2")).toBe(v2);
    expect(window.localStorage.length).toBe(1);
  });

  it("does not open the image database for inline saves or when there is nothing saved", async () => {
    const opened = stubLegacyImageDb([[1, PNG2]]);
    await readLegacy();
    window.localStorage.setItem("rtpl_templates_v1", JSON.stringify([inline("One")]));
    expect((await readLegacy()).templates.map((t) => t.image)).toEqual([PNG]);
    expect(opened).toEqual([]);
  });

  it("reads the v2 list without IndexedDB: records without an inline image are skipped", async () => {
    // jsdom has no IndexedDB: the old image database cannot be opened, as in
    // a browser that blocks it. Records with an inline image still come over.
    const v2 = JSON.stringify([{ id: 7, name: "No image here", naturalW: 4, naturalH: 4, w: 4, h: 4 }, { ...inline("Inline in v2"), id: 8 }]);
    window.localStorage.setItem("rtpl_templates_v2", v2);
    const legacy = await readLegacy();
    expect(legacy.templates.map((t) => t.name)).toEqual(["Inline in v2"]);
    expect(window.localStorage.getItem("rtpl_templates_v2")).toBe(v2);
    expect(window.localStorage.length).toBe(1);
  });

  it("prefers the inline v1 list when both exist", async () => {
    window.localStorage.setItem("rtpl_templates_v1", JSON.stringify([inline("From v1")]));
    window.localStorage.setItem("rtpl_templates_v2", JSON.stringify([inline("From v2")]));
    expect((await readLegacy()).templates.map((t) => t.name)).toEqual(["From v1"]);
  });

  it("falls back to the old skip-correct setting for easy paint", async () => {
    window.localStorage.setItem("rtpl_settings_v1", JSON.stringify({ gSkipCorrect: true, gShrink: true }));
    expect(await readLegacy()).toEqual({ templates: [], easyPaint: true, dots: true });
    window.localStorage.setItem("rtpl_settings_v1", JSON.stringify({ gSkipCorrect: true, gEasyPaint: false }));
    expect(await readLegacy()).toEqual({ templates: [], easyPaint: false, dots: null });
  });

  it("survives unreadable saves", async () => {
    window.localStorage.setItem("rtpl_templates_v2", "{not json");
    window.localStorage.setItem("rtpl_templates_v1", JSON.stringify({ not: "a list" }));
    window.localStorage.setItem("rtpl_settings_v1", "]]");
    expect(await readLegacy()).toEqual({ templates: [], easyPaint: false, dots: null });
    expect(window.localStorage.getItem("rtpl_templates_v2")).toBe("{not json");
  });
});
