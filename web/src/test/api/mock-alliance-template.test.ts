/**
 * The mock adapter serves an alliance template like the server does
 * (backend src/services/alliance-template.ts). Seeded: the Owls (admin is
 * their leader, demo a member) have a template; newbie is in no alliance.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { createMockClient, resetMockDB } from "@/api/mock";
import type { OpenplaceApi } from "@/api/interface";
import { ApiError } from "@/api/types";

let api: OpenplaceApi;

beforeEach(() => {
  resetMockDB();
  api = createMockClient();
});

async function signIn(username: string) {
  await api.logout();
  await api.login({ username, password: "any-password" });
}

async function expectStatus(promise: Promise<unknown>, status: number) {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(ApiError);
  expect((error as ApiError).status).toBe(status);
}

describe("mock: alliance template", () => {
  it("shows a member the template, a progress that adds up and a board of eight with a long name and themselves", async () => {
    await signIn("demo");
    const me = await api.getMe();
    expect((await api.getMyAlliance()).template).toMatchObject({ name: "Owl heart" });
    const view = await api.getAllianceTemplate();
    if (!view.template) throw new Error("expected a template");
    expect(view.template.setBy.id).toBe(1);
    expect(view.board).toHaveLength(8);
    expect(view.board.some((row) => row.userId === me.id)).toBe(true);
    expect(Math.max(...view.board.map((row) => row.name.length))).toBeGreaterThan(60);
    expect(view.board.map((row) => row.pixels)).toEqual([...view.board.map((row) => row.pixels)].sort((a, b) => b - a));
    expect(view.board.reduce((sum, row) => sum + row.pixels, 0) + view.others).toBe(view.progress.correct);
    expect(view.progress.correct).toBeLessThan(view.progress.total);
    expect(await api.getAllianceTemplateImage(view.template)).toMatch(/^data:image\/png;base64,/);
  });

  it("lets only a leader set and remove it, from their own account templates", async () => {
    await signIn("demo");
    const [mine] = (await api.getTemplates()).templates;
    await expectStatus(api.setAllianceTemplate(mine!.id), 403);
    await expectStatus(api.removeAllianceTemplate(), 403);

    await signIn("admin");
    await expectStatus(api.setAllianceTemplate(999), 404);
    expect(await api.removeAllianceTemplate()).toEqual({ success: true });
    expect(await api.getAllianceTemplate()).toEqual({ template: null });
    expect((await api.getMyAlliance()).template).toBeUndefined();
    await expectStatus(api.getAllianceTemplateImage({ imageHash: "x", imageMime: "image/png" }), 404);
  });

  it("answers 403 to a player in no alliance", async () => {
    await signIn("newbie");
    await expectStatus(api.getAllianceTemplate(), 403);
  });
});
