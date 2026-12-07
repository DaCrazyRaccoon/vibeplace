/**
 * The mock adapter's status summary has the shape and the maths of the server
 * (backend src/services/uptime.ts, GET /status/summary), signed out.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { createMockClient, resetMockDB } from "@/api/mock";
import type { OpenplaceApi } from "@/api/interface";

let api: OpenplaceApi;

beforeEach(async () => {
  resetMockDB();
  api = createMockClient();
  await api.logout();
});

describe("mock getStatusSummary", () => {
  it("serves about 40 days of history with a partial first day", async () => {
    const summary = await api.getStatusSummary();
    expect(summary.state).toBe("operational");
    expect(summary.days).toHaveLength(90);
    expect(summary.days.at(-1)!.date).toBe(summary.now.slice(0, 10));
    const measured = summary.days.filter((day) => day.expected > 0);
    expect(measured.length).toBeGreaterThanOrEqual(40);
    expect(measured.length).toBeLessThanOrEqual(41);
    expect(measured[0]!.date).toBe(summary.since!.slice(0, 10));
    expect(measured[0]!.expected).toBe(180);
    expect(summary.days.every((day) => day.seen <= day.expected && day.expected <= 288)).toBe(true);
  });

  it("lists two incidents, newest first, and counts the single missed check only in the uptime", async () => {
    const summary = await api.getStatusSummary();
    expect(summary.incidents.map((incident) => incident.minutes)).toEqual([35, 120]);
    expect(summary.incidents[0]!.from > summary.incidents[1]!.from).toBe(true);
    for (const incident of summary.incidents) {
      expect(Date.parse(incident.to) - Date.parse(incident.from)).toBe(incident.minutes * 60_000);
    }
    const missed = summary.days.reduce((sum, day) => sum + day.expected - day.seen, 0);
    expect(missed).toBe(7 + 1 + 24);
    expect(summary.uptime.day).toBe(100);
    expect(summary.uptime.month).toBeLessThan(100);
    expect(summary.uptime.quarter).toBeGreaterThan(99);
  });
});
