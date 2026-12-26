/**
 * templates/store.ts: the player's list, the placing flow, the settings, and
 * the two-way copy to the account. The api adapter is the strict fake: a call
 * a test did not stub fails that test.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/api", async () => {
  const types = await vi.importActual<typeof import("@/api/types")>("@/api/types");
  const { createApiMock } = await import("../helpers/api-fake");
  return { ...types, API_MODE: "real", api: createApiMock({ onUnexpected: "throw" }) };
});

import { api } from "@/api";
import { ApiError, type TemplateLimits, type TemplateMeta, type TemplateWriteRequest } from "@/api/types";
import { WORLD_PIXELS } from "@/game/coords";
import { TEMPLATE_LIMITS, normalizeTemplate, type Template } from "@/templates/model";
import { LEGACY_IMPORTED_KEY, memoryStorage, type TemplateStorage } from "@/templates/storage";
import {
  TEMPLATE_SETTINGS_KEY,
  deviceOnlyReason,
  initTemplates,
  resetTemplatesForTests,
  setTemplatesUser,
  useTemplates,
  type ProgressSummary,
} from "@/templates/store";
import { installLocalStorage } from "../components/helpers/dom";
import { resetApiMock, type ApiMock } from "../helpers/api-fake";

// A working Storage (the test runtime's global localStorage can be a stub).
installLocalStorage();

const mockApi = api as unknown as ApiMock;

const PNG = "data:image/png;base64,iVBORw0KGgo=";
const PNG2 = "data:image/png;base64,AAAA";
const USER = 7;
const LIMITS: TemplateLimits = { maxTemplates: 30, maxImageBytes: 2 * 1024 * 1024, maxImagePixels: 4_000_000, maxSide: 4000 };
const PROGRESS: ProgressSummary = { total: 10, correct: 4, missing: 5, wrong: 1, colors: [], at: 1 };

const local = (id: string, overrides: Partial<Template> = {}): Template =>
  normalizeTemplate({ id, name: id, image: PNG, naturalW: 8, naturalH: 8, gx: 100, gy: 200, w: 8, h: 8, updatedAt: 1, ...overrides })!;

const fields = (name: string, overrides: Partial<Template> = {}) => ({ name, image: PNG, naturalW: 8, naturalH: 8, gx: 100, gy: 200, w: 8, h: 8, ...overrides });

const state = () => useTemplates.getState();
const names = () => state().templates.map((t) => t.name);
const byName = (name: string) => state().templates.find((t) => t.name === name)!;

/** Let the debounced sync and everything it awaits run to the end. */
async function settle() {
  for (let i = 0; i < 4; i++) await vi.advanceTimersByTimeAsync(1000);
}

type Row = TemplateMeta & { image: string };

/** The account's side: a list the stubbed template methods read and change. */
function fakeAccount(initial: Array<Partial<Row> & { id: number; name: string }> = [], limits: TemplateLimits = LIMITS) {
  let clock = Date.UTC(2026, 0, 1);
  const stamp = () => new Date((clock += 1000)).toISOString();
  const rows: Row[] = initial.map((row, index) => ({
    imageHash: `hash-${row.id}`,
    imageMime: "image/png",
    naturalW: 8,
    naturalH: 8,
    gx: 100,
    gy: 200,
    w: 8,
    h: 8,
    opacity: 0.7,
    visible: true,
    locked: false,
    aspectLock: true,
    easyPaint: false,
    disabled: [],
    sortOrder: index,
    updatedAt: stamp(),
    image: PNG,
    ...row,
  }));
  const meta = ({ image: _image, ...rest }: Row): TemplateMeta => ({ ...rest });
  const notFound = () => new ApiError(404, "Template not found", { error: "Template not found", status: 404 });
  let nextId = 100;
  mockApi.getTemplates.mockImplementation(async () => ({ templates: rows.map(meta), limits }));
  mockApi.getTemplateImage.mockImplementation(async ({ id }) => {
    const row = rows.find((entry) => entry.id === id);
    if (!row) throw notFound();
    return row.image;
  });
  mockApi.createTemplate.mockImplementation(async (req: TemplateWriteRequest) => {
    const row: Row = { ...req, id: nextId++, imageHash: `hash-of-${req.image.length}-${nextId}`, imageMime: "image/png", naturalW: req.w, naturalH: req.h, sortOrder: req.sortOrder ?? rows.length, updatedAt: stamp() };
    rows.push(row);
    return { template: meta(row) };
  });
  mockApi.updateTemplate.mockImplementation(async (id: number, req: Partial<TemplateWriteRequest>) => {
    const row = rows.find((entry) => entry.id === id);
    if (!row) throw notFound();
    Object.assign(row, req, { updatedAt: stamp() });
    if (req.image !== undefined) row.imageHash = `hash-of-${req.image.length}-${clock}`;
    return { template: meta(row) };
  });
  mockApi.deleteTemplate.mockImplementation(async (id: number) => {
    const at = rows.findIndex((entry) => entry.id === id);
    if (at < 0) throw notFound();
    rows.splice(at, 1);
    return { success: true };
  });
  return {
    rows,
    /** Another device changed a template. */
    touch: (id: number, patch: Partial<Row>) => Object.assign(rows.find((row) => row.id === id)!, patch, { updatedAt: stamp() }),
    drop: (id: number) => void rows.splice(rows.findIndex((row) => row.id === id), 1),
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  window.localStorage.clear();
  resetApiMock(mockApi);
  resetTemplatesForTests();
});

