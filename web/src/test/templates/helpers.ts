/**
 * Fixtures for the template component tests: template records and a way to
 * put them in the store as if this browser had saved them.
 *
 * A test file that imports this module MUST vi.mock("@/api") first: the
 * store imports the api adapter.
 */
import { normalizeTemplate, type Template } from "@/templates/model";
import { LEGACY_IMPORTED_KEY, memoryStorage } from "@/templates/storage";
import { initTemplates, setTemplatesUser, useTemplates, type ProgressSummary } from "@/templates/store";
import { installLocalStorage } from "../components/helpers/dom";

installLocalStorage();

/** A 1 × 1 PNG data URL (never decoded: jsdom loads no images). */
export const PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

/** A saved template; override what the test reads. */
export function makeTemplate(overrides: Partial<Template> = {}): Template {
  const template = normalizeTemplate({
    id: "t1",
    name: "Castle",
    image: PNG,
    naturalW: 40,
    naturalH: 20,
    gx: 1_024_000,
    gy: 1_024_000,
    w: 40,
    h: 20,
    updatedAt: 1,
    ...overrides,
  });
  if (!template) throw new Error("makeTemplate: invalid template");
  return template;
}

/** A template that is on the account of user `owner`, in step with it. */
export function makeAccountTemplate(owner: number, overrides: Partial<Template> = {}): Template {
  return makeTemplate({ remoteId: 7, owner, remoteUpdatedAt: "2026-01-01T00:00:00.000Z", remoteImageHash: "hash", ...overrides });
}

/**
 * Load `templates` as this browser's saved templates. `user` is the signed-in
 * account for the store (the test stubs api.getTemplates: a sync pass starts).
 */
export async function seedTemplates(templates: Template[], options: { user?: number | null; persistent?: boolean } = {}): Promise<void> {
  // Nothing of the old template tool to bring over.
  window.localStorage.setItem(LEGACY_IMPORTED_KEY, "1");
  if (options.user != null) setTemplatesUser(options.user);
  await initTemplates(memoryStorage(templates, options.persistent ?? true));
}

export function makeProgress(overrides: Partial<ProgressSummary> = {}): ProgressSummary {
  return { total: 800, correct: 400, missing: 300, wrong: 100, colors: [], at: 1, ...overrides };
}

export const templateById = (id: string) => useTemplates.getState().templates.find((t) => t.id === id);
