/**
 * The mock adapter follows the Group F rules: the link form, the admin
 * decisions and the rule that only linked accounts paint.
 * Seeded (demo data set): Pixel Pro (6) is linked by an approved form,
 * Art Fan (7) was declined two days ago with a note, Newbie (10) waits for
 * review. demo (2) is not linked and has no request.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createMockClient, resetMockDB } from "@/api/mock";
import { MOCK_LINK_QUESTIONS, setMockLinkSettings } from "@/api/mock-link-form";
import type { OpenplaceApi } from "@/api/interface";
import { ApiError } from "@/api/types";

let api: OpenplaceApi;
const TILE = { tileX: 1037, tileY: 704 };

beforeEach(() => {
  resetMockDB();
  setMockLinkSettings();
  api = createMockClient();
});

afterEach(() => {
  setMockLinkSettings();
});

async function signIn(username: string) {
  await api.logout();
  await api.login({ username, password: "any-password" });
}

async function failure(promise: Promise<unknown>): Promise<ApiError> {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(ApiError);
  return error as ApiError;
}

const paintOne = () => api.paint("s0", TILE.tileX, TILE.tileY, { colors: [1], coords: [10, 10] });

describe("mock: the profile", () => {
  it("tells whether the account is linked and how", async () => {
    await signIn("demo");
    expect(await api.getMe()).toMatchObject({
      linked: false,
      linkMethods: { email: false, discord: false, form: false },
      linkForm: { enabled: true, status: "none" },
      paintRequiresLink: false,
    });
    await signIn("pixelpro");
    expect(await api.getMe()).toMatchObject({ linked: true, linkMethods: { form: true }, linkForm: { status: "approved" } });
    await signIn("newbie");
    expect(await api.getMe()).toMatchObject({ linked: false, linkForm: { status: "pending" } });
    await signIn("admin");
    expect(await api.getMe()).toMatchObject({ linked: true, linkMethods: { discord: true } });
  });
});

describe("mock: the link form", () => {
  it("needs a session", async () => {
    await api.logout();
    expect((await failure(api.getLinkForm())).status).toBe(401);
    expect((await failure(api.submitLinkForm(["a", "b"]))).status).toBe(401);
  });

  it("shows the questions, then the pending request with the caller's answers", async () => {
    await signIn("demo");
    const before = await api.getLinkForm();
    expect(before).toMatchObject({ enabled: true, questions: MOCK_LINK_QUESTIONS, status: "none", request: null, retryAt: null, linked: false });
    const sent = await api.submitLinkForm(["  I am Demo  ", "Pixel Pro\nand the owner"]);
    expect(sent.success).toBe(true);
    expect(sent.status).toBe("pending");
    expect(sent.request?.answers).toEqual([
      { question: MOCK_LINK_QUESTIONS[0], answer: "I am Demo" },
      { question: MOCK_LINK_QUESTIONS[1], answer: "Pixel Pro\nand the owner" },
    ]);
    expect((await failure(api.submitLinkForm(["again", "again"]))).status).toBe(409);
    expect((await api.getMe()).linkForm).toEqual({ enabled: true, status: "pending" });
  });

  it("refuses bad answers", async () => {
    await signIn("demo");
    for (const answers of [[], ["only one"], ["", "b"], ["a", "   "], ["x".repeat(501), "b"], ["a\u0000", "b"]]) {
      expect((await failure(api.submitLinkForm(answers))).status, JSON.stringify(answers)).toBe(400);
    }
    expect((await api.getLinkForm()).status).toBe("none");
  });

  it("refuses suspended and linked accounts", async () => {
    await signIn("griefer");
    expect((await failure(api.submitLinkForm(["a", "b"]))).status).toBe(403);
    await signIn("timeout");
    expect((await failure(api.submitLinkForm(["a", "b"]))).status).toBe(403);
    await signIn("admin");
    expect((await failure(api.submitLinkForm(["a", "b"]))).status).toBe(409);
  });

  it("shows a decline with its note and makes the player wait a day", async () => {
    await signIn("artfan");
    const view = await api.getLinkForm();
    expect(view.status).toBe("declined");
    expect(view.request?.staffNote).toBe("Tell us who invited you.");
    // Declined two days ago: a new request is possible.
    expect(view.retryAt).toBeNull();
    expect((await api.submitLinkForm(["Art Fan", "Pixel Pro"])).status).toBe("pending");

    await signIn("admin");
    const pending = (await api.getAdminLinkRequests()).requests.find((r) => r.userId === 7)!;
    await api.declineLinkRequest(pending.id, "Still no.");
    await signIn("artfan");
    const again = await api.getLinkForm();
    expect(again.request?.staffNote).toBe("Still no.");
    expect(Date.parse(again.retryAt!)).toBeGreaterThan(Date.now() + 23 * 3_600_000);
    const refused = await failure(api.submitLinkForm(["a", "b"]));
    expect(refused.status).toBe(409);
    expect((refused.body as { retryAt?: string }).retryAt).toBe(again.retryAt);
  });

  it("answers a clear disabled state with the form off", async () => {
    setMockLinkSettings({ formEnabled: false });
    await signIn("demo");
    expect(await api.getLinkForm()).toMatchObject({ enabled: false, questions: [], status: "none", offered: { form: false } });
    expect((await failure(api.submitLinkForm(["a", "b"]))).status).toBe(404);
    expect((await api.getMe()).linkForm).toEqual({ enabled: false, status: "none" });
  });
});

describe("mock: the admin", () => {
  it("is for admins only", async () => {
    for (const account of ["demo", "moderator"]) {
      await signIn(account);
      expect((await failure(api.getAdminLinkRequests())).status).toBe(403);
      expect((await failure(api.getAdminLinkRequestsPending())).status).toBe(403);
      expect((await failure(api.approveLinkRequest(3))).status).toBe(403);
      expect((await failure(api.declineLinkRequest(3))).status).toBe(403);
      expect((await failure(api.removeFormLink(6))).status).toBe(403);
    }
  });

  it("lists by status with the player's facts", async () => {
    await signIn("admin");
    const pending = await api.getAdminLinkRequests();
    expect(pending).toMatchObject({ page: 1, pageSize: 20, total: 1, pending: 1 });
    expect(pending.requests[0]).toMatchObject({ userId: 10, name: "Newbie", username: "newbie", pixelsPainted: 5, status: "pending", formLinked: false });
    expect(pending.requests[0].answers).toHaveLength(2);
    expect((await api.getAdminLinkRequests("all")).total).toBe(3);
    expect((await api.getAdminLinkRequests("approved")).requests[0]).toMatchObject({ userId: 6, formLinked: true, decidedByName: "Site Admin" });
    expect((await api.getAdminLinkRequests("declined")).requests[0]).toMatchObject({ userId: 7, staffNote: "Tell us who invited you." });
    expect((await api.getAdminLinkRequests("all", 2)).requests).toEqual([]);
    expect((await failure(api.getAdminLinkRequests("pending", 0))).status).toBe(400);
    expect(await api.getAdminLinkRequestsPending()).toEqual({ count: 1 });
  });

  it("approves once: the account is linked and the player is told", async () => {
    await signIn("admin");
    const [request] = (await api.getAdminLinkRequests()).requests;
    expect(await api.approveLinkRequest(request.id)).toEqual({ success: true, userId: 10 });
    expect((await failure(api.approveLinkRequest(request.id))).status).toBe(409);
    expect((await failure(api.declineLinkRequest(request.id))).status).toBe(409);
    expect((await failure(api.approveLinkRequest(9999))).status).toBe(404);
    expect(await api.getAdminLinkRequestsPending()).toEqual({ count: 0 });
    expect((await api.getAdminUser(10)).form_linked).toBe(true);
    await signIn("newbie");
    expect(await api.getMe()).toMatchObject({ linked: true, linkForm: { status: "approved" } });
    const notes = await api.getNotifications();
    expect(JSON.stringify(notes)).toContain("Your account is linked");
  });

  it("refuses a note that is too long", async () => {
    await signIn("admin");
    const [request] = (await api.getAdminLinkRequests()).requests;
    expect((await failure(api.declineLinkRequest(request.id, "x".repeat(201)))).status).toBe(400);
    expect((await api.getAdminLinkRequests()).total).toBe(1);
  });

  it("removes a form link", async () => {
    await signIn("admin");
    expect((await api.getAdminUser(6)).form_linked).toBe(true);
    expect((await api.getAdminUser(2)).form_linked).toBeUndefined();
    expect(await api.removeFormLink(6)).toEqual({ success: true });
    expect((await api.getAdminUser(6)).form_linked).toBeUndefined();
    expect((await failure(api.removeFormLink(6))).status).toBe(404);
    await signIn("pixelpro");
    expect(await api.getMe()).toMatchObject({ linked: false, linkForm: { status: "none" } });
  });
});

describe("mock: only linked accounts paint", () => {
  it("lets everyone paint while the rule is off", async () => {
    await signIn("demo");
    expect((await paintOne()).painted).toBe(1);
  });

  it("refuses an account that is not linked with the code, and exempts staff", async () => {
    setMockLinkSettings({ required: true });
    await signIn("demo");
    expect((await api.getMe()).paintRequiresLink).toBe(true);
    const refused = await failure(paintOne());
    expect(refused.status).toBe(403);
    expect(refused.needsLink).toBe(true);
    expect(refused.body).toMatchObject({ code: "link_required" });
    await signIn("pixelpro");
    expect((await paintOne()).painted).toBe(1);
    await signIn("moderator");
    expect((await paintOne()).painted).toBe(1);
  });
});