describe("initTemplates", () => {
  it("loads what this browser has, in list order", async () => {
    expect(state().ready).toBe(false);
    await initTemplates(memoryStorage([local("b", { sortOrder: 2 }), local("a", { sortOrder: 5 }), local("c", { sortOrder: 0 })], true));
    expect(state().ready).toBe(true);
    expect(names()).toEqual(["c", "b", "a"]);
    expect(state().storageBlocked).toBe(false);
  });

  it("says so when nothing can be kept in this browser", async () => {
    await initTemplates(memoryStorage([], false));
    expect(state().storageBlocked).toBe(true);
  });

  it("loads once, however often it is called", async () => {
    const storage = memoryStorage([local("a")], true);
    const load = vi.spyOn(storage, "load");
    await Promise.all([initTemplates(storage), initTemplates(storage)]);
    await initTemplates(memoryStorage([local("other")], true));
    expect(load).toHaveBeenCalledTimes(1);
    expect(names()).toEqual(["a"]);
  });

  it("hides the templates of another account", async () => {
    await initTemplates(memoryStorage([local("mine", { owner: USER, remoteId: 1 }), local("theirs", { owner: 99, remoteId: 2 }), local("nobody's")], true));
    expect(names().sort()).toEqual(["nobody's"]);
    fakeAccount([{ id: 1, name: "mine" }]);
    setTemplatesUser(USER);
    expect(names().sort()).toEqual(["mine", "nobody's"]);
    await settle();
    expect(names()).not.toContain("theirs");
  });
});

describe("add / update / remove", () => {
  let storage: TemplateStorage;
  beforeEach(async () => {
    storage = memoryStorage([], true);
    await initTemplates(storage);
  });

  it("adds a template at the end of the list and saves it to this browser", async () => {
    const first = state().add(fields("First"));
    const second = state().add(fields("Second", { opacity: 0.3 }));
    expect(names()).toEqual(["First", "Second"]);
    expect(second.sortOrder).toBeGreaterThan(first.sortOrder);
    expect(first.id).not.toBe(second.id);
    expect(first).toMatchObject({ remoteId: null, owner: null, dirty: true, imageDirty: true, visible: true });
    expect(second.opacity).toBe(0.3);
    expect((await storage.load()).map((t) => t.id)).toEqual([first.id, second.id]);
  });

  it("refuses what is not a template", () => {
    expect(() => state().add({ name: "Broken", image: "nope", naturalW: 1, naturalH: 1 })).toThrow();
    expect(names()).toEqual([]);
  });

  it("applies the limits to a new template", () => {
    const t = state().add(fields("Huge", { w: 9000, h: 9000, gy: WORLD_PIXELS }));
    expect(t.w * t.h).toBeLessThanOrEqual(TEMPLATE_LIMITS.maxPixels);
    expect(t.gy).toBe(WORLD_PIXELS - t.h);
  });

  it("updates a template, marks it changed and saves it", async () => {
    const { id } = state().add(fields("First"));
    await storage.put({ ...byName("First"), dirty: false, imageDirty: false });
    vi.setSystemTime(Date.now() + 5000);
    state().update(id, { name: "Renamed", opacity: 0.2, visible: false });
    const t = byName("Renamed");
    expect(t).toMatchObject({ id, opacity: 0.2, visible: false, dirty: true, image: PNG });
    expect(t.updatedAt).toBe(Date.now());
    expect((await storage.load())[0]).toEqual(t);
  });

  it("marks the image changed only when the image changed", async () => {
    // A template in step with the account.
    resetTemplatesForTests();
    await initTemplates(memoryStorage([local("a", { owner: null, dirty: false, imageDirty: false })], true));
    state().update("a", { name: "Renamed" });
    expect(state().templates[0]).toMatchObject({ dirty: true, imageDirty: false });
    state().update("a", { image: PNG });
    expect(state().templates[0]!.imageDirty).toBe(false);
    state().update("a", { image: PNG2 });
    expect(state().templates[0]).toMatchObject({ image: PNG2, imageDirty: true });
    // It stays marked through later changes.
    state().update("a", { name: "Again" });
    expect(state().templates[0]!.imageDirty).toBe(true);
  });

  it("ignores an update of a template that is not there", () => {
    state().add(fields("First"));
    const before = state().templates;
    state().update("missing", { name: "x" });
    expect(state().templates).toBe(before);
  });

  it("drops the measured progress when the place, size, image or colours change", () => {
    const { id } = state().add(fields("First"));
    const changes: Array<Partial<Template>> = [{ gx: 101 }, { gy: 201 }, { w: 9 }, { h: 9 }, { image: PNG2 }, { disabled: [7] }];
    for (const patch of changes) {
      state().setProgress(id, PROGRESS);
      state().update(id, patch);
      expect(state().progress[id], JSON.stringify(patch)).toBeUndefined();
    }
  });

  it("keeps the measured progress through changes that do not move a pixel", () => {
    const { id } = state().add(fields("First"));
    state().setProgress(id, PROGRESS);
    state().update(id, { name: "Renamed", opacity: 0.1, visible: false, locked: true, easyPaint: true, aspectLock: false });
    state().update(id, { gx: 100, gy: 200, w: 8, h: 8 });
    expect(state().progress[id]).toEqual(PROGRESS);
  });

  it("removes a template with everything open for it", async () => {
    const a = state().add(fields("A"));
    const b = state().add(fields("B"));
    state().setProgress(a.id, PROGRESS);
    state().setProgress(b.id, PROGRESS);
    state().setExpanded(a.id);
    state().setSharing(a.id);
    state().startPlacing(a.id);
    state().remove(a.id);
    expect(names()).toEqual(["B"]);
    expect(state().progress).toEqual({ [b.id]: PROGRESS });
    expect(state()).toMatchObject({ expandedId: null, sharingId: null, placing: null });
    expect((await storage.load()).map((t) => t.id)).toEqual([b.id]);
  });

  it("leaves what is open for another template alone when one is removed", () => {
    const a = state().add(fields("A"));
    const b = state().add(fields("B"));
    state().setExpanded(b.id);
    state().startPlacing(b.id);
    state().remove(a.id);
    state().remove("missing");
    expect(state().expandedId).toBe(b.id);
    expect(state().placing?.id).toBe(b.id);
  });

  it("keeps the list order across a reload", async () => {
    state().add(fields("One"));
    state().add(fields("Two"));
    state().add(fields("Three"));
    state().remove(byName("Two").id);
    state().add(fields("Four"));
    resetTemplatesForTests();
    await initTemplates(storage);
    expect(names()).toEqual(["One", "Three", "Four"]);
  });
});

