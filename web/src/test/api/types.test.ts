/**
 * Locks the runtime surface of src/api/types.ts: the ApiError class (status
 * getters, suspension payload) and the exported constants.
 */
import { describe, expect, it } from "vitest";
import {
  ApiError,
  BAN_REASON_MESSAGES,
  PRODUCT_FLAG,
  PRODUCT_MAX_CHARGES,
  PRODUCT_PAID_COLOR,
  PRODUCT_PAINT_CHARGES,
  SEASON,
  STORE_PRODUCTS,
} from "@/api/types";

describe("ApiError", () => {
  it("is an Error named ApiError carrying status and body", () => {
    const error = new ApiError(418, "teapot", { error: "teapot" });
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe("ApiError");
    expect(error.message).toBe("teapot");
    expect(error.status).toBe(418);
    expect(error.body).toEqual({ error: "teapot" });
  });

  it("defaults the body to null", () => {
    expect(new ApiError(500, "x").body).toBeNull();
  });

  it.each([
    [401, "isUnauthorized"],
    [403, "isForbidden"],
    [429, "isRateLimited"],
    [451, "isSuspension"],
  ] as const)("status %i sets only %s among the exact-status getters", (status, getter) => {
    const error = new ApiError(status, "m");
    const getters = [
      "isUnauthorized",
      "isForbidden",
      "isRateLimited",
      "isSuspension",
    ] as const;
    for (const name of getters) {
      expect(error[name]).toBe(name === getter);
    }
  });

  it("suspension is null unless the status is 451 with a body", () => {
    expect(new ApiError(403, "m", { err: "bot", suspension: "ban" }).suspension).toBeNull();
    expect(new ApiError(451, "m").suspension).toBeNull();
  });

  it("suspension passes the 451 payload through", () => {
    const error = new ApiError(451, "m", { err: "griefing", suspension: "timeout" });
    expect(error.suspension).toEqual({ err: "griefing", suspension: "timeout" });
  });

  it("suspension defaults err to 'other' and suspension to 'ban'", () => {
    expect(new ApiError(451, "m", {}).suspension).toEqual({ err: "other", suspension: "ban" });
    expect(new ApiError(451, "m", { error: "x" }).suspension).toEqual({
      err: "other",
      suspension: "ban",
    });
  });

  it("status 0 (network) sets none of the getters", () => {
    const error = new ApiError(0, "Network error");
    expect(error.isUnauthorized).toBe(false);
    expect(error.isSuspension).toBe(false);
    expect(error.suspension).toBeNull();
  });
});

describe("constants", () => {
  it("SEASON is s0", () => {
    expect(SEASON).toBe("s0");
  });

  it("STORE_PRODUCTS lists the four server products in order", () => {
    expect(STORE_PRODUCTS.map((p) => p.id)).toEqual([70, 80, 100, 110]);
    expect(STORE_PRODUCTS.map((p) => p.type)).toEqual(["charges", "paint", "color", "flag"]);
    expect(STORE_PRODUCTS.map((p) => p.price)).toEqual([500, 500, 2000, 20000]);
  });

  it("product id constants match the catalog", () => {
    expect(PRODUCT_MAX_CHARGES).toBe(70);
    expect(PRODUCT_PAINT_CHARGES).toBe(80);
    expect(PRODUCT_PAID_COLOR).toBe(100);
    expect(PRODUCT_FLAG).toBe(110);
  });

  it("BAN_REASON_MESSAGES covers every ban reason with a label", () => {
    expect(Object.keys(BAN_REASON_MESSAGES).sort()).toEqual(
      [
        "inappropriate-content",
        "hate-speech",
        "doxxing",
        "bot",
        "griefing",
        "multi-accounting",
        "copyright",
        "other",
        "ip-list",
      ].sort(),
    );
    expect(BAN_REASON_MESSAGES["ip-list"]).toBe("VPNs are not permitted");
    expect(BAN_REASON_MESSAGES.bot).toBe("Botting");
  });
});
