import { describe, expect, it } from "vitest";
import { buildTypedEvent, emptyDrafts } from "@/pages/admin/events/TypedEventForms";

const drafts = (hill: Partial<ReturnType<typeof emptyDrafts>["hill"]>) => ({ ...emptyDrafts(), hill: { ...emptyDrafts().hill, ...hill } });

describe("King of the hill form", () => {
  it("builds the square from the corner pixel", () => {
    const built = buildTypedEvent("hill", drafts({ corner: "[10, 20] · 100, 200", size: "30", prize: "500", minPixels: "5" }), []);
    expect(built).toMatchObject({ ok: true, request: { config: { tileX: 10, tileY: 20, x: 100, y: 200, size: 30, prize: 500, minPixels: 5 } } });
  });

  it("refuses a square that leaves its tile, and a missing corner", () => {
    expect(buildTypedEvent("hill", drafts({ corner: "[1, 1] · 990, 10", size: "20", prize: "1" }), [])).toEqual({ ok: false, problem: "admin.events.problem.hillSize" });
    expect(buildTypedEvent("hill", drafts({ corner: "", prize: "1" }), [])).toEqual({ ok: false, problem: "admin.events.problem.hillCorner" });
  });
});