describe("placing", () => {
  let id: string;
  beforeEach(async () => {
    await initTemplates(memoryStorage([], true));
    id = state().add(fields("First", { opacity: 0.6 })).id;
  });

  it("starts from the template's geometry", () => {
    state().startPlacing(id);
    expect(state().placing).toEqual({ id, gx: 100, gy: 200, w: 8, h: 8, opacity: 0.6, aspectLock: true, isNew: false });
    state().startPlacing("missing");
    expect(state().placing?.id).toBe(id);
  });

  it("moves without touching the template until committed", () => {
    state().startPlacing(id);
    state().movePlacing({ gx: 500.4, gy: 600.6 });
    state().movePlacing({ w: 16, h: 12, aspectLock: false, opacity: 0.25 });
    expect(state().placing).toMatchObject({ gx: 500, gy: 601, w: 16, h: 12, opacity: 0.25, aspectLock: false });
    expect(byName("First")).toMatchObject({ gx: 100, gy: 200, w: 8, h: 8, opacity: 0.6 });
  });

  it("keeps the placement on the world and within the limits", () => {
    state().startPlacing(id);
    state().movePlacing({ gx: -1, gy: -50 });
    expect(state().placing).toMatchObject({ gx: WORLD_PIXELS - 1, gy: 0 });
    state().movePlacing({ gy: WORLD_PIXELS });
    expect(state().placing!.gy).toBe(WORLD_PIXELS - 8);
    state().movePlacing({ w: 0, h: -3 });
    expect(state().placing).toMatchObject({ w: 1, h: 1 });
    state().movePlacing({ w: 9000, h: 9000 });
    expect(state().placing!.w * state().placing!.h).toBeLessThanOrEqual(TEMPLATE_LIMITS.maxPixels);
    state().movePlacing({ opacity: 0 });
    expect(state().placing!.opacity).toBe(0.05);
    state().movePlacing({ opacity: 4 });
    expect(state().placing!.opacity).toBe(1);
  });

  it("commits the placement to the template", () => {
    state().setProgress(id, PROGRESS);
    state().startPlacing(id);
    state().movePlacing({ gx: 500, gy: 600, w: 16, h: 12, opacity: 0.25, aspectLock: false });
    state().commitPlacing();
    expect(state().placing).toBeNull();
    expect(byName("First")).toMatchObject({ gx: 500, gy: 600, w: 16, h: 12, opacity: 0.25, aspectLock: false, dirty: true });
    expect(state().progress[id]).toBeUndefined();
  });

  it("cancelling leaves an existing template as it was", () => {
    state().startPlacing(id);
    state().movePlacing({ gx: 500 });
    state().cancelPlacing();
    expect(state().placing).toBeNull();
    expect(byName("First").gx).toBe(100);
  });

  it("cancelling a template that was just added removes it", () => {
    state().startPlacing(id, true);
    expect(state().placing!.isNew).toBe(true);
    state().cancelPlacing();
    expect(names()).toEqual([]);
  });

  describe("the list afterwards", () => {
    const realWidth = window.innerWidth;
    const setWidth = (width: number) => Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: width });
    afterEach(() => setWidth(realWidth));

    it("on a wide screen, committing opens the list on the placed template", () => {
      setWidth(768);
      state().startPlacing(id);
      state().commitPlacing();
      expect(state()).toMatchObject({ placing: null, panelOpen: true, expandedId: id });
    });

    it("on a wide screen, cancelling opens the list on the template, or on nothing when it was new", () => {
      setWidth(1280);
      state().startPlacing(id);
      state().cancelPlacing();
      expect(state()).toMatchObject({ placing: null, panelOpen: true, expandedId: id });
      const other = state().add(fields("Other")).id;
      state().setPanelOpen(false);
      state().startPlacing(other, true);
      state().cancelPlacing();
      expect(state()).toMatchObject({ placing: null, panelOpen: true, expandedId: null });
      expect(names()).toEqual(["First"]);
    });

    it("on a narrow screen, the list stays as it was", () => {
      setWidth(767);
      state().startPlacing(id);
      state().commitPlacing();
      expect(state()).toMatchObject({ placing: null, panelOpen: false, expandedId: null });
      const other = state().add(fields("Other")).id;
      state().setPanelOpen(true);
      state().setExpanded(other);
      state().startPlacing(id);
      state().cancelPlacing();
      expect(state()).toMatchObject({ placing: null, panelOpen: true, expandedId: other });
    });
  });

  it("moving, committing and cancelling do nothing when nothing is being placed", () => {
    const before = state().templates;
    state().movePlacing({ gx: 5 });
    state().commitPlacing();
    state().cancelPlacing();
    expect(state().placing).toBeNull();
    expect(state().templates).toBe(before);
  });
});

