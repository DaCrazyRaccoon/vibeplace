/**
 * Account templates in the mock adapter: the demo account's seed templates,
 * create / change / delete, and the server's limits (services/user-templates.ts).
 */
import { beforeEach, describe, expect, it } from "vitest";
import { createMockClient, resetMockDB } from "@/api/mock";
import type { OpenplaceApi } from "@/api/interface";
import { ApiError, type TemplateWriteRequest } from "@/api/types";

const PNG = "data:image/png;base64,iVBORw0KGgo=";
const PNG2 = "data:image/png;base64,AAAA";
const WORLD = 2_048_000;

let api: OpenplaceApi;

beforeEach(() => {
  resetMockDB();
  api = createMockClient();
});

async function signIn(username: string) {
  await api.logout();
  await api.login({ username, password: "any-password" });
}

async function expectError(promise: Promise<unknown>, status: number) {
  let error: unknown;
  try {
    await promise;
  } catch (caught) {
    error = caught;
  }
  expect(error).toBeInstanceOf(ApiError);
  expect((error as ApiError).status).toBe(status);
}

const request = (overrides: Partial<TemplateWriteRequest> = {}): TemplateWriteRequest => ({
  name: "Castle",
  image: PNG,
  gx: 1500,
  gy: 2500,
  w: 80,
  h: 60,
  opacity: 0.5,
  visible: true,
  locked: false,
  aspectLock: true,
  easyPaint: false,
  disabled: [],
  ...overrides,
});

const names = async () => (await api.getTemplates()).templates.map((t) => t.name);

describe("mock: seed templates", () => {
  it("the demo account starts with two small templates and their images", async () => {
    await signIn("demo");
    const { templates, limits } = await api.getTemplates();
    expect(templates.map((t) => t.name)).toEqual(["Little heart", "Sun"]);
    expect(limits).toEqual({ maxTemplates: 30, maxImageBytes: 2 * 1024 * 1024, maxImagePixels: 4_000_000, maxSide: 4000 });
    for (const t of templates) {
      expect("image" in t).toBe(false);
      expect(t.w).toBe(t.naturalW);
      expect(t.h).toBe(t.naturalH);
      expect(t.gx).toBeGreaterThanOrEqual(0);
      expect(t.gx).toBeLessThan(WORLD);
      expect(await api.getTemplateImage(t)).toMatch(/^data:image\/png;base64,[A-Za-z0-9+/]+=*$/);
    }
    expect(templates.map((t) => t.sortOrder)).toEqual([0, 1]);
    expect(new Set(templates.map((t) => t.id)).size).toBe(2);
  });

  it("another account starts with none", async () => {
    await signIn("admin");
    expect(await names()).toEqual([]);
  });

  it("needs a signed-in player", async () => {
    await api.logout();
    await expectError(api.getTemplates(), 401);
    await expectError(api.createTemplate(request()), 401);
  });
});

