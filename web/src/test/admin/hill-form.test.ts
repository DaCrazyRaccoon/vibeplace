import { describe, expect, it } from "vitest";
import { buildTypedEvent, emptyDrafts } from "@/pages/admin/events/TypedEventForms";

const drafts = (hill: Partial<ReturnType<typeof emptyDrafts>["hill"]>) => ({ ...emptyDrafts(), hill: { ...emptyDrafts().hill, ...hill } });

describe("King of the hill form", () => {
  it("takes the whole tile of any pixel in it, and the prize pool", () => {
    const built = buildTypedEvent("hill", drafts({ tile: "[10, 20] · 100, 200", prize: "500" }), []);
    expect(built).toEqual({ ok: true, request: { config: { tileX: 10, tileY: 20, prize: 500 } }, uploads: [], shares: [] });
  });

  it("refuses a missing tile", () => {
    expect(buildTypedEvent("hill", drafts({ tile: "", prize: "1" }), [])).toEqual({ ok: false, problem: "admin.events.problem.hillTile" });
  });
});