describe("setEasyPaintAll", () => {
  it("turns it on for the shown templates only, and off everywhere", async () => {
    const storage = memoryStorage([local("shown", { sortOrder: 0 }), local("hidden", { visible: false, sortOrder: 1 }), local("theirs", { owner: 99, remoteId: 3, sortOrder: 2 })], true);
    await initTemplates(storage);
    state().setEasyPaintAll(true);
    expect(state().templates.map((t) => [t.name, t.easyPaint, t.dirty])).toEqual([
      ["shown", true, true],
      ["hidden", false, false],
    ]);
    state().update("hidden", { easyPaint: true });
    state().setEasyPaintAll(false);
    expect(state().templates.map((t) => t.easyPaint)).toEqual([false, false]);
    const saved = await storage.load();
    expect(saved.find((t) => t.id === "shown")!.easyPaint).toBe(false);
    // Another account's template is never touched.
    expect(saved.find((t) => t.id === "theirs")).toMatchObject({ easyPaint: false, dirty: false });
  });

  it("changes nothing when every template already has the asked state", async () => {
    await initTemplates(memoryStorage([local("a")], true));
    const before = state().templates;
    state().setEasyPaintAll(false);
    expect(state().templates).toBe(before);
  });
});

describe("panel state and settings", () => {
  it("opens and closes the panel, the import dialog and the share dialog", () => {
    state().setPanelOpen(true);
    expect(state().panelOpen).toBe(true);
    expect(state().importCode).toBeNull();
    state().openImport();
    expect(state().importCode).toBe("");
    state().openImport("Ab3dEf9hIj");
    expect(state().importCode).toBe("Ab3dEf9hIj");
    state().closeImport();
    expect(state().importCode).toBeNull();
  });

  it("saves the settings to this browser", () => {
    expect(state().settings).toEqual({ dots: true, onlySelectedColor: false, outline: "off", colorSort: "left", hideDone: false, missingOnly: false, highlight: false });
    state().setSettings({ onlySelectedColor: true });
    expect(state().settings).toEqual({ dots: true, onlySelectedColor: true, outline: "off", colorSort: "left", hideDone: false, missingOnly: false, highlight: false });
    expect(JSON.parse(window.localStorage.getItem(TEMPLATE_SETTINGS_KEY)!)).toEqual({ dots: true, onlySelectedColor: true, outline: "off", colorSort: "left", hideDone: false, missingOnly: false, highlight: false });
    state().setSettings({ dots: false });
    expect(JSON.parse(window.localStorage.getItem(TEMPLATE_SETTINGS_KEY)!)).toEqual({ dots: false, onlySelectedColor: true, outline: "off", colorSort: "left", hideDone: false, missingOnly: false, highlight: false });
  });

  it("reads the saved settings when the app starts", async () => {
    window.localStorage.setItem(TEMPLATE_SETTINGS_KEY, JSON.stringify({ dots: false, onlySelectedColor: "yes", extra: 1 }));
    vi.resetModules();
    const fresh = await import("@/templates/store");
    expect(fresh.useTemplates.getState().settings).toEqual({ dots: false, onlySelectedColor: false, outline: "off", colorSort: "left", hideDone: false, missingOnly: false, highlight: false });
    window.localStorage.setItem(TEMPLATE_SETTINGS_KEY, "{broken");
    vi.resetModules();
    const again = await import("@/templates/store");
    expect(again.useTemplates.getState().settings).toEqual({ dots: true, onlySelectedColor: false, outline: "off", colorSort: "left", hideDone: false, missingOnly: false, highlight: false });
  });

  it("keeps a setting for this visit when it cannot be saved", () => {
    vi.spyOn(window.localStorage, "setItem").mockImplementation(() => {
      throw new Error("quota");
    });
    state().setSettings({ dots: false });
    expect(state().settings.dots).toBe(false);
  });
});

