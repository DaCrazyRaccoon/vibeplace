/**
 * The mock adapter's maintenance banner has the rules of the server
 * (backend src/services/maintenance.ts, GET /maintenance, POST /admin/maintenance).
 */
import { beforeEach, describe, expect, it } from "vitest";
import { createMockClient, resetMockDB } from "@/api/mock";
import type { OpenplaceApi } from "@/api/interface";
import { ApiError } from "@/api/types";

let api: OpenplaceApi;

async function signIn(username: string) {
  await api.login({ username, password: "preview1234" });
}

beforeEach(async () => {
  resetMockDB();
  api = createMockClient();
  await api.logout();
});

describe("mock maintenance banner", () => {
  it("is off at first and readable without a session", async () => {
    expect(await api.getMaintenance()).toEqual({ on: false, message: null, endsAt: null, updatedAt: null });
  });

  it("lets only an admin switch it", async () => {
    await expect(api.setMaintenance({ on: true })).rejects.toMatchObject({ status: 401 });
    for (const username of ["demo", "moderator"]) {
      await signIn(username);
      await expect(api.setMaintenance({ on: true })).rejects.toMatchObject({ status: 403 });
    }
    expect((await api.getMaintenance()).on).toBe(false);
  });

  it("switches on with a one-line text and an end, then off", async () => {
    await signIn("admin");
    const endsAt = new Date(Date.now() + 60 * 60_000).toISOString();
    const on = await api.setMaintenance({ on: true, message: "  Moving to a\nnew server. ", endsAt });
    expect(on).toEqual({ on: true, message: "Moving to a new server.", endsAt, updatedAt: expect.any(String) });
    await api.logout();
    expect(await api.getMaintenance()).toEqual(on);

    await signIn("admin");
    const off = await api.setMaintenance({ on: false, message: "ignored" });
    expect(off).toMatchObject({ on: false, message: null, endsAt: null });
    expect(off.updatedAt).not.toBeNull();
  });

  it("refuses what the server refuses, with its texts", async () => {
    await signIn("admin");
    const cases: Array<[Parameters<OpenplaceApi["setMaintenance"]>[0], string]> = [
      [{ on: "yes" as never }, "on must be true or false"],
      [{ on: true, message: 5 as never }, "message must be text"],
      [{ on: true, message: "x".repeat(161) }, "message must be at most 160 characters on one line"],
      [{ on: true, endsAt: "soon" }, "endsAt must be an ISO-8601 time"],
      [{ on: true, endsAt: new Date(Date.now() - 1000).toISOString() }, "endsAt must be in the future"],
      [{ on: true, endsAt: new Date(Date.now() + 31 * 24 * 60 * 60_000).toISOString() }, "endsAt must be within 30 days"],
    ];
    for (const [req, message] of cases) {
      const error = await api.setMaintenance(req).catch((e: unknown) => e);
      expect(error, message).toBeInstanceOf(ApiError);
      expect(error, message).toMatchObject({ status: 400, message });
    }
    expect((await api.getMaintenance()).on).toBe(false);
    expect((await api.setMaintenance({ on: true, message: "x".repeat(160) })).on).toBe(true);
    expect((await api.setMaintenance({ on: true, message: "   " })).message).toBeNull();
  });
});
