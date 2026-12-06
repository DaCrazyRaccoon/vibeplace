/**
 * The owner rule in the mock adapter (server utils/roles.ts mayActOn,
 * routes/admin.ts refuseOwnerTarget). Seeded accounts: 1 admin, 2 demo,
 * 3 moderator, 11 owner.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { createMockClient, resetMockDB } from "@/api/mock";
import type { OpenplaceApi } from "@/api/interface";
import { ApiError } from "@/api/types";

const OWNER = 11;
const REFUSED = "The owner cannot be changed by other staff";

let api: OpenplaceApi;

beforeEach(() => {
  resetMockDB();
  api = createMockClient();
});

async function signIn(username: string) {
  await api.logout();
  await api.login({ username, password: "any-password" });
}

async function expectError(promise: Promise<unknown>, status: number, message?: string) {
  let error: unknown;
  try {
    await promise;
  } catch (caught) {
    error = caught;
  }
  expect(error).toBeInstanceOf(ApiError);
  expect((error as ApiError).status).toBe(status);
  if (message !== undefined) expect((error as ApiError).message).toBe(message);
}

describe("mock: the owner role", () => {
  it("the owner passes the admin and staff gates", async () => {
    await signIn("owner");
    expect((await api.getAdminUser(2)).role).toBe("user");
    expect(await api.setAdminUserRole(3, "admin")).toEqual({ success: true });
    expect((await api.getStaffUserProfile(1)).role).toBe("admin");
  });

  it("an admin gets 403 on every change of the owner", async () => {
    await signIn("admin");
    await expectError(api.setAdminUserRole(OWNER, "user"), 403, REFUSED);
    await expectError(api.setAdminUserDroplets(OWNER, -5), 403, REFUSED);
    await expectError(api.setAdminUserName(OWNER, "Hacked"), 403, REFUSED);
    await expectError(api.setAdminUserLoginName(OWNER, "hacked"), 403, REFUSED);
    await expectError(api.setAdminUserEmail(OWNER, "x@example.org"), 403, REFUSED);
    await expectError(api.verifyRecoveryCode(OWNER, "AAAA"), 403, REFUSED);
    await expectError(api.adminSendPasswordReset(OWNER), 403, REFUSED);
    await expectError(api.staffResetName(OWNER), 403);
    await expectError(api.staffResetPicture(OWNER), 403);
    await expectError(api.staffPunish(OWNER, "ban", "griefing"), 403);
    await expectError(api.wipeUserPixels(OWNER), 403);
    const owner = await api.getAdminUser(OWNER);
    expect(owner.role).toBe("owner");
    expect(owner.name).toBe("Site Owner");
    expect(owner.droplets).toBe(50_000);
  });

  it("nobody grants the owner role", async () => {
    for (const actor of ["admin", "owner"]) {
      await signIn(actor);
      await expectError(
        api.setAdminUserRole(2, "owner" as "admin"),
        403,
        "The owner role is set on the server, not on the site",
      );
    }
    expect((await api.getAdminUser(2)).role).toBe("user");
  });

  it("an admin changes a login name: sign-up rules, unique, and the player signs in with it", async () => {
    await signIn("admin");
    await expectError(api.setAdminUserLoginName(2, "a b"), 400);
    await expectError(api.setAdminUserLoginName(2, "Moderator"), 409, "Username already exists");
    await expectError(api.setAdminUserLoginName(2, "demo"), 400, "That is already the login name");
    expect(await api.setAdminUserLoginName(2, "demo_two")).toEqual({ success: true, loginName: "demo_two" });
    expect((await api.getAdminUser(2)).login_name).toBe("demo_two");
    expect((await api.getAdminUser(11)).email_verified).toBe(true);
    expect((await api.getAdminUser(10)).email_verified).toBe(false);
    await api.logout();
    await expectError(api.login({ username: "demo", password: "x" }), 401);
    await api.login({ username: "demo_two", password: "x" });
    const notices = await api.getNotifications();
    expect(JSON.stringify(notices)).toContain("Your login name changed");
  });
});
