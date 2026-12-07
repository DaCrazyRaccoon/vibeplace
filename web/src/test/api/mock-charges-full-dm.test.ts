/**
 * The mock adapter follows the server rules of the "charges are full" Discord
 * DM switch (backend src/services/charges-full.ts, POST /me/charges-full-dm).
 * Seeded accounts: admin is linked to Discord, newbie is not.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createMockClient, resetMockDB, setMockDiscordMode } from "@/api/mock";
import type { OpenplaceApi } from "@/api/interface";
import { ApiError } from "@/api/types";

let api: OpenplaceApi;

beforeEach(() => {
  resetMockDB();
  api = createMockClient();
  setMockDiscordMode("code");
});

afterEach(() => {
  setMockDiscordMode("oauth");
});

async function signIn(username: string) {
  await api.logout();
  await api.login({ username, password: "any-password" });
}

async function expectError(promise: Promise<unknown>, status: number, message: string) {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(ApiError);
  expect((error as ApiError).status).toBe(status);
  expect((error as ApiError).message).toBe(message);
}

describe("mock: charges-full Discord DM switch", () => {
  it("is off by default and a linked account turns it on and off", async () => {
    await signIn("admin");
    expect((await api.getMe()).chargesFullDm).toBe(false);
    expect(await api.setChargesFullDm(true)).toEqual({ success: true, chargesFullDm: true });
    expect((await api.getMe()).chargesFullDm).toBe(true);
    expect(await api.setChargesFullDm(false)).toEqual({ success: true, chargesFullDm: false });
    expect((await api.getMe()).chargesFullDm).toBe(false);
  });

  it("needs a linked Discord account, and the bot link feature", async () => {
    await signIn("newbie");
    await expectError(api.setChargesFullDm(true), 400, "Link your Discord account first");
    expect((await api.getMe()).chargesFullDm).toBe(false);
    // Off is always allowed.
    expect(await api.setChargesFullDm(false)).toEqual({ success: true, chargesFullDm: false });

    await signIn("admin");
    setMockDiscordMode("oauth");
    await expectError(api.setChargesFullDm(true), 503, "Discord linking is not configured");
  });

  it("unlinking Discord turns it off", async () => {
    await signIn("admin");
    await api.setChargesFullDm(true);
    await api.unlinkDiscord();
    const me = await api.getMe();
    expect(me.discordUserId).toBeNull();
    expect(me.chargesFullDm).toBe(false);
  });
});
