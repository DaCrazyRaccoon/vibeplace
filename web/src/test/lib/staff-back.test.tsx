import { fireEvent, render, screen } from "@testing-library/react";
import { Link, MemoryRouter, useLocation } from "react-router";
import { beforeEach, describe, expect, it } from "vitest";
import { StaffBackLink, StaffBackTracker } from "@/components/staff/StaffBackLink";
import { useStaffBack } from "@/lib/staff-back";

const TICKETS = "/moderation/tickets?status=open";

function Page() {
  const { pathname, search } = useLocation();
  return (
    <>
      <output>{pathname + search}</output>
      {["/moderation", TICKETS, "/moderation/discord-tickets"].map((to) => (
        <Link key={to} to={to}>{to}</Link>
      ))}
      {pathname.startsWith("/moderation") ? (
        <StaffBackLink fallback={pathname === "/moderation" ? "/" : undefined} />
      ) : null}
    </>
  );
}

function open(at: string) {
  render(
    <MemoryRouter initialEntries={[at]}>
      <StaffBackTracker />
      <Page />
    </MemoryRouter>,
  );
}
const go = (name: string) => fireEvent.click(screen.getByRole("link", { name }));
const at = () => screen.getByRole("status").textContent;

describe("the back arrow of the moderation pages", () => {
  beforeEach(() => {
    sessionStorage.clear();
    useStaffBack.setState({ origins: {}, last: null });
  });

  it("goes from the tickets back to the admin dashboard they were opened from", () => {
    open("/admin/dashboard");
    go(TICKETS);
    go("Back");
    expect(at()).toBe("/admin/dashboard");
  });

  it("walks back tickets, moderation, dashboard", () => {
    open("/admin/dashboard");
    go("/moderation");
    go(TICKETS);
    go("Back");
    expect(at()).toBe("/moderation");
    go("Back");
    expect(at()).toBe("/admin/dashboard");
  });

  it("does not loop between two sub-pages", () => {
    open("/moderation");
    go(TICKETS);
    go("/moderation/discord-tickets");
    go("Back");
    expect(at()).toBe("/moderation");
  });

  it("passes the way out on when moderation is reached from a sub-page", () => {
    open("/admin/users?q=ann");
    go(TICKETS);
    go("/moderation");
    go("Back");
    expect(at()).toBe("/admin/users?q=ann");
  });

  it("uses the fallback on a page opened directly", () => {
    open(TICKETS);
    go("Back");
    expect(at()).toBe("/moderation");
    go("Back");
    expect(at()).toBe("/");
  });
});
