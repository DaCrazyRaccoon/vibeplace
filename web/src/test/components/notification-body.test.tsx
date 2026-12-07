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

describe("parseNotificationBody", () => {
  it("splits a notice into text, labelled lines and their rows", () => {
    expect(parseNotificationBody(MOSAIC)).toEqual([
      { kind: "text", text: "Build it together." },
      {
        kind: "fields",
        fields: [
          { label: "Milestones", value: "Paid to everyone who helped.", rows: ["20%: 10,000 droplets", "40%: 10,000 droplets"] },
          { label: "Final pool", value: "100,000 droplets, split by correct pixels.", rows: [] },
          { label: "Ends", value: "12/19/2026, 5:00:00 PM", rows: [] },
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

  it("never injects markup from the message", () => {
    const { container } = render(<NotificationBody html={'<p>Hi <img src=x onerror="alert(1)"><a href="https://example.com">link</a></p><script>alert(1)</script>'} />);
    expect(container.querySelector("img, a, script")).toBeNull();
    expect(container).toHaveTextContent("Hi link");
  });
});
