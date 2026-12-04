/**
 * UI kit fixes of Batch 7:
 * - B-42: pager controls are real buttons (focusable, Enter works).
 * - B-73: LoadingState is announced once (one status region).
 * - B-57: the kit uses Tailwind 3 syntax only — Tailwind 3.4 silently drops
 *   Tailwind 4 classes (no hairline shadows, no invalid ring, dropdowns
 *   without a max height). The build itself was checked for the rules.
 */
import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Pager } from "@/components/ui/pager";
import { LoadingState } from "@/components/ui/state";

describe("Pager keyboard access (audit B-42)", () => {
  it("renders every page control as a type=button button", () => {
    render(<Pager page={2} totalPages={4} onPageChange={() => {}} />);
    const nav = screen.getByRole("navigation");
    const buttons = within(nav).getAllByRole("button");
    // Previous, 1–4, Next.
    expect(buttons).toHaveLength(6);
    for (const button of buttons) expect(button).toHaveAttribute("type", "button");
    expect(within(nav).queryAllByRole("link")).toHaveLength(0);
    expect(within(nav).getByRole("button", { name: "2" })).toHaveAttribute("aria-current", "page");
  });

  it("reaches the page controls with Tab and changes the page with Enter", async () => {
    const user = userEvent.setup();
    const onPageChange = vi.fn();
    render(<Pager page={1} totalPages={3} onPageChange={onPageChange} />);
    // Previous is disabled on page 1, so the first stop is page 1.
    await user.tab();
    expect(screen.getByRole("button", { name: "1" })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: "2" })).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(onPageChange).toHaveBeenLastCalledWith(2);
    await user.tab();
    await user.tab();
    expect(screen.getByRole("button", { name: "Go to next page" })).toHaveFocus();
    await user.keyboard(" ");
    expect(onPageChange).toHaveBeenLastCalledWith(2);
  });

  it("disables Previous on the first page and Next on the last page", () => {
    const { rerender } = render(<Pager page={1} totalPages={3} onPageChange={() => {}} />);
    expect(screen.getByRole("button", { name: "Go to previous page" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Go to next page" })).toBeEnabled();
    rerender(<Pager page={3} totalPages={3} onPageChange={() => {}} />);
    expect(screen.getByRole("button", { name: "Go to previous page" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Go to next page" })).toBeDisabled();
  });
});

describe("LoadingState announcement (audit B-73)", () => {
  it("has exactly one status region and a silent spinner", () => {
    render(<LoadingState label="Loading tickets" />);
    const statuses = screen.getAllByRole("status");
    expect(statuses).toHaveLength(1);
    expect(statuses[0]).toHaveTextContent("Loading tickets");
    expect(screen.queryByLabelText("Loading")).toBeNull();
    expect(statuses[0].querySelector("svg")).toHaveAttribute("aria-hidden", "true");
  });
});

/** Every component file of the kit, as raw source text. */
const KIT = import.meta.glob<string>("../../components/ui/*.tsx", { query: "?raw", import: "default", eager: true });

/** Tailwind 4 syntax that Tailwind 3.4 turns into no CSS at all (audit B-57). */
const V4_ONLY: Array<[name: string, pattern: RegExp]> = [
  ["shadow-xs", /(?<![\w-])shadow-xs(?![\w-])/],
  ["outline-hidden", /(?<![\w-])outline-hidden(?![\w-])/],
  ["rounded-xs", /(?<![\w-])rounded-xs(?![\w-])/],
  ["aria-invalid: (use aria-[invalid=true]:)", /(?<![\w[-])aria-invalid:/],
  ["field-sizing-content", /field-sizing-content/],
  ["CSS-variable shorthand x-(--var) (use x-[var(--var)])", /[\w\]]-\(--[\w-]+\)/],
  ["--spacing() function", /--spacing\(/],
  ["@container/…", /@container\//],
  ["has-data-[…] (use has-[[data-…]])", /has-data-\[/],
  ["*:[…] child selector (use [&>…])", /\*:\[/],
  ["*:data-[…] (use [&>[data-…]])", /\*:data-\[/],
  ["[.class]: variant without & (use [&.class]:)", /(?<![\w-])\[\.[\w-]+\]:/],
];

describe("UI kit uses Tailwind 3 classes only (audit B-57)", () => {
  it("scans the kit", () => {
    expect(Object.keys(KIT).length).toBeGreaterThan(20);
  });

  it.each(Object.entries(KIT))("%s has no Tailwind 4-only class", (_file, source) => {
    const found = V4_ONLY.filter(([, pattern]) => pattern.test(source)).map(([name]) => name);
    expect(found).toEqual([]);
  });
});