describe("deviceOnlyReason", () => {
  it("is signedOut for every template while signed out", async () => {
    await initTemplates(memoryStorage([local("a")], true));
    expect(deviceOnlyReason(byName("a"))).toBe("signedOut");
  });

  it("is null for a template on the account", async () => {
    fakeAccount([{ id: 1, name: "On the account" }]);
    await initTemplates(memoryStorage([], true));
    setTemplatesUser(USER);
    await settle();
    expect(deviceOnlyReason(byName("On the account"))).toBeNull();
  });

  it("is pending until the first sync, then null", async () => {
    fakeAccount();
    await initTemplates(memoryStorage([local("a")], true));
    setTemplatesUser(USER);
    expect(deviceOnlyReason(byName("a"))).toBe("pending");
    await settle();
    expect(deviceOnlyReason(byName("a"))).toBeNull();
  });

  it("names what keeps a template off the account, and never sends it", async () => {
    fakeAccount();
    const tooManyBytes = `data:image/png;base64,${"A".repeat(Math.ceil((TEMPLATE_LIMITS.maxImageBytes + 3) / 3) * 4)}`;
    await initTemplates(
      memoryStorage([local("svg", { image: "data:image/svg+xml;base64,AAAA" }), local("heavy", { image: tooManyBytes }), local("large", { naturalW: 4001, naturalH: 10 })], true),
    );
    setTemplatesUser(USER);
    await settle();
    expect(deviceOnlyReason(byName("svg"))).toBe("format");
    expect(deviceOnlyReason(byName("heavy"))).toBe("bytes");
    expect(deviceOnlyReason(byName("large"))).toBe("pixels");
    expect(mockApi.createTemplate).not.toHaveBeenCalled();
    expect(state().syncFailed).toBe(false);
    expect(names().sort()).toEqual(["heavy", "large", "svg"]);
  });

  it("is full when the account has no room left", async () => {
    fakeAccount([{ id: 1, name: "On the account" }], { ...LIMITS, maxTemplates: 1 });
    await initTemplates(memoryStorage([local("extra")], true));
    setTemplatesUser(USER);
    await settle();
    expect(state().limits.maxTemplates).toBe(1);
    expect(deviceOnlyReason(byName("extra"))).toBe("full");
    expect(deviceOnlyReason(byName("On the account"))).toBeNull();
    expect(mockApi.createTemplate).not.toHaveBeenCalled();
    // Signing out forgets the account's state.
    setTemplatesUser(null);
    expect(deviceOnlyReason(byName("extra"))).toBe("signedOut");
  });
});

