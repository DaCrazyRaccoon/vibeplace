import { describe, expect, it } from "vitest";
import { isAdminRole, isOwnerRole, mayActOn, roleSatisfies } from "@/lib/roles";
import type { UserRole } from "@/api/types";

const ALL_ROLES: readonly UserRole[] = [
  "user",
  "admin",
  "owner",
  "moderator",
  "deleted",
];

describe("roleSatisfies(required = 'admin')", () => {
  it("accepts 'admin' and 'owner'", () => {
    expect(roleSatisfies("admin", "admin")).toBe(true);
    expect(roleSatisfies("owner", "admin")).toBe(true);
  });

  it("rejects moderators, users and deleted accounts", () => {
    expect(roleSatisfies("moderator", "admin")).toBe(false);
    expect(roleSatisfies("user", "admin")).toBe(false);
    expect(roleSatisfies("deleted", "admin")).toBe(false);
  });

  it("rejects an unknown role string", () => {
    expect(roleSatisfies("superadmin" as UserRole, "admin")).toBe(false);
    expect(roleSatisfies("" as UserRole, "admin")).toBe(false);
  });
});

describe("roleSatisfies(required = 'owner')", () => {
  it("accepts the owner alone", () => {
    for (const role of ALL_ROLES) {
      expect(roleSatisfies(role, "owner"), role).toBe(role === "owner");
    }
  });

  it("rejects an unknown role string", () => {
    expect(roleSatisfies("Owner" as UserRole, "owner")).toBe(false);
    expect(roleSatisfies("" as UserRole, "owner")).toBe(false);
  });

  it("isOwnerRole is the owner only, and false without a role", () => {
    expect(isOwnerRole("owner")).toBe(true);
    expect(isOwnerRole("admin")).toBe(false);
    expect(isOwnerRole("moderator")).toBe(false);
    expect(isOwnerRole("user")).toBe(false);
    expect(isOwnerRole(undefined)).toBe(false);
    expect(isOwnerRole(null)).toBe(false);
  });
});

describe("roleSatisfies(required = 'moderator')", () => {
  it("accepts moderator, admin and owner", () => {
    expect(roleSatisfies("moderator", "moderator")).toBe(true);
    expect(roleSatisfies("owner", "moderator")).toBe(true);
    expect(roleSatisfies("admin", "moderator")).toBe(true);
  });

  it("rejects plain users", () => {
    expect(roleSatisfies("user", "moderator")).toBe(false);
  });

  it("rejects deleted accounts", () => {
    expect(roleSatisfies("deleted", "moderator")).toBe(false);
  });

  it("rejects unknown and non-staff role strings: the gate is an allow-list (audit X-1)", () => {
    expect(roleSatisfies("superadmin" as UserRole, "moderator")).toBe(false);
    // The removed role: an account that still has the string is not staff.
    expect(roleSatisfies("global_moderator" as UserRole, "moderator")).toBe(false);
    expect(roleSatisfies("global_moderator" as UserRole, "admin")).toBe(false);
    expect(roleSatisfies("disabled" as UserRole, "moderator")).toBe(false);
    expect(roleSatisfies("" as UserRole, "moderator")).toBe(false);
  });
});

describe("roleSatisfies hierarchy", () => {
  it("admin access implies moderator access for every role", () => {
    for (const role of ALL_ROLES) {
      if (roleSatisfies(role, "admin")) expect(roleSatisfies(role, "moderator")).toBe(true);
    }
  });

  it("matches the full truth table", () => {
    const table: Record<UserRole, [moderator: boolean, admin: boolean]> = {
      user: [false, false],
      admin: [true, true],
      owner: [true, true],
      moderator: [true, false],
      deleted: [false, false],
    };
    for (const role of ALL_ROLES) {
      expect([roleSatisfies(role, "moderator"), roleSatisfies(role, "admin")]).toEqual(
        table[role],
      );
    }
  });
});

describe("the owner rule (server utils/roles.ts mayActOn)", () => {
  it("only the owner acts on the owner", () => {
    for (const actor of ["user", "moderator", "global_moderator", "admin", "superadmin", null, undefined]) {
      expect(mayActOn(actor, "owner"), String(actor)).toBe(false);
    }
    expect(mayActOn("owner", "owner")).toBe(true);
  });

  it("admins and the owner act on staff; moderators act on players only", () => {
    expect(mayActOn("owner", "admin")).toBe(true);
    expect(mayActOn("admin", "admin")).toBe(true);
    expect(mayActOn("admin", "moderator")).toBe(true);
    expect(mayActOn("moderator", "moderator")).toBe(false);
    expect(mayActOn("moderator", "admin")).toBe(false);
    expect(mayActOn("moderator", "user")).toBe(true);
  });

  it("isAdminRole is admin or owner", () => {
    expect(isAdminRole("admin")).toBe(true);
    expect(isAdminRole("owner")).toBe(true);
    expect(isAdminRole("moderator")).toBe(false);
    expect(isAdminRole(undefined)).toBe(false);
  });
});
