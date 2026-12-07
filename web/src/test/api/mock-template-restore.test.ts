/**
 * Restore from template in the mock adapter (server
 * services/template-restore.ts): staff repaint the mock canvas from one of
 * their own account templates, and the recycle bin undoes it.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createMockClient, getMockTilePixels, resetMockDB, setMockTemplateDecoder } from "@/api/mock";
import type { OpenplaceApi } from "@/api/interface";
import { ApiError } from "@/api/types";

const PNG = "data:image/png;base64,iVBORw0KGgo=";
/** An empty spot of the mock world: tile (1, 2). */
const GX = 1500;
const GY = 2500;

let api: OpenplaceApi;
/** Palette index per pixel of the 3 x 2 template the decoder hands out (-1: none). */
let picture: number[];

beforeEach(() => {
  resetMockDB();
  api = createMockClient();
  picture = [5, 7, -1, 5, 5, 9];
  // jsdom decodes no images.
  setMockTemplateDecoder(async () => Int16Array.from(picture));
});

afterAll(() => setMockTemplateDecoder(null));

async function signIn(username: string) {
  await api.logout();
  await api.login({ username, password: "any-password" });
}

async function save() {
  const { template } = await api.createTemplate({
    name: "Castle", image: PNG, gx: GX, gy: GY, w: 3, h: 2, opacity: 0.7, visible: true, locked: true, aspectLock: true, easyPaint: false, disabled: [5],
  });
  return template.id;
}

async function errorOf(promise: Promise<unknown>): Promise<ApiError> {
  try {
    await promise;
  } catch (caught) {
    expect(caught).toBeInstanceOf(ApiError);
    return caught as ApiError;
  }
  throw new Error("expected an ApiError");
}

/** The template's rectangle on the mock canvas, row by row (0: empty). */
function canvas(): number[] {
  const pixels = getMockTilePixels(1, 2);
  return [0, 1, 2, 3, 4, 5].map((p) => pixels.find((pixel) => pixel.x === 500 + (p % 3) && pixel.y === 500 + Math.floor(p / 3))?.colorId ?? 0);
}

describe("mock: restore from template", () => {
  it("refuses a player and takes only the caller's own template", async () => {
    await signIn("demo");
    const id = await save();
    expect((await errorOf(api.previewTemplateRestore(id))).status).toBe(403);
    expect((await errorOf(api.restoreFromTemplate(id))).status).toBe(403);
    await signIn("moderator");
    expect((await errorOf(api.previewTemplateRestore(id))).status).toBe(404);
    expect((await errorOf(api.restoreFromTemplate(id))).status).toBe(404);
  });

  it("counts, repaints the canvas so nothing is left, and pays the staff member nothing", async () => {
    await signIn("moderator");
    const id = await save();
    const before = await api.getMe();
    expect(await api.previewTemplateRestore(id)).toEqual({ total: 5, wrong: 0, missing: 5, toRestore: 5, kept: 0, cap: 250_000, overCap: false });
    expect(canvas()).toEqual([0, 0, 0, 0, 0, 0]);

    // Only empty spots: nothing is replaced, so there is no batch.
    expect(await api.restoreFromTemplate(id, 5)).toEqual({ restored: 5, replaced: 0, kept: 0, batchId: null });
    // The left-out colour 5 is restored too; the see-through pixel stays empty.
    expect(canvas()).toEqual([5, 7, 0, 5, 5, 9]);
    expect(await api.previewTemplateRestore(id)).toMatchObject({ total: 5, wrong: 0, missing: 0, toRestore: 0 });
    expect(await api.restoreFromTemplate(id)).toEqual({ restored: 0, replaced: 0, kept: 0, batchId: null });
    const after = await api.getMe();
    expect([after.pixelsPainted, after.droplets, after.level]).toEqual([before.pixelsPainted, before.droplets, before.level]);
  });

  it("puts replaced pixels in one recycle bin batch whose restore undoes the run", async () => {
    await signIn("moderator");
    const id = await save();
    await api.restoreFromTemplate(id);
    // The template's picture changes: two pixels are now wrong, one spot is new.
    picture = [5, 8, 3, 5, 5, 1];
    expect(await api.previewTemplateRestore(id)).toMatchObject({ total: 6, wrong: 2, missing: 1, toRestore: 3 });
    const result = await api.restoreFromTemplate(id, 3);
    expect(result).toMatchObject({ restored: 3, replaced: 2, kept: 0 });
    expect(canvas()).toEqual([5, 8, 3, 5, 5, 1]);

    const { batches } = await api.getPixelDeletions();
    expect(batches.find((batch) => batch.batchId === result.batchId)).toMatchObject({ cause: "template-restore", count: 2 });
    await api.restorePixelBatch(result.batchId!);
    expect(canvas()).toEqual([5, 7, 0, 5, 5, 9]);
  });

  it("answers 409 with the new counts when the confirmed count is off, and 400 for a resized template", async () => {
    await signIn("admin");
    const id = await save();
    const drift = await errorOf(api.restoreFromTemplate(id, 100));
    expect(drift.status).toBe(409);
    expect(drift.body).toMatchObject({ status: 409, toRestore: 5, wrong: 0, missing: 5, cap: 250_000, overCap: false });
    expect(canvas()).toEqual([0, 0, 0, 0, 0, 0]);

    await api.updateTemplate(id, { w: 6, h: 4 });
    expect((await errorOf(api.previewTemplateRestore(id))).status).toBe(400);
  });

  it("keeps the pixels of staff the caller may not act on", async () => {
    await signIn("owner");
    const own = await save();
    await api.restoreFromTemplate(own);
    await signIn("moderator");
    const id = await save();
    picture = [1, 1, 1, 1, 1, 1];
    expect(await api.previewTemplateRestore(id)).toMatchObject({ total: 6, wrong: 0, missing: 1, toRestore: 1, kept: 5 });
    expect(await api.restoreFromTemplate(id)).toMatchObject({ restored: 1, replaced: 0, kept: 5 });
    expect(canvas()).toEqual([5, 7, 1, 5, 5, 9]);
  });
});
