import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { TicketEvidenceView } from "@/components/TicketEvidenceView";
import { translate as t } from "@/i18n";

describe("TicketEvidenceView", () => {
  it("shows the canvas picture with its size", () => {
    render(<TicketEvidenceView evidence={{ name: "sam", area: "AAAA", areaSize: 96 }} currentName="sam" />);
    expect(screen.getByRole("img", { name: t("moderation.evidence.area") })).toHaveAttribute("src", "data:image/png;base64,AAAA");
    expect(screen.getByText(t("moderation.evidence.areaCaption", { size: 96 }))).toBeInTheDocument();
    expect(screen.queryByText(t("moderation.evidence.name"))).not.toBeInTheDocument();
  });

  it("shows the old name only when the player has renamed since", () => {
    render(<TicketEvidenceView evidence={{ name: "rude name" }} currentName="nice name" />);
    expect(screen.getByText("rude name")).toBeInTheDocument();
  });

  it("shows the chat with the reported message marked", () => {
    render(
      <TicketEvidenceView
        evidence={{
          name: "sam",
          chat: [
            { id: 1, userId: 2, name: "alex", body: "hello", at: "2026-12-13T10:00:00.000Z", reported: false },
            { id: 2, userId: 3, name: "sam", body: "bad words", at: "2026-12-13T10:01:00.000Z", reported: true },
          ],
        }}
        currentName="sam"
      />,
    );
    expect(screen.getByText("hello")).toBeInTheDocument();
    expect(screen.getByText("bad words").closest("li")).toHaveTextContent(t("moderation.evidence.reported"));
    expect(screen.getAllByText(t("moderation.evidence.reported"))).toHaveLength(1);
  });

  it("renders nothing without anything to show", () => {
    const { container } = render(<TicketEvidenceView evidence={{ name: "sam" }} currentName="sam" />);
    expect(container).toBeEmptyDOMElement();
  });
});
