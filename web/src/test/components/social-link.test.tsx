/** REQUIRE_LINKED_FOR_SOCIAL on the site: who is held back, the notice, and the refusal of a single button. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";

vi.mock("sonner", () => ({ toast: { error: vi.fn(), dismiss: vi.fn() } }));

import { toast } from "sonner";
import { ApiError } from "@/api/types";
import { createMockClient } from "@/api/mock";
import { setMockLinkSettings } from "@/api/mock-link-form";
import { LinkNotice, showedLinkRefusal, socialNeedsLink } from "@/components/account/social-link";
import { translate as t } from "@/i18n";
import { makeUser } from "../paint/helpers";

const REFUSAL = new ApiError(403, "Link your account to do this.", { error: "Link your account to do this.", code: "link_required", status: 403 });

beforeEach(() => vi.mocked(toast.error).mockClear());
afterEach(() => setMockLinkSettings({ social: false }));

describe("socialNeedsLink", () => {
  it("holds back only an account that is not linked, where the rule is on", () => {
    const unlinked = { socialRequiresLink: true, linked: false };
    expect(socialNeedsLink(makeUser(unlinked))).toBe(true);
    expect(socialNeedsLink(makeUser({ ...unlinked, linked: true }))).toBe(false);
    expect(socialNeedsLink(makeUser({ ...unlinked, socialRequiresLink: false }))).toBe(false);
    expect(socialNeedsLink(makeUser({ ...unlinked, role: "moderator" }))).toBe(false);
    // An older server sends neither field.
    expect(socialNeedsLink(makeUser({}))).toBe(false);
    expect(socialNeedsLink(null)).toBe(false);
  });
});

describe("the way to the linking card", () => {
  it("is in the notice", () => {
    render(<MemoryRouter><LinkNotice text="linking.social.chat" /></MemoryRouter>);
    expect(screen.getByText(t("linking.social.chat"))).toBeInTheDocument();
    expect(screen.getByRole("link", { name: t("linking.paint.action") })).toHaveAttribute("href", "/account#link");
  });

  it("is in the refusal's pop-up, and any other error is left to the caller", () => {
    expect(showedLinkRefusal(new ApiError(403, "Suspended", { error: "Suspended", status: 403 }))).toBe(false);
    expect(showedLinkRefusal(new Error("offline"))).toBe(false);
    expect(toast.error).not.toHaveBeenCalled();
    expect(showedLinkRefusal(REFUSAL)).toBe(true);
    const [title, options] = vi.mocked(toast.error).mock.calls[0];
    expect(title).toBe(t("linking.paint.refused.title"));
    render(<MemoryRouter>{options?.action as React.ReactNode}</MemoryRouter>);
    expect(screen.getByRole("link")).toHaveAttribute("href", "/account#link");
  });
});

describe("the demo API", () => {
  it("refuses the locked actions with link_required, for an unlinked player only", async () => {
    setMockLinkSettings({ social: true });
    const api = createMockClient();
    const locked = () => [api.requestFriend(2), api.giveKudos(2), api.postAllianceChat("hi"), api.createAlliance("New one")];
    await api.login({ username: "admin", password: "preview1234" });
    for (const result of await Promise.allSettled(locked())) {
      expect((result as PromiseRejectedResult).reason?.needsLink ?? false).toBe(false);
    }
    await api.login({ username: "demo", password: "preview1234" });
    const me = await api.getMe();
    expect(me.socialRequiresLink).toBe(true);
    for (const result of await Promise.allSettled(locked())) {
      const refused = (result as PromiseRejectedResult).reason?.needsLink ?? false;
      expect(refused).toBe(!me.linked);
    }
  });
});
