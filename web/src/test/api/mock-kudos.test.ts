import { beforeEach, describe, expect, it } from "vitest";
import { createMockClient, resetMockDB } from "@/api/mock";
import type { OpenplaceApi } from "@/api/interface";
import { ApiError, type PublicProfile } from "@/api/types";

let api: OpenplaceApi;

beforeEach(async () => {
  resetMockDB();
  api = createMockClient();
  await api.logout();
  await api.login({ username: "demo", password: "any-password" });
});

async function shown(userId: number): Promise<PublicProfile> {
  const profile = await api.getUserProfile(userId);
  if (profile.suspended) throw new Error("expected a shown profile");
  return profile;
}

describe("mock: kudos", () => {
  it("gives once per player, counts on the profile and refuses yourself", async () => {
    const before = await shown(7);
    expect(before.kudos).toMatchObject({ canGive: true, blocked: null });
    expect((await api.giveKudos(7)).count).toBe((before.kudos?.count ?? 0) + 1);
    const again = await api.giveKudos(7).then(() => null, (e: unknown) => e);
    expect(again).toBeInstanceOf(ApiError);
    expect((again as ApiError).status).toBe(429);
    expect((await shown(7)).kudos).toMatchObject({ canGive: false, blocked: "recently" });
    expect((await shown(2)).kudos).toEqual({ count: 0 });
  });
});
