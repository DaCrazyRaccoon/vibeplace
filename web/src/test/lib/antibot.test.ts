import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/api", async () => {
  const types = await vi.importActual<typeof import("@/api/types")>("@/api/types");
  return { ...types, API_MODE: "real", api: { getAntibotConfig: vi.fn(), getPaintTicket: vi.fn() } };
});

import { api } from "@/api";
import {
  getAntibotConfig,
  loadTurnstile,
  newCommitId,
  paintTicket,
  resetAntibotForTests,
  TURNSTILE_SCRIPT,
  type TurnstileApi,
} from "@/lib/antibot";

const config = vi.mocked(api.getAntibotConfig);
const ticket = vi.mocked(api.getPaintTicket);
const ON = { turnstileSiteKey: "site", stepUp: true, paintTicket: true };

beforeEach(() => {
  resetAntibotForTests();
  config.mockReset();
  ticket.mockReset();
});

afterEach(() => {
  delete window.turnstile;
  document.head.querySelectorAll(`script[src="${TURNSTILE_SCRIPT}"]`).forEach((node) => node.remove());
});

describe("getAntibotConfig", () => {
  it("reads the server settings once per page load", async () => {
    config.mockResolvedValue(ON);
    expect(await getAntibotConfig()).toEqual(ON);
    expect(await getAntibotConfig()).toEqual(ON);
    expect(config).toHaveBeenCalledTimes(1);
  });

  it("treats a failed read as off and asks again next time", async () => {
    config.mockRejectedValueOnce(new Error("down")).mockResolvedValueOnce(ON);
    expect(await getAntibotConfig()).toEqual({ turnstileSiteKey: null, stepUp: false, paintTicket: false });
    expect(await getAntibotConfig()).toEqual(ON);
    expect(config).toHaveBeenCalledTimes(2);
  });
});

describe("paintTicket", () => {
  it("is null on a server that needs no ticket", async () => {
    config.mockResolvedValue({ ...ON, paintTicket: false });
    expect(await paintTicket()).toBeNull();
    expect(ticket).not.toHaveBeenCalled();
  });

  it("reuses a ticket until a minute before it expires, and fetches a new one on request", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-02T12:00:00Z"));
    config.mockResolvedValue(ON);
    ticket
      .mockResolvedValueOnce({ ticket: "a", expiresAt: Date.now() + 600_000 })
      .mockResolvedValueOnce({ ticket: "b", expiresAt: Date.now() + 1_200_000 })
      .mockResolvedValueOnce({ ticket: "c", expiresAt: Date.now() + 1_200_000 });
    expect(await paintTicket()).toBe("a");
    expect(await paintTicket()).toBe("a");
    vi.setSystemTime(Date.now() + 541_000);
    expect(await paintTicket()).toBe("b");
    expect(await paintTicket(true)).toBe("c");
    expect(ticket).toHaveBeenCalledTimes(3);
  });
});

describe("newCommitId", () => {
  it("gives a different id each press", () => {
    expect(newCommitId()).not.toBe(newCommitId());
  });
});

describe("loadTurnstile", () => {
  it("adds the Cloudflare script once and resolves with its api", async () => {
    const first = loadTurnstile();
    const second = loadTurnstile();
    const scripts = document.head.querySelectorAll<HTMLScriptElement>(`script[src="${TURNSTILE_SCRIPT}"]`);
    expect(scripts).toHaveLength(1);
    const fake = { render: vi.fn(), reset: vi.fn(), remove: vi.fn() } as unknown as TurnstileApi;
    window.turnstile = fake;
    scripts[0].onload?.(new Event("load"));
    await expect(first).resolves.toBe(fake);
    await expect(second).resolves.toBe(fake);
  });

  it("rejects when the script cannot load and tries again on the next call", async () => {
    const failed = loadTurnstile();
    document.head.querySelector<HTMLScriptElement>(`script[src="${TURNSTILE_SCRIPT}"]`)!.onerror?.(new Event("error"));
    await expect(failed).rejects.toThrow("Turnstile did not load");
    expect(document.head.querySelectorAll(`script[src="${TURNSTILE_SCRIPT}"]`)).toHaveLength(0);
    void loadTurnstile().catch(() => {});
    expect(document.head.querySelectorAll(`script[src="${TURNSTILE_SCRIPT}"]`)).toHaveLength(1);
  });
});