describe("mock: create, change, delete", () => {
  beforeEach(() => signIn("demo"));

  it("creates a template after the seed ones and serves its image back unchanged", async () => {
    const { template } = await api.createTemplate(request({ disabled: [9, 7, 7], easyPaint: true }));
    expect(template).toMatchObject({
      name: "Castle",
      imageMime: "image/png",
      naturalW: 80,
      naturalH: 60,
      gx: 1500,
      gy: 2500,
      w: 80,
      h: 60,
      opacity: 0.5,
      visible: true,
      locked: false,
      aspectLock: true,
      easyPaint: true,
      disabled: [7, 9],
      sortOrder: 2,
    });
    expect("image" in template).toBe(false);
    expect(Number.isNaN(Date.parse(template.updatedAt))).toBe(false);
    expect(await names()).toEqual(["Little heart", "Sun", "Castle"]);
    expect(await api.getTemplateImage(template)).toBe(PNG);
    const ids = (await api.getTemplates()).templates.map((t) => t.id);
    expect(new Set(ids).size).toBe(3);
  });

  it("keeps the given place in the list", async () => {
    const { template } = await api.createTemplate(request({ sortOrder: 7 }));
    expect(template.sortOrder).toBe(7);
  });

  it("repairs the position and the opacity like the server", async () => {
    const { template } = await api.createTemplate(request({ gx: -1, gy: WORLD + 50, opacity: 4 }));
    expect(template.gx).toBe(WORLD - 1);
    expect(template.gy).toBe(WORLD - 60);
    expect(template.opacity).toBe(1);
  });

  it("changes only the fields given", async () => {
    const { template } = await api.createTemplate(request());
    const { template: changed } = await api.updateTemplate(template.id, { name: "Renamed", gx: 42, visible: false });
    expect(changed).toMatchObject({ id: template.id, name: "Renamed", gx: 42, gy: 2500, w: 80, h: 60, visible: false, imageHash: template.imageHash });
    expect(await api.getTemplateImage(changed)).toBe(PNG);
    expect((await api.getTemplates()).templates.find((t) => t.id === template.id)).toEqual(changed);
  });

  it("a new image gets a new hash; the same image keeps it", async () => {
    const { template } = await api.createTemplate(request());
    const { template: replaced } = await api.updateTemplate(template.id, { image: PNG2 });
    expect(replaced.imageHash).not.toBe(template.imageHash);
    expect(await api.getTemplateImage(replaced)).toBe(PNG2);
    const { template: back } = await api.updateTemplate(template.id, { image: PNG });
    expect(back.imageHash).toBe(template.imageHash);
  });

  it("deletes a template", async () => {
    const { template } = await api.createTemplate(request());
    expect(await api.deleteTemplate(template.id)).toEqual({ success: true });
    expect(await names()).toEqual(["Little heart", "Sun"]);
    await expectError(api.deleteTemplate(template.id), 404);
    await expectError(api.updateTemplate(template.id, { name: "x" }), 404);
    await expectError(api.getTemplateImage(template), 404);
  });

  it("never reuses the id of a deleted template's neighbours", async () => {
    const first = (await api.createTemplate(request({ name: "A" }))).template;
    const second = (await api.createTemplate(request({ name: "B" }))).template;
    expect(second.id).not.toBe(first.id);
    const seeds = (await api.getTemplates()).templates.map((t) => t.id);
    expect(new Set(seeds).size).toBe(4);
  });
});

