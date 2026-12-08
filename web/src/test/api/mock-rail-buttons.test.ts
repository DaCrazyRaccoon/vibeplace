/** The mock adapter follows the server rules of POST /me/rail-buttons (backend src/routes/me.ts). */
import { beforeEach, describe, expect, it } from "vitest";
import { createMockClient, resetMockDB } from "@/api/mock";
import type { OpenplaceApi } from "@/api/interface";
import { ApiError } from "@/api/types";

let api: OpenplaceApi;

beforeEach(async () => {
  resetMockDB();
  api = createMockClient();
  await api.login({ username: "admin", password: "any-password" });
});

describe("mock: rail buttons", () => {
  it("is the default set, keeps a choice on the account and goes back to the default", async () => {
    expect((await api.getMe()).railButtons).toBeNull();
    expect(await api.setRailButtons(["alliance", "help"])).toEqual({ success: true, railButtons: ["alliance", "help"] });
    expect((await api.getMe()).railButtons).toEqual(["alliance", "help"]);
    await api.setRailButtons([]);
    expect((await api.getMe()).railButtons).toEqual([]);
    await api.setRailButtons(null);
    expect((await api.getMe()).railButtons).toBeNull();
  });

  it("refuses unknown and repeated ids", async () => {
    for (const pinned of [["nope"], ["help", "help"]]) {
      const error = await api.setRailButtons(pinned).then(() => null, (e: unknown) => e);
      expect(error).toBeInstanceOf(ApiError);
      expect((error as ApiError).status).toBe(400);
    }
    expect((await api.getMe()).railButtons).toBeNull();
  });
});
