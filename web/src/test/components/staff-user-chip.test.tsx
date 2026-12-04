import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { UserChip } from "@/components/staff/UserChip";

describe("UserChip", () => {
  it("renders the name, upper-cased initials and the #id", () => {
    render(<UserChip user={{ id: 12, name: "alice" }} />);
    expect(screen.getByText("alice")).toBeInTheDocument();
    expect(screen.getByText("AL")).toBeInTheDocument();
    expect(screen.getByText("#12")).toBeInTheDocument();
    expect(screen.queryByText("Banned")).toBeNull();
  });

  it("prefers userId over id", () => {
    render(<UserChip user={{ id: 12, userId: 99, name: "bob" }} />);
    expect(screen.getByText("#99")).toBeInTheDocument();
    expect(screen.queryByText("#12")).toBeNull();
  });

  it("omits the id line when neither id nor userId is present", () => {
    render(<UserChip user={{ name: "carol" }} />);
    expect(screen.queryByText(/^#/)).toBeNull();
  });

  it("shows the Banned badge for banned users", () => {
    render(<UserChip user={{ id: 1, name: "dave", banned: true }} />);
    expect(screen.getByText("Banned")).toBeInTheDocument();
  });

  it("uses a single-letter fallback for one-character names", () => {
    render(<UserChip user={{ id: 1, name: "x" }} />);
    expect(screen.getByText("X")).toBeInTheDocument();
  });

  it("applies className to the root", () => {
    const { container } = render(<UserChip user={{ name: "eve" }} className="mt-2" />);
    expect(container.firstElementChild).toHaveClass("inline-flex", "mt-2");
  });

  it("renders only the fallback until a picture loads (Radix Avatar)", () => {
    const { container } = render(<UserChip user={{ name: "frank", picture: "data:image/png;base64,AAA" }} />);
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByText("FR")).toBeInTheDocument();
  });

});
