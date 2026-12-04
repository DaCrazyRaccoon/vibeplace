import { describe, expect, it } from "vitest";
import { translate } from "@/i18n";

describe("translate() singular forms", () => {
  it("uses the .one entry when count is 1", () => {
    expect(translate("moderation.ticket.reportCount", { count: 1 })).toBe("1 report");
    expect(translate("tickets.total", { count: 1 })).toBe("1 ticket");
  });

  it("keeps the plural entry for other counts", () => {
    expect(translate("moderation.ticket.reportCount", { count: 0 })).toBe("0 reports");
    expect(translate("moderation.ticket.reportCount", { count: 3 })).toBe("3 reports");
  });

  it("falls back to the plural entry when no .one entry exists", () => {
    expect(translate("common.page", { page: 1, total: 1, count: 1 })).not.toBe("common.page.one");
  });
});
