import { describe, expect, it } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { NotificationBody } from "@/components/map/NotificationBody";
import { parseNotificationBody } from "@/lib/notification-body";

const MOSAIC =
  "<p>Build it together.</p>" +
  "<p><strong>Milestones</strong> Paid to everyone who helped.</p>" +
  "<ul><li>20%: 10,000 droplets</li><li>40%: 10,000 droplets</li></ul>" +
  "<p><strong>Final pool</strong> 100,000 droplets, split by correct pixels.</p>" +
  "<p><strong>Ends</strong> 12/19/2026, 5:00:00 PM</p>";

/** The time as the reader's own clock shows it. */
const local = (at: number) => new Date(at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }).replace(/\s/g, " ");

describe("parseNotificationBody", () => {
  it("splits a notice into text, labelled lines and their rows", () => {
    expect(parseNotificationBody(MOSAIC)).toEqual([
      { kind: "text", text: "Build it together." },
      {
        kind: "fields",
        fields: [
          { label: "Milestones", value: "Paid to everyone who helped.", rows: ["20%: 10,000 droplets", "40%: 10,000 droplets"] },
          { label: "Final pool", value: "100,000 droplets, split by correct pixels.", rows: [] },
          { label: "Ends", value: local(Date.UTC(2026, 11, 19, 17, 0)), rows: [] },
        ],
      },
    ]);
  });

  it("an older notice keeps its paragraphs apart; bold in the middle of a sentence is no label", () => {
    expect(parseNotificationBody("<p>First part.</p><p>Second <strong>part</strong>.</p>")).toEqual([
      { kind: "text", text: "First part." },
      { kind: "text", text: "Second part." },
    ]);
  });

  it("plain text and a list with no label before it", () => {
    expect(parseNotificationBody("Just words")).toEqual([{ kind: "text", text: "Just words" }]);
    expect(parseNotificationBody("<ul><li>One</li><li>Two</li></ul>")).toEqual([{ kind: "list", rows: ["One", "Two"] }]);
    expect(parseNotificationBody("")).toEqual([]);
    expect(parseNotificationBody("Body <i>text</i>")).toEqual([{ kind: "text", text: "Body text" }]);
  });
});

describe("NotificationBody", () => {
  it("shows each label with its value, and milestone rows in two columns", () => {
    render(<NotificationBody html={MOSAIC} />);
    expect(screen.getByText("Build it together.").tagName).toBe("P");
    const milestones = screen.getByText("Milestones").closest("div")!;
    expect(within(milestones).getByText("Paid to everyone who helped.")).toBeInTheDocument();
    const rows = within(milestones).getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(within(rows[0]).getByText("20%")).toBeInTheDocument();
    expect(within(rows[0]).getByText("10,000 droplets")).toBeInTheDocument();
    expect(screen.getByText("Ends").tagName).toBe("DT");
  });

  it("writes the end time in the reader's time zone, however the server wrote it", () => {
    const ends = (text: string) => {
      const part = parseNotificationBody(`<p><strong>Ends</strong> ${text}</p>`)[0];
      return part.kind === "fields" ? part.fields[0].value : "";
    };
    const at = local(Date.UTC(2026, 11, 19, 17, 0));
    expect(ends("2026-12-19T17:00:00.000Z")).toBe(at);
    // Notices sent before: the server's own zone, UTC.
    expect(ends("Dec 19, 2026, 5:00 PM")).toBe(at);
    expect(ends("12/19/2026, 5:00:00 PM.")).toBe(at);
    expect(ends("when it is done")).toBe("when it is done");
  });

  it("a UTC timestamp anywhere in the text reads as local time; other labels keep a written date", () => {
    expect(parseNotificationBody("<p>Back at 2026-12-19T17:00:00.000Z, see you.</p>")).toEqual([
      { kind: "text", text: `Back at ${local(Date.UTC(2026, 11, 19, 17, 0))}, see you.` },
    ]);
    expect(parseNotificationBody("<p><strong>Sent</strong> Dec 19, 2026, 5:00 PM</p>")).toEqual([
      { kind: "fields", fields: [{ label: "Sent", value: "Dec 19, 2026, 5:00 PM", rows: [] }] },
    ]);
  });

  it("never injects markup from the message", () => {
    const { container } = render(<NotificationBody html={'<p>Hi <img src=x onerror="alert(1)"><a href="https://example.com">link</a></p><script>alert(1)</script>'} />);
    expect(container.querySelector("img, a, script")).toBeNull();
    expect(container).toHaveTextContent("Hi link");
  });
  it("writes an old end time inside a sentence in the reader's time zone", async () => {
    const { localTimes } = await import("@/lib/notice-time");
    const expected = new Date(Date.UTC(2026, 11, 19, 17, 0)).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }).replace(/\s/g, " ");
    expect(localTimes("Recharge is boosted! Ends 12/19/2026, 5:00:00 PM. Good luck")).toBe(`Recharge is boosted! Ends ${expected}. Good luck`);
    expect(localTimes("Ends: Dec 19, 2026, 5:00 PM")).toBe(`Ends: ${expected}`);
    expect(localTimes("It ends 12/19/2026 maybe")).toBe("It ends 12/19/2026 maybe");
  });
});

describe("the event page line of a recap", () => {
  const RECAP =
    "<p>The event is over. You earned 750 droplets in this event.</p>" +
    "<p><strong>Rank</strong> 1 of 2</p>" +
    "<p><strong>Pixels</strong> 3</p>" +
    "<p><strong>Event page</strong> /events/12</p>";

  it("becomes a link part, and the stats stay labelled lines", () => {
    expect(parseNotificationBody(RECAP)).toEqual([
      { kind: "text", text: "The event is over. You earned 750 droplets in this event." },
      {
        kind: "fields",
        fields: [
          { label: "Rank", value: "1 of 2", rows: [] },
          { label: "Pixels", value: "3", rows: [] },
        ],
      },
      { kind: "link", to: "event", path: "/events/12" },
    ]);
  });

  it.each(["https://evil.test/events/1", "/events/1/../../admin", "//evil.test", "/events/abc", "javascript:alert(1)", "/admin"])(
    "leaves %s as plain text: only a path of this site's event pages is a link",
    (value) => {
      const parts = parseNotificationBody(`<p><strong>Event page</strong> ${value}</p>`);
      expect(parts).toEqual([{ kind: "fields", fields: [{ label: "Event page", value, rows: [] }] }]);
    },
  );

  it("renders as one button to the page, also outside a router", () => {
    render(<NotificationBody html={RECAP} />);
    const link = screen.getByRole("link", { name: "Open event page" });
    expect(link).toHaveAttribute("href", "/events/12");
    expect(screen.queryByText("/events/12")).toBeNull();
  });
});
