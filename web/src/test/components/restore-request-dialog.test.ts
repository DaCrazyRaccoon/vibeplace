import { describe, expect, it } from "vitest";
import { recentSnapshots } from "@/components/map/RestoreRequestDialog";

describe("restore request days", () => {
  it("keeps the last 14 days, newest first", () => {
    const now = Date.parse("2026-12-21T12:00:00Z");
    const snap = (id: string, takenAt: string) => ({ id, takenAt, tiles: 1, entries: 1, newBytes: 0, parent: null });
    const list = recentSnapshots([snap("a", "2026-12-01T00:00:00Z"), snap("b", "2026-12-19T00:00:00Z"), snap("c", "2026-12-20T00:00:00Z")], now);
    expect(list.map((s) => s.id)).toEqual(["c", "b"]);
  });
});