describe("account sync", () => {
  it("stays on this device while signed out", async () => {
    await initTemplates(memoryStorage([local("a")], true));
    const { id } = state().add(fields("New"));
    state().update(id, { name: "Renamed" });
    state().remove("a");
    await settle();
    // The strict api fake fails the test on any call; none was made.
    expect(mockApi.getTemplates).not.toHaveBeenCalled();
    expect(names()).toEqual(["Renamed"]);
    expect(byName("Renamed").dirty).toBe(true);
  });

  it("does not sync before the browser copy is loaded", async () => {
    fakeAccount([{ id: 1, name: "On the account" }]);
    setTemplatesUser(USER);
    await settle();
    expect(mockApi.getTemplates).not.toHaveBeenCalled();
    await initTemplates(memoryStorage([], true));
    await settle();
    expect(names()).toEqual(["On the account"]);
  });

  it("pulls the account's templates on sign-in, in the account's order", async () => {
    const storage = memoryStorage([], true);
    fakeAccount(
      [
        { id: 1, name: "Second", sortOrder: 5, image: PNG2, gx: 10, gy: 20, w: 30, h: 40, opacity: 0.4, locked: true, disabled: [7] },
        { id: 2, name: "First", sortOrder: 1 },
      ],
      { ...LIMITS, maxTemplates: 12 },
    );
    await initTemplates(storage);
    setTemplatesUser(USER);
    await settle();
    expect(names()).toEqual(["First", "Second"]);
    expect(byName("Second")).toMatchObject({
      remoteId: 1,
      owner: USER,
      image: PNG2,
      gx: 10,
      gy: 20,
      w: 30,
      h: 40,
      opacity: 0.4,
      locked: true,
      disabled: [7],
      remoteImageHash: "hash-1",
      dirty: false,
      imageDirty: false,
    });
    expect(state().limits.maxTemplates).toBe(12);
    expect(state().syncFailed).toBe(false);
    expect(mockApi.getTemplateImage).toHaveBeenCalledTimes(2);
    expect(mockApi.createTemplate).not.toHaveBeenCalled();
    expect(mockApi.updateTemplate).not.toHaveBeenCalled();
    // Kept in this browser: the next visit shows them at once, in the same order.
    resetTemplatesForTests();
    await initTemplates(storage);
    expect(names()).toEqual([]);
    setTemplatesUser(USER);
    expect(names()).toEqual(["First", "Second"]);
  });

  it("does not download again what it already has", async () => {
    fakeAccount([{ id: 1, name: "On the account" }]);
    await initTemplates(memoryStorage([], true));
    setTemplatesUser(USER);
    await settle();
    setTemplatesUser(null);
    setTemplatesUser(USER);
    await settle();
    expect(mockApi.getTemplates.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(mockApi.getTemplateImage).toHaveBeenCalledTimes(1);
    expect(names()).toEqual(["On the account"]);
  });

  it("takes a change made on another device, downloading the image only when it changed", async () => {
    const account = fakeAccount([{ id: 1, name: "Before" }]);
    await initTemplates(memoryStorage([], true));
    setTemplatesUser(USER);
    await settle();
    const { id } = byName("Before");
    account.touch(1, { name: "After", gx: 999 });
    setTemplatesUser(null);
    setTemplatesUser(USER);
    await settle();
    expect(byName("After")).toMatchObject({ id, gx: 999, image: PNG, dirty: false });
    expect(mockApi.getTemplateImage).toHaveBeenCalledTimes(1);
    account.touch(1, { image: PNG2, imageHash: "hash-new" });
    setTemplatesUser(null);
    setTemplatesUser(USER);
    await settle();
    expect(byName("After")).toMatchObject({ id, image: PNG2, remoteImageHash: "hash-new" });
    expect(mockApi.getTemplateImage).toHaveBeenCalledTimes(2);
  });

  it("keeps a local change over the account's older copy and sends it", async () => {
    const account = fakeAccount([{ id: 1, name: "On the account" }]);
    await initTemplates(memoryStorage([], true));
    setTemplatesUser(USER);
    await settle();
    setTemplatesUser(null);
    account.touch(1, { name: "Changed elsewhere" });
    setTemplatesUser(USER);
    state().update(byName("On the account").id, { name: "Changed here" });
    await settle();
    expect(names()).toEqual(["Changed here"]);
    expect(account.rows[0]!.name).toBe("Changed here");
  });

  it("removes a template deleted on another device, unless it was changed here", async () => {
    const account = fakeAccount([
      { id: 1, name: "Untouched" },
      { id: 2, name: "Edited" },
    ]);
    const storage = memoryStorage([], true);
    await initTemplates(storage);
    setTemplatesUser(USER);
    await settle();
    setTemplatesUser(null);
    account.drop(1);
    account.drop(2);
    setTemplatesUser(USER);
    state().update(byName("Edited").id, { name: "Edited here" });
    await settle();
    expect(names()).toEqual(["Edited here"]);
    // The edited one went back to the account as a new copy, image included.
    expect(account.rows.map((row) => [row.name, row.image])).toEqual([["Edited here", PNG]]);
    expect(byName("Edited here")).toMatchObject({ remoteId: account.rows[0]!.id, dirty: false });
    expect((await storage.load()).map((t) => t.name)).toEqual(["Edited here"]);
  });

  it("sends the templates made on this device to the account", async () => {
    const account = fakeAccount();
    const storage = memoryStorage([local("b", { sortOrder: 1, dirty: true, imageDirty: true, easyPaint: true, disabled: [7] }), local("a", { sortOrder: 0, dirty: true, imageDirty: true })], true);
    await initTemplates(storage);
    await settle();
    expect(mockApi.createTemplate).not.toHaveBeenCalled();
    setTemplatesUser(USER);
    await settle();
    expect(mockApi.createTemplate).toHaveBeenCalledTimes(2);
    expect(mockApi.createTemplate.mock.calls.map(([req]) => req.name)).toEqual(["a", "b"]);
    expect(mockApi.createTemplate.mock.calls[1]![0]).toEqual({
      name: "b",
      image: PNG,
      gx: 100,
      gy: 200,
      w: 8,
      h: 8,
      opacity: 0.7,
      visible: true,
      locked: false,
      aspectLock: true,
      easyPaint: true,
      disabled: [7],
      sortOrder: 1,
    });
    for (const t of state().templates) {
      expect(t).toMatchObject({ owner: USER, dirty: false, imageDirty: false });
      expect(t.remoteId).toBe(account.rows.find((row) => row.name === t.name)!.id);
      expect(deviceOnlyReason(t)).toBeNull();
    }
    expect((await storage.load()).every((t) => t.owner === USER && t.remoteId != null && !t.dirty)).toBe(true);
    // Nothing is sent twice.
    setTemplatesUser(null);
    setTemplatesUser(USER);
    await settle();
    expect(mockApi.createTemplate).toHaveBeenCalledTimes(2);
    expect(mockApi.updateTemplate).not.toHaveBeenCalled();
    expect(names()).toEqual(["a", "b"]);
  });

  it("sends a template added while signed in after a short wait", async () => {
    const account = fakeAccount();
    await initTemplates(memoryStorage([], true));
    setTemplatesUser(USER);
    await settle();
    state().add(fields("New"));
    expect(mockApi.createTemplate).not.toHaveBeenCalled();
    await settle();
    expect(account.rows.map((row) => row.name)).toEqual(["New"]);
    expect(byName("New").dirty).toBe(false);
  });

  it("uploads the image again only when the image changed", async () => {
    const account = fakeAccount([{ id: 1, name: "On the account" }]);
    await initTemplates(memoryStorage([], true));
    setTemplatesUser(USER);
    await settle();
    const { id } = byName("On the account");

    state().update(id, { name: "Renamed", gx: 555, opacity: 0.3 });
    await settle();
    expect(mockApi.updateTemplate).toHaveBeenCalledTimes(1);
    const [remoteId, first] = mockApi.updateTemplate.mock.calls[0]!;
    expect(remoteId).toBe(1);
    expect(first).toMatchObject({ name: "Renamed", gx: 555, opacity: 0.3 });
    expect("image" in first).toBe(false);
    expect(byName("Renamed")).toMatchObject({ dirty: false, imageDirty: false, remoteUpdatedAt: account.rows[0]!.updatedAt });

    state().update(id, { image: PNG2 });
    await settle();
    expect(mockApi.updateTemplate).toHaveBeenCalledTimes(2);
    expect(mockApi.updateTemplate.mock.calls[1]![1].image).toBe(PNG2);
    expect(byName("Renamed")).toMatchObject({ dirty: false, imageDirty: false, remoteImageHash: account.rows[0]!.imageHash });

    // In step again: the next change is sent without the image.
    state().update(id, { locked: true });
    await settle();
    expect("image" in mockApi.updateTemplate.mock.calls[2]![1]).toBe(false);
    expect(mockApi.getTemplateImage).toHaveBeenCalledTimes(1);
  });

  it("deletes the account copy of a removed template and does not pull it back", async () => {
    const account = fakeAccount([
      { id: 1, name: "Stays" },
      { id: 2, name: "Goes" },
    ]);
    await initTemplates(memoryStorage([], true));
    setTemplatesUser(USER);
    await settle();
    state().remove(byName("Goes").id);
    expect(names()).toEqual(["Stays"]);
    await settle();
    expect(mockApi.deleteTemplate.mock.calls).toEqual([[2]]);
    expect(account.rows.map((row) => row.name)).toEqual(["Stays"]);
    expect(names()).toEqual(["Stays"]);
    // Done once.
    setTemplatesUser(null);
    setTemplatesUser(USER);
    await settle();
    expect(mockApi.deleteTemplate).toHaveBeenCalledTimes(1);
  });

  it("removing a template that was never on the account deletes nothing there", async () => {
    fakeAccount();
    await initTemplates(memoryStorage([local("svg", { image: "data:image/svg+xml;base64,AAAA" })], true));
    setTemplatesUser(USER);
    await settle();
    state().remove("svg");
    await settle();
    expect(mockApi.deleteTemplate).not.toHaveBeenCalled();
  });

  it("takes an account copy that is already gone as deleted", async () => {
    const account = fakeAccount([{ id: 1, name: "Goes" }]);
    await initTemplates(memoryStorage([], true));
    setTemplatesUser(USER);
    await settle();
    account.drop(1);
    state().remove(byName("Goes").id);
    await settle();
    expect(mockApi.deleteTemplate).toHaveBeenCalledTimes(1);
    expect(state().syncFailed).toBe(false);
    setTemplatesUser(null);
    setTemplatesUser(USER);
    await settle();
    expect(mockApi.deleteTemplate).toHaveBeenCalledTimes(1);
  });

  it("keeps a delete that failed and tries again", async () => {
    const account = fakeAccount([{ id: 1, name: "Goes" }]);
    await initTemplates(memoryStorage([], true));
    setTemplatesUser(USER);
    await settle();
    mockApi.deleteTemplate.mockRejectedValueOnce(new ApiError(500, "boom", null));
    state().remove(byName("Goes").id);
    await settle();
    expect(state().syncFailed).toBe(true);
    expect(names()).toEqual([]);
    state().add(fields("Next"));
    await settle();
    expect(state().syncFailed).toBe(false);
    expect(account.rows.map((row) => row.name)).toEqual(["Next"]);
    expect(names()).toEqual(["Next"]);
  });

  it.each([413, 400])("keeps a template the server refuses with %i on this device", async (status) => {
    const account = fakeAccount();
    const storage = memoryStorage([local("refused", { sortOrder: 0, dirty: true }), local("fine", { sortOrder: 1, dirty: true })], true);
    await initTemplates(storage);
    mockApi.createTemplate.mockRejectedValueOnce(new ApiError(status, "The template image is too large", { error: "The template image is too large", status }));
    setTemplatesUser(USER);
    await settle();
    expect(names()).toEqual(["refused", "fine"]);
    expect(byName("refused")).toMatchObject({ remoteId: null, image: PNG });
    expect(deviceOnlyReason(byName("refused"))).not.toBeNull();
    // The rest of the list still went through.
    expect(account.rows.map((row) => row.name)).toEqual(["fine"]);
    expect(deviceOnlyReason(byName("fine"))).toBeNull();
    expect(state().syncFailed).toBe(false);
    expect((await storage.load()).map((t) => t.id).sort()).toEqual(["fine", "refused"]);
  });

  it("keeps a template on this device when the server says the account is full (409)", async () => {
    const account = fakeAccount();
    const storage = memoryStorage([local("a", { sortOrder: 0, dirty: true }), local("b", { sortOrder: 1, dirty: true })], true);
    await initTemplates(storage);
    mockApi.createTemplate.mockRejectedValue(new ApiError(409, "You can save up to 30 templates", { error: "You can save up to 30 templates", status: 409 }));
    setTemplatesUser(USER);
    await settle();
    expect(names()).toEqual(["a", "b"]);
    expect(deviceOnlyReason(byName("a"))).toBe("full");
    expect(deviceOnlyReason(byName("b"))).toBe("full");
    expect(state().syncFailed).toBe(false);
    expect(account.rows).toEqual([]);
    expect(await storage.load()).toHaveLength(2);
  });

  it("keeps a changed template when the server refuses the change", async () => {
    const account = fakeAccount([{ id: 1, name: "On the account" }]);
    await initTemplates(memoryStorage([], true));
    setTemplatesUser(USER);
    await settle();
    mockApi.updateTemplate.mockRejectedValueOnce(new ApiError(413, "too large", null));
    state().update(byName("On the account").id, { image: PNG2 });
    await settle();
    expect(byName("On the account")).toMatchObject({ image: PNG2, dirty: true, remoteId: 1 });
    expect(account.rows[0]!.image).toBe(PNG);
    expect(state().syncFailed).toBe(false);
  });

  it("a failed sync says so and loses nothing; the next one catches up", async () => {
    const account = fakeAccount([{ id: 1, name: "On the account" }]);
    const storage = memoryStorage([local("mine", { dirty: true, sortOrder: 9 })], true);
    await initTemplates(storage);
    mockApi.getTemplates.mockRejectedValueOnce(new ApiError(500, "boom", null));
    setTemplatesUser(USER);
    await settle();
    expect(state().syncFailed).toBe(true);
    expect(names()).toEqual(["mine"]);
    expect(byName("mine")).toMatchObject({ dirty: true, remoteId: null });
    expect(await storage.load()).toHaveLength(1);

    state().update("mine", { name: "mine too" });
    await settle();
    expect(state().syncFailed).toBe(false);
    expect(names()).toEqual(["On the account", "mine too"]);
    expect(account.rows.map((row) => row.name)).toEqual(["On the account", "mine too"]);
  });

  it("a failure half way through keeps every template and what was already saved", async () => {
    const account = fakeAccount();
    await initTemplates(memoryStorage([local("a", { sortOrder: 0, dirty: true }), local("b", { sortOrder: 1, dirty: true })], true));
    const create = mockApi.createTemplate.getMockImplementation()!;
    mockApi.createTemplate.mockImplementationOnce(create).mockRejectedValueOnce(new TypeError("network down"));
    setTemplatesUser(USER);
    await settle();
    expect(state().syncFailed).toBe(true);
    expect(names()).toEqual(["a", "b"]);
    expect(byName("a")).toMatchObject({ dirty: false, owner: USER });
    expect(byName("b")).toMatchObject({ dirty: true, remoteId: null });
    state().update("b", { name: "b again" });
    await settle();
    expect(state().syncFailed).toBe(false);
    expect(account.rows.map((row) => row.name)).toEqual(["a", "b again"]);
  });

  it("signing out hides the account's templates and closes what was open for them", async () => {
    fakeAccount([{ id: 1, name: "On the account" }]);
    await initTemplates(memoryStorage([local("free")], true));
    setTemplatesUser(USER);
    await settle();
    // "free" moved to the account as well: both belong to it now.
    const { id } = byName("On the account");
    state().setExpanded(id);
    state().setSharing(id);
    state().startPlacing(id);
    setTemplatesUser(null);
    expect(names()).toEqual([]);
    expect(state()).toMatchObject({ expandedId: null, sharingId: null, placing: null, syncFailed: false });
    setTemplatesUser(USER);
    expect(names().sort()).toEqual(["On the account", "free"]);
  });
});

describe("templates of the old tool", () => {
  const legacyRecord = (name: string) => ({ id: 1, name, dataUrl: PNG, naturalW: 8, naturalH: 8, gx: 10, gy: 20, w: 8, h: 8 });
  const V1 = JSON.stringify([legacyRecord("Old one"), legacyRecord("Old two")]);

  beforeEach(() => {
    window.localStorage.setItem("rtpl_templates_v1", V1);
    window.localStorage.setItem("rtpl_settings_v1", JSON.stringify({ gEasyPaint: true, gShrink: false }));
  });

  it("are brought over on the first run, after what is already here, with their settings", async () => {
    const storage = memoryStorage([local("already here", { sortOrder: 3 })], true);
    await initTemplates(storage);
    expect(names()).toEqual(["already here", "Old one", "Old two"]);
    expect(byName("Old one")).toMatchObject({ easyPaint: true, dirty: true, imageDirty: true, owner: null, remoteId: null, image: PNG });
    expect(state().settings.dots).toBe(false);
    expect(await storage.load()).toHaveLength(3);
    expect(window.localStorage.getItem(LEGACY_IMPORTED_KEY)).toBe("1");
    // The old data is only read.
    expect(window.localStorage.getItem("rtpl_templates_v1")).toBe(V1);
  });

  it("are not brought over twice", async () => {
    const storage = memoryStorage([], true);
    await initTemplates(storage);
    state().remove(byName("Old two").id);
    resetTemplatesForTests();
    await initTemplates(storage);
    expect(names()).toEqual(["Old one"]);
    expect(await storage.load()).toHaveLength(1);
  });

  it("are read again next time when this browser could not keep them", async () => {
    await initTemplates(memoryStorage([], false));
    expect(names()).toEqual(["Old one", "Old two"]);
    expect(window.localStorage.getItem(LEGACY_IMPORTED_KEY)).toBeNull();
    resetTemplatesForTests();
    await initTemplates(memoryStorage([], false));
    expect(names()).toEqual(["Old one", "Old two"]);
    expect(window.localStorage.getItem("rtpl_templates_v1")).toBe(V1);
  });

  it("are read again next time when saving one failed", async () => {
    const storage = memoryStorage([], true);
    vi.spyOn(storage, "put").mockRejectedValueOnce(new Error("quota"));
    await initTemplates(storage);
    expect(names()).toEqual(["Old one", "Old two"]);
    expect(window.localStorage.getItem(LEGACY_IMPORTED_KEY)).toBeNull();
  });

  it("the first run is marked done when there was nothing to bring over", async () => {
    window.localStorage.clear();
    await initTemplates(memoryStorage([], false));
    expect(names()).toEqual([]);
    expect(window.localStorage.getItem(LEGACY_IMPORTED_KEY)).toBe("1");
    expect(state().settings.dots).toBe(true);
  });

  it("reach the account once the player is signed in, exactly once", async () => {
    const account = fakeAccount();
    const storage = memoryStorage([], true);
    await initTemplates(storage);
    setTemplatesUser(USER);
    await settle();
    expect(account.rows.map((row) => [row.name, row.easyPaint])).toEqual([
      ["Old one", true],
      ["Old two", true],
    ]);
    resetTemplatesForTests();
    await initTemplates(storage);
    setTemplatesUser(USER);
    await settle();
    expect(mockApi.createTemplate).toHaveBeenCalledTimes(2);
    expect(names()).toEqual(["Old one", "Old two"]);
  });
});