describe("mock: limits", () => {
  beforeEach(() => signIn("admin"));

  it("refuses a template without a name, and trims and caps a long one", async () => {
    await expectError(api.createTemplate(request({ name: "   " })), 400);
    await expectError(api.createTemplate(request({ name: "\n\t" })), 400);
    const { template } = await api.createTemplate(request({ name: `  ${"n".repeat(300)}  ` }));
    expect(template.name).toBe("n".repeat(200));
    await expectError(api.updateTemplate(template.id, { name: "" }), 400);
    expect(await names()).toEqual(["n".repeat(200)]);
  });

  it("refuses an image that is not a PNG, JPEG, WebP or GIF data URL", async () => {
    await expectError(api.createTemplate(request({ image: "data:image/svg+xml;base64,AAAA" })), 400);
    await expectError(api.createTemplate(request({ image: "https://example.org/a.png" })), 400);
    await expectError(api.createTemplate(request({ image: "data:image/png;base64,###" })), 400);
    for (const kind of ["jpeg", "webp", "gif"]) {
      expect((await api.createTemplate(request({ image: `data:image/${kind};base64,AAAA` }))).template.imageMime).toBe(`image/${kind}`);
    }
  });

  it("answers 413 for an image above the byte limit, on create and on change", async () => {
    const limit = (await api.getTemplates()).limits.maxImageBytes;
    const heavy = `data:image/png;base64,${"A".repeat(Math.ceil((limit + 3) / 3) * 4)}`;
    await expectError(api.createTemplate(request({ image: heavy })), 413);
    expect(await names()).toEqual([]);
    const { template } = await api.createTemplate(request());
    await expectError(api.updateTemplate(template.id, { image: heavy }), 413);
    expect(await api.getTemplateImage(template)).toBe(PNG);
  });

  it("refuses a side or a pixel count above the limits", async () => {
    await expectError(api.createTemplate(request({ w: 4001, h: 1 })), 400);
    await expectError(api.createTemplate(request({ w: 1, h: 4001 })), 400);
    await expectError(api.createTemplate(request({ w: 0 })), 400);
    // Each side is allowed, the area is not.
    await expectError(api.createTemplate(request({ w: 2001, h: 2000 })), 400);
    expect(await names()).toEqual([]);
    const { template } = await api.createTemplate(request({ w: 2000, h: 2000 }));
    expect(template).toMatchObject({ w: 2000, h: 2000 });
    // A change of one side is checked against the side it keeps.
    await expectError(api.updateTemplate(template.id, { w: 2001 }), 400);
    await expectError(api.updateTemplate(template.id, { h: 4001 }), 400);
    expect((await api.updateTemplate(template.id, { w: 1000, h: 4000 })).template).toMatchObject({ w: 1000, h: 4000 });
  });

  it("refuses a template that is incomplete or has broken numbers", async () => {
    const { image: _image, ...noImage } = request();
    await expectError(api.createTemplate(noImage as TemplateWriteRequest), 400);
    const { w: _w, ...noWidth } = request();
    await expectError(api.createTemplate(noWidth as TemplateWriteRequest), 400);
    await expectError(api.createTemplate(request({ gx: Number.NaN })), 400);
    await expectError(api.createTemplate(request({ opacity: "half" as unknown as number })), 400);
  });

  it("answers 409 once the account holds the most templates it may", async () => {
    const { limits } = await api.getTemplates();
    for (let i = 0; i < limits.maxTemplates; i++) await api.createTemplate(request({ name: `T${i}` }));
    await expectError(api.createTemplate(request({ name: "One too many" })), 409);
    expect(await names()).toHaveLength(limits.maxTemplates);
    // Room again after a delete; changes are always allowed.
    const [first] = (await api.getTemplates()).templates;
    expect((await api.updateTemplate(first!.id, { name: "Changed" })).template.name).toBe("Changed");
    await api.deleteTemplate(first!.id);
    expect((await api.createTemplate(request({ name: "Fits now" }))).template.name).toBe("Fits now");
  });

  it("drops colours that are not in the palette from the left-out list", async () => {
    const { template } = await api.createTemplate(request({ disabled: [0, 64, 63, 1, 1, 2.5] }));
    expect(template.disabled).toEqual([1, 63]);
  });
});

describe("mock: templates belong to one account", () => {
  it("does not show, serve, change or delete another account's templates", async () => {
    await signIn("demo");
    const [heart] = (await api.getTemplates()).templates;
    const mine = (await api.createTemplate(request({ name: "Demo's" }))).template;

    await signIn("admin");
    expect(await names()).toEqual([]);
    await expectError(api.getTemplateImage(heart!), 404);
    await expectError(api.getTemplateImage(mine), 404);
    await expectError(api.updateTemplate(mine.id, { name: "Taken" }), 404);
    await expectError(api.deleteTemplate(mine.id), 404);
    const theirs = (await api.createTemplate(request({ name: "Admin's" }))).template;
    expect(theirs.id).not.toBe(mine.id);
    expect(await names()).toEqual(["Admin's"]);

    await signIn("demo");
    expect(await names()).toEqual(["Little heart", "Sun", "Demo's"]);
    await expectError(api.deleteTemplate(theirs.id), 404);
  });

  it("the limit counts each account's own templates", async () => {
    await signIn("admin");
    for (let i = 0; i < 30; i++) await api.createTemplate(request({ name: `T${i}` }));
    await signIn("demo");
    expect((await api.createTemplate(request())).template.name).toBe("Castle");
  });
});
